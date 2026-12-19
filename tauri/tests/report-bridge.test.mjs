import test from 'node:test'
import assert from 'node:assert/strict'
import { createReportBridge, installReportBridge } from '../scripts/report-bridge.mjs'
const deferred = () => {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}
function fixture(stream) {
  let session = 'A'
  const events = [],
    calls = []
  const bridge = createReportBridge({
    getSession: () => session,
    resetAuth: () => {},
    buildBody: (x) => x,
    stream: async (body, opts) => {
      calls.push({ body, opts })
      return stream(body, opts)
    },
    emit: (x) => events.push(x),
  })
  return {
    bridge,
    events,
    calls,
    switch: (value) => {
      session = value
      bridge.syncIdentity()
    },
  }
}
const detail = { id: 'request-1', question: '질문', conversationId: null }
test('chat failures distinguish issuance, request and readback without server text or replays', async () => {
  for (const [steps, failure, expected] of [
    [[], { status: 401, ticketFailure: 'http' }, /발급받지 못했습니다\(401\).*전송하지 않았습니다/],
    [[], { status: 503, ticketFailure: 'http' }, /발급받지 못했습니다\(503\)/],
    [[], { status: 0, ticketFailure: 'timeout' }, /발급 시간이 초과/],
    [[], { status: 0, ticketFailure: 'network' }, /연결할 수 없어/],
    [[], { status: 0, ticketFailure: 'invalid' }, /유효한 채팅 통행증/],
    [['request'], { status: 401 }, /발급했지만 채팅 요청이 거부됐습니다\(401\)/],
    [['request', 'headers', 'bytes', 'retry'], { status: 401 }, /다시 조회할 권한이 없습니다\(401\)/],
  ]) {
    const f = fixture(async (_body, opts) => {
      steps.forEach(step => opts.onProgress(step))
      throw Object.assign(new Error('secret response'), failure)
    })
    await f.bridge.chat(detail)
    assert.equal(f.calls.length, 1)
    assert.equal(f.events.at(-1).type, 'error')
    const message = f.events.at(-1).text
    assert.match(message, expected)
    assert.doesNotMatch(message, /secret|response/)
    if (failure.status !== 401) assert.doesNotMatch(message, /401/)
  }
})
test('identity contract revokes old state before announcing a new session, without identifiers', () => {
  const f = fixture()
  f.bridge.syncIdentity()
  f.bridge.syncIdentity()
  f.switch('B')
  f.switch(null)
  assert.deepEqual(
    f.events,
    [false, true, false, true, false].map((signedIn) => ({ type: 'identity', signedIn })),
  )
})
test('anonymous chat is blocked before stream starts', async () => {
  const f = fixture()
  f.switch(null)
  await f.bridge.chat(detail)
  assert.equal(f.calls.length, 0)
  assert.equal(f.events.at(-1).type, 'error')
})
test('typed events relay prose, conversation, step and only explicit structured proposal', async () => {
  const payload = { server: 'approved', tool: 'read', arguments: {} }
  const f = fixture(async (_body, opts) => {
    opts.onConversationId('server-conversation')
    opts.onEvent({ type: 'text', payload: { text: JSON.stringify({ desktop_tool_call: payload }) } })
    opts.onEvent({ type: 'trace', payload: { step: '조회 중' } })
    opts.onEvent({ type: 'desktop_tool_call', payload: 'not structured' })
    opts.onEvent({ type: 'desktop_tool_call', payload })
    opts.onEvent({ type: 'done', payload: { status: 'ok' } })
    return { outcome: 'done' }
  })
  await f.bridge.chat(detail)
  assert.deepEqual(
    f.events.slice(2).map((x) => x.type),
    ['conversation', 'delta', 'step', 'proposal', 'done'],
  )
  assert.equal(f.events.find((x) => x.type === 'proposal').text, JSON.stringify(payload))
  assert.equal(f.events.find((x) => x.type === 'conversation').text, 'server-conversation')
})
for (const status of ['blocked_company', 'blocked_by_user_prefs', 'adapter_unresolved'])
  test(`blocked done ${status} is terminal error`, async () => {
    const f = fixture(async (_body, opts) => {
      opts.onEvent({ type: 'done', payload: { status } })
      opts.onEvent({ type: 'text', payload: { text: 'late' } })
      return { outcome: 'done' }
    })
    await f.bridge.chat(detail)
    assert.deepEqual(
      f.events.slice(2).map((x) => x.type),
      ['error'],
    )
  })
