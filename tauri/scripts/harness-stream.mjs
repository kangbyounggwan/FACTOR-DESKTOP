// Appended to the pinned stream.js declarations by report-adapter. The only
// mutation that can start inference is the first POST. Reconnection reads a
// journal; it never changes a conversation ID or sends the question again.
const MAX_WIRE = 3 * 1024 * 1024
const MAX_FRAMES = 8192
const CLIENT_TURN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const semanticSuccess = new Set([
  undefined,
  '',
  'ok',
  'success',
  'completed',
  'screen_analysis',
  'clarification',
])
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const ignore = () => {}
class InvalidFrame extends Error {}
const requireFrame = (ok) => {
  if (!ok) throw new InvalidFrame()
}
const drop = (reader) => {
  try {
    Promise.resolve(reader?.cancel()).catch(ignore)
  } catch {
    // An already-closed reader needs no further cleanup.
  }
}
async function frameHash(lines) {
  const bytes = new TextEncoder().encode(lines.join('\n') + '\n')
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (x) => x.toString(16).padStart(2, '0')).join('')
}

// DeepSeek Harness, packages/llm/llm-retry/src/index.ts at bb6cdc38.
// MIT (integrations/factor-mes/DEEPSEEK-NOTICE.txt). Type annotations removed.
// Used only for read-only recovery. A cancelled delay cannot start another GET.
function cancellableDelay(delayMs, signal) {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve(true)
    }, delayMs)
    function onAbort() {
      clearTimeout(timer)
      resolve(false)
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

// Status is a bounded, read-only fallback when an intermediary cuts SSE twice.
// Validate the entire receipt before replacing even tentative on-screen data.
async function readSnapshot(reader, interrupted) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const chunks = []
  let bytes = 0
  for (;;) {
    const next = await Promise.race([reader.read(), interrupted])
    if (next.done) break
    bytes += next.value.length
    requireFrame(bytes <= 2 * MAX_WIRE)
    chunks.push(decoder.decode(next.value, { stream: true }))
  }
  chunks.push(decoder.decode())
  return JSON.parse(chunks.join(''))
}

