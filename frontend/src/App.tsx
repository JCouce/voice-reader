import { useEffect, useMemo, useRef, useState } from 'react'
import {
  chunkAudioUrl,
  createTtsJob,
  extractText,
  fetchVoices,
  getChunkSentences,
  getTtsJob,
  type ChunkStatus,
  type SentenceTiming,
  type TocEntry,
  type Voice,
} from './api'

const POLL_INTERVAL_MS = 1000

export default function App() {
  const [text, setText] = useState('')
  const [fileName, setFileName] = useState<string | null>(null)
  const [voices, setVoices] = useState<Voice[]>([])
  const [voice, setVoice] = useState('es-ES-AlvaroNeural')
  const [rate, setRate] = useState(0)
  const [busy, setBusy] = useState<'idle' | 'extracting' | 'starting'>('idle')
  const [error, setError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const audioRef = useRef<HTMLAudioElement>(null)

  const [jobId, setJobId] = useState<string | null>(null)
  const [chunkStatuses, setChunkStatuses] = useState<ChunkStatus[]>([])
  const [currentIndex, setCurrentIndex] = useState(0)
  const loadedIndex = useRef<number>(-1)

  const [sentences, setSentences] = useState<SentenceTiming[]>([])
  const [activeSentence, setActiveSentence] = useState(-1)
  const [toc, setToc] = useState<TocEntry[]>([])

  useEffect(() => {
    fetchVoices()
      .then((v) => setVoices(v.filter((x) => x.locale.startsWith('es'))))
      .catch(() => setError('No se han podido cargar las voces'))
  }, [])

  const jobDone = useMemo(
    () => chunkStatuses.length > 0 && chunkStatuses.every((s) => s !== 'pending'),
    [chunkStatuses],
  )

  useEffect(() => {
    if (!jobId || jobDone) return
    const currentJobId = jobId
    let cancelled = false

    async function poll() {
      try {
        const { chunks } = await getTtsJob(currentJobId)
        if (!cancelled) setChunkStatuses(chunks.map((c) => c.status))
      } catch {
        if (!cancelled) setError('Se ha perdido la conexión con el trabajo de síntesis')
      }
    }

    void poll()
    const id = setInterval(poll, POLL_INTERVAL_MS)
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [jobId, jobDone])

  // Skip chunks that failed to generate.
  useEffect(() => {
    if (chunkStatuses[currentIndex] === 'error' && currentIndex < chunkStatuses.length - 1) {
      setCurrentIndex((i) => i + 1)
    }
  }, [chunkStatuses, currentIndex])

  // Clear stale subtitles as soon as we move to a different chunk, even if
  // it isn't ready yet, so navigation never shows the previous chunk's text.
  useEffect(() => {
    setSentences([])
    setActiveSentence(-1)
  }, [currentIndex])

  // Load and play the current chunk as soon as it's ready.
  useEffect(() => {
    if (!jobId || !audioRef.current) return
    if (chunkStatuses[currentIndex] !== 'ready') return
    if (loadedIndex.current === currentIndex) return

    loadedIndex.current = currentIndex
    audioRef.current.src = chunkAudioUrl(jobId, currentIndex)
    void audioRef.current.play()

    getChunkSentences(jobId, currentIndex)
      .then(setSentences)
      .catch(() => setSentences([]))
  }, [jobId, chunkStatuses, currentIndex])

  async function loadFile(file: File) {
    setError(null)
    setBusy('extracting')
    resetPlayback()
    try {
      const extracted = await extractText(file)
      setText(extracted)
      setFileName(file.name)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al leer el archivo')
    } finally {
      setBusy('idle')
    }
  }

  function resetPlayback() {
    setJobId(null)
    setChunkStatuses([])
    setCurrentIndex(0)
    setSentences([])
    setActiveSentence(-1)
    setToc([])
    loadedIndex.current = -1
    audioRef.current?.pause()
  }

  async function handleSynthesize() {
    setError(null)
    setBusy('starting')
    resetPlayback()
    try {
      const { job_id, chunk_count, toc } = await createTtsJob(text, voice, rate)
      setJobId(job_id)
      setChunkStatuses(Array(chunk_count).fill('pending'))
      setToc(toc)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al generar el audio')
    } finally {
      setBusy('idle')
    }
  }

  const activeTocIndex = useMemo(() => {
    let active = -1
    for (const entry of toc) {
      if (entry.index > currentIndex) break
      active = entry.index
    }
    return active
  }, [toc, currentIndex])

  function goToChunk(index: number) {
    const clamped = Math.max(0, Math.min(index, chunkStatuses.length - 1))
    audioRef.current?.pause()
    setCurrentIndex(clamped)
  }

  const readyCount = chunkStatuses.filter((s) => s === 'ready').length
  const errorCount = chunkStatuses.filter((s) => s === 'error').length
  const totalCount = chunkStatuses.length
  const waitingForCurrent = jobId !== null && chunkStatuses[currentIndex] === 'pending'

  return (
    <div className="app">
      <h1>Voice Reader</h1>

      <div
        className={`dropzone${dragOver ? ' dropzone--over' : ''}`}
        onClick={() => fileInput.current?.click()}
        onDragOver={(e) => {
          e.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDragOver(false)
          const file = e.dataTransfer.files[0]
          if (file) void loadFile(file)
        }}
      >
        {fileName ? `Archivo: ${fileName}` : 'Arrastra un PDF o .txt, o haz clic para elegirlo'}
        <input
          ref={fileInput}
          type="file"
          accept=".pdf,.txt,text/plain,application/pdf"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) void loadFile(file)
          }}
        />
      </div>

      {error && <p className="error">{error}</p>}

      <textarea
        className="text-preview"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="El texto extraído aparecerá aquí. También puedes pegarlo o editarlo directamente."
        rows={14}
      />

      <div className="controls">
        <label>
          Voz
          <select value={voice} onChange={(e) => setVoice(e.target.value)}>
            {[...groupByLocale(voices)].map(([locale, list]) => (
              <optgroup key={locale} label={locale}>
                {list.map((v) => (
                  <option key={v.name} value={v.name}>
                    {v.name.replace(/^[a-z]{2}-[A-Z]{2}-/, '')} ({v.gender})
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>

        <label>
          Velocidad {rate >= 0 ? `+${rate}` : rate}%
          <input
            type="range"
            min={-50}
            max={50}
            step={5}
            value={rate}
            onChange={(e) => setRate(Number(e.target.value))}
          />
        </label>

        <button onClick={handleSynthesize} disabled={!text.trim() || busy !== 'idle'}>
          {busy === 'starting' ? 'Preparando…' : 'Leer en voz alta'}
        </button>
      </div>

      {toc.length > 0 && (
        <nav className="toc">
          <span className="toc__title">Índice</span>
          <ul>
            {toc.map((entry) => (
              <li key={entry.index}>
                <button
                  type="button"
                  className={`toc__entry${entry.index === activeTocIndex ? ' toc__entry--active' : ''}`}
                  onClick={() => goToChunk(entry.index)}
                >
                  {entry.text}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      )}

      {totalCount > 0 && (
        <div className="progress">
          <div className="progress-bar">
            <div
              className="progress-bar__fill"
              style={{ width: `${(readyCount / totalCount) * 100}%` }}
            />
          </div>
          <span>
            {readyCount}/{totalCount} fragmentos listos
            {errorCount > 0 && ` · ${errorCount} con error`}
            {waitingForCurrent && ' · esperando el fragmento actual…'}
          </span>
        </div>
      )}

      {totalCount > 0 && (
        <div className="chunk-nav">
          <button
            type="button"
            className="chunk-nav__button"
            onClick={() => goToChunk(currentIndex - 1)}
            disabled={currentIndex === 0}
          >
            ‹ Anterior
          </button>
          <span>
            Fragmento {currentIndex + 1}/{totalCount}
          </span>
          <button
            type="button"
            className="chunk-nav__button"
            onClick={() => goToChunk(currentIndex + 1)}
            disabled={currentIndex >= totalCount - 1}
          >
            Siguiente ›
          </button>
        </div>
      )}

      {sentences[activeSentence] && (
        <p className="subtitle">{sentences[activeSentence].text}</p>
      )}

      <audio
        ref={audioRef}
        className="player"
        controls
        onEnded={() => setCurrentIndex((i) => Math.min(i + 1, totalCount - 1))}
        onTimeUpdate={(e) => {
          const t = e.currentTarget.currentTime
          let active = -1
          for (let i = 0; i < sentences.length; i++) {
            if (sentences[i].start > t) break
            active = i
          }
          setActiveSentence(active)
        }}
      >
        <track kind="captions" />
      </audio>
    </div>
  )
}

function groupByLocale(voices: Voice[]): Map<string, Voice[]> {
  const groups = new Map<string, Voice[]>()
  for (const v of voices) {
    const list = groups.get(v.locale) ?? []
    list.push(v)
    groups.set(v.locale, list)
  }
  return groups
}
