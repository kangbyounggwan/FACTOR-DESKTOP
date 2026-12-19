import test from 'node:test'
import assert from 'node:assert/strict'
import { createChatAuth, guardedStream } from '../scripts/report-auth.mjs'
import { createReportBridge } from '../scripts/report-bridge.mjs'

const deferred = () => {
  let resolve, reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}
const response = token => ({ ok: true, json: async () => ({ access_token: token, expires_in: 600 }) })
function fixture(extra = {}) {
  let session = 'A'
  const calls = []
  const auth = createChatAuth({ groupware: true, root: 'https://offline.invalid', jwtExpMs: () => null,
    getSession: () => session, fetchImpl: (url, opts) => {
      const d = deferred(); calls.push({ ...d, opts }); return d.promise
    }, ...extra })
  return { auth, calls, switch: value => { session = value } }
}
test('issuer diagnostics expose only the current account’s failure category and numeric status', async () => {
  const f = fixture()
  const diagnostics = []
  const headers = () => f.auth.chatAuthHeaders({ onFailure: (...args) => diagnostics.push(args) })
  const previous = headers()
  f.switch('B')
  const active = headers()
  f.calls[0].resolve(new Response('private issuer message', { status: 401 }))
  f.calls[1].resolve(new Response('private service message', { status: 503 }))
  assert.deepEqual(await previous, {})
  assert.deepEqual(await active, {})
  assert.deepEqual(diagnostics, [['http', 503]])
  const broken = headers()
  f.calls[2].resolve(new Response('not json'))
  assert.deepEqual(await broken, {})
  assert.deepEqual(diagnostics.at(-1), ['invalid', 0])
  const offline = headers()
  f.calls[3].reject(new Error('private transport details'))
  assert.deepEqual(await offline, {})
  assert.deepEqual(diagnostics.at(-1), ['network', 0])
  const recovered = headers()
  f.calls[4].resolve(response('ticketB'))
  assert.deepEqual(await recovered, { Authorization: 'Bearer ticketB' })
  assert.equal(diagnostics.length, 3)
})
test('issuer timeout is not reported as HTTP 401', async () => {
  const f = fixture({ timeoutMs: 10 })
  const diagnostics = []
  assert.deepEqual(await f.auth.chatAuthHeaders({ onFailure: (...args) => diagnostics.push(args) }), {})
  assert.deepEqual(diagnostics, [['timeout', 0]])
  assert.equal(f.calls[0].opts.signal.aborted, true)
})
test('bridge readiness preserves the same account’s initial admin route ticket and aborts on replacement', async () => {
  const f = fixture()
  const bridge = createReportBridge({ getSession: f.auth.readSessionToken, resetAuth: f.auth.reset,
    syncAuth: f.auth.syncIdentity, emit() {}, buildBody() {}, stream: assert.fail })
  const first = f.auth.chatAuthHeaders()
  bridge.syncIdentity()
  assert.equal(f.calls[0].opts.signal.aborted, false)
  f.calls[0].resolve(response('ticketA'))
  assert.deepEqual(await first, { Authorization: 'Bearer ticketA' })
  f.auth.reset()
  const pending = f.auth.getChatToken()
  f.switch('B')
  bridge.syncIdentity()
  assert.equal(f.calls[1].opts.signal.aborted, true)
  assert.equal(await pending, null)
  const replacement = f.auth.getChatToken()
  bridge.dispose()
  assert.equal(await replacement, null)
})
for (const order of ['old-first', 'new-first']) test(`different users never share inflight: ${order}`, async () => {
  const f = fixture()
  const a = f.auth.getChatToken()
  f.switch('B')
  const b = f.auth.getChatToken()
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls[0].opts.signal.aborted, true)
  if (order === 'old-first') { f.calls[0].resolve(response('token-A')); f.calls[1].resolve(response('token-B')) }
  else { f.calls[1].resolve(response('token-B')); f.calls[0].resolve(response('token-A')) }
  assert.equal(await a, null)
  assert.equal(await b, 'token-B')
  assert.deepEqual(await f.auth.chatAuthHeaders(), { Authorization: 'Bearer token-B' })
})
test('old finally cannot clear the new inflight; same-user callers share it', async () => {
  const f = fixture()
  const a = f.auth.getChatToken()
  f.switch('B')
  const b = f.auth.getChatToken()
  await a
  const c = f.auth.getChatToken()
  assert.equal(f.calls.length, 2)
  f.calls[1].resolve(response('B'))
  assert.deepEqual(await Promise.all([b, c]), ['B', 'B'])
})
test('reset settles a hung request and rejects late body results even for the same session', async () => {
  const body = deferred()
  let count = 0
  const f = fixture({ fetchImpl: async () => ++count === 1 ? ({ ok: true, json: () => body.promise }) : response('fresh') })
  const pending = f.auth.getChatToken()
  await Promise.resolve()
  f.auth.reset()
  assert.equal(await pending, null)
  body.resolve({ access_token: 'old', expires_in: 600 })
  await Promise.resolve()
  const fresh = f.auth.getChatToken()
  assert.equal(await fresh, 'fresh')
  assert.equal(count, 2)
})
test('cached authorization is fenced across an await when identity changes', async () => {
  const f = fixture({ fetchImpl: async () => response('A-token') })
  assert.equal(await f.auth.getChatToken(), 'A-token')
  const headers = f.auth.chatAuthHeaders()
  f.switch('B')
  assert.deepEqual(await headers, {})
})
test('logout without reset fences late token body', async () => {
  const f = fixture()
  const pending = f.auth.getChatToken()
  f.switch(null)
  f.calls[0].resolve(response('A'))
  assert.equal(await pending, null)
  assert.deepEqual(await f.auth.chatAuthHeaders(), {})
})
test('abort settles promptly even when fetch ignores signal, and permits a fresh request', async () => {
  const f = fixture()
  const c = new AbortController()
  const pending = f.auth.getChatToken({ signal: c.signal })
  c.abort()
  assert.equal(await pending, null)
  assert.equal(f.calls[0].opts.signal.aborted, true)
  const fresh = f.auth.getChatToken()
  f.calls[1].resolve(response('fresh'))
  assert.equal(await fresh, 'fresh')
})
test('cancelling one waiter preserves another waiter', async () => {
  const f = fixture()
  const c = new AbortController()
  const a = f.auth.getChatToken({ signal: c.signal })
  const b = f.auth.getChatToken()
  c.abort()
  assert.equal(await a, null)
  assert.equal(f.calls[0].opts.signal.aborted, false)
  f.calls[0].resolve(response('shared'))
  assert.equal(await b, 'shared')
})
test('timeout covers fetch and JSON body, including noncooperative fetch', async () => {
  for (const fetchImpl of [() => new Promise(() => {}), async () => ({ ok: true, json: () => new Promise(() => {}) })]) {
    const f = fixture({ timeoutMs: 5, fetchImpl })
    assert.equal(await f.auth.getChatToken(), null)
  }
})
test('disabled, absent, 404, denied and invalid token paths cannot authorize', async () => {
  for (const status of [401, 403, 404, 500]) {
    const f = fixture({ fetchImpl: async () => ({ ok: false, status }) })
    assert.deepEqual(await f.auth.chatAuthHeaders(), {})
  }
  assert.deepEqual(await fixture({ groupware: false }).auth.chatAuthHeaders(), {})
  assert.equal(await fixture({ fetchImpl: async () => ({ ok: true, json: async () => ({ access_token: 'expired', expires_in: 0 }) }) }).auth.getChatToken(), null)
})
test('direct chat is aborted on identity changes and suppresses late callbacks', async () => {
  let session = 'A', changed, options
  const finished = deferred(), events = []
  const pending = guardedStream({}, { onEvent: event => events.push(event) }, {
    getSession: () => session, subscribe: cb => { changed = cb; return () => {} },
    stream: async (_body, opts) => { options = opts; return finished.promise },
  })
  options.onEvent('before')
  session = 'B'; changed()
  assert.equal(options.signal.aborted, true)
  options.onEvent('late')
  finished.resolve({ outcome: 'stopped' })
  assert.equal((await pending).outcome, 'stopped')
  assert.deepEqual(events, ['before'])
})