for (const action of ['cancel', 'logout', 'switch'])
  test(`${action} ignores all late results and ends exactly once`, async () => {
    const done = deferred()
    const f = fixture(() => done.promise)
    const pending = f.bridge.chat(detail)
    if (action === 'cancel') f.bridge.cancel({ id: detail.id })
    else f.switch(action === 'logout' ? null : 'B')
    const opts = f.calls[0].opts
    assert.equal(opts.signal.aborted, true)
    opts.onEvent({ type: 'text', payload: { text: 'late' } })
    opts.onConversationId('late-id')
    done.resolve({ outcome: 'done' })
    await pending
    assert.deepEqual(
      f.events.filter((x) => x.id).map((x) => x.type),
      ['cancelled'],
    )
  })
for (const outcome of ['cut', 'timeout', 'stopped'])
  test(`stream ${outcome} is not successful done`, async () => {
    const f = fixture(async () => ({ outcome }))
    await f.bridge.chat(detail)
    assert.equal(f.events.at(-1).type, outcome === 'stopped' ? 'cancelled' : 'error')
  })
test('errors are generic, duplicate ids do not replay, and dispose revokes', async () => {
  const f = fixture(async () => {
    throw Error('sensitive server message')
  })
  await f.bridge.chat(detail)
  await f.bridge.chat(detail)
  f.bridge.dispose()
  assert.equal(f.calls.length, 1)
  assert.equal(JSON.stringify(f.events).includes('sensitive'), false)
  assert.deepEqual(f.events.at(-1), { type: 'identity', signedIn: false })
})
test('window adapter invokes only report_event and releases listeners/timer', async () => {
  const win = new EventTarget(),
    calls = []
  win.__TAURI_INTERNALS__ = { invoke: async (...args) => calls.push(args) }
  let interval,
    cleared = false
  win.setInterval = (cb) => {
    interval = cb
    return 1
  }
  win.clearInterval = () => {
    cleared = true
  }
  const dispose = installReportBridge({
    win,
    getSession: () => null,
    resetAuth: () => {},
    buildBody: (x) => x,
    stream: () => assert.fail(),
  })
  interval()
  dispose()
  win.dispatchEvent(Object.assign(new Event('factor:chat'), { detail }))
  assert.equal(cleared, true)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(
    calls.map(([, { event }]) => event.type),
    ['ready', 'identity', 'identity'],
  )
  assert.ok(
    calls.every(([command, args]) => command === 'report_event' && Object.keys(args).join() === 'event'),
  )
})
test('IPC events stay ordered and stale prompts cannot cross into a replacement login', async () => {
  const win = new EventTarget(),
    events = [],
    gate = deferred(),
    messages = []
  let token = 'A'
  win.__TAURI_INTERNALS__ = {
    invoke: async (_cmd, { event }) => {
      events.push(event)
      if (events.length === 1) await gate.promise
    },
  }
  win.setInterval = () => 1
  win.clearInterval = () => {}
  const dispose = installReportBridge({
    win,
    getSession: () => token,
    resetAuth: () => {},
    buildBody: (x) => x,
    stream: async (body, opts) => {
      messages.push(body.message)
      for (const text of ['a', 'b']) opts.onEvent({ type: 'text', payload: { text } })
      return { outcome: 'done' }
    },
  })
  const flush = () => new Promise((resolve) => setImmediate(resolve))
  const ask = (id, binding) =>
    win.dispatchEvent(Object.assign(new Event('factor:chat'), { detail: { ...detail, id, binding } }))
  await flush()
  assert.equal(events.length, 1)
  gate.resolve()
  await flush()
  const before = events.at(-1).binding
  token = 'B'
  ask('old', before)
  await flush()
  assert.equal(messages.length, 0)
  // The stale prompt fails fast under the replacement identity instead of hanging.
  assert.equal(events.at(-1).type, 'error')
  assert.equal(events.at(-1).id, 'old')
  assert.equal(events.at(-1).text, '로그인 상태가 바뀌었습니다. 다시 질문해 주세요.')
  const after = events.findLast((e) => e.type === 'identity').binding
  assert.ok(after)
  assert.notEqual(after, before)
  ask('new', after)
  await flush()
  for (let i = 0; i < 30 && events.at(-1)?.type !== 'done'; i++) await new Promise((r) => setTimeout(r, 2))
  assert.equal(messages.length, 1)
  assert.deepEqual(
    events.slice(-3).map((e) => e.text || e.type),
    ['a', 'b', 'done'],
  )
  dispose()
})

