import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { quietProgress, quietSteps, quietReportCard, quietReportBack } from './report-reader.mjs'
import { styleGenerate } from './generate-design.mjs'

const railRuntime = readFileSync(new URL('../src/ConversationRail.vue', import.meta.url), 'utf8')
const railId = '/src/components/chat/FactorRail.vue'
const activityView = readFileSync(new URL('../src/ToolActivity.vue', import.meta.url), 'utf8')
const activityId = '/src/components/chat/ToolActivity.vue'
const issueViewerId = '/src/components/chat/cards/FactorIssuePhoto.vue'
const issueViewer = readFileSync(new URL('../src/IssuePhoto.vue', import.meta.url), 'utf8')
const authRuntime = readFileSync(new URL('./report-auth.mjs', import.meta.url), 'utf8')
const bridgeRuntime = readFileSync(new URL('./report-bridge.mjs', import.meta.url), 'utf8')
const streamRuntime = readFileSync(new URL('./harness-stream.mjs', import.meta.url), 'utf8')
const typingRuntime = readFileSync(new URL('./live-typing.mjs', import.meta.url), 'utf8')
const modules = {
  'virtual:factor-inspection': readFileSync(new URL('../src/inspection.mjs', import.meta.url), 'utf8'),
  'virtual:factor-business-copy': readFileSync(new URL('../src/business-copy.mjs', import.meta.url), 'utf8'),
  'virtual:factor-report-words': readFileSync(new URL('./report-words.mjs', import.meta.url), 'utf8'),
  'virtual:factor-answer-tables': readFileSync(new URL('../src/answer-tables.mjs', import.meta.url), 'utf8'),
  'virtual:factor-legacy-schema': readFileSync(new URL('../src/legacy-schema.mjs', import.meta.url), 'utf8'),
  'virtual:factor-tool-activity': readFileSync(new URL('../src/tool-activity.mjs', import.meta.url), 'utf8'),
  'virtual:factor-report-auth': authRuntime,
  'virtual:factor-report-bridge': bridgeRuntime,
  'virtual:factor-report-document': readFileSync(new URL('./report-document.mjs',import.meta.url),'utf8'),
  'virtual:factor-report-presentation': readFileSync(new URL('./report-presentation.mjs',import.meta.url),'utf8'),
  'virtual:factor-report-entry': `
import { installReportBridge } from 'virtual:factor-report-bridge';
import { getToken, notifyUnauthorized, sessionUser } from '@/api/session';
import { resetChatAuth, syncChatAuth, buildChatBody, streamChat, chatAuthHeaders, CHAT_API_BASE } from '@/api/chat';
import router from '@/router';
import { createDocuments } from 'virtual:factor-report-document';
import { fetchChatReportHtml } from '@/api/chat';
import { chatReportSaver } from '@/lib/chat/chatReportSaver';
export const startReportBridge = () => installReportBridge({win: window, documents:createDocuments({fetchChatReportHtml,chatReportSaver,router}), chatAuthHeaders, chatBase: CHAT_API_BASE, getSession: getToken, getEmployee: () => sessionUser.value?.sabun, notifyUnauthorized, resetAuth: resetChatAuth, syncAuth: syncChatAuth, buildBody: buildChatBody, stream: streamChat, navigate: path => router.push(path)});`,
  'virtual:factor-report-bar': `
import { h } from 'vue';
import { setSidebar } from '@/layout/shell';
export default { name: 'ReportDesktopBar', setup() {
  const enabled = typeof window.__TAURI_INTERNALS__?.invoke === 'function';
  const focus = () => { try { setSidebar(false); Promise.resolve(window.__TAURI_INTERNALS__.invoke('report_event', { event: { type: 'focus' } })).catch(() => {}); } catch {} };
  return () => enabled ? h('div', { style: { display:'flex', flexWrap:'wrap', alignItems:'center', justifyContent:'space-between', gap:'6px', padding:'10px 12px', flexShrink:'0', fontSize:'12px', color:'var(--text-color, #1f2933)' } }, [
    h('strong', '서한 · FACTOR'),
    h('button', { type:'button', onClick:focus, style: { font:'inherit', color:'#1d4ed8', background:'transparent', border:'1px solid #cbd5e1', borderRadius:'6px', padding:'5px 8px', cursor:'pointer' } }, '업무 공간으로 돌아가기')
  ]) : null;
} };`,
}

