import { redactReportWords } from './report-words.mjs'
import { answerBlocks } from '../src/answer-tables.mjs'
import { enhanceDocument, queuePhoto, loadPhotos } from './report-presentation.mjs'
// Kept entirely in the authenticated report webview. The workspace receives a
// document ID and inert labels, never cookies, HTML or an arbitrary URL.
const documentPolicy = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; object-src 'none'"
// Keep a short Report section (heading, source, table and bars) on one
// printed sheet. Browsers can still fragment sections larger than a page.
// Pretendard's tabular figures in a WebView2 PDF can be encoded as private-use
// characters. Keep printed dates and measurements searchable and copyable.
// Applied only to the isolated preview. The save payload shares the public wording, without print layout.
const printLayout = '<style>.r-answer table.factor-answer-table{border-collapse:collapse;width:100%;margin:10px 0;table-layout:fixed;overflow-wrap:anywhere}.r-answer .factor-answer-table :is(th,td){padding:7px 10px;border:1px solid #d8dee9;text-align:left;white-space:normal}.r-answer .factor-answer-table thead th{background:#1c2c49;color:#fff}.r-answer .factor-answer-table tbody th{font-weight:500;color:#1c2c49;background:#f4f6fa}@media print{.page,.page th,.page td{font-variant-numeric:normal}.page .section{break-inside:avoid-page}.page .section>h2,.page .section>.subcap,.page .cap{break-after:avoid-page}.page .section tr{break-inside:avoid-page}}</style>'
const tags = new Set('style section article main header footer aside div span p dl dt dd h1 h2 h3 h4 h5 h6 small b strong i em br hr sub sup code pre blockquote ol ul li table caption thead tbody tfoot tr th td col colgroup figure figcaption time img svg title desc g path rect line polyline polygon text tspan circle ellipse'.split(' '))
const attributes = new Set('class style title colspan rowspan align scope span role aria-label aria-hidden alt viewbox d transform x y x1 x2 y1 y2 cx cy r rx ry points width height fill fill-opacity opacity stroke stroke-linecap stroke-width stroke-dasharray text-anchor font-family font-size font-weight dy dx dominant-baseline'.split(' '))

// The legacy report writes each line of model prose as a separate <p>.
// Rebuild only complete runs inside answer fragments, from text nodes in
// the sanitized copy. The save payload does not include these added tables.
function layoutAnswerTables(root) {
  let budget = 100
  function replace(lines) {
    if (lines.length < 3 || lines.length > budget+2) return
    const blocks = answerBlocks(lines.map(p=>p.textContent).join('\n'))
    const value = blocks[0]
    if (blocks.length !== 1 || !value || typeof value === 'string') return
    const table = make('table')
    table.className = 'factor-answer-table'
    table.setAttribute('aria-label',value.title)
    function addRow(parent, cells, head) {
      const tr = make('tr')
      cells.forEach((cell,i)=>{
        const col = make(head || i===0 ? 'th' : 'td',cell)
        if(head || i===0) col.scope = head ? 'col' : 'row'
        tr.append(col)
      })
      parent.append(tr)
    }
    const header = make('thead'), body = make('tbody')
    addRow(header,value.headers,true)
    for (const row of value.rows) addRow(body,row,false)
    table.append(header,body)
    lines[0].before(table)
    for(const p of lines) p.remove()
    budget -= value.rows.length
  }
  for (const answer of root.querySelectorAll('.r-frag.r-answer')) {
    let lines = []
    for (const child of [...answer.childNodes]) {
      if (child.nodeType===3 && !child.textContent.trim()) continue
      if (child.localName==='p' && !child.attributes.length &&
          [...child.children].every(el=>['b','strong','em','i'].includes(el.localName) && !el.children.length) &&
          child.textContent.includes('|') && !/[\r\n]/.test(child.textContent)) {
        lines.push(child)
      } else {
        replace(lines)
        lines = []
      }
    }
    replace(lines)
    if (!budget) break
  }
}
export function printableReport(html, photos) {
  if (typeof html !== 'string' || !html.trim()) throw Error('empty document')
  if (html.length > 16*1024*1024 ||
      new TextEncoder().encode(html).length > 16*1024*1024) throw Error('document size')
  // Inert template so even the first parse cannot download remote resources.
  const template = document.createElement('template')
  template.innerHTML = html
  if (template.content.querySelector('input[type="password"]')) throw Error('unexpected login page')
  const elements = template.content.querySelectorAll('*')
  if(elements.length>100000) throw Error('document nodes')
  for(const el of elements) {
    const tag=el.localName.toLowerCase()
    if(!tags.has(tag) || !['http://www.w3.org/1999/xhtml','http://www.w3.org/2000/svg'].includes(el.namespaceURI)) {
      el.remove()
      continue
    }
    const photo=tag==='img'?el.getAttribute('src'):null
    for (const a of [...el.attributes]) {
      if(tag==='img' && a.name==='src' && /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/]+=*$/i.test(a.value)) continue
      if (!attributes.has(a.name.toLowerCase()) || a.namespaceURI || /url\s*\(|@import|javascript:/i.test(a.value)) el.removeAttributeNode(a)
    }
    if(photo && !el.hasAttribute('src')) queuePhoto(el,photo,photos)
    if(tag==='style' && /<|@import|url\s*\(|javascript:/i.test(el.textContent)) el.remove()
  }
  redactReportWords(template.content)
  layoutAnswerTables(template.content)
  enhanceDocument(template.content)
  if (!template.content.querySelector('img,svg')) {
    const text = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT)
    let visible = false
    while (text.nextNode()) {
      if (!text.currentNode.parentElement?.closest('style') && text.currentNode.textContent.trim()) {
        visible = true
        break
      }
    }
    if (!visible) throw Error('empty document')
  }
  return '<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+documentPolicy+'">'+printLayout+'</head><body>'+template.innerHTML+'</body></html>'
}