const flush = () => new Promise((resolve) => setImmediate(resolve))
function desktop({
  documents,
  token = 'A',
  stream = async () => ({ outcome: 'done' }),
  navigate,
  invoke,
  getEmployee,
} = {}) {
  const win = new EventTarget(),
    events = [],
    state = { token }
  win.__TAURI_INTERNALS__ = {
    invoke: async (command, { event }) => {
      events.push(event)
      assert.equal(command, 'report_event')
      return invoke?.(event)
    },
  }
  win.setInterval = () => 1
  win.clearInterval = () => {}
  const dispose = installReportBridge({
    win,
    documents,
    getSession: () => state.token,
    getEmployee,
    resetAuth: () => {},
    buildBody: (x) => x,
    stream,
    navigate,
  })
  const send = (type, detail) => win.dispatchEvent(Object.assign(new Event(type), { detail }))
  const binding = () => events.findLast((e) => e.type === 'identity')?.binding
  return { win, events, state, dispose, send, binding }
}
test('schedule partitions are stable across a new session and expose neither employee number nor token to native', async () => {
  async function key(employee, token) {
    const signed = Promise.withResolvers()
    const f = desktop({
      token,
      getEmployee: () => employee,
      invoke: (e) => {
        if (e.signedIn) signed.resolve(e)
      },
    })
    const event = await signed.promise
    if (employee) assert.ok(!JSON.stringify(f.events).includes(employee))
    assert.ok(!JSON.stringify(f.events).includes(token))
    f.dispose()
    return event.scheduleKey
  }
  const first = await key('EMP-001', 'secret-for-test')
  assert.match(first, /^[0-9a-f]{64}$/)
  assert.equal(await key('EMP-001', 'new-session'), first)
  assert.notEqual(await key('EMP-002', 'second-employee-session'), first)
  assert.equal(await key(null, 'missing-employee-session'), undefined)
})
test('conversation ID is forwarded once per change, including reset', async () => {
  const f = fixture(async (_body, opts) => {
    for (const id of ['c1', 'c1', 'c1']) {
      opts.onConversationId(id)
      opts.onEvent({ type: 'text', payload: { text: 'x' } })
    }
    opts.onConversationId('')
    opts.onConversationId('y'.repeat(257))
    opts.onConversationReset()
    opts.onConversationReset()
    opts.onConversationId('c2')
    opts.onConversationId('c2')
    return { outcome: 'done' }
  })
  await f.bridge.chat(detail)
  assert.deepEqual(
    f.events.filter((e) => e.type === 'conversation').map((e) => e.text),
    ['c1', '', 'c2'],
  )
  assert.deepEqual(
    f.events.filter((e) => e.id).map((e) => e.type),
    ['conversation', 'delta', 'delta', 'delta', 'conversation', 'conversation', 'done'],
  )
})
test('ready precedes identity so a queued path is delivered to live listeners only', async () => {
  const f = desktop()
  await flush()
  assert.deepEqual(
    f.events.map((e) => e.type + (e.signedIn ?? '')),
    ['ready', 'identityfalse', 'identitytrue'],
  )
  assert.match(f.binding(), /^[0-9a-f-]{36}$/)
  assert.deepEqual(Object.keys(f.events[0]), ['type'])
  f.dispose()
})
test('SPA navigation accepts only allowed paths and acknowledges each sequence once attempted', async () => {
  const visited = []
  const f = desktop({
    token: null,
    navigate: async (path) => {
      visited.push(path)
      if (path === '/generate') throw Error('guard')
    },
  })
  await flush()
  for (const bad of [
    undefined,
    { seq: '1' },
    { seq: 1, path: '/history' },
    { seq: 'x', path: '/history' },
    { seq: '1', path: '/desktop.html' },
    { seq: '1', path: 'https://example.invalid/' },
    { seq: '1', path: '/history?x=1' },
  ])
    f.send('factor:navigate', bad)
  await flush()
  assert.deepEqual(visited, [])
  assert.equal(
    f.events.some((e) => e.type === 'navigated'),
    false,
  )
  // Works while signed out (login redirect keeps the destination) and when the router rejects.
  f.send('factor:navigate', { seq: '7', path: '/history' })
  f.send('factor:navigate', { seq: '8', path: '/generate' })
  await flush()
  assert.deepEqual(visited, ['/history', '/generate'])
  assert.deepEqual(
    f.events.filter((e) => e.type === 'navigated'),
    [
      { type: 'navigated', id: '7' },
      { type: 'navigated', id: '8' },
    ],
  )
  f.dispose()
  f.send('factor:navigate', { seq: '9', path: '/' })
  await flush()
  assert.deepEqual(visited, ['/history', '/generate'])
  // Without a router hook nothing is acknowledged, so native keeps the path queued.
  const none = desktop({ token: null })
  none.send('factor:navigate', { seq: '1', path: '/' })
  await flush()
  assert.equal(
    none.events.some((e) => e.type === 'navigated'),
    false,
  )
  none.dispose()
})
test('replies queued for a previous identity are dropped, not delivered after the switch', async () => {
  const gate = deferred(),
    started = deferred()
  const f = desktop({
    invoke: (event) => (event.signedIn ? gate.promise : undefined),
    stream: async (_body, opts) => {
      opts.onConversationId('conversation-A')
      opts.onEvent({ type: 'text', payload: { text: 'secret-A' } })
      started.resolve()
      return new Promise(() => {})
    },
  })
  await flush()
  // identity(true) for A is still in flight; the question and its reply queue behind it.
  f.send('factor:chat', { ...detail, binding: f.binding() })
  await started.promise
  f.state.token = 'B'
  f.send('factor:session')
  gate.resolve()
  await flush()
  await flush()
  assert.equal(JSON.stringify(f.events).includes('secret-A'), false)
  assert.equal(
    f.events.some((e) => e.id),
    false,
  )
  assert.deepEqual(
    f.events.slice(-2).map((e) => e.signedIn),
    [false, true],
  )
  assert.notEqual(f.events.at(-1).binding, f.events[2].binding)
  f.dispose()
})
test('native cancel ends the turn once and later stream events never cross IPC', async () => {
  let options
  const done = deferred()
  const f = desktop({
    stream: async (_body, opts) => {
      options = opts
      opts.onEvent({ type: 'text', payload: { text: 'first' } })
      return done.promise
    },
  })
  await flush()
  f.send('factor:chat', { ...detail, binding: f.binding() })
  await flush()
  f.send('factor:cancel', { id: detail.id })
  f.send('factor:cancel', { id: detail.id })
  assert.equal(options.signal.aborted, true)
  options.onEvent({ type: 'text', payload: { text: 'late' } })
  options.onEvent({ type: 'desktop_tool_call', payload: { tool: 'late' } })
  options.onConversationId('late')
  done.resolve({ outcome: 'done' })
  await flush()
  assert.deepEqual(
    f.events.filter((e) => e.id).map((e) => e.text ?? e.type),
    ['first', 'cancelled'],
  )
  // A replayed ID is ignored for the page lifetime.
  f.send('factor:chat', { ...detail, binding: f.binding() })
  await flush()
  assert.equal(f.events.filter((e) => e.id).length, 2)
  f.dispose()
})
test('prompts without the current binding never start a stream', async () => {
  let streams = 0
  const f = desktop({
    stream: async () => {
      streams++
      return { outcome: 'done' }
    },
  })
  await flush()
  f.send('factor:chat', { ...detail, id: 'none' })
  f.send('factor:chat', { ...detail, id: 'forged', binding: '00000000-0000-4000-8000-000000000000' })
  await flush()
  assert.equal(streams, 0)
  assert.deepEqual(
    f.events.filter((e) => e.id).map((e) => [e.type, e.id]),
    [
      ['error', 'none'],
      ['error', 'forged'],
    ],
  )
  // Signed out: there is no identity to answer under, so nothing is sent at all.
  f.state.token = null
  f.send('factor:chat', { ...detail, id: 'anonymous', binding: f.binding() })
  await flush()
  assert.equal(
    f.events.some((e) => e.id === 'anonymous'),
    false,
  )
  assert.deepEqual(f.events.at(-1), { type: 'identity', signedIn: false })
  f.dispose()
})

