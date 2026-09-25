import asyncio
import io
import logging
import re
import time
from dataclasses import dataclass, field
from uuid import uuid4

import edge_tts
from fastapi import FastAPI, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from pydantic import BaseModel
from pypdf import PdfReader

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("voice_reader")

app = FastAPI(title="voice-reader")


@app.on_event("startup")
async def _ensure_logging_enabled() -> None:
    # uvicorn's own logging config disables loggers not explicitly listed in it,
    # so re-enable ours defensively once uvicorn has finished configuring logging.
    logger.disabled = False
    logger.setLevel(logging.INFO)


app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_methods=["*"],
    allow_headers=["*"],
)

CHUNK_TARGET_LEN = 2000
CHUNK_MAX_LEN = 3000
PARALLEL_CHUNKS = 4
HEARTBEAT_INTERVAL_S = 15
HEADING_MAX_LEN = 60


def looks_like_heading(line: str) -> bool:
    return len(line) <= HEADING_MAX_LEN and not line.endswith(
        (".", ",", ";", ":", "!", "?", "-")
    )


@dataclass
class ChunkPiece:
    text: str
    is_heading: bool = False


def chunk_text(
    text: str, target: int = CHUNK_TARGET_LEN, max_len: int = CHUNK_MAX_LEN
) -> list[ChunkPiece]:
    """Split into speakable chunks without cutting mid-sentence. Heading-like
    paragraphs are never merged with neighbours, so each one lands as its own
    chunk and can be used as a table-of-contents entry."""
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]

    def split_long_paragraph(paragraph: str) -> list[str]:
        sentences = re.split(r"(?<=[.!?])\s+", paragraph)
        pieces: list[str] = []
        piece = ""
        for sentence in sentences:
            candidate = f"{piece} {sentence}".strip() if piece else sentence
            if len(candidate) <= max_len:
                piece = candidate
            else:
                if piece:
                    pieces.append(piece)
                piece = sentence
        if piece:
            pieces.append(piece)
        return pieces

    chunks: list[ChunkPiece] = []
    current = ""

    def flush_current() -> None:
        nonlocal current
        if current:
            chunks.append(ChunkPiece(text=current))
            current = ""

    for paragraph in paragraphs:
        if looks_like_heading(paragraph):
            flush_current()
            chunks.append(ChunkPiece(text=paragraph, is_heading=True))
            continue

        candidate = f"{current}\n\n{paragraph}" if current else paragraph
        if len(candidate) <= target:
            current = candidate
            continue

        flush_current()

        if len(paragraph) <= max_len:
            current = paragraph
        else:
            *complete, current = split_long_paragraph(paragraph)
            chunks.extend(ChunkPiece(text=p) for p in complete)

    flush_current()

    return chunks


TICKS_PER_SECOND = 10_000_000  # edge-tts reports offsets as .NET-style ticks


@dataclass
class SentenceTiming:
    text: str
    start: float
    end: float


@dataclass
class ChunkState:
    text: str
    is_heading: bool = False
    status: str = "pending"  # pending | ready | error
    audio: bytes | None = None
    sentences: list[SentenceTiming] = field(default_factory=list)
    started_at: float | None = None


@dataclass
class TtsJob:
    chunks: list[ChunkState] = field(default_factory=list)


JOBS: dict[str, TtsJob] = {}


async def synthesize_chunk(
    job_id: str, index: int, chunk: ChunkState, voice: str, rate: str, pitch: str
) -> None:
    chunk.started_at = time.monotonic()
    logger.info("job=%s chunk=%d empieza (%d caracteres)", job_id, index, len(chunk.text))
    try:
        communicate = edge_tts.Communicate(chunk.text, voice=voice, rate=rate, pitch=pitch)
        buf = bytearray()
        async for piece in communicate.stream():
            if piece["type"] == "audio":
                buf.extend(piece["data"])
            elif piece["type"] == "SentenceBoundary":
                chunk.sentences.append(
                    SentenceTiming(
                        text=piece["text"],
                        start=piece["offset"] / TICKS_PER_SECOND,
                        end=(piece["offset"] + piece["duration"]) / TICKS_PER_SECOND,
                    )
                )
        chunk.audio = bytes(buf)
        chunk.status = "ready"
        logger.info(
            "job=%s chunk=%d listo en %.1fs (%d bytes)",
            job_id, index, time.monotonic() - chunk.started_at, len(chunk.audio),
        )
    except Exception:
        chunk.status = "error"
        logger.exception(
            "job=%s chunk=%d ha fallado tras %.1fs",
            job_id, index, time.monotonic() - chunk.started_at,
        )


async def report_progress(job_id: str, job: TtsJob, start: float) -> None:
    while True:
        await asyncio.sleep(HEARTBEAT_INTERVAL_S)
        ready = sum(1 for c in job.chunks if c.status == "ready")
        errors = sum(1 for c in job.chunks if c.status == "error")
        in_progress = [
            f"chunk={i}({time.monotonic() - c.started_at:.0f}s)"
            for i, c in enumerate(job.chunks)
            if c.status == "pending" and c.started_at is not None
        ]
        logger.info(
            "job=%s sigue en marcha tras %.0fs: %d/%d listos, %d errores, en curso=[%s]",
            job_id, time.monotonic() - start, ready, len(job.chunks), errors,
            ", ".join(in_progress) or "ninguno",
        )