function make(tag,text,css) {
  const el=document.createElement(tag)
  if(text) el.textContent=text
  if(css) el.style.cssText=css
  return el
}

// Only fixed explanations reach the UI. Never include the response body,
// a document id, errors from the network stack, or an authentication header.
export function documentFailure(error, stage) {
  if (stage === 'timeout') return '보고서 응답 시간이 초과됐습니다. 본문을 다시 불러오세요.'
  if (stage === 'frame') return '보고서 본문을 받았지만 미리보기를 열지 못했습니다.'
  if (stage === 'preview') {
    if (error?.message === 'unexpected login page') return '보고서 대신 로그인 화면을 받았습니다. 사내 로그인 상태를 확인하세요.'
    if (error?.message === 'document size' || error?.message === 'document nodes') return '보고서가 너무 커서 이 창에서 미리볼 수 없습니다.'
    return '보고서 본문이 비어 있거나 표시할 수 없는 형식입니다.'
  }
  if (error?.ticketFailure === 'timeout') return '보고서 조회를 위한 인증 시간이 초과됐습니다.'
  const code = error?.status
  if (code === 401) return '보고서 조회 인증이 거부됐습니다(401). 다시 시도한 뒤에도 계속되면 사내 로그인 상태를 확인하세요.'
  if (code === 403) return '이 계정에는 보고서 조회 권한이 없습니다(403).'
  if (error?.ticketFailure) return '보고서 조회용 통행증을 받지 못했습니다. 사내 로그인과 서버 연결을 확인하세요.'
  if (code === 404 || code === 410) return '서버에서 보고서를 찾지 못했습니다.'
  if (code === 400) return '보고서 조회 주소를 확인할 수 없습니다.'
  if (code === 429) return '보고서 조회 요청이 많습니다. 잠시 후 다시 시도하세요(429).'
  if (Number.isInteger(code) && code >= 400 && code < 600) return '보고서 서버에서 본문을 받지 못했습니다(' + code + ').'
  return '보고서 본문을 가져오지 못했습니다. 리포트 서버 연결을 확인한 뒤 다시 시도하세요.'
}