test('chat progress uses only public phases, excludes heartbeat and preserves the first text boundary', async () => {
  const events = [
    { stage: 'nlu_start' },
    { stage: 'nlu' },
    { stage: 'metric_route', internal: 'private' },
    { stage: 'metric_read' },
    { stage: 'heartbeat', step: 'do not show' },
    { stage: 'other' },
    { stage: 'resolvers' },
    { stage: 'answer_start' },
  ]
  const f = desktop({
    stream: async (_body, opts) => {
      for (const p of ['request', 'headers', 'bytes', 'bytes', 'unauthorized']) opts.onProgress(p)
      for (const payload of events) opts.onEvent({ type: 'trace', payload })
      for (const text of ['가', ...'나다라'.repeat(3000)]) opts.onEvent({ type: 'text', payload: { text } })
      opts.onEvent({ type: 'trace', payload: { step: '검증 완료' } })
      for (const text of ['다음', '중간', '마지막']) opts.onEvent({ type: 'text', payload: { text } })
      return { outcome: 'done' }
    },
  })
  await flush()
  f.send('factor:chat', { ...detail, binding: f.binding() })
  await flush()
  await untilTerminal(f.events)
  const replies = f.events.filter((e) => e.id === detail.id)
  assert.deepEqual(
    replies.filter((e) => e.type === 'progress').map((e) => e.text),
    ['request', 'headers', 'bytes', 'interpret', 'lookup', 'results', 'compose'],
  )
  assert.deepEqual(
    replies.filter((e) => e.type !== 'progress').map((e) => [e.type, e.text]),
    [
      ['delta', '가'],
      ['delta', '나다라'.repeat(3000)],
      ['step', '검증 완료'],
      ['delta', '다음'],
      ['delta', '중간마지막'],
      ['done', undefined],
    ],
  )
  assert(!JSON.stringify(replies).includes('private'))
  const end = replies.at(-1)
  assert.equal(end.snapshot[0], '가' + '나다라'.repeat(3000) + '다음중간마지막')
  assert.match(end.seal, /^[a-f0-9]{64}$/)
  assert.equal(
    replies.filter((r) => r.type === 'delta')[1].through - replies.filter((r) => r.type === 'delta')[1].from,
    8999,
  )
  f.dispose()
})

