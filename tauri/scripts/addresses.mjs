// Browser + Node. Keep in sync with src-tauri/src/network.rs via addresses.json.
// Messages never echo a value because users sometimes paste a signed URL or credentials.
export class EndpointError extends Error {}

export function address(value, prefix = false) {
  if (value === undefined || value === null || value === '') return null
  const invalid = () =>
    new EndpointError('HTTPS 주소의 도메인과 포트를 확인하세요.')
  if (typeof value !== 'string') throw invalid()
  const raw = value.replace(/^[ \t\n\f\r]+|[ \t\n\f\r]+$/g, '')
  if (raw.length > 512) throw new EndpointError('주소는 512자까지 입력하세요.')
  if (!/^https:\/\/[^/]/.test(raw))
    throw new EndpointError('https://로 시작하는 HTTPS 주소를 입력하세요.')
  if (/[?#@\\%]/.test(raw))
    throw new EndpointError(
      '계정, 비밀번호, 서명 또는 쿼리가 없는 기본 주소를 입력하세요.',
    )
  if (!/^[\x21-\x7e]+$/.test(raw))
    throw new EndpointError(
      '공백 없이 영문 주소를 사용하세요. 한글 도메인은 퓨니코드로 입력하세요.',
    )
  if (raw.includes('..') || raw.includes('*')) throw invalid()
  const valueWithoutSlash = raw.replace(/\/+$/, '')
  let parsed
  try {
    parsed = new URL(valueWithoutSlash)
  } catch {
    throw invalid()
  }
  if (
    parsed.protocol !== 'https:' ||
    !parsed.hostname ||
    parsed.port === '0' ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    parsed.hostname.endsWith('.') ||
    ['tauri.localhost', 'ipc.localhost'].includes(parsed.hostname)
  )
    throw invalid()
  if (parsed.pathname.includes('/api/chat/v2/stream'))
    throw new EndpointError(
      '채팅 주소는 /api/chat/v2/stream 앞까지만 입력하세요.',
    )
  if (parsed.pathname.includes('/api/reports/v1'))
    throw new EndpointError(
      '보고서 주소는 /api/reports/v1 앞까지만 입력하세요.',
    )
  if (!prefix && parsed.pathname !== '/')
    throw new EndpointError(
      'https://도메인 또는 https://도메인:포트까지만 입력하세요.',
    )
  if (!/^[\w./-]+$/.test(parsed.pathname))
    throw new EndpointError(
      '주소의 경로에는 영문, 숫자, /, _, -, .만 사용할 수 있습니다.',
    )
  const normalized = parsed.href.replace(/\/+$/, '')
  if (normalized.length > 512)
    throw new EndpointError('주소는 512자까지 입력하세요.')
  return normalized
}

export const fields = ['api', 'chat', 'storage']
export const names = {
  api: '보고서 API',
  chat: '채팅 API',
  storage: '파일 스토리지',
}

export function validate(fieldsInput) {
  const errors = {}
  const values = {}
  for (const key of fields) {
    try {
      const value = address(fieldsInput[key], key === 'chat')
      if (!value && key !== 'storage')
        throw new EndpointError('HTTPS 주소를 입력하세요.')
      values[key] = value
    } catch (err) {
      errors[key] = err.message
    }
  }
  return { errors, values: Object.keys(errors).length ? null : values }
}

export function parseAddresses(text) {
  const invalid =
    'api, chat과 선택 항목 storage만 들어 있는 HTTPS 주소 설정을 확인하세요.'
  if (typeof text !== 'string' || text.length > 6400)
    throw new EndpointError(invalid)
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new EndpointError(invalid)
  }
  if (
    !data ||
    Array.isArray(data) ||
    typeof data !== 'object' ||
    Object.keys(data).some((k) => !fields.includes(k))
  )
    throw new EndpointError(invalid)
  const { values, errors } = validate(data)
  const bad = fields.find((k) => errors[k])
  if (bad)
    throw new EndpointError(names[bad] + ' 주소를 확인하세요. ' + errors[bad])
  return values
}