async def run_job(job_id: str, job: TtsJob, voice: str, rate: str, pitch: str) -> None:
    start = time.monotonic()
    semaphore = asyncio.Semaphore(PARALLEL_CHUNKS)

    async def bound(index: int, chunk: ChunkState) -> None:
        async with semaphore:
            await synthesize_chunk(job_id, index, chunk, voice, rate, pitch)

    heartbeat = asyncio.create_task(report_progress(job_id, job, start))
    try:
        await asyncio.gather(*(bound(i, c) for i, c in enumerate(job.chunks)))
    finally:
        heartbeat.cancel()

    ready = sum(1 for c in job.chunks if c.status == "ready")
    errors = sum(1 for c in job.chunks if c.status == "error")
    logger.info(
        "job=%s terminado en %.1fs: %d/%d listos, %d errores",
        job_id, time.monotonic() - start, ready, len(job.chunks), errors,
    )


class TtsJobRequest(BaseModel):
    text: str
    voice: str = "es-ES-AlvaroNeural"
    rate: str = "+0%"
    pitch: str = "+0Hz"


def dewrap_page_text(raw: str) -> str:
    """pypdf emits one line break per visual line of the PDF layout, not per
    paragraph, which edge-tts reads as a pause. Merge wrapped lines back into
    paragraphs, keeping short heading-like lines as their own paragraph."""
    paragraphs: list[str] = []
    current: list[str] = []

    def flush() -> None:
        if current:
            paragraphs.append(" ".join(current))
            current.clear()

    for line in raw.split("\n"):
        stripped = line.strip()
        if not stripped:
            flush()
            continue
        if looks_like_heading(stripped):
            flush()
            paragraphs.append(stripped)
            continue
        current.append(stripped)
    flush()

    return "\n\n".join(paragraphs)


def extract_pdf_text(data: bytes) -> str:
    reader = PdfReader(io.BytesIO(data))
    pages = (dewrap_page_text(page.extract_text() or "") for page in reader.pages)
    return "\n\n".join(pages).strip()


@app.post("/api/extract-text")
async def extract_text(file: UploadFile) -> dict:
    data = await file.read()
    filename = (file.filename or "").lower()

    if filename.endswith(".pdf") or file.content_type == "application/pdf":
        text = extract_pdf_text(data)
    elif filename.endswith(".txt") or (file.content_type or "").startswith("text/"):
        text = data.decode("utf-8", errors="replace")
    else:
        raise HTTPException(415, "Solo se admiten PDF y texto plano (.pdf, .txt)")

    if not text.strip():
        raise HTTPException(422, "No se ha podido extraer texto del archivo")

    return {"text": text}


@app.get("/api/voices")
async def list_voices() -> list[dict]:
    voices = await edge_tts.list_voices()
    return [
        {"name": v["ShortName"], "locale": v["Locale"], "gender": v["Gender"]}
        for v in voices
    ]


@app.post("/api/tts/jobs")
async def create_tts_job(req: TtsJobRequest) -> dict:
    if not req.text.strip():
        raise HTTPException(422, "Texto vacío")

    pieces = chunk_text(req.text)
    if not pieces:
        raise HTTPException(422, "Texto vacío")

    job = TtsJob(
        chunks=[ChunkState(text=p.text, is_heading=p.is_heading) for p in pieces]
    )
    job_id = uuid4().hex
    JOBS[job_id] = job

    toc = [
        {"index": i, "text": c.text}
        for i, c in enumerate(job.chunks)
        if c.is_heading
    ]

    logger.info(
        "job=%s creado: %d fragmentos, %d caracteres, %d entradas de índice, voz=%s, rate=%s",
        job_id, len(job.chunks), len(req.text), len(toc), req.voice, req.rate,
    )
    asyncio.create_task(run_job(job_id, job, req.voice, req.rate, req.pitch))

    return {"job_id": job_id, "chunk_count": len(job.chunks), "toc": toc}


@app.get("/api/tts/jobs/{job_id}")
async def get_tts_job(job_id: str) -> dict:
    job = JOBS.get(job_id)
    if job is None:
        raise HTTPException(404, "Job no encontrado")

    return {
        "chunks": [{"index": i, "status": c.status} for i, c in enumerate(job.chunks)]
    }


@app.get("/api/tts/jobs/{job_id}/chunks/{index}")
async def get_tts_chunk(job_id: str, index: int):
    job = JOBS.get(job_id)
    if job is None:
        raise HTTPException(404, "Job no encontrado")
    if index < 0 or index >= len(job.chunks):
        raise HTTPException(404, "Fragmento no encontrado")

    chunk = job.chunks[index]
    if chunk.status == "error":
        raise HTTPException(500, "Error al generar este fragmento")
    if chunk.status != "ready":
        raise HTTPException(425, "Fragmento aún no está listo")

    return Response(content=chunk.audio, media_type="audio/mpeg")


@app.get("/api/tts/jobs/{job_id}/chunks/{index}/sentences")
async def get_tts_chunk_sentences(job_id: str, index: int) -> list[dict]:
    job = JOBS.get(job_id)
    if job is None:
        raise HTTPException(404, "Job no encontrado")
    if index < 0 or index >= len(job.chunks):
        raise HTTPException(404, "Fragmento no encontrado")

    chunk = job.chunks[index]
    if chunk.status == "error":
        raise HTTPException(500, "Error al generar este fragmento")
    if chunk.status != "ready":
        raise HTTPException(425, "Fragmento aún no está listo")

    return [{"text": s.text, "start": s.start, "end": s.end} for s in chunk.sentences]