test('tool traces use turn-local correlation, preserve the answer seal, and never become commands', async () => {
  const f = desktop({
    stream: async (_body, opts) => {
      const trace = { stage: 'tool_activity', call_id: 'private-correlation', kind: 'tool', name: 'Skill', arguments: { skill: 'claw-hwp:hwp', token: 'private-token' }, step: 'private-step' }
      opts.onEvent({ type: 'trace', payload: { ...trace, status: 'running' } })
      opts.onEvent({ type: 'text', payload: { text: 'Skill {"skill":"untrusted"}' } })
      opts.onEvent({ type: 'trace', payload: { ...trace, status: 'completed' } })
      return { outcome: 'done' }
    },
  })
  try {
    await flush()
    f.send('factor:chat', { ...detail, binding: f.binding() })
    await untilTerminal(f.events)
    const replies = f.events.filter((e) => e.id === detail.id)
    const traces = replies.filter((e) => e.type === 'activity').map((e) => JSON.parse(e.text))
    assert.deepEqual(traces.map((p) => [p.id, p.state, p.skill]), [['1', 'running', 'claw-hwp:hwp'], ['1', 'completed', 'claw-hwp:hwp']])
    assert.ok(!replies.some((e) => e.type === 'proposal' || e.type === 'step'))
    assert.doesNotMatch(JSON.stringify(replies), /private-/)
    assert.equal(replies.at(-1).snapshot[0], 'Skill {"skill":"untrusted"}')
    assert.match(replies.at(-1).seal, /^[a-f0-9]{64}$/)
  } finally { f.dispose() }
})

async function untilTerminal(events) {
  const limit = Date.now() + 2000
  while (!['done', 'error', 'cancelled'].includes(events.at(-1)?.type)) {
    assert(Date.now() < limit, 'missing terminal receipt')
    await new Promise((resolve) => setTimeout(resolve, 3))
  }
}

