import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import * as vue from 'vue'
import ts from 'typescript'

const api = {}
const diagnostics = {}
const source = readFileSync(
  new URL('../src/diagnostics.ts', import.meta.url),
  'utf8',
)
const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
  },
})
Function(
  'require',
  'exports',
  outputText,
)(
  (id) => ({ './api': api, vue, '../package.json': { version: '0.3.0' } })[id],
  diagnostics,
)
const { checks, supportText, explanation, useDiagnostics } = diagnostics
const date = '2026-12-13T10:00:00.000Z'
function success() {
  return Object.fromEntries(
    checks.map(({ key }) => [
      key,
      {
        status: key === 'methods' ? 200 : 204,
        preflight: key !== 'methods',
        ok: true,
        code: 'ok',
        elapsedMs: 15,
        response: 'private-response',
        token: 'secret',
        url: 'https://internal.invalid',
      },
    ]),
  )
}
const verify = {
  identifier: 'seohan.verify',
  track: 'seohan',
  api: 'https://a.intra',
  chat: 'https://chat.intra/chat-api',
  storage: null,
}
test('site readiness separates server availability, authentication and model configuration', async () => {
  const results = success()
  for(const item of Object.values(results)) Object.assign(item, {preflight:false,status:200})
  results.site=true
  Object.assign(results.chat,{ok:false,code:'modelMissing'})
  Object.assign(results.ticket,{ok:false,code:'ticketMissing'})
  const site = diagnostics.checksFor(true)
  assert.match(explanation(results.chat,site.find(x=>x.key==='chat')),/ANTHROPIC_API_KEY/)
  assert.match(explanation(results.ticket,site.find(x=>x.key==='ticket')),/CHAT_SSO_SECRET/)
  const summary=supportText({results,date},true)
  assert.match(summary,/modelMissing/)
  assert.match(summary,/ticketMissing/)
  assert.match(summary,/\/report\/rapi\/api\/reports\/v1\/auth\/methods/)
  assert.doesNotMatch(summary,/OPTIONS|Bearer|private-response|internal.invalid|secret/)
  api.diagnose=async()=>results
  const correct=useDiagnostics(vue.ref({...verify,site:true}))
  await correct.run()
  assert.equal(correct.report.results.chat.code,'modelMissing')
  const wrong=useDiagnostics(vue.ref({...verify,site:false}))
  await wrong.run()
  assert.equal(wrong.report,null)
})
test('Safe support summary is closed over fixed paths and reason codes', () => {
  const results = success()
  results.ticket = { ...results.ticket, status: 403, ok: false, code: 'http' }
  const text = supportText({ results, date }, true)
  assert.equal(checks.length, 5)
  assert.match(text, /403/)
  assert.match(text, /OPTIONS \(GET\) \| \/api\/reports\/v1\/auth\/chat-token/)
  assert.match(text, /OPTIONS \(POST\) \| \/api\/chat\/v2\/stream/)
  assert.match(text, /200 \| ok \| 15 ms/)
  assert.doesNotMatch(text, /private-response|secret|internal\.invalid/)
  for (const change of [
    { elapsedMs: 'secret' },
    { elapsedMs: -1 },
    { code: 'private-response' },
    { code: ['ok'] },
    { status: 'token' },
    { ok: true },
    { preflight: null },
  ]) {
    const bad = { ...results, ticket: { ...results.ticket, ...change } }
    assert.throws(() => supportText({ results: bad, date }, true), /형식/)
  }
})
test('Diagnosis explains redirects, login method and per-route CORS failures', () => {
  const login = checks.find((x) => x.key === 'login')
  assert.match(
    explanation({ ok: false, code: 'headers' }, login),
    /Content-Type/,
  )
  assert.doesNotMatch(
    explanation({ ok: false, code: 'headers' }, login),
    /Authorization/,
  )
  assert.match(
    explanation(
      { ok: false, code: 'headers' },
      checks.find((x) => x.key === 'ticket'),
    ),
    /Authorization/,
  )
  for (const [code, status, reason] of [
    ['http', 403, /OPTIONS/],
    ['http', 404, /경로/],
    ['http', 429, /잠시/],
    ['http', 502, /서버/],
    ['redirect', 302, /최종/],
    ['wildcard', 200, /출처/],
    ['origin', 204, /tauri.localhost/],
    ['groupware', 200, /그룹웨어/],
    ['timeout', null, /8초/],
  ]) {
    assert.match(
      explanation({ ok: false, code, status, preflight: true }, login),
      reason,
    )
  }
})
test('A new destination discards late diagnostics, including an A to B to A change', async () => {
  const p = vue.ref({ ...verify })
  const s = useDiagnostics(p)
  let starts = 0,
    finish
  api.diagnose = () =>
    new Promise((resolve) => {
      starts++
      finish = resolve
    })
  const old = s.run()
  await s.run()
  assert.equal(starts, 1)
  p.value = { ...verify, api: 'https://other.intra' }
  p.value = { ...verify }
  const first = finish
  const active = s.run()
  first(success())
  await old
  assert.equal(s.busy, true)
  assert.equal(s.report, null)
  finish(success())
  await active
  assert.equal(s.busy, false)
  assert.equal(s.report.results.report.status, 204)
  const report = s.report
  p.value = { ...verify, approved: [{ name: 'tools' }] }
  assert.equal(s.report, report)
  p.value.storage = 'https://storage.intra'
  assert.equal(s.report, null)
  p.value = { ...verify, track: 'cloud' }
  await s.run()
  p.value = { ...verify, api: null }
  await s.run()
  assert.equal(starts, 2)
})
test('fixed site keeps rows during a retry and drops an obsolete or failed report', async () => {
  const site = success()
  for (const item of Object.values(site)) Object.assign(item, { preflight: false, status: 200 })
  site.site = true
  const p = vue.ref({ ...verify, site: true })
  const s = useDiagnostics(p)
  api.diagnose = async () => site
  await s.run()
  const prior = s.report
  assert.ok(prior)
  let deliver
  api.diagnose = () => new Promise(resolve => { deliver = resolve })
  const retry = s.run()
  assert.equal(s.report, prior)
  deliver({ ...site, site: 'true' })
  await retry
  assert.equal(s.report, null)
  assert.doesNotMatch(s.error, /주소|secret/)
  const stale = s.run()
  p.value = { ...verify, site: false }
  deliver(site)
  await stale
  assert.equal(s.report, null)
  assert.equal(s.error, '')
})
test('No connection success or raw exception when the reply is incomplete', async () => {
  const s = useDiagnostics(vue.ref({ ...verify }))
  for (const value of [
    null,
    { methods: success().methods },
    { ...success(), chat: { ...success().chat, status: 500 } },
    Error('secret'),
  ]) {
    api.diagnose = async () => {
      if (value instanceof Error) throw value
      return value
    }
    await s.run()
    assert.equal(s.report, null)
    assert.equal(s.busy, false)
    assert.match(s.error, /다시 시도/)
    assert.doesNotMatch(s.error, /secret/)
  }
})
