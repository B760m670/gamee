// Only a build-time HTTPS origin may receive these one-session credentials.
// Request/response bodies must not be logged, cached, redirected or persisted.
export const LINK_URL = 'https://spirit-link-mobile.beigepivot16.chatgpt.site/v1/exchange'
type Request = (url: string, init: {
  body: string; method: 'POST'; signal: AbortSignal; headers: Record<string, string>
  credentials: 'omit'; redirect: 'error'; cache: 'no-store'
}) => Promise<Pick<Response, 'status' | 'redirected' | 'headers' | 'body'>>

export async function sendLink(request: Request, body: string, signal: AbortSignal) {
  if (signal.aborted || body.length > 140000 || !body) throw Error('Invalid link request')
  const res = await request(LINK_URL, { method: 'POST', body, credentials: 'omit', redirect: 'error',
    cache: 'no-store', headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, signal })
  if (signal.aborted || res.redirected || res.status !== 200 || !res.body ||
    Number(res.headers.get('content-length')) > 140000) throw Error('Link unavailable')
  const stream = res.body.getReader()
  const dec = new TextDecoder()
  let text = ''
  let size = 0
  try {
    while (!signal.aborted) {
      const {done, value} = await stream.read()
      if (done) {
        const parsed = JSON.parse(text)
        if (signal.aborted || !Array.isArray(parsed?.rooms) || parsed.rooms.length > 3) break
        return { text, paired: parsed.rooms.length > 0 }
      }
      if (!value || (size += value.length) > 140000 || value.some((v: number) => v > 127)) break
      text += dec.decode(value)
    }
    throw Error('Invalid link response')
  } finally { stream.releaseLock() }
}

// One in-flight request per foreground account. Hold the last reply only
// until Rust consumes it. Lost HTTP responses are retried at the frame layer.
export function startLink(request: Request, exchange: (reply: string, stop: boolean) => string,
  status: (value: 'starting' | 'ready' | 'failed' | 'manual') => void, pinned: () => boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: AbortController | undefined
  let stopped = false
  let previous = ''
  let failures = 0
  let polling = false
  let fastUntil = 0
  let paired = false

  function leave(notify: boolean) {
    previous = ''
    if (!polling) return
    polling = false
    paired = false
    try {
      const bye = exchange('', true)
      if (!notify || !bye) return
      const end = new AbortController()
      const limit = setTimeout(() => end.abort(), 2500)
      void sendLink(request, bye, end.signal).catch(() => {}).finally(() => clearTimeout(limit))
    } catch { /* account switched, lease will expire */ }
  }

  async function tick() {
    if (stopped) return
    let delay = 500
    const controller = new AbortController()
    pending = controller
    const limit = setTimeout(() => controller.abort(), 8500)
    try {
      if (pinned()) {
        leave(false)
        status('manual')
        delay = 3000
        return
      }
      const last = previous
      previous = ''
      const body = exchange(last, false)
      if (!body) { status('starting'); return }
      polling = true
      const reply = await sendLink(request, body, controller.signal)
      if (stopped || controller.signal.aborted) return
      previous = reply.text
      failures = 0
      status('ready')
      const now = Date.now()
      if (reply.paired && !paired) fastUntil = now + 8000
      paired = reply.paired
      if (/"data":"[^"]/.test(body) || /"data":"[^"]/.test(previous)) fastUntil = now + 4000
      delay = reply.paired ? (now < fastUntil ? 140 : 600) : /"want":"[np]:/.test(body) ? 480 : 3200
    } catch {
      if (stopped) return
      status('failed')
      delay = Math.min(30000, 1250 * (2 ** Math.min(failures++, 5))) + Math.random() * 250
    } finally {
      clearTimeout(limit)
      controller.abort()
      pending = undefined
      if (!stopped) timer = setTimeout(tick, delay)
    }
  }
  status('starting')
  void tick()
  return () => {
    stopped = true
    clearTimeout(timer)
    pending?.abort()
    leave(true)
  }
}
