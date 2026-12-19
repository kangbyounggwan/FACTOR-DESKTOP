// In-memory replacement for the pinned chatAuth module. Never logs credentials.
export const SESSION_KEY = 'factor-report.session'
export function createChatAuth({ groupware, root, jwtExpMs, getSession = null,
  storage = () => globalThis.sessionStorage, fetchImpl = (...args) => fetch(...args),
  now = Date.now, timeoutMs = 15_000 }) {
  let cached = null
  let inflight = null
  let generation = 0
  let identity = null
  function readSessionToken() {
    if (!groupware) return null
    if (getSession) return getSession() || null
    try {
      const raw = storage()?.getItem(SESSION_KEY)
      return raw && jwtExpMs(raw) > now() + 30_000 ? raw : null
    } catch { return null }
  }
  function reset() {
    generation++
    cached = null
    const old = inflight
    inflight = null
    old?.controller.abort()
  }
  function sync() {
    const session = readSessionToken()
    if (identity !== session) { reset(); identity = session }
    return session
  }
  function start(session) {
    const controller = new AbortController()
    // Keep only a failure category and HTTP status, bound to this issuance.
    // A concurrent account must never see another account's failure or token.
    const entry = { session, controller, generation, waiters: 0, reason: 'network', status: 0 }
    const current = () => !controller.signal.aborted && generation === entry.generation && readSessionToken() === session
    const aborted = new Promise(resolve => controller.signal.addEventListener('abort', () => resolve(null), { once: true }))
    const fetchToken = async () => {
      try {
        const res = await fetchImpl(`${root}/auth/chat-token`, {
          headers: { Authorization: `Bearer ${session}` }, cache: 'no-store', signal: controller.signal,
        })
        if (!current()) return null
        if (!res.ok) {
          entry.reason = 'http'
          entry.status = res.status
          return null
        }
        entry.reason = 'invalid'
        const body = await res.json()
        if (!current()) return null
        const token = typeof body?.access_token === 'string' ? body.access_token : null
        const expMs = token ? (jwtExpMs(token) ?? now() + Number(body.expires_in ?? 0) * 1000) : 0
        if (!token || !Number.isFinite(expMs) || expMs <= now() + 60_000) return null
        cached = { session, token, expMs }
        return token
      } catch { return null }
    }
    const timer = setTimeout(() => { entry.reason = 'timeout'; controller.abort() }, timeoutMs)
    entry.promise = Promise.race([fetchToken(), aborted]).finally(() => {
      clearTimeout(timer)
      if (inflight === entry) inflight = null
    })
    inflight = entry
    return entry
  }
  async function getChatToken({ signal, fresh = false, onFailure } = {}) {
    const session = sync()
    if (!session || signal?.aborted) return null
    // A login may outlive a signer rotation. Re-authorize BEFORE the sole
    // inference POST, sharing any in-flight issuance for the same identity.
    if (fresh) cached = null
    if (cached?.session === session && cached.expMs > now() + 60_000) return cached.token
    const entry = inflight ?? start(session)
    entry.waiters++
    let onAbort
    const aborted = new Promise(resolve => {
      onAbort = () => resolve(null)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
    try {
      const token = await Promise.race([entry.promise, aborted])
      if (signal?.aborted || entry.generation !== generation || readSessionToken() !== session) return null
      if (!token) onFailure?.(entry.reason, entry.status)
      return token
    } finally {
      signal?.removeEventListener('abort', onAbort)
      if (--entry.waiters === 0 && inflight === entry) {
        inflight = null
        entry.controller.abort()
      }
    }
  }
  async function chatAuthHeaders(opts) {
    const session = sync()
    const version = generation
    const token = await getChatToken(opts)
    return token && session === readSessionToken() && version === generation && !opts?.signal?.aborted
      ? { Authorization: `Bearer ${token}` } : {}
  }
  // Invalidate only the actual rejected lease. Don't affect replacement
  // sessions, cancellation, readback or the harness's single-POST contract.
  function bindStream(base, send) {
    const session = sync()
    const version = generation
    const endpoint = String(base || '').replace(/\/+$/, '') + '/api/chat/v2/stream'
    return async (url, init) => {
      if (!base || url !== endpoint || init?.method !== 'POST') return send(url, init)
      const used = cached
      const sent = new Headers(init.headers).get('Authorization')
      if (!session || session !== readSessionToken() || version !== generation ||
          !used || used.session !== session || sent !== 'Bearer ' + used.token || init.signal?.aborted) {
        throw new Error('chat session changed')
      }
      const response = await send(url, init)
      if (response.status === 401 && generation === version && session === readSessionToken() && cached === used)
        cached = null
      return response
    }
  }
  return { getChatToken, chatAuthHeaders, bindStream, syncIdentity: () => { sync() }, hasChatIdentity: async () => !!(await getChatToken()), reset, readSessionToken }
}

// Covers the report's original chat UI as well as desktop-originated requests.
export async function guardedStream(body, opts, { getSession, subscribe, stream, auth, base }) {
  const session = getSession()
  if (!session) throw Object.assign(new Error('unavailable'), { kind: 'unavailable', status: 401 })
  const controller = new AbortController()
  const abort = () => controller.abort()
  const current = () => !controller.signal.aborted && getSession() === session
  const unsubscribe = subscribe(() => { if (!current()) abort() })
  opts.signal?.addEventListener('abort', abort, { once: true })
  if (opts.signal?.aborted) abort()
  const guarded = callback => (...args) => { if (current()) callback?.(...args); else abort() }
  try {
    const fetchImpl = auth ? auth.bindStream(base, opts.fetchImpl ?? ((...args) => fetch(...args))) : opts.fetchImpl
    return await stream(body, { ...opts, fetchImpl, signal: controller.signal,
      onProgress: guarded(opts.onProgress), onEvent: guarded(opts.onEvent), onConversationId: guarded(opts.onConversationId),
      onConversationReset: guarded(opts.onConversationReset) })
  } finally {
    unsubscribe()
    opts.signal?.removeEventListener('abort', abort)
  }
}