test('large bursts respect the IPC limit without splitting or losing multi-byte content', async () => {
  const parts = ['검증', ...Array(46).fill('👩🏽‍🔧테스트'.repeat(301))]
  const f = desktop({
    stream: async (_body, opts) => {
      for (const text of parts) opts.onEvent({ type: 'text', payload: { text } })
      return { outcome: 'done' }
    },
  })
  await flush()
  f.send('factor:chat', { ...detail, binding: f.binding() })
  await flush()
  const chunks = f.events.filter((e) => e.type === 'delta').map((e) => e.text)
  assert.equal(chunks[0], parts[0])
  assert(chunks.length > 2 && chunks.length < parts.length)
  for (const s of chunks) assert(Buffer.byteLength(s) <= 131072 && s.isWellFormed())
  assert.equal(chunks.join(''), parts.join(''))
  f.dispose()
})

test('two lost IPC deliveries recover identical sealed terminal on demand, never replaying the user prompt', async () => {
  let runs = 0
  const f = desktop({
    invoke(e) {
      if (['delta', 'done'].includes(e.type) && f.events.filter((v) => v.type === e.type).length <= 2)
        throw Error('local delivery failure')
    },
    stream: async (_body, opts) => {
      runs++
      opts.onEvent({ type: 'text', payload: { text: '37' } })
      opts.onEvent({ type: 'text', payload: { text: '개' } })
      opts.onConversationId('thread')
      return { outcome: 'done' }
    },
  })
  await flush()
  const prompt = { ...detail, binding: f.binding() }
  f.send('factor:chat', prompt)
  await untilTerminal(f.events)
  await flush()
  const deltas = f.events.filter((e) => e.type === 'delta')
  assert.deepEqual(deltas[0], deltas[1])
  assert.equal(deltas[2].from, deltas[1].through + 1)
  const received = () => f.events.filter((e) => e.type === 'done')
  assert.equal(received().length, 2)
  assert.match(received()[0].seal, /^[a-f0-9]{64}$/)
  assert.deepEqual(received()[0].snapshot, ['37개', 'thread', ''])
  f.send('factor:receipt', prompt)
  await flush()
  assert.equal(received().length, 3)
  assert.deepEqual(received()[0], received()[2])
  f.state.token = 'new'
  f.send('factor:session')
  await flush()
  f.send('factor:receipt', prompt)
  f.send('factor:receipt', { ...prompt, binding: f.binding() })
  await flush()
  assert.equal(received().length, 3)
  assert.equal(runs, 1)
  f.dispose()
})
test('clarification is shown once whether or not its text is echoed across frames', async () => {
  for (const chunks of [[], ['어느 ', '라인인가요?']]) {
    const f = desktop({
      stream: async (_, opts) => {
        opts.onEvent({ type: 'clarification', payload: { message: '어느 라인인가요?' } })
        for (const text of chunks) opts.onEvent({ type: 'text', payload: { text } })
        return { outcome: 'done' }
      },
    })
    await flush()
    f.send('factor:chat', { ...detail, binding: f.binding() })
    await untilTerminal(f.events)
    assert.equal(f.events.at(-1).snapshot[0], '어느 라인인가요?')
    f.dispose()
  }
})

test('a report clarification forwards editable fields without opaque ids or duplicate suggestions', async () => {
  const f = desktop({
    stream: async (_, opts) => {
      opts.onEvent({type:'clarification',payload:{
        message:'어느 쪽인가요?', examples:['첫째','직접 입력','/발주'],
        ui_hints:{
          reason:'entity_ambiguous', render_mode:'option_cards', user_value:'대상',
          date_picker:true, unparsed_phrase:'최근',
          option_cards:[
            {label:'첫 번째',name:'첫째',plant_uid:'private-field'},
            {label:'두 번째',name:'둘째',subtitle:'비교용',id:'private-id'},
          ],
        },
      }})
      return {outcome:'done'}
    },
  })
  await flush()
  f.send('factor:chat',{...detail,binding:f.binding()})
  await untilTerminal(f.events)
  const end = f.events.at(-1)
  assert.equal(end.snapshot[0],'어느 쪽인가요?')
  const view = JSON.parse(end.preview)
  assert.deepEqual(view.choices,['직접 입력'])
  assert.deepEqual(view.clarification,{
    replace:'대상',date:'최근',options:[
      {label:'첫 번째',value:'첫째',hint:''},
      {label:'두 번째',value:'둘째',hint:'비교용'},
    ],
  })
  assert.doesNotMatch(JSON.stringify(f.events),/private-field|private-id|plant_uid|발주/)
  f.dispose()
})

