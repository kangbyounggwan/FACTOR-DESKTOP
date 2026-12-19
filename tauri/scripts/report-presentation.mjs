import { photoAddress } from '../src/legacy-schema.mjs'

// Presentation-only additions to the inert, already sanitized preview.
// Neither a table, a caption nor model prose can authorize a network read.
function node(name, text, style) {
  const el = document.createElement(name)
  if (text) el.textContent = text
  if (style) el.style.cssText = style
  return el
}
const clean = (v) => v.textContent.trim().replace(/\s+/gu, '')
const dimension =
  /^(?:품번|항목|검사항목|판정|판정결과|검사결과|근무조|분류|구분|item_no)$/iu
const measure =
  /^(?:(?:생산)?(?:계획|목표|실적)(?:량|수량)?|건수|검사건수|NG건수|target_qty|actual_qty)(?:\((?:개|건|ea)\))?$/iu
const dateLike =
  /(?:누계|누적|전체기간|작업일|당일|일별|월별|월간|월집계|기간|20\d\d[.년/-]|\d월)/u
function bars(table) {
  const header = table.tHead?.rows
  const body = table.tBodies
  if (
    header?.length !== 1 ||
    body.length !== 1 ||
    body[0].rows.length > 13 ||
    table.querySelector('[rowspan],[colspan],table')
  )
    return
  const names = [...header[0].cells].map(clean)
  const labels = names.flatMap((name, i) => (dimension.test(name) ? [i] : []))
  const numeric = names.flatMap((name, i) => (measure.test(name) ? [i] : []))
  if (
    !labels.length ||
    !numeric.length ||
    numeric.length > 2 ||
    names.some((n) => dateLike.test(n))
  )
    return
  const index = numeric[0],
    points = []
  let unit
  for (const tr of body[0].rows) {
    if (tr.cells.length !== names.length) return
    if (
      tr.classList.contains('r-total') ||
      /^(?:소계|총계|합계|전체|총합)$/u.test(clean(tr.cells[0]))
    )
      continue
    const label = labels.map((i) => tr.cells[i].textContent.trim()).join(' · ')
    if (
      !label ||
      label.length > 70 ||
      dateLike.test(label) ||
      points.some((p) => p.label === label)
    )
      return
    const text = tr.cells[index].textContent.trim()
    if (/^(?:미확인|미집계|—|-|–)$/u.test(text)) {
      points.push({ label, text })
      continue
    }
    const m = text.match(
      /^((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,3})?)\s*(건|개|ea)?$/iu,
    )
    if (!m || m[1].length > 17 || (unit !== undefined && unit !== (m[2] || '')))
      return
    unit = m[2] || ''
    const value = Number(m[1].replaceAll(',', ''))
    if (!Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER) return
    points.push({ label, text, value })
  }
  const max = Math.max(0, ...points.map((p) => p.value ?? 0))
  if (!max || points.length > 12) return
  const figure = node(
    'figure',
    null,
    'margin:10px 0 14px;padding:10px 12px;border:1px solid #dde3eb;border-radius:8px;break-inside:avoid;color:#263958;font-size:12px;line-height:1.5',
  )
  figure.className = 'factor-table-bars'
  figure.append(
    node(
      'figcaption',
      header[0].cells[index].textContent.trim() + ' · 위 표의 표시값 기준',
      'font-weight:600;margin:0 0 6px',
    ),
  )
  for (const { label, text, value } of points) {
    const row = node(
      'div',
      null,
      'display:grid;grid-template-columns:minmax(0,32%) minmax(20px,1fr) minmax(0,22%);align-items:center;gap:8px;overflow-wrap:anywhere;padding:2px 0',
    )
    const track = node(
      'span',
      null,
      'display:block;background:#f2f5fa;print-color-adjust:exact',
    )
    track.setAttribute('aria-hidden', 'true')
    const fill = node(
      'span',
      null,
      'display:block;height:9px;border-radius:2px;background:#386dcc',
    )
    if (value === undefined) {
      fill.style.cssText =
        'display:block;height:0;border-top:1px dashed #9da9bc'
    } else fill.style.width = String((100 * value) / max) + '%'
    track.append(fill)
    row.append(
      node('span', label),
      track,
      node(
        'strong',
        text,
        'text-align:right;font-variant-numeric:tabular-nums',
      ),
    )
    figure.append(row)
  }
  return figure
}
export function enhanceDocument(root) {
  for (const note of root.querySelectorAll('.r-frag .gnote')) {
    if (/^합계 줄 없음.*total\s*=\s*['"]sum['"]/u.test(note.textContent.trim()))
      note.textContent = '행이 서로 겹칠 수 있어 합계를 표시하지 않았습니다.'
  }
  for (const cell of root.querySelectorAll('.r-frag :is(td,th,.oi-sub)')) {
    if (!cell.children.length && /<br\s*\/?>/iu.test(cell.textContent)) {
      cell.textContent = cell.textContent.replace(/<br\s*\/?>/giu, '\n')
      cell.style.whiteSpace = 'pre-line'
    }
  }
  let remaining = 8
  for (const section of root.querySelectorAll('.section')) {
    if (section.querySelector('svg,.hbars,.factor-table-bars')) continue
    for (const table of section.querySelectorAll('.r-frag > table')) {
      const figure = bars(table)
      if (!figure) continue
      table.after(figure)
      if (!--remaining) return
      break
    }
  }
}

// Keep the URL in the parent only. An untrusted document cannot insert
// these indices, since its data-* attributes were stripped first.
export function queuePhoto(img, source, photos) {
  const row = img.closest('.r-frag > table > tbody > tr')
  if (
    !row ||
    !img.closest('td') ||
    img.closest('td') !== row.cells[0] ||
    row.closest('table').tHead?.rows[0]?.cells[0]?.textContent.trim() !== '사진'
  )
    return
  const slot = node('span', '사진 미확인', 'font-size:11px;color:#666')
  img.replaceWith(slot)
  const address = photoAddress(source)
  if (!address || !photos || photos.length >= 12) return
  slot.dataset.factorPhoto = String(photos.length)
  slot.textContent = '사진 확인 중'
  photos.push({ address, caption: (img.alt || '현상 사진').slice(0, 160) })
}

export async function loadPhotos(doc, photos, readPhoto, current) {
  let next = 0,
    total = 0,
    loaded = 0
  async function worker() {
    while (current() && next < photos.length) {
      const i = next++
      const slot = doc.querySelector('[data-factor-photo="' + i + '"]')
      if (!slot) continue
      try {
        const { address, caption } = photos[i]
        const bytes = await readPhoto(address)
        if (!current()) return
        if (
          !(bytes instanceof ArrayBuffer) ||
          !bytes.byteLength ||
          bytes.byteLength > 1024 * 1024 ||
          (total += bytes.byteLength) > 6 * 1024 * 1024
        )
          throw Error('size')
        // Native verifies the host, current login, exact received address,
        // content type and raster signature. The frame permits data: only.
        const type = {
          255: 'image/jpeg',
          137: 'image/png',
          71: 'image/gif',
          82: 'image/webp',
        }[new Uint8Array(bytes)[0]]
        if (!type) throw Error('unsupported')
        const src = await new Promise((resolve, reject) => {
          const r = new FileReader()
          r.onload = () => resolve(r.result)
          r.onerror = reject
          r.readAsDataURL(new Blob([bytes], { type }))
        })
        if (!current()) return
        const image = doc.createElement('img')
        image.alt = caption
        image.style.cssText =
          'display:block;width:84px;max-width:100%;height:auto;object-fit:contain;border-radius:4px'
        image.src = src
        await image.decode()
        if (!current()) return
        if (
          !image.naturalWidth ||
          !image.naturalHeight ||
          image.naturalWidth * image.naturalHeight > 40000000
        )
          throw Error('size')
        slot.replaceWith(image)
        loaded++
      } catch {
        if (current()) slot.textContent = '사진 미확인'
      }
    }
  }
  await Promise.all([worker(), worker(), worker()])
  return loaded
}
