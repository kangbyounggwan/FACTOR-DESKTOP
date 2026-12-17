import { existsSync, readFileSync } from 'node:fs'
const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
import { address } from './addresses.mjs'
export { address }
// This is the only path-based report deployment. Manual profiles retain the
// origin-only rule and cannot grant the native transport to another server.
export function siteProfile(input = read('profiles/seohan.site.json')) {
  if (
    Object.keys(input).sort().join() !== 'api,chat,storage' ||
    input.api !== 'https://reports.example.invalid/report/rapi' ||
    input.chat !== 'https://reports.example.invalid/report/chat-api' ||
    input.storage !== 'https://files.example.invalid'
  ) throw Error('Unexpected Seohan gateway configuration')
  const p = loadProfile('seohan', { ...input, api: new URL(input.api).origin })
  return { ...p, api: input.api, site: true }
}
export function loadProfile(track, override) {
  if (!['seohan', 'cloud'].includes(track)) throw Error('Unknown deployment')
  const profile = read('profiles/' + track + '.json')
  const file = 'profiles/' + track + '.local.json'
  const input = override ?? (existsSync(file) ? read(file) : {})
  if (
    Object.keys(input).some(
      (k) =>
        ![
          'api',
          'chat',
          'anomaly',
          'approved',
          'policyKey',
          'storage',
        ].includes(k),
    )
  )
    throw Error('허용되지 않은 설정')
  if (track === 'cloud' && Object.keys(input).length)
    throw Error('Cloud 인증은 아직 준비 중입니다.')
  for (const k of ['api', 'chat', 'anomaly', 'storage'])
    profile[k] = address(input[k], k === 'chat')
  if (!!profile.api !== !!profile.chat)
    throw Error('API와 채팅 주소를 함께 설정하세요.')
  profile.approved = input.approved ?? []
  if (!Array.isArray(profile.approved) || profile.approved.length)
    throw Error(
      'External servers require a signed mcp-policy.json, not an embedded list',
    )
  profile.policyKey = input.policyKey ?? null
  if (profile.policyKey !== null && !/^[a-f0-9]{64}$/.test(profile.policyKey))
    throw Error('공개키 형식 오류')
  return profile
}
export function config(p) {
  const origins = [
    ...new Set(
      // Loopback belongs exclusively to the native bridge, never the webview.
      [p.api, p.chat, p.anomaly, p.storage]
        .filter((v) => v && new URL(v).protocol === 'https:')
        .map((v) => new URL(v).origin),
    ),
  ]
  const extra = origins.join(' ')
  const csp =
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost https://ipc.localhost " +
    extra +
    "; img-src 'self' data: blob: " +
    extra +
    "; frame-src 'self' blob:; media-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'"
  return {
    identifier: p.identifier,
    productName: p.product,
    app: { security: { csp } },
  }
}
