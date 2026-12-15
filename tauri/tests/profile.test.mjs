import assert from 'node:assert/strict'
import {
  EndpointError,
  parseAddresses,
  validate,
} from '../scripts/addresses.mjs'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { loadProfile, config, address } from '../scripts/profile.mjs'

test('Two independent application identities and auth modes', () => {
  const s = loadProfile('seohan', {}),
    c = loadProfile('cloud', {})
  assert.notEqual(s.identifier, c.identifier)
  assert.notEqual(s.product, c.product)
  assert.equal(s.mode, 'on_prem')
  assert.equal(s.auth, 'groupware')
  assert.equal(c.mode, 'multi_tenant')
  assert.equal(c.auth, 'oauth')
  assert.throws(() => loadProfile('cloud', { api: 'https://example.com' }))
  assert.throws(() => loadProfile('seohan', { auth: 'anonymous' }))
  assert.throws(() => loadProfile('other'))
})

test('Build and native endpoint rules share acceptance and normalization cases', () => {
  assert.equal(
    address('  https://REPORT.intra:8443///  ', false),
    'https://report.intra:8443',
  )
  assert.equal(
    address('https://gateway.intra/chat-api/', true),
    'https://gateway.intra/chat-api',
  )
  for (const value of [
    'HTTPS://a',
    'https://a/api/reports/v1',
    'https://a/api/chat/v2/stream',
    'https://a/../b',
    'https://a/%61',
    'https://ipc.localhost',
    'https://a/a\u0001b',
    'https://a/' + 'x'.repeat(503),
    false,
    1,
  ]) {
    assert.throws(() => address(value, true), String(value))
  }
  assert.equal(address('', false), null)
})
test('Shared address fixture gives the same verdicts as the native endpoint rule', () => {
  const cases = JSON.parse(
    readFileSync(new URL('./fixtures/addresses.json', import.meta.url), 'utf8'),
  )
  assert(cases.accept.length >= 8 && cases.reject.length >= 30)
  for (const c of cases.accept)
    assert.equal(address(c.input, c.prefix), c.output, JSON.stringify(c))
  for (const c of cases.reject)
    assert.throws(
      () => address(c.input, c.prefix),
      EndpointError,
      JSON.stringify(c),
    )
})
test('Settings and pasted JSON use the same validator and never echo a rejected value', () => {
  const input = {
    api: 'https://REPORT.intra:443/',
    chat: 'https://gateway.local/chat-api///',
  }
  const expected = {
    api: 'https://report.intra',
    chat: 'https://gateway.local/chat-api',
    storage: null,
  }
  assert.deepEqual(parseAddresses(JSON.stringify(input)), expected)
  assert.deepEqual(validate(input).values, expected)
  for (const bad of [
    null,
    [],
    { api: null },
    { ...input, secret: 'sensitive' },
    { ...input, storage: 77 },
    { ...input, api: 'https://report.intra?key=sensitive' },
    { ...input, chat: 'https://example.com/api/reports/v1' },
    { ...input, storage: 'https://storage.intra/files' },
    { ...input, api: 'https://sensitive@report.com' },
  ])
    assert.throws(
      () => parseAddresses(JSON.stringify(bad)),
      (e) => e instanceof EndpointError && !e.message.includes('sensitive'),
    )
  assert.throws(
    () => parseAddresses('sensitive'),
    (e) => e instanceof EndpointError && !e.message.includes('sensitive'),
  )
  const { errors, values } = validate({
    api: 'https://api.intra/api/reports/v1',
    chat: 'http://x',
    storage: 'https://x/signed',
  })
  assert.deepEqual(Object.keys(errors), ['api', 'chat', 'storage'])
  assert.equal(values, null)
  assert.match(errors.api, /reports/)
  assert.match(errors.chat, /HTTPS/)
})
test('Network access is limited to configured HTTPS origins', () => {
  const p = loadProfile('seohan', {
    api: 'https://report.intra:9000/',
    chat: 'https://gateway.intra/chat-api/',
    storage: 'https://files.intra',
  })
  assert.equal(p.api, 'https://report.intra:9000')
  assert.equal(p.chat, 'https://gateway.intra/chat-api')
  const csp = config(p).app.security.csp
  assert.match(csp, /https:\/\/gateway.intra /)
  assert(!csp.includes('chat-api'))
  assert(!csp.includes('unsafe-eval'))
  assert(!csp.includes('https://*'))
  assert(!config(loadProfile('cloud', {})).app.security.csp.includes('intra'))
})
test('Prevent partial profiles, credentials and unexpected fields', () => {
  for (const api of [
    'file:///C:/',
    'http://foo',
    'https://me:pass@host',
    'https://example.intra?token=demo',
    'https://foo/a',
    'https://*.intra',
  ]) {
    assert.throws(
      () => loadProfile('seohan', { api, chat: 'https://gateway.intra' }),
      api,
    )
  }
  assert.throws(() => loadProfile('seohan', { api: 'https://gateway.intra' }))
  assert.throws(() => loadProfile('seohan', { policyKey: '1234' }))
  assert.throws(() =>
    loadProfile('seohan', { approved: [{ name: 'unsigned' }] }),
  )
})