export function createDocuments({fetchChatReportHtml,chatReportSaver,router,readPhoto}) {
  let active, stopRead
  function close() {
    const dialog=active
    active=null
    stopRead?.()
    stopRead=null
    if (!dialog) return
    dialog.close()
    dialog.remove()
  }
  async function open(card,current) {
    close()
    if (!current()) return
    const dialog=make('dialog',null,'position:fixed;inset:0;margin:auto;box-sizing:border-box;width:min(96vw,1060px);height:94vh;max-width:none;max-height:96vh;padding:0;border:1px solid #ddd;border-radius:14px;background:white;color:#18191c;box-shadow:0 12px 66px #0002')
    active=dialog
    const live=()=>active===dialog && dialog.open && current()
    dialog.dataset.testid='report-document'
    dialog.setAttribute('aria-label','대화 보고서')
    const layout=make('div',null,'height:100%;display:flex;flex-direction:column')
    const bar=make('div',null,'display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:12px 16px;border-bottom:1px solid #eee')
    const title=make('h2',card?.title||'대화 보고서','min-width:0;flex:1 1 200px;font-size:16px;line-height:1.5;overflow-wrap:anywhere;margin:0')
    bar.append(title)
    function button(key,label,handler) {
      const b=make('button',label,'font:inherit;font-size:14px;padding:8px 12px;border-radius:8px;border:1px solid #d8d9dc;background:#fff;cursor:pointer')
      b.type='button'
      b.dataset.testid='document-'+key
      b.onclick=handler
      bar.append(b)
      return b
    }
    const status=make('p',card?'보고서를 불러오고 있습니다.':'이 세션에서 보고서를 찾을 수 없습니다. 보고서 이력에서 확인해 주세요.','padding:8px 16px;margin:0;font-size:13px;line-height:1.6')
    status.setAttribute('role','status')
    const frame=make('iframe',null,'width:100%;min-height:0;flex:1;border:0')
    frame.title='보고서 본문'
    frame.setAttribute('sandbox','allow-same-origin allow-modals')
    frame.referrerPolicy='no-referrer'
    frame.hidden=true
    const print=button('print','인쇄 · PDF',()=>{
      if(!live() || frame.hidden) return
      try{frame.contentWindow.print()} catch {status.textContent='인쇄 창을 열 수 없습니다.'}
    })
    let run=null, original=null
    const save=button('save','이력에 저장',async()=>{
      if(!live() || !card || save.disabled) return
      save.disabled=true
      try {
        if(run) {
          await router.push({name:'run',params:{id:run}})
          if(live()) close()
          return
        }
        status.textContent='보고서 이력을 확인하고 있습니다.'
        const result=await chatReportSaver.ensure(card,card.conversationId,url=>{
          if(!live() || url!==card.url || original===null) throw Error('closed document')
          return original
        })
        if(!live()) return
        if(result?.state==='stale') return close()
        if(['saved','partial'].includes(result?.state) && result.runId) {
          run=result.runId
          status.textContent=result.state==='saved'?'보고서 이력에 저장됐습니다.':'이력에 저장됐습니다. 일부 항목은 상세 화면에서 확인해 주세요.'
          save.textContent='저장한 보고서 열기'
        } else {
          status.textContent=result?.state==='view_only'?'이 계정은 보고서를 조회만 할 수 있습니다.':result?.state==='gone'?'서버에서 보고서를 찾지 못했습니다.':'이력에 저장하지 못했습니다. 다시 시도해 주세요.'
          if(['view_only','gone'].includes(result?.state)) save.hidden=true
        }
      } catch {
        if(live()) status.textContent='보고서 이력에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.'
      } finally {
        if(live()) save.disabled=false
      }
    })
    save.disabled=print.disabled=true
    const retry=button('retry','다시 시도',()=>read(true))
    retry.hidden=true
    const dismiss=button('close','닫기',close)
    dismiss.autofocus=true
    dialog.onclose=()=>{if(active===dialog)close()}
    dialog.oncancel=e=>{e.preventDefault();close()}
    layout.append(bar,status,frame)
    dialog.append(layout)
    document.body.append(dialog)
    dialog.showModal()
    async function read(fresh) {
      if (!card || !live() || (fresh && retry.hidden)) return
      stopRead?.()
      const controller=new AbortController()
      let stage='fetch', finished=false
      const pending=()=>!finished && live()
      const timer=setTimeout(()=>fail(null,stage==='frame'?'frame':'timeout'),30000)
      function stop() {
        finished=true
        clearTimeout(timer)
        frame.onload=null
        controller.abort()
      }
      stopRead=stop
      function fail(error, phase) {
        if (!pending()) return
        stop()
        original=null
        frame.hidden=true
        frame.removeAttribute('srcdoc')
        print.disabled=save.disabled=true
        status.dataset.stage=phase
        status.textContent=documentFailure(error,phase)
        const retryable=phase==='timeout' || phase==='frame' ||
          (phase==='fetch' && ![400,403,404,410].includes(error?.status))
        retry.hidden=!retryable
        if (fresh && retryable && document.activeElement===dismiss) retry.focus()
      }
      if (fresh) dismiss.focus()
      retry.hidden=true
      status.dataset.stage='fetch'
      status.textContent='보고서를 불러오고 있습니다.'
      try {
        const html=await fetchChatReportHtml(card.url,{signal:controller.signal, fresh})
        if (!pending()) return
        stage='preview'
        const photos=[]
        const content=printableReport(html,readPhoto?photos:undefined)
        stage='frame'
        frame.onload=()=>{
          if (!pending()) return
          try {
            if (frame.contentDocument?.URL!=='about:srcdoc') return
            clearTimeout(timer)
            finished=true
            frame.onload=null
            original=html
            status.dataset.stage='ready'
            status.textContent='보고서를 열었습니다. 이력에 저장하려면 ‘이력에 저장’을 선택하세요.'
            save.disabled=print.disabled=false
            if(photos.length){
              const doc=frame.contentDocument
              const valid=()=>live() && !controller.signal.aborted && frame.contentDocument===doc
              const summary=make('span','사진 확인 중 · 표시된 사진만 인쇄','font-size:12px;color:#52565c')
              summary.setAttribute('role','status')
              summary.dataset.testid='document-photos'
              bar.insertBefore(summary,print)
              loadPhotos(doc,photos,readPhoto,valid).then(count=>{
                if(!valid()) return
                summary.textContent='현상 사진 '+count+'/'+photos.length+'장'
              }).catch(()=>{if(valid()) summary.textContent='사진 미확인'})
            }
          } catch (error) { fail(error,stage) }
        }
        frame.srcdoc=content
        frame.hidden=false
      } catch(error) {
        fail(error,stage)
      }
    }
    await read(false)
  }
  return {open,close}
}
