import { projectCard, projectGlossaryChecks, validDocumentId } from '../src/legacy-schema.mjs'
import { tracePacket, traceStep } from '../src/tool-activity.mjs'
// Narrow report-window transport. Assistant prose is never interpreted as a tool call.
// Native contract (0.7.0): trust report_event only from the report window. A false
// identity invalidates all prior turns, conversation IDs and proposals, even when
// immediately followed by true. It conveys session availability, not server/tool
// authorization. The native/UI consumer must clear partial content/proposals on
// terminal error (including blocked_*), and scope each reply to its request ID.
// Native dispatches factor:chat {id, question, conversationId:null|string, binding} and
// factor:cancel {id}; IDs must be unique for this page lifetime. conversation text
// is a server ID; the empty string means the upstream client reset that ID.
// proposal text is untrusted JSON from explicit desktop_tool_call SSE only;
// native still validates policy/schema and obtains approval before any execution.
// No token or user record is relayed to the workspace. Only a native report
// session check can answer the one-use challenge for an approved field request.
// Page lifecycle: the adapter sends ready once its listeners exist. Native then
// dispatches factor:navigate {seq, path} for an allowed SPA path and repeats it on
// the next ready until this page answers navigated {id: seq}.
export const ROUTES = ['/', '/history', '/generate', '/ontology']
// Only named milestones cross the bridge. Never display trace arguments, raw
// queries, exception messages, account IDs, cache keys or model internals.
const stages = new Map([
  ...['nlu_start', 'nlu', 'entity_autopick', 'temporal', 'capabilities'].map((k) => [k, 'interpret']),
  ...[
    'router',
    'metric_route',
    'tool_call',
    'tool_step_call',
    'executor',
    'ontology_retriever',
    'metric_read',
  ].map((k) => [k, 'lookup']),
  ...['resolvers', 'analytics', 'rag', 'cache_hit', 'semantic_cache_hit', 'tool_step'].map((k) => [
    k,
    'results',
  ]),
  ...['synth', 'facts', 'synth_guard', 'insight', 'answer_start'].map((k) => [k, 'compose']),
])
const transport = new Set(['request', 'headers', 'bytes', 'retry', 'admitted'])

// Only fixed descriptions cross the bridge. A failed issuance has not sent
// the question. A failed readback must never cause another inference POST.
function chatFailure(error, phase) {
  if (phase === 'ticket') {
    if (error?.ticketFailure === 'timeout')
      return '채팅 통행증 발급 시간이 초과됐습니다. 질문은 전송하지 않았습니다.'
    if (error?.ticketFailure === 'network')
      return '리포트 서버에 연결할 수 없어 채팅 통행증을 받지 못했습니다. 질문은 전송하지 않았습니다.'
    if (error?.ticketFailure === 'invalid')
      return '리포트 서버에서 유효한 채팅 통행증을 받지 못했습니다. 질문은 전송하지 않았습니다.'
    if (error?.ticketFailure === 'http') {
      const code = error.status
      const status = Number.isInteger(code) && code >= 400 && code <= 599 ? '(' + code + ')' : ''
      const help = code === 401 ? ' 리포트에 다시 로그인하세요.' : ''
      return '리포트 서버에서 채팅 통행증을 발급받지 못했습니다' + status + '. 질문은 전송하지 않았습니다.' + help
    }
    if (error?.ticketFailure === 'session' || error?.status === 401)
      return '리포트에 다시 로그인하세요. 질문은 전송하지 않았습니다.'
  }
  if (error?.status === 401 && phase === 'stream')
    return '리포트에서 통행증을 발급했지만 채팅 요청이 거부됐습니다(401). 다시 로그인해도 같으면 관리자에게 게이트웨이와 두 서버의 인증 설정을 확인해 달라고 요청하세요.'
  if (error?.status === 401 && phase === 'readback')
    return '채팅 결과를 다시 조회할 권한이 없습니다(401). 질문을 다시 보내기 전에 로그인 후 대화 이력을 확인하세요.'
  return '답변을 받지 못했습니다. 로그인과 연결 상태를 확인해 주세요.'
}