function replace(code, from, to, name) {
  if (code.split(from).length !== 2) throw Error(`Pinned report adapter mismatch: ${name}`)
  return code.replace(from, to)
}

export function reportAdapterPlugin({seohanSite = false} = {}) {
  const seen = new Set()
  const required = [
    'auth',
    'chat',
    'session',
    'stream',
    'client',
    'ledger',
    'phases',
    'typing',
    'text-columns',
    'document-source',
    'main',
    'login',
    ...(seohanSite ? ['site-methods', 'site-login', 'issue-viewer'] : []),
    'shell',
    'header',
    'thread',
    'message',
    'report-panel', 'report-detail',
    'progress', 'steps', 'report-progress', 'report-back',
    'chatpage',
    'generate',
  ]
  return {
    name: 'factor-report-isolated-adapter-0.9.0',
    enforce: 'pre',
    resolveId(id, importer) {
      if (seohanSite && id === 'virtual:seohan-site') return '\0' + id
      if (seohanSite && id === './FactorIssuePhoto.vue' && importer?.endsWith('/src/components/chat/cards/ChatIssuesCard.vue'))
        return importer.slice(0, -'ChatIssuesCard.vue'.length) + 'FactorIssuePhoto.vue'
      if (seohanSite && id === 'virtual:seohan-core')
        return fileURLToPath(new URL('../node_modules/@tauri-apps/api/core.js', import.meta.url)).replaceAll('\\', '/')
      if (id === './FactorRail.vue' && importer?.endsWith('/src/components/chat/ChatThread.vue'))
        return importer.slice(0, -'ChatThread.vue'.length) + 'FactorRail.vue'
      if (id === './ToolActivity.vue' && importer?.endsWith('/src/components/chat/ChatMessage.vue'))
        return importer.slice(0, -'ChatMessage.vue'.length) + 'ToolActivity.vue'
      if (id === './inspection.mjs' && importer === '\0virtual:factor-business-copy')
        return '\0virtual:factor-inspection'
      if (id === '../src/business-copy.mjs' && ['\0virtual:factor-report-words','\0virtual:factor-report-bridge'].includes(importer))
        return '\0virtual:factor-business-copy'
      if (id === './report-words.mjs' && importer === '\0virtual:factor-report-document')
        return '\0virtual:factor-report-words'
      if (id === '../src/answer-tables.mjs' && importer === '\0virtual:factor-report-document')
        return '\0virtual:factor-answer-tables'
      if (id === './report-presentation.mjs' && importer === '\0virtual:factor-report-document')
        return '\0virtual:factor-report-presentation'
      if (id === '../src/legacy-schema.mjs' && ['\0virtual:factor-report-bridge','\0virtual:factor-report-presentation'].includes(importer))
        return '\0virtual:factor-legacy-schema'
      if ((id === '../src/tool-activity.mjs' && importer === '\0virtual:factor-report-bridge') ||
          (id === './tool-activity.mjs' && importer?.split('?')[0].endsWith(activityId)))
        return '\0virtual:factor-tool-activity'
      if (id in modules) return '\0' + id
    },
    load(id) {
      if (seohanSite && id === '\0virtual:factor-report-entry') {
        return "import { invoke } from 'virtual:seohan-core';\n" +
          modules[id.slice(1)].replace('createDocuments({fetchChatReportHtml,chatReportSaver,router})',
            "createDocuments({fetchChatReportHtml,chatReportSaver,router,readPhoto:address=>invoke('report_issue_photo',{address})})")
      }
      if (seohanSite && id === '\0virtual:seohan-site')
        return "import {Channel,invoke} from 'virtual:seohan-core';\n" +
          readFileSync(new URL('./site-fetch.mjs', import.meta.url), 'utf8') +
          "\ninstallSiteFetch(window, {Channel,invoke});"
      if (id.endsWith(railId)) return railRuntime
      if (seohanSite && id.endsWith(issueViewerId)) return issueViewer
      if (id.endsWith(activityId)) return activityView
      if (id.startsWith('\0')) return modules[id.slice(1)]
    },
    transform(code, id) {
      const path = id.replaceAll('\\', '/').split('?')[0]
      // Vue subrequests must not be transformed a second time.
      if (id.includes('?')) return
      code = code.replaceAll('\r\n', '\n')
      let kind
      if (path.endsWith('/src/views/reports/Generate.vue')) {
        kind = 'generate'
        code = styleGenerate(code)
      } else if (path.endsWith('/src/lib/chat/chatReport.js')) {
        // Share one saver, including its per-session in-flight cache and lookup.
        // The document dialog can reuse the response the employee just opened.
        kind = 'document-source'
        code = replace(code, 'ensure(vm, conversationId) {',
          'ensure(vm, conversationId, loadDocument = fetchHtml) {', 'saver source')
        code = replace(code, 'async function run(vm, conversationId, current) {',
          'async function run(vm, conversationId, current, loadDocument) {', 'saver read')
        code = replace(code, 'run(vm, conversationId, current).then(',
          'run(vm, conversationId, current, loadDocument).then(', 'saver dispatch')
        code = replace(code, 'html = await fetchHtml(vm.url);',
          'html = await loadDocument(vm.url);', 'saver html')
      } else if (path.endsWith('/src/lib/chat/reportCards.js')) {
        // This pinned client predates text-valued table columns. In particular
        // converting an LMS update timestamp to Number used to blank the cell.
        code = replace(code, "kind: c.kind === 'rate' ? 'rate' : 'number'",
          "kind: c.kind === 'text' ? 'text' : c.kind === 'rate' ? 'rate' : 'number'", "table text kind")
        code = replace(code, "const cellText = (col, v) => (col.kind === 'rate'",
          "const cellText = (col, v) => (col.kind === 'text' ? txt(v).replace(/<br\\s*\\/?>/giu, '\\n') : col.kind === 'rate'", "table text cell")
        code = replace(code, "scrubText(it.reason.trim())", "scrubText(it.reason.trim().replace(/<br\\s*\\/?>/giu, '\\n'))", "issue reason lines")
        kind = 'text-columns'
      } else if (seohanSite && path.endsWith('/src/components/chat/cards/ChatIssuesCard.vue')) {
        kind = 'issue-viewer'
        code = replace(code, "import { reactive } from 'vue';",
          `import { computed } from 'vue';
import { getToken } from '@/api/session';
import { invoke } from 'virtual:seohan-core';
import { projectCard } from 'virtual:factor-legacy-schema';
import FactorIssuePhoto from './FactorIssuePhoto.vue';`, 'issue viewer')
        code = replace(code, 'defineProps({ vm:', 'const props = defineProps({ vm:', 'issue viewer props')
        code = replace(code, 'const broken = reactive(new Set());',
          `const images = computed(() => props.vm.items.map(it =>
  projectCard({type:'issues',items:[{title:it.title, photo:it.photo, photo_full:it.photoFull, photo_cap:it.photoCap}]})?.items[0]));
async function readPhoto(address) {
  const session = getToken();
  if (!session) throw Error('session');
  const bytes = await invoke('report_issue_photo', {address});
  if (getToken() !== session) throw Error('session');
  return bytes;
}`, 'report photo request')
        const original = code.match(/<a v-if="it\.photo && !broken\.has\(i\)"[^]*?<div v-else class="ci-photo ci-nophoto t-small t-muted">사진 없음<\/div>/u)?.[0]
        if (!original) throw Error('Pinned report issue photo markup mismatch')
        code = replace(code, original,
          `<div v-if="images[i]?.photo" class="ci-photo">
                    <FactorIssuePhoto :item="images[i]" :read="readPhoto"/>
                </div>
                <div v-else class="ci-photo ci-nophoto t-small t-muted" style="text-align:center">사진 링크 미확인</div>`, 'report photo markup')
      } else if (path.endsWith('/src/lib/chat/chatAuth.js')) {
        if (!code.includes('export function createChatAuth(')) throw Error('Pinned report auth mismatch')
        kind = 'auth'
        code = `import { jwtExpMs } from '../jwt.js';\nimport { createChatAuth as isolated } from 'virtual:factor-report-auth';\nexport { SESSION_KEY } from 'virtual:factor-report-auth';\nexport const createChatAuth = deps => isolated({ ...deps, jwtExpMs });`
      } else if (path.endsWith('/src/api/session.js')) {
        kind = 'session'
        // Keep sign-in across a reload within the report window only. Shared
        // WebView profiles must not carry it into a newly opened window.
        code = replace(
          code,
          "return kind === 'session' ? window.sessionStorage : window.localStorage;",
          'return window.sessionStorage;',
          'window-scoped session',
        )
        code = replace(
          code,
          'else sRemove(USER_KEY);',
          "else sRemove(USER_KEY);\n    window.dispatchEvent(new Event('factor:session'));",
          'setUser',
        )
        code = replace(
          code,
          'sessionUser.value = null;',
          "sessionUser.value = null;\n    window.dispatchEvent(new Event('factor:session'));",
          'clearSession',
        )
      } else if (path.endsWith('/src/api/chat.js')) {
        kind = 'chat'
        code = "import { readerHtml } from 'virtual:factor-report-words';\n" + code
        code = replace(code, 'return res.text();', 'return readerHtml(await res.text(), true);', 'report document wording')
        code = "import { guardedStream } from 'virtual:factor-report-auth';\n" + code
        code = replace(
          code,
          'export const chatAuthHeaders = () => chatAuth.chatAuthHeaders();',
          `export const syncChatAuth = () => chatAuth.syncIdentity();
export const chatAuthHeaders = async (opts) => {
    let reason = 'session', status = 0;
    const headers = await chatAuth.chatAuthHeaders({
      ...opts, onFailure: (kind, code) => { reason = kind; status = code; },
    });
    if (!headers.Authorization) {
      const error = new ChatApiError(reason === 'timeout' ? 'timeout' : 'unavailable', status);
      error.ticketFailure = reason;
      throw error;
    }
    return headers;
};`,
          'required authorization',
        )
        // A document retry is an explicit, read-only request. It never
        // resubmits a chat turn and cannot borrow a different login.
        code = replace(code, 'export async function fetchChatReportHtml(url) {',
          'export async function fetchChatReportHtml(url, { signal, fresh = false } = {}) {',
          'document read options')
        code = replace(code, 'const res = await fetch(target, { headers: { ...(await chatAuthHeaders()) } });',
          `const session = getToken();
    const headers = await chatAuthHeaders({signal, fresh});
    if (!session || session !== getToken() || signal?.aborted) throw new DOMException('closed', 'AbortError');
    const res = await fetch(target, { headers, signal, redirect: 'error', credentials: 'omit' });`,
          'document read')
        code = replace(
          code,
          'return chat.stream(body, opts);',
          `return guardedStream(body, opts, { getSession: getToken, auth: chatAuth, base: CHAT_API_BASE, stream: (body, options) => chat.stream(body, options),
    subscribe: callback => {
      window.addEventListener('factor:session', callback);
      window.addEventListener('storage', callback);
      return () => { window.removeEventListener('factor:session', callback); window.removeEventListener('storage', callback); };
    }
  });`,
          'guard stream',
        )
        code = replace(code, 'debug: !!import.meta.env.DEV', 'debug: false', 'no sensitive debugging')
      } else if (path.endsWith('/src/composables/useTypingReveal.js')) {
        kind = 'typing'
        if (!code.includes('export function useTypingReveal(')) throw Error('Pinned typing API mismatch')
        code = typingRuntime
      } else if (path.endsWith('/src/vendor/chat-client/reducer.js')) {
        kind = 'phases'
        code = "import { addTrace, projectTrace, traceStep } from 'virtual:factor-tool-activity';\n" + code
        code = replace(
          code,
          'if (UNDERSTAND.has(stage))',
          `if (['answer_start','facts','synth','synth_guard'].includes(stage)) return 'write';
    if (['metric_route','metric_read','tool_call','tool_step_call','tool_step','semantic_cache_hit'].includes(stage)) return 'fetch';
    if (UNDERSTAND.has(stage))`,
          'additional trace phases',
        )
        code = replace(
          code,
          "case 'trace': {",
          `case 'harness_reset':
                return { ...msg, desktopActivity: evt.proseOnly ? msg.desktopActivity : undefined, text: '', hold: '', cards: [], rawCards: [], steps: [], clarification: null, phase: 'understand' };
            case 'trace': {
                const activity = addTrace(msg.desktopActivity, projectTrace(p));
                if (activity !== msg.desktopActivity) msg = { ...msg, desktopActivity: activity };`,
          'reset tentative text',
        )
        code = replace(
          code,
          "const steps = typeof p.step === 'string' ? addStep(msg, p.step) : msg.steps;",
          "const step = p.stage === 'executor' ? '' : traceStep(p); const steps = step ? addStep(msg, step) : msg.steps;",
          'project public progress',
        )
        code = replace(
          code,
          "const base = { ...msg, hold: '', phase: null,",
          "const base = { ...msg, ...(outcome === 'done' ? {} : {text:'', cards:[], rawCards:[], clarification:null}), hold: '', phase: null,",
          'discard unsealed content',
        )
        code = replace(
          code,
          "return { ...msg, hold: '', phase: null, endedAt: now, state: k",
          "return { ...msg, text:'', cards:[], rawCards:[], clarification:null, hold: '', phase: null, endedAt: now, state: k",
          'discard failed content',
        )
      } else if (path.endsWith('/src/stores/chat.js')) {
        kind = 'ledger'
        // One lazy computed per message. Streaming updates must not reprocess
        // every historic card. The service reducer still sees the original.
        code = "import { businessMessage } from 'virtual:factor-business-copy';\nimport { computed as viewOf, toRefs as fieldsOf } from 'vue';\n" + code
        code = replace(code, 'export const chatState = readonly(state);',
          `const readerCache = new WeakMap();
function readerMessage(msg) {
    if (!readerCache.has(msg)) readerCache.set(msg, viewOf(() => businessMessage(msg)));
    return readerCache.get(msg).value;
}
export const chatState = readonly({ ...fieldsOf(state), messages: viewOf(() => state.messages.map(readerMessage)) });`, 'reader message history')
        code = replace(code, 'assistantBody(state.threadId, msg,', 'assistantBody(state.threadId, readerMessage(msg),', 'reader foreground history')
        code = replace(code, 'assistantBody(e.threadId, msg,', 'assistantBody(e.threadId, readerMessage(msg),', 'reader background history')
        code = replace(code, 'buildDocModel(state.messages, d, msgId)', 'buildDocModel(chatState.messages, chatState.messages.find(m=>m.id===msgId)?.doc, msgId)', 'reader document export')
        code = replace(
          code,
          'if (!msg || state.legacy || !state.threadId) return;',
          "if (!msg || msg.state !== 'done' || state.legacy || !state.threadId) return;",
          'foreground ledger seal',
        )
        code = replace(
          code,
          'if (!msg || e.legacy || !e.threadId) return;',
          "if (!msg || msg.state !== 'done' || e.legacy || !e.threadId) return;",
          'background ledger seal',
        )
      } else if (path.endsWith('/src/vendor/chat-client/client.js')) {
        kind = 'client'
        code = replace(
          code,
          'async function stream(body, { signal, onEvent,',
          'async function stream(body, { signal, turnId, onProgress, onEvent,',
          'transport callback',
        )
        code = replace(
          code,
          'streamChat(finish(body), { signal, onEvent,',
          'streamChat(finish(body), { signal, turnId, onProgress, onEvent,',
          'transport hook',
        )
      } else if (path.endsWith('/src/vendor/chat-client/stream.js')) {
        kind = 'stream'
        const cut = code.indexOf('const sleep =')
        if (cut < 0 || !code.includes('export async function streamChat(body, { signal, onEvent,'))
          throw Error('Pinned chat stream mismatch')
        code = code.slice(code.indexOf('import { createSseParser }'), cut) + streamRuntime
      } else if (path.endsWith('/src/main.js')) {
        kind = 'main'
        code = "import { startReportBridge } from 'virtual:factor-report-entry';\n" + code
        if (seohanSite) code = "import 'virtual:seohan-site';\n" + code
        code = replace(
          code,
          "app.mount('#app');",
          "app.mount('#app');\nrouter.isReady().then(startReportBridge);",
          'page ready bridge',
        )
      } else if (seohanSite && path.endsWith('/src/api/auth.js')) {
        kind = 'site-methods'
        // A failed discovery is not a groupware-only policy. Never cache it or
        // offer password entry until the report explicitly enables it.
        code = replace(
          code,
          'methodsCache = { groupware: res?.groupware !== false, password: res?.password === true };',
          `if (res?.groupware !== true && res?.password !== true) {
            const disabled = res?.groupware === false && res?.password === false;
            return { unavailable: true, disabled, groupware: false, password: false };
        }
        methodsCache = { groupware: res.groupware === true, password: res.password === true };`,
          'site method flags',
        )
        code = replace(
          code,
          'return { groupware: true, password: false };',
          'return { unavailable: true, groupware: false, password: false };',
          'site method failure',
        )
      } else if (seohanSite && path.endsWith('/src/views/auth/Access.vue')) {
        kind = 'site-login'
        code = replace(
          code,
          'const methods = ref({ groupware: true, password: false });',
          `const methods = ref({ loading: true });
let attempt = 0;
async function loadMethods() {
    const mine = ++attempt;
    methods.value = { loading: true };
    form.password = '';
    const result = await getAuthMethods();
    if (mine === attempt) methods.value = result;
}`,
          'site login initial state',
        )
        code = replace(code, 'methods.value = await getAuthMethods();', 'await loadMethods();', 'site login load')
        code = replace(code, 'watch(reason, async () => (methods.value = await getAuthMethods()));', 'watch(reason, loadMethods);', 'site login reason')
        code = replace(
          code,
          '<AuthCard v-else :logo="logoUrl" :title="title">',
          `<AuthCard v-else-if="methods.loading" :logo="logoUrl" title="로그인 방법을 확인하고 있습니다" />
        <AuthCard v-else-if="methods.unavailable" :logo="logoUrl" tone="warn" :title="methods.disabled ? '사용할 수 있는 로그인 방법이 없습니다' : '로그인 방법을 확인하지 못했습니다'">
            <p v-if="methods.disabled">관리자에게 사번 또는 그룹웨어 로그인 설정을 확인해 달라고 요청하세요.</p>
            <p v-else>리포트 연결을 확인하고 다시 시도하세요. 계속되면 환경설정에서 연결 진단을 실행하세요.</p>
            <template #actions>
                <Button type="button" label="다시 확인" data-testid="retry-login-methods" @click="loadMethods" />
            </template>
        </AuthCard>
        <AuthCard v-else :logo="logoUrl" :title="title">`,
          'site login retry',
        )
      } else if (path.endsWith('/src/components/auth/AuthShell.vue')) {
        kind = 'login'
        code = replace(code, '<div class="auth-card">', '<div class="auth-card"><div class="connector-caption" data-testid="report-enrollment">서한 MCP 등록</div>', 'registration label')
        code = replace(
          code,
          '</style>',
          `
/* Desktop already owns the application chrome. Keep the actual login form. */
.auth-shell { display:flex; justify-content:center; background:white; }
.auth-shell .auth-brand { display:none; }
.auth-side { width:min(100%, 440px); padding:20px; margin:auto; }
.auth-card { gap:12px; }\n.connector-caption { text-align:center; color:#52525b; font-weight:600; font-size:14px; }
</style>`,
          'embedded login',
        )
      } else if (path.endsWith('/src/components/chat/ChatReportPanel.vue')) {
        kind = 'report-panel'
        code = replace(code, '<script setup>', "<script setup>\nimport { readerHtml } from 'virtual:factor-report-words';", 'report panel wording')
        code = replace(code, 'html.value = text;', 'html.value = readerHtml(text);', 'report panel html')
      } else if (path.endsWith('/src/views/reports/RunDetail.vue')) {
        kind = 'report-detail'
        code = replace(code, '<script setup>', "<script setup>\nimport { readerHtml } from 'virtual:factor-report-words';", 'report detail wording')
        code = replace(code, 'previewHtml.value = html;', 'previewHtml.value = readerHtml(html);', 'report detail html')
      } else if (path.endsWith('/src/components/chat/ChatProgress.vue')) {
        kind = 'progress'
        code = quietProgress(code)
      } else if (path.endsWith('/src/components/chat/ChatSteps.vue')) {
        kind = 'steps'
        code = quietSteps(code)
      } else if (path.endsWith('/src/components/chat/ChatReportCard.vue')) {
        kind = 'report-progress'
        code = quietReportCard(code)
      } else if (path.endsWith('/src/components/chat/ChatReportBack.vue')) {
        kind = 'report-back'
        code = quietReportBack(code)
      } else if (path.endsWith('/src/components/chat/ChatMessage.vue')) {
        kind = 'message'
        code = replace(code, 'elapsedText, noticeText', 'noticeText', 'message duration import')
        code = replace(code, 'const timeTip = computed(() => elapsedText(props.msg));', '', 'message duration tooltip')
        code = replace(code, ' tabindex="0" v-tooltip.bottom="timeTip"', '', 'message timestamp')
        code = replace(code, "import ChatSteps from './ChatSteps.vue';",
          "import ChatSteps from './ChatSteps.vue';\nimport ToolActivity from './ToolActivity.vue';", 'activity import')
        code = replace(code, '<ChatSteps v-if="msg.steps && msg.steps.length"',
          '<ToolActivity v-if="msg.desktopActivity" :log="msg.desktopActivity" :live="streaming" />\n            <ChatSteps v-if="msg.steps && msg.steps.length"',
          'report activity')
      } else if (path.endsWith('/src/components/chat/ChatThread.vue')) {
        kind = 'thread'
        code = replace(
          code,
          '<script setup>',
          `<script setup>
import FactorRail from './FactorRail.vue';
import { stripCardMarks as railText } from '@/lib/chat/cardSlots';`,
          'rail import',
        )
        // Read only the question and the answer visible in this same session.
        // Local navigation marks are separate from server-saved prompt favorites.
        code = replace(
          code,
          'const FOLLOW_PX = 48;',
          `const FOLLOW_PX = 48;
const railMarks=ref(new Set());
function markTurn(id) {
    if(railMarks.value.has(id)) railMarks.value.delete(id);
    else railMarks.value.add(id);
}
const railTurns=computed(()=>{
    const byId=new Map(messages.value.map(m=>[m.id,m]));
    return messages.value.filter(m=>m.role==='user').map(m=>{
        const reply=byId.get(m.answerId);
        const text=reply?.text ? railText(reply.text) : reply?.notice ? noticeText(reply) :
          reply?.state==='streaming'?'답변을 작성하고 있습니다.':reply?.cards?.length?'답변 자료 보기':'대화로 이동';
        return {id:String(m.uid || m.id),question:String(m.text || ''),answer:text};
    });
});`,
          'rail data',
        )
        code = replace(
          code,
          '<div class="ct">',
          `<div class="ct" :class="{'with-rail':railTurns.length>1}">
        <FactorRail v-if="railTurns.length>1" :turns="railTurns" :target="scrollEl()" :saved="railMarks"
          :streaming="messages.at(-1)?.state === 'streaming'" web @jump="measure" @pin="markTurn"/>`,
          'rail slot',
        )
        code = replace(
          code,
          '</style>',
          `
.ct { container-type:inline-size; }
.ct.cv-thread { width:100%; max-width:none; }
.ct .ct-list { width:min(84%,850px); margin:auto; }
.ct.with-rail .ct-list { padding-left:max(16px,calc(58px - 8cqi)); }
.ct.with-rail :deep(.simplebar-track.simplebar-vertical) { left:0; right:auto; }
.ct.with-rail :deep(.simplebar-scrollbar::before){background:#d7d7da;opacity:0.85;}
@container (max-width:760px){.ct .ct-list{width:100%;}.ct.with-rail .ct-list{padding-left:54px;padding-right:12px}}
@container (max-width:590px){.ct.with-rail .ct-list{padding-left:43px;padding-right:9px}}
</style>`,
          'rail spacing',
        )
      } else if (path.endsWith('/src/views/reports/Chat.vue')) {
        kind = 'chatpage'
        code = replace(
          code,
          '</style>',
          `
/* The desktop always uses the drawer, including at widths above 991px. */
.cv .cv-head { padding-inline-start:3.75rem; min-height:3.75rem; }
.cv .cv-composer { width:min(88%,790px); }
.cv :deep(.cc-box) { border:1px solid #dedfe2; border-radius:22px; background:white; box-shadow:0 3px 14px #2429360d; }
.cv :deep(.cc-box:focus-within) { border-color:#a6afbd; box-shadow:0 0 0 1px #c8d5eb80; }
.cv :deep(.cc-box::before), .cv :deep(.cc-box::after) { animation:none; display:none; }
.cv :deep(.cc-send) { border-radius:50%; background:#1c1c1f; }
.cv :deep(.cm-bubble) { color:white; background:#1c1c1f; border-radius:23px; font-size:15px; padding:10px 17px; }
.cv :deep(.cm-body) { font-size:15px; }
</style>`,
          'minimal report chat',
        )
      } else if (path.endsWith('/src/layout/shell.js')) {
        kind = 'shell'
        // Keep access to advanced report navigation as a drawer on every monitor.
        code = replace(
          code,
          "const MOBILE_QUERY = '(max-width: 991px)';",
          "const MOBILE_QUERY = '(min-width: 0px)';",
          'report drawer',
        )
      } else if (path.endsWith('/src/layout/AppSidebar.vue')) {
        kind = 'header'
        code = replace(
          code,
          '<script setup>',
          "<script setup>\nimport ReportDesktopBar from 'virtual:factor-report-bar';",
          'header import',
        )
        code = replace(
          code,
          '<div class="ss-head">',
          '<ReportDesktopBar />\n        <div class="ss-head">',
          'header bar',
        )
        code = replace(
          code,
          'v-tooltip.top="versionFull">{{ version }}',
          'v-tooltip.top="versionFull" style="font-size:12px">리포트 웹 {{ version }}',
          'report web version',
        )
      }
      if (kind) {
        seen.add(kind)
        return { code, map: null }
      }
    },
    buildEnd(error) {
      if (!error && required.some((kind) => !seen.has(kind)))
        throw Error(`Missing report adapters: ${required.filter((kind) => !seen.has(kind)).join(', ')}`)
    },
  }
}