test('report previews remain inert, bounded, and sealed with the verified turn', async () => {
  const f=desktop({
    stream:async (_, opts)=>{
      opts.onEvent({ type:'clarification',payload:{message:'어느 자료인가요?', examples:['시험 조건', '시험 조건', '한 줄\n명령','x'.repeat(351), 9]}})
      opts.onEvent({type:'card',payload:{
        type:'table',title:'테스트',columns:[{key:'ng',label:'불량률',kind:'rate'}],
        rows:Array.from({length:105},(_,i)=>({group:'테스트 '+i,cells:{ng:i,ignored:'raw-value'}})),
        raw:{password:'never-cross'},url:'https://private.invalid',total:{ng:0}
      }})
      opts.onEvent({type:'card',payload:{type:'script',content:'untrusted-call'}})
      return {outcome:'done'}
    }
  })
  await flush()
  f.send('factor:chat', {...detail,binding:f.binding()})
  await untilTerminal(f.events)
  const end=f.events.at(-1)
  const preview=JSON.parse(end.preview)
  assert.deepEqual(preview.choices,['시험 조건'])
  assert.equal(preview.tables.length,1)
  assert.deepEqual(preview.tables[0].rows[0],['테스트 0','0%'])
  assert.equal(preview.tables[0].rows.length,100)
  assert.equal(preview.tables[0].partial,true)
  assert.equal(preview.omitted,true)
  assert.equal(end.snapshot[2],'')
  assert.doesNotMatch(JSON.stringify(f.events),/raw-value|never-cross|private\.invalid|untrusted-call/)
  const {createHash}=await import('node:crypto')
  assert.equal(end.seal,createHash('sha256').update(JSON.stringify([...end.snapshot,end.preview])).digest('hex'))
  f.dispose()
})
test('discard any unsealed preview on reset or cut, including associated examples',async()=>{
  for(const outcome of ['cut','done']){
    const f=desktop({
      stream:async (_,opts)=>{
        opts.onEvent({type:'clarification',payload:{message:'다른 질문',examples:['이전 선택지']}})
        if(outcome==='done'){
          opts.onEvent({type:'harness_reset'})
          opts.onEvent({type:'text',payload:{text:'최종 결과'}})
        }
        return {outcome}
      }
    })
    await flush()
    f.send('factor:chat',{...detail,binding:f.binding()})
    await untilTerminal(f.events)
    assert.equal(f.events.at(-1).type,outcome==='cut'?'error':'done')
    assert.doesNotMatch(JSON.stringify(f.events),/이전 선택지|다른 질문/)
    f.dispose()
  }
})
test('Only sealed and current report cards have a usable document, never a URL in the workspace',async()=>{
  const opened=[]
  let closed=0
  const id='a'.repeat(32)
  const url='/chat-api/api/chat/v2/reports/'+id
  const f=desktop({
    documents:{open:(card,current)=>opened.push({card,current}), close(){closed++}},
    stream:async(_,opts)=>{
      opts.onConversationId?.('one')
      const send=(type,payload)=>opts.onEvent({type,payload})
      send('card',{type:'chart',kind:'bar',ref:1,tooltip:{formatter:'secret'},data:[{category:'축',value:123,html:'secret'}]})
      send('card',{type:'comparison',ref:2,items:[{name:'가',metrics:[{label:'개수',value:42,kind:'count'}]}]})
      const doc={type:'chat_report',id,title:'시험용 보고서',url,ref:3,sections:[{title:'항목',period:'기간',source:'LMS',extra:'secret'}]}
      send('report_sheet',doc)
      send('card',{...doc,url:'https://example.invalid/'+id})
      send('card',{...doc,url:'/chat-api/unlisted/reports/'+id})
      send('card',{type:'chart',kind:'custom',data:[{category:'x',value:3}]})
      send('card',{type:'table',columns:[{key:'a',label:'A'},{key:'b',label:'B'}],rows:Array.from({length:100},()=>({group:'가'.repeat(100),cells:{a:'가'.repeat(160),b:'한'.repeat(160)}}))})
      return {outcome:'done'}
    }
  })
  try {
    await flush()
    const binding=f.binding()
    f.send('factor:chat',{...detail,binding})
    await untilTerminal(f.events)
    const end=f.events.at(-1)
    assert.equal(end.type,'done')
    assert.ok(new TextEncoder().encode(end.preview).length<=65536)
    const p=JSON.parse(end.preview)
    assert.equal(p.omitted,true)
    assert.equal(p.tables.length,1)
    assert.deepEqual(p.tables[0].rows,[["가","42"]])
    assert.deepEqual(p.cards.map(c=>[c.index,c.card.type]),[[0,'chart'],[2,'chat_report']])
    assert.doesNotMatch(end.preview,/secret|url|unlisted|invalid|chat-api|formatter/)
    f.send('factor:document',{binding:'stale',id})
    f.send('factor:document',{binding,id:'../'+id})
    assert.equal(opened.length,0)
    f.send('factor:document',{binding,id})
    assert.equal(opened.length,1)
    assert.equal(opened[0].card.url,url)
    assert.ok(opened[0].current())
    f.state.token='changed'
    f.send('factor:document',{binding,id})
    assert.equal(opened.length,1)
    assert.ok(!opened[0].current())
    await flush()
    assert.ok(closed>=1)
    f.send('factor:document',{binding:f.binding(),id})
    assert.equal(opened.at(-1)?.card,undefined)
  }finally{ f.dispose() }
})