// Only project what a reader can see. Raw rows, tool arguments, links, markup,
// account fields and image bytes stay out of previews. Only the narrow NCR
// photo references in legacy-schema may be handed to the native image reader.
const displayString = (v, limit = 100) =>
  typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, limit) : ''
function displayCell(v, kind) {
  if (typeof v === 'number' && Number.isFinite(v)) {
    return String(v) + (kind === 'rate' ? '%' : '')
  }
  return displayString(v, 160) || '—'
}
function projectTable(p) {
  if (p?.type !== 'table' || !Array.isArray(p.columns) || !p.columns.length || !Array.isArray(p.rows)) return
  const columns = p.columns.slice(0, 12)
  if (!columns.every((c) => typeof c?.key === 'string' && c.key && displayString(c.label))) return
  const sub = displayString(p.sub_label)
  const values = (cells) => columns.map((c) =>
    displayCell(cells && Object.hasOwn(cells, c.key) ? cells[c.key] : null, c.kind))
  const rows = p.rows.slice(0, 100).map((r) =>
    [displayCell(r?.group), ...(sub ? [displayCell(r?.sub)] : []), ...values(r?.cells)])
  const count = Number.isSafeInteger(p.row_count) ? Math.max(p.row_count, p.rows.length) : p.rows.length
  return {
    ref: Number.isSafeInteger(p.ref) && p.ref > 0 ? p.ref : 0,
    title: displayString(p.title) || '조회 결과',
    headers: [displayString(p.group_label) || '구분', ...(sub ? [sub] : []), ...columns.map((c) => displayString(c.label))],
    rows,
    total: p.total && typeof p.total === 'object' && !Array.isArray(p.total)
      ? ['합계', ...(sub ? [''] : []), ...values(p.total)] : [],
    note: displayString(p.total_note, 160),
    count,
    partial: count > rows.length || p.columns.length > columns.length,
  }
}
// Keep an isolated, bounded set of display values. Different rows may have
// different metrics, and the same metric need not occupy the same position.
function comparison(p) {
  if (p?.type !== 'comparison' || !Array.isArray(p.items) || !p.items.length) return
  const columns = new Set()
  const items = p.items.slice(0,100)
  const rows = []
  for (const item of items) {
    const name = displayString(item?.name,160)
    if (!name || !Array.isArray(item.metrics) || item.metrics.length > 12) return
    const row = new Map()
    for (const metric of item.metrics) {
      const label = displayString(metric?.label)
      if (!label || label !== metric.label.trim() || row.has(label) ||
        ['__proto__','prototype','constructor'].includes(label)) return
      columns.add(label)
      if (columns.size > 12) return
      const unit = typeof metric.unit === 'string' ? metric.unit.trim() : ''
      if (unit && !/^[A-Za-z가-힣%℃°₩$€][A-Za-z가-힣0-9%℃°₩$€/·.²³]{0,15}$/u.test(unit)) return
      const value = metric.value
      if (typeof value === 'string' && value.length > 160) return
      let text = displayCell(value,unit ? undefined : metric.kind)
      if (unit && text !== '—' && /^[+−-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(text))
        text += (/^[A-Za-z]/.test(unit) ? ' ' : '') + unit
      if (text.length > 160) return
      row.set(label,text)
    }
    rows.push({name,row})
  }
  if (!columns.size) return
  const labels = [...columns]
  return {
    ref: Number.isSafeInteger(p.ref) && p.ref > 0 ? p.ref : 0,
    headers:['구분', ...labels],
    rows:rows.map(({name,row}) => [name,...labels.map(label=>row.get(label) ?? '—')]),
    title:displayString(p.title)||'조회 결과', total:[], note:'', count:p.items.length,partial:p.items.length>items.length,
    ...(p.presentation !== 'table' && p.display !== 'utilization_donuts' ? {comparison:true} : {})
  }
}
function appendCard(job, p) {
  if (p?.type === 'choice') {
    const checks = projectGlossaryChecks(p)
    if (!checks || job.checks) return false
    job.checks = checks
    return true
  }
  if (job.blocks.length >= 12) return false
  const table = projectTable(p) || comparison(p)
  const card = table || projectCard(p)
  if (!card) return false
  // Bound bytes in flight as well as the final signed IPC envelope.
  const encoder = new TextEncoder()
  const size = () => encoder.encode(JSON.stringify(card)).length
  let bytes = size()
  if (card.type === 'issues') {
    // Keep complete rows, in server order. Leave space for choices and the
    // envelope. The digest still covers all source rows, including omitted ones.
    const budget = 65536 - job.cardBytes - encoder.encode(JSON.stringify(job.choices)).length - 768
    while (card.items.length > 1 && bytes > budget) {
      card.items.pop()
      card.more += 1
      card.more_text = '외 ' + card.more + '건'
      job.omitted = true
      bytes = size()
    }
  }
  if (job.cardBytes + bytes > 65536) return false
  job.cardBytes += bytes
  if(card.type==='chat_report') job.links.set(card.id, p.url)
  job.blocks.push(card)
  return true
}
function presentation(job) {
  const { choices, blocks, omitted, noData, checks } = job
  if (!choices.length && !blocks.length && !omitted && !noData && !checks) return
  const display = { choices, tables: [], omitted, noData }
  const encoder = new TextEncoder()
  for (const [index,block] of blocks.entries()) {
    const row = block.type ? (display.cards ??= []) : display.tables
    row.push(block.type ? {index,card:block} : block)
    if (encoder.encode(JSON.stringify(display)).length > 65536) {
      row.pop()
      display.omitted = true
      break
    }
  }
  // Keep evidence intact if an optional follow-up would exceed the IPC budget.
  if (checks) {
    display.checks = checks
    if (encoder.encode(JSON.stringify(display)).length > 65536) {
      delete display.checks
      display.omitted = true
    }
  }
  return JSON.stringify(display)
}
const freshPresentation = () => ({ choices: [], checks: undefined, blocks: [], links:new Map(), cardBytes:0, omitted: false, noData: false })
export function createReportBridge({ getSession, resetAuth, syncAuth = resetAuth, buildBody, stream, emit, remember }) {
  let identity
  let epoch = 0
  let disposed = false
  const jobs = new Map()
  const seen = new Set()
  function finish(job, type, text) {
    if (jobs.get(job.id) !== job) return
    jobs.delete(job.id)
    job.controller.abort()
    const preview = type === 'done' ? presentation(job) : undefined
    if (preview && !job.proposed && remember) {
      for (const {card} of JSON.parse(preview).cards || []) {
        if(card.type==='chat_report') remember({ ...card,url:job.links.get(card.id),conversationId:job.conversation ?? job.initialConversation })
      }
    }
    emit({ type, id: job.id, ...(text === undefined ? {} : { text }), ...(preview ? { preview } : {}) })
  }
  function syncIdentity() {
    if (disposed) return null
    const next = getSession() || null
    if (next !== identity) {
      identity = next
      epoch++
      // Revoke native state before advertising the new identity.
      emit({ type: 'identity', signedIn: false })
      // A mounted child route can already be waiting on a ticket for this identity.
      // Preserve that request, but invalidate a previous or logged-out identity.
      if (next) syncAuth()
      else resetAuth()
      for (const job of jobs.values()) finish(job, 'cancelled')
      if (next) emit({ type: 'identity', signedIn: true })
    }
    return next
  }
  async function chat(detail) {
    if (disposed || !detail || typeof detail.id !== 'string' || !detail.id || detail.id.length > 128) return
    const { id, question, conversationId } = detail
    if (seen.has(id)) return
    seen.add(id)
    // IDs are unique for this page lifetime; native should issue fresh IDs.
    if (
      typeof question !== 'string' ||
      !question.trim() ||
      question.length > 4000 ||
      !(conversationId === null || (typeof conversationId === 'string' && conversationId.length <= 256))
    ) {
      emit({ type: 'error', id, text: '질문 형식이 올바르지 않습니다.' })
      return
    }
    const session = syncIdentity()
    if (!session) {
      emit({ type: 'error', id, text: '로그인 후 이용해 주세요.' })
      return
    }
    // One desktop turn at a time; direct report chat remains independent.
    for (const job of jobs.values()) finish(job, 'cancelled')
    const job = { id, epoch, controller: new AbortController(), initialConversation:conversationId, conversation: undefined, stage: '', step: '', ...freshPresentation() }
    const activityIds = new Map()
    let phase = 'ticket'
    jobs.set(id, job)
    const current = () => {
      syncIdentity()
      return jobs.get(id) === job && job.epoch === epoch && !job.controller.signal.aborted
    }
    const relay = (type, text) => {
      if (current()) emit({ type, id, text })
    }
    const progress = (value) => {
      if (value && value !== job.stage) {
        job.stage = value
        relay('progress', value)
      }
    }
    // The stream repeats the conversation ID on every frame; forward changes only.
    const conversation = (value) => {
      if (job.conversation === value || !current()) return
      job.conversation = value
      emit({ type: 'conversation', id, text: value })
    }
    try {
      const result = await stream(buildBody({ message: question, conversationId }), {
        signal: job.controller.signal,
        turnId: id,
        onProgress: (value) => {
          if (value === 'request') phase = 'stream'
          if (value === 'retry') phase = 'readback'
          if (transport.has(value)) progress(value)
        },
        onConversationId: (value) => {
          if (typeof value === 'string' && value && value.length <= 256) conversation(value)
        },
        onConversationReset: () => conversation(''),
        onEvent: (event) => {
          if (!current() || !event || typeof event !== 'object') return
          if (event.type === 'harness_reset') {
            job.stage = ''
            job.step = ''
            job.conversation = undefined
            job.clarification = ''
            job.hasText = false
            job.proposed = false
            Object.assign(job, freshPresentation())
            if (!event.proseOnly) activityIds.clear()
            relay('reset', event.proseOnly ? 'prose' : '')
            return
          }
          const p = event.payload
          if ((event.type === 'text' || event.type === 'legacy') && typeof p?.text === 'string') {
            if (p.text.trim()) job.hasText = true
            relay('delta', p.text)
          } else if (event.type === 'trace') {
            progress(stages.get(p?.stage))
            const activity = tracePacket(p, activityIds)
            if (activity) relay('activity', activity)
            const label = traceStep(p)
            if (label && label !== job.step && p?.stage !== 'heartbeat') {
              job.step = label
              relay('step', label)
            }
          } else if (event.type === 'card' || event.type === 'report_sheet') {
            progress('card')
            if (!appendCard(job,p)) job.omitted = true
          } else if (event.type === 'clarification' && typeof p?.message === 'string') {
            job.clarification = p.message
            // Offer editable suggestions only. Do not dispatch them as actions.
            if (Array.isArray(p.examples))
              job.choices = [...new Set(p.examples.slice(0, 8).filter((v) =>
                typeof v === 'string' && v.trim() && v.length <= 350 && displayString(v,350) === v
              ))].slice(0, 4)
          } else if (event.type === 'done' && p?.status === 'no_data') {
            job.noData = true
          } else if (event.type === 'desktop_tool_call' && p && typeof p === 'object' && !Array.isArray(p)) {
            job.proposed = true
            const text = JSON.stringify(p)
            if (text.length <= 65536) relay('proposal', text)
            else finish(job, 'error', '도구 제안이 너무 큽니다.')
          } else if (
            event.type === 'error' ||
            (event.type === 'done' &&
              (p?.status === 'adapter_unresolved' ||
                (typeof p?.status === 'string' && p.status.startsWith('blocked_'))))
          ) {
            finish(job, 'error', '지금은 AI 질문을 사용할 수 없습니다.')
          }
          // Only the stream outcome can complete a turn; done.status is not [DONE].
        },
      })
      if (!current()) return
      if (result?.outcome === 'done') {
        // An interactive prompt may also be echoed as one or more text
        // events. Use the fallback only if the sealed answer has no text.
        if (job.clarification && !job.hasText) relay('delta', job.clarification)
        finish(job, 'done')
      } else if (result?.outcome === 'stopped') finish(job, 'cancelled')
      else
        finish(
          job,
          'error',
          result?.outcome === 'timeout' ? '응답이 늦어 멈췄습니다.' : '답변이 중간에 끊겼습니다.',
        )
    } catch (err) {
      if (current()) finish(job, 'error', chatFailure(err, phase))
    }
  }
  function cancel(detail) {
    const job = jobs.get(detail?.id)
    if (job) finish(job, 'cancelled')
  }
  function dispose() {
    if (disposed) return
    emit({ type: 'identity', signedIn: false })
    for (const job of jobs.values()) finish(job, 'cancelled')
    resetAuth()
    disposed = true
  }
  return { syncIdentity, chat, cancel, dispose }
}

// Use the same configured report API as the signed-in report page. Session
// credentials stay here. Browser launch tickets and the polling channel are
// distinct; native owns the former and the web client never sees provider tokens.
async function pluginBody(response) {
  if (response.status === 403) return { error: 'permission' }
  if (response.status === 404 || response.status === 405) return { error: 'disabled' }
  if (response.status === 429) return { error: 'limited' }
  if (
    (!response.ok && response.status !== 400) ||
    !response.body ||
    !response.headers.get('content-type')?.includes('application/json')
  )
    return { error: 'unavailable' }
  const reader = response.body.getReader(),
    decoder = new TextDecoder('utf-8', { fatal: true })
  let count = 0,
    raw = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      count += value.length
      if (count > 256 * 1024) {
        await reader.cancel()
        return { error: 'too_large' }
      }
      raw += decoder.decode(value, { stream: true })
    }
    const data = JSON.parse(raw + decoder.decode())
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { error: 'unavailable' }
    if (data.error) return { error: /^[a-z_]{1,32}$/.test(data.error) ? data.error : 'unavailable' }
    if (response.ok) {
      const { state, flow, launch, account, links, tools, result } = data
      return { state, flow, launch, account, links, tools, result }
    }
    return { error: 'unavailable' }
  } finally {
    reader.releaseLock()
  }
}

