import { invoke } from "@tauri-apps/api/core";
import { computed, reactive, ref, watch, onBeforeUnmount } from "vue";
import { catalog, managed, validAccount } from "./mcp-catalog.mjs";
export { managed };
import type { Tool } from "./api";

export type Access = {
  configured: boolean;
  authenticated: boolean;
  generation: number;
};
type Link = {
  service: string;
  state: "ready" | "connected" | "reauth";
  account?: string;
};
type PluginReply = {
  error?: string;
  links?: Link[];
  flow?: string;
  state?: string;
  account?: string;
  tools?: Tool[];
  result?: unknown;
};
const messages: Record<string, string> = {
  unsupported: "이 앱은 아직 지원되지 않습니다.",
  unsupported_app: "이 앱은 아직 지원되지 않습니다.",
  unsupported_client: "이 앱은 아직 지원되지 않습니다.",
  unsupported_provider: "이 앱은 아직 지원되지 않습니다.",
  client_config:
    "서비스에 등록된 앱 설정을 확인해야 합니다. 회사 관리자에게 문의하세요.",
  denied:
    "로그인을 완료하지 못했습니다. 동의한 읽기 권한과 계정을 확인한 뒤 다시 연결하세요.",
  expired: "연결 시간이 지났습니다. 다시 로그인하세요.",
  proof: "확인번호가 일치하지 않아 요청을 종료했습니다. 다시 로그인하세요.",
  reauth: "서비스 인증이 만료됐습니다. 다시 로그인하세요.",
  permission:
    "이 계정에는 필요한 권한이 없습니다. 담당자에게 접근 권한을 확인하세요.",
  unavailable:
    "FACTOR 서버에 연결할 수 없습니다. 네트워크를 확인한 뒤 다시 시도하세요.",
  disabled: "회사에서 이 연결을 아직 사용하도록 설정하지 않았습니다.",
  changed:
    "로그인 또는 연결 상태가 변경되었습니다. 현재 계정을 다시 확인하세요.",
  browser: "기본 브라우저를 열지 못했습니다. 브라우저 설정을 확인하세요.",
  invalid: "입력한 내용과 형식을 확인하세요.",
  too_large: "결과가 너무 큽니다. 조회 범위를 줄인 뒤 다시 시도하세요.",
  limited: "서비스 사용 한도에 도달했습니다. 잠시 후 다시 시도하세요.",
  tool: "조회할 수 없습니다. 선택한 항목과 접근 권한을 확인하세요.",
  upstream: "서비스 응답을 받지 못했습니다. 잠시 후 다시 시도하세요.",
  busy: "진행 중인 요청이 끝난 뒤 다시 시도하세요.",
};
export function message(e: unknown) {
  const code = String(e);
  return Object.hasOwn(messages, code) ? messages[code] : messages.unavailable;
}
export function usePluginAccounts(access: () => Access, onRead?: () => void) {
  const links = ref<Link[]>([]),
    loading = ref(false),
    error = ref("");
  const refusedServices = reactive(new Set<string>());
  let epoch = 0,
    seq = 0;
  const account = (service: string) =>
    links.value.find((link) => link.service === service);
  async function request(
    request: Record<string, unknown>,
  ): Promise<PluginReply> {
    const { configured, authenticated, generation } = access();
    if (!configured || !authenticated || !generation) throw "changed";
    const active = epoch;
    const answer = await invoke<PluginReply>("plugin_request", {
      generation,
      request,
    });
    if (
      epoch !== active ||
      !access().authenticated ||
      access().generation !== generation
    )
      throw "changed";
    if (!answer || typeof answer !== "object") throw "unavailable";
    if (answer.error) throw answer.error;
    if (request.action === "call" && answer.result !== undefined) onRead?.();
    return answer;
  }
  function update(row: Link) {
    seq++;
    loading.value = false;
    error.value = "";
    links.value = [
      ...links.value.filter((link) => link.service !== row.service),
      row,
    ];
  }
  async function reload(refused?: string) {
    const current = ++seq;
    if (refused) refusedServices.add(refused);
    // Clear account data before rechecking. A refusal takes precedence over
    // a cached list until the user explicitly asks for a new permission check.
    links.value = [];
    error.value = "";
    loading.value = true;
    try {
      const result = await request({ action: "list" });
      if (current !== seq) return;
      if (!Array.isArray(result.links)) throw "unavailable";
      const ids = new Set<string>();
      links.value = result.links.filter((link) => {
        if (
          !validAccount(link) ||
          refusedServices.has(link.service) ||
          ids.has(link.service)
        )
          return false;
        ids.add(link.service);
        return true;
      });
    } catch (e) {
      if (current === seq) {
        links.value = [];
        error.value = message(e);
      }
    } finally {
      if (current === seq) loading.value = false;
    }
  }
  function reset() {
    epoch++;
    seq++;
    refusedServices.clear();
    links.value = [];
    loading.value = false;
    error.value = "";
  }
  watch(
    [
      () => access().configured,
      () => access().authenticated,
      () => access().generation,
    ],
    () => {
      reset();
      if (access().configured && access().authenticated && access().generation)
        void reload();
    },
    { immediate: true, flush: "sync" },
  );
  onBeforeUnmount(reset);
  const mine = computed(() =>
    catalog.filter((item) =>
      ["connected", "reauth"].includes(account(item.id)?.state || ""),
    ),
  );
  function label(id: string) {
    if (!access().configured) return "서버 설정";
    if (!access().authenticated) return "로그인 필요";
    if (loading.value) return "확인 중";
    if (error.value) return "확인 필요";
    const saved = account(id);
    return !saved
      ? "관리자 설정"
      : saved.state === "connected"
        ? "연결됨"
        : saved.state === "reauth"
          ? "재연결"
          : "연결";
  }
  return reactive({
    account,
    links,
    revoked: computed(() => refusedServices.size > 0),
    recheck() {
      refusedServices.clear();
      return reload();
    },
    loading,
    error,
    label,
    mine,
    update,
    reload,
    request,
    access: computed(access),
  });
}
export type PluginAccounts = ReturnType<typeof usePluginAccounts>;

export const readTitles: Record<string, string> = {
  figma_file: "파일과 페이지 목록",
  list_recent_files: "최근 파일",
  search_files: "파일 검색",
  get_file_metadata: "파일 정보",
  get_file_permissions: "공유 권한",
  read_file_content: "파일 내용",
  read_doc: "문서 읽기",
  get_spreadsheet: "스프레드시트 정보",
  get_values: "셀 값 조회",
  read_presentation: "프레젠테이션 읽기",
  read_slide_page: "슬라이드 보기",
  search_threads: "메일 검색",
  get_message: "메일 읽기",
  get_thread: "대화 읽기",
  list_labels: "라벨 목록",
  list_calendars: "캘린더 목록",
  list_events: "일정 목록",
  search_events: "일정 검색",
  get_event: "일정 상세",
  list_messages: "메시지 목록",
  search_messages: "메시지 검색",
  list_task_lists: "할 일 목록",
  list_tasks: "할 일 조회",
  get_task: "할 일 상세",
  search_contacts: "연락처 검색",
};