// As in DeepSeek Harness assistant-stream, isolate tentative output from
// committed state. Keep exact data lines for replay and the final checksum.
function accumulator(turn, body, desktop, emit) {
  const lines = [],
    held = []
  let conversation,
    terminal,
    version,
    meaningful = false,
    previousStep = 0,
    previousAttempt = 0
  let sequenced,
    accepted = 0,
    toolSeen = false
  function identify(id) {
    if (id == null || id === '') return
    requireFrame(
      typeof id === 'string' &&
        id.length <= 256 &&
        (!body.conversation_id || body.conversation_id === id) &&
        (!conversation || conversation === id),
    )
    conversation = id
  }
  function ingest(raw) {
    let frame
    try {
      frame = JSON.parse(raw)
    } catch {
      throw new InvalidFrame()
    }
    requireFrame(
      record(frame) &&
        typeof frame.type === 'string' &&
        frame.type !== '[DONE]' &&
        frame.type !== 'harness_reset',
    )
    const v = frame.harness ?? 2
    requireFrame((v === 2 || v === 3) && (!version || version === v))
    version = v
    if (v === 3) {
      requireFrame(
        frame.turn_id === turn &&
          frame.conversation_id &&
          Number.isSafeInteger(frame.step_id) &&
          frame.step_id >= 1 &&
          Number.isSafeInteger(frame.attempt_id) &&
          frame.attempt_id >= 1 &&
          record(frame.payload) &&
          Number.isSafeInteger(frame.seq),
      )
    }
    identify(frame.conversation_id)
    const numbered = frame.seq !== undefined
    requireFrame(sequenced === undefined || numbered === sequenced)
    sequenced = numbered
    if (numbered) {
      requireFrame(Number.isSafeInteger(frame.seq) && frame.seq >= 1 && frame.seq <= lines.length + 1)
      if (frame.seq <= lines.length) {
        requireFrame(raw === lines[frame.seq - 1])
        return
      }
    }
    requireFrame(!terminal && lines.length < MAX_FRAMES)
    if (v === 3) {
      requireFrame(frame.step_id >= previousStep && frame.attempt_id <= 2)
      if (frame.step_id === previousStep) requireFrame(frame.attempt_id >= previousAttempt)
      if (meaningful && (frame.step_id !== previousStep || frame.attempt_id !== previousAttempt))
        requireFrame(frame.attempt_id === 1 && frame.step_id > previousStep)
      previousStep = frame.step_id
      previousAttempt = frame.attempt_id
      if (!lines.length) requireFrame(frame.type === 'start')
      else requireFrame(frame.type !== 'start')
    }
    const p = frame.payload
    if (frame.type === 'error') {
      terminal = { error: true, frame }
      return
    }
    if (frame.type === 'done') {
      requireFrame(record(p))
      if (v === 3) requireFrame(p.status === 'completed' && /^[0-9a-f]{64}$/.test(p.sha256))
      const explainedEmpty = v === 2 && p.status === 'no_data' && meaningful && !held.length
      terminal = { error: !semanticSuccess.has(p.status) && !explainedEmpty, frame }
      return
    }
    lines.push(raw)
    if (frame.type === 'text_reset' || frame.type === 'text_final') {
      // The Seohan graph corrects tentative prose before emitting its cards.
      // A correction cannot drop an action, or alter a sealed v3 transcript.
      requireFrame(v === 2 && !held.length && record(p))
      const final = frame.type === 'text_final'
      if (final) requireFrame(typeof p.text === 'string' && !!p.text.trim())
      meaningful = final
      // A v2 prose correction keeps tool notifications from the same attempt.
      // Replacement journals below reset the entire attempt, including tools.
      emit({ type: 'harness_reset', proseOnly: true })
      if (final) emit({ type: 'text', payload: { text: p.text }, conversation_id: conversation })
    } else if (frame.type === 'desktop_tool_call') {
      // Legacy servers cannot issue a durable one-use authorization.
      requireFrame(
        v === 3 &&
          desktop &&
          !toolSeen &&
          record(p) &&
          frame.call_id === p.callId &&
          /^[a-f0-9]{64}$/.test(frame.call_hash),
      )
      toolSeen = true
      meaningful = true
      held.push(frame)
    } else if (frame.type === 'card' || frame.type === 'report_sheet') {
      requireFrame(record(p))
      held.push(frame)
      meaningful = true
    } else if (['text', 'legacy', 'clarification'].includes(frame.type)) {
      const value = frame.type === 'clarification' ? p?.message : p?.text
      requireFrame(typeof value === 'string')
      if (value.trim()) meaningful = true
      emit(frame)
    } else if (['meta', 'trace'].includes(frame.type)) emit(frame)
    else requireFrame(v === 2 || frame.type === 'start')
    accepted++
  }
  return {
    identify,
    ingest,
    get version() {
      return version
    },
    get after() {
      return lines.length
    },
    get count() {
      return accepted
    },
    get failed() {
      return terminal?.error
    },
    get result() {
      return terminal?.frame
    },
    resume() {
      terminal = undefined
    },
    async seal(alive, onConversationId, reserve) {
      requireFrame(terminal && !terminal.error && meaningful)
      if (version === 3) requireFrame(terminal.frame.payload.sha256 === (await frameHash(lines)))
      if (!alive()) return false
      const read = held.find((event) => event.type === 'desktop_tool_call')
      const actionable = read && (await reserve(read))
      if (!alive()) return false
      if (conversation) onConversationId?.(conversation)
      for (const event of held) {
        if (event === read && !actionable) continue
        if (alive()) emit(event)
      }
      if (alive()) emit(terminal.frame)
      if (alive()) emit({ type: '[DONE]' })
      return alive()
    },
  }
}

