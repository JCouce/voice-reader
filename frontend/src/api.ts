export type Voice = { name: string; locale: string; gender: string }
export type ChunkStatus = 'pending' | 'ready' | 'error'
export type JobChunk = { index: number; status: ChunkStatus }
export type SentenceTiming = { text: string; start: number; end: number }
export type TocEntry = { index: number; text: string }

async function unwrapError(res: Response): Promise<never> {
  const body = await res.json().catch(() => null)
  throw new Error(body?.detail ?? `Error ${res.status}`)
}

export async function extractText(file: File): Promise<string> {
  const form = new FormData()
  form.append('file', file)
  const res = await fetch('/api/extract-text', { method: 'POST', body: form })
  if (!res.ok) return unwrapError(res)
  const data = await res.json()
  return data.text as string
}

export async function fetchVoices(): Promise<Voice[]> {
  const res = await fetch('/api/voices')
  if (!res.ok) return unwrapError(res)
  return res.json()
}

export async function createTtsJob(
  text: string,
  voice: string,
  rate: number,
): Promise<{ job_id: string; chunk_count: number; toc: TocEntry[] }> {
  const res = await fetch('/api/tts/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice, rate: `${rate >= 0 ? '+' : ''}${rate}%` }),
  })
  if (!res.ok) return unwrapError(res)
  return res.json()
}

export async function getTtsJob(jobId: string): Promise<{ chunks: JobChunk[] }> {
  const res = await fetch(`/api/tts/jobs/${jobId}`)
  if (!res.ok) return unwrapError(res)
  return res.json()
}

export function chunkAudioUrl(jobId: string, index: number): string {
  return `/api/tts/jobs/${jobId}/chunks/${index}`
}

export async function getChunkSentences(jobId: string, index: number): Promise<SentenceTiming[]> {
  const res = await fetch(`/api/tts/jobs/${jobId}/chunks/${index}/sentences`)
  if (!res.ok) return unwrapError(res)
  return res.json()
}