test('comparison aligns sparse fields by label and respects presentation, units and missing data', async () => {
  const f=fixture(async (_,opts)=>{
    const items=[
      { name:'첫째', metrics:[{label:'목표',value:12,unit:'개'},{label:'실적',value:0,unit:'개'}] },
      { name:'둘째', metrics:[{label:'실적',value:40,unit:'개'},{label:'목표',value:'1,000',unit:'개'}] },
      { name:'셋째', metrics:[{label:'무게',value:8,unit:'kg'}] }
    ]
    for(const extra of [{}, {presentation:'table'}, {display:'utilization_donuts'}, {items:[{name:'중복',metrics:[{label:'값'},{label:'값'}]}]},{items:[{name:'제외',metrics:[{label:'값',value:8,unit:'<img>'}]}]}])
      opts.onEvent({type:'card',payload:{type:'comparison',items,...extra}})
    opts.onEvent({type:'done',payload:{status:'ok'}})
    return {outcome:'done'}
  })
  await f.bridge.chat(detail)
  const {omitted,tables}=JSON.parse(f.events.at(-1).preview)
  assert.equal(omitted,true)
  assert.equal(tables.length,3)
  assert.deepEqual(tables.map(t=>t.comparison),[true,undefined,undefined])
  assert.deepEqual(tables[0].headers,['구분','목표','실적','무게'])
  assert.deepEqual(tables[0].rows,[['첫째','12개','0개','—'],['둘째','1,000개','40개','—'],['셋째','—','—','8 kg']])
})

test('issue summaries retain order and a sealed, bounded prefix when a full card is oversized',async()=>{
  const f=desktop({stream:async(_,opts)=>{
    opts.onEvent({type:'card',payload:{type:'issues',title:'Open Issue 목록',count:'23건',more:3,items:Array.from({length:20},(_,i)=>({
      no:'NCR-'+i,title:'품질'.repeat(175),reason:'현'.repeat(600),meta:'분'.repeat(240),sub:'품'.repeat(400),raw:'private',photo:'javascript:alert(1)'
    }))}})
    return {outcome:'done'}
  }})
  await flush()
  f.send('factor:chat',{...detail,binding:f.binding()})
  await untilTerminal(f.events)
  const end=f.events.at(-1)
  assert.ok(Buffer.byteLength(end.preview)<=65536)
  assert.doesNotMatch(end.preview,/private|javascript/)
  const p=JSON.parse(end.preview)
  assert.ok(p.omitted)
  const card=p.cards[0].card
  assert.equal(card.type,'issues')
  assert.ok(card.items.length>1 && card.items.length<20)
  assert.equal(card.more,23-card.items.length)
  assert.equal(card.more_text,'외 '+card.more+'건')
  for(const [i,item] of card.items.entries())assert.equal(item.no,'NCR-'+i)
  const {createHash}=await import('node:crypto')
  assert.equal(end.seal,createHash('sha256').update(JSON.stringify([...end.snapshot,end.preview])).digest('hex'))
})