export async function streamChat(
  body,
  {
    signal,
    turnId,
    onEvent,
    onProgress,
    onConversationId,
    fetchImpl,
    timeouts = {},
    baseUrl = '',
    authHeaders = null,
  } = {},
) {
  if (signal?.aborted) return { outcome: 'stopped' }
  const root = String(baseUrl ?? '').replace(/\/+$/, '')
  // The on-site PC runner has only the existing Report v2 streaming endpoint.
  // Keep its wire payload byte-for-byte equivalent to the Report client. The
  // shell still owns turn IDs, cancellation, SSE validation and card sealing.
  const reportV2 = root === 'http://127.0.0.1:8765/chat-api'
  const desktop = !reportV2 && turnId != null
  const turn = turnId ?? crypto.randomUUID()
  if (!CLIENT_TURN.test(turn)) throw new ChatApiError('error')
  const statusUrl = root + '/api/chat/v3/turns/' + turn
  const request = fetchImpl ?? ((...args) => fetch(...args))
  const total = timeouts.total ?? TOTAL_MS
  const deadline = Date.now() + total
  const outer = new AbortController()
  const abort = () => outer.abort()
  signal?.addEventListener('abort', abort, { once: true })
  const totalTimer = setTimeout(abort, total)
  const alive = () => !outer.signal.aborted && Date.now() < deadline
  const emit = (evt) => {
    if (alive()) onEvent?.(evt)
  }
  let state = accumulator(turn, body, desktop, emit)
  let auth,
    posted = false,
    modern = false,
    ended = false,
    cancelled = false
  const reserve = async ({ call_id, call_hash }) => {
    if (!auth?.Authorization || !alive()) return false
    try {
      const response = await request(statusUrl + '/offer', {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ call_id, call_hash }),
        signal: AbortSignal.any([outer.signal, AbortSignal.timeout(5000)]),
      })
      if (!response.ok) {
        drop(response.body)
        return false
      }
      const receipt = await response.json()
      return receipt?.offered === true && receipt.turn_id === turn && receipt.call_id === call_id
    } catch {
      return false
    }
  }
  const cancel = () => {
    if (reportV2 || !posted || ended || cancelled || !auth?.Authorization || state.version === 2) return
    cancelled = true
    // Only the original authenticated session may cancel this turn.
    try {
      Promise.resolve(
        request(statusUrl + '/cancel', {
          method: 'POST',
          headers: auth,
          credentials: 'omit',
          signal: AbortSignal.timeout(4000),
          cache: 'no-store',
          redirect: 'error',
          keepalive: true,
        }),
      ).catch(ignore)
    } catch {
      // Local cancellation is final even when the server cannot be reached.
    }
  }
  outer.signal.addEventListener('abort', cancel, { once: true })
  function stopped() {
    if (signal?.aborted) return { outcome: 'stopped' }
    if (!posted) throw new ChatApiError('timeout')
    return { outcome: 'timeout' }
  }
  try {
    try {
      const expired = new Promise((_, reject) =>
        outer.signal.addEventListener('abort', () => reject(new ChatApiError('timeout')), { once: true }),
      )
      auth = authHeaders ? await Promise.race([authHeaders({ signal: outer.signal, fresh: true }), expired]) : {}
    } catch (e) {
      if (!alive()) return stopped()
      throw e
    }
    if (!alive()) return stopped()
    for (let attempt = 0; attempt < 3 && alive(); attempt++) {
      const readOnly = attempt > 0
      const snapshot = attempt === 2
      if (readOnly) {
        if (reportV2 || !auth?.Authorization || state.version === 2) break
        onProgress?.('retry')
        state.resume()
        if (attempt > 1) {
          const delay = Math.min(timeouts.retryDelay ?? 250, Math.max(0, deadline - Date.now()))
          if (!(await cancellableDelay(delay, outer.signal))) return stopped()
        }
        if (!alive()) return stopped()
      }
      const ac = new AbortController()
      const close = () => ac.abort()
      outer.signal.addEventListener('abort', close, { once: true })
      let timer,
        reader,
        expired = false,
        sawWireDone = false,
        heartbeat = false,
        response,
        bytes = 0
      const arm = (ms) => {
        clearTimeout(timer)
        timer = setTimeout(() => {
          expired = true
          close()
        }, ms)
      }
      const stopRead = () => drop(reader)
      ac.signal.addEventListener('abort', stopRead, { once: true })
      const interrupted = new Promise((_, reject) =>
        ac.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }),
      )
      try {
        const url = snapshot
          ? statusUrl
          : readOnly
            ? statusUrl + '/events?after=' + state.after
            : root + CHAT_STREAM_PATH
        const init = {
          method: readOnly ? 'GET' : 'POST',
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          signal: ac.signal,
          headers: { Accept: snapshot ? 'application/json' : 'text/event-stream', ...auth },
        }
        if (!readOnly) {
          init.headers['Content-Type'] = 'application/json'
          init.body = JSON.stringify(reportV2 ? body : {
            ...body,
            client_turn_id: turn,
            harness_version: 3,
            desktop_reads: desktop,
          })
          onProgress?.('request')
          if (!alive()) return stopped()
          posted = true
        }
        arm(timeouts.firstByte ?? FIRST_BYTE_MS)
        const pending = Promise.resolve(request(url, init)).then((res) => {
          if (ac.signal.aborted) drop(res?.body)
          return res
        })
        response = await Promise.race([pending, interrupted])
        if (!alive()) return stopped()
        if (!response.ok) {
          drop(response.body)
          if (readOnly && response.status === 404 && !state.version && attempt === 1) continue
          const retryAfter = response.headers?.get?.('Retry-After')
          // A failing proxy can lose an already accepted receipt. Read only.
          if (
            auth?.Authorization &&
            !snapshot &&
            [502, 504].includes(response.status) &&
            retryAfter == null &&
            (modern || response.headers?.get?.('X-Factor-Harness') === '3')
          )
            continue
          const busy = response.status === 503 && retryAfter != null
          throw new ChatApiError(busy ? 'busy' : httpErrorKind(response.status), response.status)
        }
        onProgress?.('headers')
        modern ||= response.headers?.get?.('X-Factor-Harness') === '3'
        state.identify(response.headers?.get?.('X-Conversation-Id'))
        reader = response.body?.getReader()
        requireFrame(reader)
        if (snapshot) {
          const saved = await readSnapshot(reader, interrupted)
          if (!alive()) return stopped()
          requireFrame(
            saved?.turn_id === turn &&
              saved.status === 'completed' &&
              typeof saved.conversation_id === 'string' &&
              Array.isArray(saved.events) &&
              saved.last_seq === saved.events.length &&
              saved.last_seq <= MAX_FRAMES &&
              saved.last_seq >= 3,
          )
          const pending = []
          const restored = accumulator(turn, body, desktop, (e) => pending.push(e))
          restored.identify(saved.conversation_id)
          for (const raw of saved.events) {
            requireFrame(typeof raw === 'string' && JSON.parse(raw)?.harness === 3)
            restored.ingest(raw)
          }
          requireFrame(restored.after + 1 === saved.last_seq)
          let confirmed
          if (
            !(await restored.seal(
              alive,
              (id) => {
                confirmed = id
              },
              reserve,
            )) ||
            !alive()
          )
            return stopped()
          ended = true
          emit({ type: 'harness_reset' })
          if (confirmed) onConversationId?.(confirmed)
          for (const event of pending) emit(event)
          return { outcome: 'done' }
        }
        const decoder = new TextDecoder('utf-8', { fatal: true })
        const parser = createSseParser(({ data }) => {
          if (ac.signal.aborted) return
          requireFrame(!sawWireDone && data)
          if (data.trim() === '[DONE]') {
            sawWireDone = true
            return
          }
          if (readOnly || modern) {
            try {
              requireFrame(JSON.parse(data)?.harness === 3)
            } catch {
              throw new InvalidFrame()
            }
          }
          const initial = state.after === 0
          state.ingest(data)
          if (initial && state.version === 3 && state.after === 1) onProgress?.('admitted')
          modern ||= state.version === 3
          heartbeat ||= data.includes('"heartbeat"')
        })
        while (alive() && !ac.signal.aborted && !sawWireDone && !state.failed) {
          const chunk = await Promise.race([reader.read(), interrupted])
          if (ac.signal.aborted || !alive()) break
          if (chunk.done) {
            parser.push(decoder.decode())
            parser.end()
            break
          }
          if (!chunk.value?.length) continue
          if (bytes === 0) onProgress?.('bytes')
          bytes += chunk.value.length
          requireFrame(bytes <= MAX_WIRE)
          parser.push(decoder.decode(chunk.value, { stream: true }))
          arm(heartbeat ? (timeouts.idleHeartbeat ?? IDLE_HEARTBEAT_MS) : (timeouts.idle ?? IDLE_MS))
        }
        if (!alive()) return stopped()
        if (state.failed) {
          ended = true
          emit(state.result)
          return { outcome: 'cut' }
        }
        if (sawWireDone && !ac.signal.aborted && (await state.seal(alive, onConversationId, reserve))) {
          ended = true
          return { outcome: 'done' }
        }
      } catch (e) {
        if (!alive()) return stopped()
        if (e instanceof ChatApiError) throw e
        if (e instanceof InvalidFrame && (modern || state.version === 3)) {
          // A bad prefix cannot be used as a cursor. Replace tentative text
          // atomically with a fresh, fully verified view of this same turn.
          emit({ type: 'harness_reset' })
          state = accumulator(turn, body, desktop, emit)
          modern = true
        }
        if (expired && (reportV2 || state.version === 2)) return { outcome: 'timeout' }
        if (!response && !auth?.Authorization) throw new ChatApiError(expired ? 'timeout' : 'network')
      } finally {
        clearTimeout(timer)
        ac.signal.removeEventListener('abort', stopRead)
        outer.signal.removeEventListener('abort', close)
        drop(reader)
      }
      if (state.version === 2) break
    }
    if (!alive()) return stopped()
    return { outcome: 'cut' }
  } finally {
    clearTimeout(totalTimer)
    outer.signal.removeEventListener('abort', cancel)
    signal?.removeEventListener('abort', abort)
  }
}
