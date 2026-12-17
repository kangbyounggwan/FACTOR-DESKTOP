import { ref, computed, watch, onMounted, onUnmounted, type Ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { cancelRequest, type Profile } from "./api";
import { seohanEntry } from "./seohan";

// The renderer knows only the registration status. The native process owns
// the token, checks its expiry and rechecks policy at every use.
export function useGatewayRegistration(profile: Ref<Profile | undefined>) {
  const entry = computed(() => seohanEntry(profile.value));
  const connected = ref(false),
    busy = ref(false),
    error = ref("");
  let serial = 0,
    requestId = "",
    alive = true;
  async function check() {
    const approved = seohanEntry(profile.value);
    if (!approved) {
      connected.value = false;
      return false;
    }
    if (busy.value || !alive) return false;
    const current = ++serial;
    let state = false;
    try {
      state =
        (await invoke("seohan_connection", {
          action: "status",
          server: approved.server,
        })) === true;
    } catch {
      /* stay disconnected */
    }
    if (current !== serial || !alive) return false;
    connected.value = state;
    return state;
  }
  function cancel() {
    if (requestId) void cancelRequest(requestId).catch(() => {});
  }
  async function change(action: "register" | "disconnect") {
    const approved = seohanEntry(profile.value);
    if (!approved || busy.value || !alive) return;
    const ticket = ++serial;
    busy.value = true;
    error.value = "";
    requestId = action === "register" ? crypto.randomUUID() : "";
    try {
      const state = await invoke("seohan_connection", {
        server: approved.server,
        action,
        requestId: requestId || null,
      });
      if (ticket === serial && alive) connected.value = state === true;
    } catch (e) {
      if (ticket === serial && alive) {
        error.value = String(e).includes("취소")
          ? "등록을 취소했습니다."
          : "서한 지표 MCP에 연결하지 못했습니다. 사내망과 승인 계정을 확인하세요.";
      }
    } finally {
      if (ticket === serial) {
        busy.value = false;
        requestId = "";
      }
    }
  }
  // A policy refresh returns new objects even for an unchanged registration.
  watch(
    () => JSON.stringify(entry.value),
    () => {
      cancel();
      serial++;
      busy.value = false;
      requestId = "";
      connected.value = false;
      error.value = "";
      void check();
    },
    { immediate: true },
  );
  let timer: ReturnType<typeof setInterval> | undefined;
  const refresh = () => {
    void check();
  };
  onMounted(() => {
    timer = setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
  });
  onUnmounted(() => {
    alive = false;
    cancel();
    clearInterval(timer);
    window.removeEventListener("focus", refresh);
  });
  return { entry, connected, busy, error, check, cancel, change };
}
