import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { root } from './report.mjs'

const read = (name) =>
  readFileSync(new URL(name, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const sections = new Map([
  ['시작', 'start'],
  ['업무 답변 확인', 'answers'],
  ['서버 담당자 확인 사항', 'server'],
  ['진단 결과 해석', 'checks'],
  ['현장 검증표', 'field'],
  ['플러그인 계정과 MCP 도구', 'mcp'],
])

// The printable guide and the interactive checklist have the same source.
// Only the public release version and build ID enter the offline hand-off.
export function fieldGuide(
  manifest,
  source = read('../docs/서한-내부검증.md'),
) {
  const { version, buildId, track, verification } = manifest
  if (
    track !== 'seohan' ||
    verification !== true ||
    !/^\d+\.\d+\.\d+$/.test(version) ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(buildId) ||
    !source.startsWith('# FACTOR Seohan Verify ' + version + ' · ')
  )
    throw Error('Guide version or verification build mismatch')
  const md = createRequire(join(root, 'package.json'))('markdown-it')({
    html: false,
  })
  const [heading, ...chunks] = source.trim().split(/^## /m)
  const intro = md.render(heading.slice(heading.indexOf('\n')))
  const found = new Set()
  const body = chunks
    .map((chunk) => {
      const [name, ...lines] = chunk.trim().split('\n')
      const id = sections.get(name)
      if (!id || found.has(id))
        throw Error('Unknown or duplicated guide section: ' + name)
      found.add(id)
      let html = md.render(lines.join('\n'))
      if (id === 'field') {
        const count = lines.filter((l) => l.startsWith('| ☐ |')).length
        if (
          !count ||
          html.split('<td>☐</td>').length !== count + 1 ||
          html.split('<td>').length !== count * 3 + 1
        )
          throw Error('Unexpected checklist format')
        html =
          '<div id="actions" hidden><div class="counter"><strong id="totals" role="status"></strong><progress id="progress" max="' +
          count +
          '" value="0" aria-label="기록한 항목 수"></progress></div><div class="tools"><button type="button" id="save">결과 저장</button><button type="button" id="print">인쇄</button><button type="button" id="reset">표 비우기</button></div></div>' +
          '<div id="confirm" hidden><p>선택한 상태를 모두 지울까요? 이 페이지에서만 지워집니다.</p><button id="keep">취소</button> <button id="clear">모두 지우기</button></div>' +
          '<p class="hint">확인한 항목만 표시하세요. 결과 파일에는 버전과 빌드 번호, 기록 시각, 시험 이름과 선택한 상태만 담깁니다.</p>' +
          html
      }
      return (
        '<section id="' + id + '"><h2>' + name + '</h2>' + html + '</section>'
      )
    })
    .join('\n')
  if (found.size !== sections.size) throw Error('Incomplete field guide')
  const template = read('./field-guide.html')
  const code = template.match(/<script>([\s\S]+?)<\/script>/)[1]
  const hash = createHash('sha256').update(code).digest('base64')
  const logo = readFileSync(new URL('../favicon.png', import.meta.url)).toString('base64')
  const slots = { version, buildId, hash, intro, body, logo }
  return template.replace(/\{\{(\w+)\}\}/g, (_, name) => slots[name])
}
