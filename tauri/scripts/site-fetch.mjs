// Imported first, and only in the site build. Leave Tauri IPC, signed Storage
// links and local assets to WebView2. Never fall back to a second HTTP request
// after a transport failure (in particular for login, chat and generation).
const hosted = {
  report: 'https://reports.example.invalid/report/rapi',
  chat: 'https://reports.example.invalid/report/chat-api',
}
const failed = () => new TypeError('서한 서버에서 응답을 받지 못했습니다.')
const aborted = () => new DOMException('요청을 중단했습니다.', 'AbortError')

export function installSiteFetch(win, { Channel, invoke }) {
  const base = 'http://127.0.0.1:8765'
  const useLocal = win.__FACTOR_ENDPOINTS__?.api === base+'/rapi' && win.__FACTOR_ENDPOINTS__?.chat === base+'/chat-api'
  const bases = useLocal ? {report:base+'/rapi', chat:base+'/chat-api'} : hosted
  const raw = win.fetch.bind(win)
  const active = new Set()
  const close = () => {
    for (const abort of [...active]) abort()
  }
  win.addEventListener('pagehide', close)
  win.fetch = async function siteFetch(input, init) {
    const absolute = new URL(input instanceof Request ? input.url : input, win.location.href)
    const service = Object.keys(bases).find((key) => absolute.href.startsWith(bases[key] + '/'))
    if (!service) {
      if (absolute.origin === 'https://reports.example.invalid' || absolute.origin === base) throw failed()
      return raw(input, init)
    }
    if (absolute.hash || absolute.username || absolute.password) throw failed()
    const req = new Request(input, init)
    if (req.signal.aborted) throw aborted()
    const body = req.body === null ? null : await req.text()
    if (req.signal.aborted) throw aborted()
    const id = crypto.randomUUID()
    const request = {
      service, method: req.method, path: absolute.href.slice(bases[service].length),
      authorization: req.headers.get('authorization'),
      lastEventId: req.headers.get('last-event-id'),
      contentType: req.headers.get('content-type'),
      accept: req.headers.get('accept'), body,
    }
    return new Promise((resolve, reject) => {
      let control, ready = false, ended = false, registered = false, stopping = false
      const events = new Channel()
      function finish(error) {
        if (ended) return
        ended = true
        active.delete(abort)
        req.signal.removeEventListener('abort', abort)
        if (!ready) reject(error || failed())
        else if (control) {
          try { if (error) control.error(error); else control.close() } catch {}
        }
      }
      const cancel = () => Promise.resolve(invoke('site_cancel', { id })).catch(() => {})
      function abort() {
        if (ended) return
        stopping = true
        finish(aborted())
        if (registered) void cancel()
      }
      events.onmessage = (message) => {
        if (ended) return
        try {
          if (message.type === 'headers' && !ready) {
            const {status,headers} = message
            const stream = [204,205].includes(status) ? null : new ReadableStream({
              start(controller) { control = controller }, cancel: abort,
            })
            const response = new Response(stream, {status,headers})
            ready = true
            resolve(response)
          } else if (message.type === 'data' && control) {
            const binary = atob(message.data)
            const bytes = new Uint8Array(binary.length)
            for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i)
            control.enqueue(bytes)
          } else if (message.type === 'end' && ready) finish()
          else if (message.type === 'cancelled') finish(aborted())
          else finish(failed())
        } catch { finish(failed()) }
      }
      active.add(abort)
      req.signal.addEventListener('abort', abort, { once: true })
      // Keep the native acknowledgement separate from the first response
      // chunk. A cancellation before registration is sent after the ACK.
      try {
        Promise.resolve(invoke('site_fetch', {id,request,events})).then(() => {
          registered = true
          if (stopping) void cancel()
        }, () => finish(failed()))
      } catch { finish(failed()) }
    })
  }
}