// A local storage partition, never proof of identity or an access credential.
// Do not forward the employee number, user record or session to the workspace.
async function schedulePartition(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 128) return undefined
  const data = new TextEncoder().encode('factor.today.v1/' + value.trim())
  const bytes = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}

// This seal covers exactly the strings crossing the second transport, after
// presentation filtering. The server digest has already covered all raw cards.
async function ipcSeal(snapshot) {
  const data = new TextEncoder().encode(JSON.stringify(snapshot))
  const bytes = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}

export function installReportBridge({
  win,
  chatAuthHeaders,
  chatBase,
  getSession,
  getEmployee,
  resetAuth,
  syncAuth,
  buildBody,
  stream,
  navigate,
  documents,
  notifyUnauthorized,
}) {
  if (typeof win.__TAURI_INTERNALS__?.invoke !== 'function') return () => {}
  // Serialize synchronous SSE bursts across the asynchronous IPC command.
  // Binding is per identity, randomly generated here and unrelated to credentials.
  let queue = Promise.resolve(),
    binding = null
  const pluginJobs = new Map()
  const available = new Map()
  function remember(card) {
    if(!binding || !card.url) return
    if(available.size>=128) available.delete(available.keys().next().value)
    available.set(card.id, card)
  }
  let tail = null,
    deltaRun = null,
    delivery = null,
    terminal = null
  const send = async (event, expected) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!lifecycle(event.type) && (!binding || binding !== expected)) return
      let timer
      try {
        const failed = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('ipc')), 2200)
        })
        await Promise.race([win.__TAURI_INTERNALS__.invoke('report_event', { event }), failed])
        return
      } catch {
        // Retransmit the identical local packet, never the user question.
        if (attempt || event.type === 'plugin' || event.type === 'claim') return
      } finally {
        clearTimeout(timer)
      }
    }
  }
  const lifecycle = (type) => type === 'identity' || type === 'ready' || type === 'navigated'
  const emit = (event) => {
    if (event.type === 'identity') {
      delivery = terminal = null
      available.clear()
      documents?.close()
    } else if (event.id && !lifecycle(event.type) && !['plugin', 'claim'].includes(event.type)) {
      if (!delivery || delivery.id !== event.id) {
        delivery = { id: event.id, sequence: 0, parts: [], conversation: '', proposal: '' }
        terminal = null
      }
      const seq = ++delivery.sequence
      event = { ...event, binding, from: seq, through: seq }
      if (event.type === 'reset') {
        delivery.parts = []
        delivery.conversation = ''
        delivery.proposal = ''
      } else if (event.type === 'delta') delivery.parts.push(event.text)
      else if (event.type === 'conversation') delivery.conversation = event.text
      else if (event.type === 'proposal') delivery.proposal = delivery.proposal ? 'invalid' : event.text
      else if (event.type === 'done') {
        event.snapshot = [delivery.parts.join(''), delivery.conversation, delivery.proposal]
        delivery.parts = []
      } else if (event.type === 'error' || event.type === 'cancelled') delivery.parts = []
    }
    // Never wait for a timer or the end of a turn. Dispatch the first delta
    // immediately, then merge adjacent deltas while IPC is still busy. Keep a
    // conservative UTF-16 cap below the 128 KiB native envelope. Every other
    // event, including a session change, is a hard ordering boundary.
    if (
      event.type === 'delta' &&
      tail &&
      tail.id === event.id &&
      tail.text.length + event.text.length <= 32768
    ) {
      tail.text += event.text
      tail.through = event.through
      return
    }
    tail = event.type === 'delta' && event.id === deltaRun ? event : null
    deltaRun = event.type === 'delta' ? event.id : null
    if (event.type === 'identity') {
      for (const job of pluginJobs.values()) job.abort()
      pluginJobs.clear()
      binding = event.signedIn ? crypto.randomUUID() : null
      if (binding) event = { ...event, binding }
    }
    const expected = binding
    // Capture the current account before the queue yields to another login.
    const partition =
      event.signedIn && getEmployee ? schedulePartition(getEmployee()).catch(() => undefined) : null
    queue = queue
      .then(async () => {
        if (tail === event) tail = null
        if (!lifecycle(event.type) && (!binding || binding !== expected)) return
        if (partition) {
          const scheduleKey = await partition
          if (binding !== expected) return
          if (scheduleKey) event = { ...event, scheduleKey }
        }
        if (event.type === 'done') {
          try {
            event.seal = await ipcSeal(event.preview ? [...event.snapshot, event.preview] : event.snapshot)
          } catch {
            event.type = 'error'
            delete event.snapshot
            delete event.preview
            event.text = '답변 확인에 실패했습니다.'
          }
        }
        if (binding === expected && ['done', 'error', 'cancelled'].includes(event.type)) terminal = event
        return send(event, expected)
      })
      .catch(() => {})
  }
  const bridge = createReportBridge({ getSession, resetAuth, syncAuth, buildBody, stream, emit, remember })
  const onReceipt = (event) => {
    bridge.syncIdentity()
    const { id, binding: expected } = event.detail || {}
    if (!binding || expected !== binding || !terminal || terminal.id !== id || terminal.binding !== binding)
      return
    const receipt = terminal
    queue = queue.then(() => send(receipt, expected)).catch(() => {})
  }
  const onClaim = async (event) => {
    const { id, turn, callId, callHash, binding: expected } = event.detail || {}
    const session = bridge.syncIdentity()
    if (
      !session ||
      !binding ||
      binding !== expected ||
      !terminal ||
      terminal.type !== 'done' ||
      terminal.id !== turn ||
      terminal.binding !== binding ||
      !terminal.snapshot?.[2] ||
      !/^[a-f0-9-]{36}$/.test(turn) ||
      !/^claim-[0-9]{1,20}$/.test(id) ||
      !/^[A-Za-z0-9_-]{1,96}$/.test(callId) ||
      !/^[a-f0-9]{64}$/.test(callHash) ||
      pluginJobs.has(id)
    )
      return
    const controller = new AbortController()
    pluginJobs.set(id, controller)
    const timer = setTimeout(() => controller.abort(), 8500)
    const valid = () =>
      session === bridge.syncIdentity() &&
      binding === expected &&
      terminal?.id === turn &&
      pluginJobs.get(id) === controller &&
      !controller.signal.aborted
    let claimed = false
    try {
      if (JSON.parse(terminal.snapshot[2]).callId !== callId) return
      const root = new URL(chatBase)
      if (root.protocol !== 'https:' || root.search || root.hash || root.username || root.password) return
      const auth = await chatAuthHeaders({ signal: controller.signal })
      if (!auth?.Authorization || !valid()) return
      const response = await win.fetch(chatBase + '/api/chat/v3/turns/' + turn + '/claim', {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: auth.Authorization },
        body: JSON.stringify({ call_id: callId, call_hash: callHash }),
      })
      if (response.ok) {
        const decision = await response.json()
        claimed = decision?.claimed === true && decision.turn_id === turn && decision.call_id === callId
      }
    } catch {
      /* fail closed, including indeterminate claim receipt */
    } finally {
      clearTimeout(timer)
      if (valid()) emit({ type: 'claim', id, binding: expected, text: claimed ? 'granted' : 'denied' })
      if (pluginJobs.get(id) === controller) pluginJobs.delete(id)
    }
  }
  const onPlugin = async (event) => {
    const { id, request, binding: expected } = event.detail || {}
    const session = bridge.syncIdentity()
    if (
      !session ||
      !binding ||
      binding !== expected ||
      typeof id !== 'string' ||
      !/^plugin-[0-9]{1,20}$/.test(id) ||
      pluginJobs.has(id) ||
      pluginJobs.size >= 6
    )
      return
    const controller = new AbortController()
    pluginJobs.set(id, controller)
    const timer = setTimeout(() => controller.abort(), 21000)
    const current = () =>
      bridge.syncIdentity() === session && binding === expected && pluginJobs.get(id) === controller
    const reply = (data) => {
      if (current()) emit({ type: 'plugin', id, binding: expected, text: JSON.stringify(data) })
    }
    try {
      const api = win.__FACTOR_ENDPOINTS__?.api
      if (!api || new URL(api).protocol !== 'https:' ||
          (new URL(api).origin !== api && api !== 'https://reports.example.invalid/report/rapi')) {
        reply({ error: 'disabled' })
        return
      }
      const response = await win.fetch(api + '/api/reports/v1/plugins', {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session },
        body: JSON.stringify(request),
      })
      if (!current()) return
      if (response.status === 401) {
        notifyUnauthorized?.('expired')
        reply({ error: 'changed' })
        return
      }
      reply(await pluginBody(response))
    } catch {
      reply({ error: 'unavailable' })
    } finally {
      clearTimeout(timer)
      if (pluginJobs.get(id) === controller) pluginJobs.delete(id)
    }
  }
  const onChat = (event) => {
    bridge.syncIdentity()
    if (binding && event.detail?.binding === binding) void bridge.chat(event.detail)
    // Addressed to an identity this page no longer has: fail the turn now, never run it.
    else if (typeof event.detail?.id === 'string' && event.detail.id && event.detail.id.length <= 128) {
      emit({ type: 'error', id: event.detail.id, text: '로그인 상태가 바뀌었습니다. 다시 질문해 주세요.' })
    }
  }
  const onDocument = (event) => {
    const {id,binding: expected} = event.detail || {}
    if(!documents || !bridge.syncIdentity() || !binding || binding !== expected || !validDocumentId(id)) return
    documents.open(available.get(id), () => Boolean(bridge.syncIdentity()) && binding === expected)
  }
  const onNavigate = (event) => {
    const { seq, path } = event.detail || {}
    if (
      typeof seq !== 'string' ||
      !/^\d{1,20}$/.test(seq) ||
      !ROUTES.includes(path) ||
      typeof navigate !== 'function'
    )
      return
    documents?.close()
    // Acknowledge after the attempt, so a reload before this point is redelivered.
    Promise.resolve()
      .then(() => navigate(path))
      .catch(() => {})
      .then(() => emit({ type: 'navigated', id: seq }))
  }
  const onCancel = (event) => bridge.cancel(event.detail)
  const onVerifyEmployee = async event => {
    const nonce = event.detail?.nonce
    if (!['https://reports.example.invalid/report/rapi','http://127.0.0.1:8765/rapi'].includes(win.__FACTOR_ENDPOINTS__?.api) ||
        !/^[0-9a-f]{32}$/.test(nonce ?? '')) return
    const token = bridge.syncIdentity()
    const expected = binding
    if (!token || !expected) return
    try {
      const ok = await win.__TAURI_INTERNALS__.invoke('field_verify', {nonce, token})
      if (ok === false && binding === expected && token === bridge.syncIdentity())
        notifyUnauthorized?.('expired')
    } catch {
      // The native waiting operation fails closed on a stale or cancelled challenge.
    }
  }
  const sync = () => bridge.syncIdentity()
  win.addEventListener('factor:receipt', onReceipt)
  win.addEventListener('factor:claim', onClaim)
  win.addEventListener('factor:plugin', onPlugin)
  win.addEventListener('factor:chat', onChat)
  win.addEventListener('factor:verify-employee', onVerifyEmployee)
  win.addEventListener('factor:cancel', onCancel)
  win.addEventListener('factor:document', onDocument)
  win.addEventListener('factor:navigate', onNavigate)
  win.addEventListener('factor:session', sync)
  win.addEventListener('storage', sync)
  win.addEventListener('focus', sync)
  // getToken checks expiry, including while the report is otherwise idle.
  const timer = win.setInterval(sync, 1000)
  const dispose = () => {
    win.clearInterval(timer)
    win.removeEventListener('factor:receipt', onReceipt)
    win.removeEventListener('factor:claim', onClaim)
    win.removeEventListener('factor:plugin', onPlugin)
    win.removeEventListener('factor:chat', onChat)
    win.removeEventListener('factor:verify-employee', onVerifyEmployee)
    win.removeEventListener('factor:cancel', onCancel)
    win.removeEventListener('factor:document', onDocument)
    documents?.close()
    available.clear()
    win.removeEventListener('factor:navigate', onNavigate)
    win.removeEventListener('factor:session', sync)
    win.removeEventListener('storage', sync)
    win.removeEventListener('focus', sync)
    win.removeEventListener('pagehide', dispose)
    bridge.dispose()
  }
  win.addEventListener('pagehide', dispose)
  // Listeners exist: native may now deliver a queued path. Identity follows in order.
  emit({ type: 'ready' })
  sync()
  return dispose
}
