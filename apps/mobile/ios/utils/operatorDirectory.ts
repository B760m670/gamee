// The native swarm works without these URLs. Only the active account that
// enabled Internet discovery can ask for supplemental addresses.
export const DIRECTORY_SOURCES = [
  'https://raw.githubusercontent.com/B760m670/gamee/refs/heads/codex/spirit-independent-network/packages/p2p-core/operator-seeds.txt',
] as const

export type DirectoryState = 'idle' | 'loading' | 'empty' | 'ready' | 'unavailable'
type Request = (url: string, init: {
  signal: AbortSignal, credentials: 'omit', redirect: 'error'
}) => Promise<Pick<Response, 'status' | 'redirected' | 'headers' | 'body'>>

async function readDirectory(url: string, request: Request, signal: AbortSignal) {
  if (!url.startsWith('https://')) throw Error('HTTPS required')
  const result = await request(url, { signal, credentials: 'omit', redirect: 'error' })
  if (result.status !== 200 || result.redirected || !result.body ||
      Number(result.headers.get('content-length')) > 8192) throw Error('Invalid directory response')
  const reader = result.body.getReader()
  let text = ''
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read()
      if (done) return text
      if (!value || value.length + text.length > 8192) throw Error('Oversized directory')
      for (let i = 0; i < value.length; i++) {
        const c = value[i]
        if (c > 126 || (c < 32 && c !== 10 && c !== 13 && c !== 9)) throw Error('Expected ASCII')
        text += String.fromCharCode(c)
      }
    }
    throw Error('Stopped')
  } finally {
    reader.releaseLock()
  }
}

// Never follow locations provided by peers. Only the build may add mirrors.
// Rust validates every address before atomically replacing temporary hints.
export async function refreshDirectory(
  request: Request, accept: (text: string) => number, signal: AbortSignal,
  sources: readonly string[] = DIRECTORY_SOURCES,
): Promise<DirectoryState> {
  let empty = false
  for (const url of sources.slice(0, 3)) {
    if (signal.aborted) return 'idle'
    const attempt = new AbortController()
    const cancel = () => attempt.abort()
    signal.addEventListener('abort', cancel)
    const timeout = setTimeout(cancel, 8000)
    try {
      const text = await readDirectory(url, request, attempt.signal)
      if (signal.aborted) return 'idle'
      if (attempt.signal.aborted) continue
      if (text.split('\n').some(line => line.trim() && !line.trim().startsWith('#'))) {
        if (accept(text) > 0) return 'ready'
      }
      empty = true
    } catch {
      // Bad source, interrupted download or invalid roster. Try the next mirror.
    } finally {
      clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
      cancel()
    }
  }
  if (signal.aborted) return 'idle'
  if (empty) {
    try { accept('') } catch { return 'unavailable' }
    return 'empty'
  }
  return 'unavailable'
}

export function nextDirectoryDelay(state: DirectoryState, failures: number) {
  if (state === 'ready') return 30 * 60_000
  if (state === 'empty') return 15 * 60_000
  return Math.min(15 * 60_000, 30_000 * 2 ** Math.min(failures, 5))
}
