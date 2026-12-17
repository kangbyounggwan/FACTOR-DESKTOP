import { computed, onMounted, onUnmounted, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { serviceIcons } from "./service-icons";
import { resetProfile } from "./factor-profile";

export interface FactorAccount {
  email: string;
  provider: string;
  generation: number;
}
interface Options {
  emailEnabled: boolean;
  signupEnabled: boolean;
  providers: string[];
}
interface Boot {
  account: FactorAccount | null;
  options: Options;
}
type Login =
  | { kind: "password"; email: string; password: string; signup: boolean }
  | { kind: "social"; provider: string };

const labels: Record<string, string> = {
  email: "이메일",
  google: "Google",
  apple: "Apple",
  azure: "Microsoft",
  github: "GitHub",
  kakao: "카카오",
  "custom:naver": "네이버",
  "custom:line": "LINE",
  facebook: "Facebook",
  linkedin_oidc: "LinkedIn",
  linkedin: "LinkedIn",
  discord: "Discord",
  notion: "Notion",
  figma: "Figma",
  slack: "Slack",
  slack_oidc: "Slack",
  bitbucket: "Bitbucket",
  gitlab: "GitLab",
  twitter: "X",
  x: "X",
  zoom: "Zoom",
  workos: "WorkOS",
  keycloak: "Keycloak",
  fly: "Fly.io",
  spotify: "Spotify",
  twitch: "Twitch",
  snapchat: "Snapchat",
};
export function providerName(id: string) {
  return labels[id] || id.replace(/^custom:/, "").replace(/[-_]/g, " ");
}
const icons = import.meta.glob<string>("./auth-icons/*.svg", {
  query: "?inline",
  import: "default",
  eager: true,
});
function provider(id: string) {
  const icon = id
    .replace(/^custom:/, "")
    .replace(/_oidc$/, "")
    .replace(/^x$/, "twitter");
  return {
    id,
    label: providerName(id),
    icon: icons["./auth-icons/" + icon + ".svg"] || serviceIcons[icon],
  };
}

const blank = (): Options => ({
  emailEnabled: false,
  signupEnabled: false,
  providers: [],
});
function validAccount(user: FactorAccount | null): user is FactorAccount {
  return (
    !!user &&
    typeof user.email === "string" &&
    !!user.email &&
    typeof user.provider === "string" &&
    Number.isSafeInteger(user.generation) &&
    user.generation > 0
  );
}
function failure(e: unknown) {
  // IPC validation and OS diagnostics may include argument details. Only the
  // short localized messages issued by the native auth client are displayable.
  if (
    typeof e === "string" &&
    e.length <= 160 &&
    /^(?:이 |이메일|이 설치본|기본 브라우저|로그인|사용 가능한|추가 인증|진행 중인|브라우저|FACTOR 계정|네트워크|인증을|요청이)/.test(
      e,
    ) &&
    !/Bearer|\beyJ|sb_secret|[\r\n<>]/i.test(e)
  )
    return e;
  return "FACTOR 계정을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}
export function useFactorLogin() {
  const account = ref<FactorAccount | null>(null),
    options = ref<Options>(blank());
  const providers = computed(() => options.value.providers.map(provider));
  const busy = ref(""),
    loading = ref(true),
    error = ref(""),
    message = ref("");
  let revision = 0;
  let pulsePending = false;
  async function boot() {
    if (busy.value) return;
    const ticket = ++revision;
    loading.value = true;
    error.value = "";
    try {
      const status = await invoke<Boot>("factor_boot");
      if (ticket !== revision) return;
      if (
        !Array.isArray(status?.options?.providers) ||
        !status.options.providers.every((s) => typeof s === "string")
      )
        throw Error();
      if (status.account && !validAccount(status.account)) throw Error();
      account.value = status.account;
      options.value = status.options;
    } catch (e) {
      if (ticket === revision) {
        options.value = blank();
        error.value = failure(e);
      }
    } finally {
      if (ticket === revision) loading.value = false;
    }
  }
  async function attempt(mode: string, request: Login) {
    if (loading.value || busy.value || account.value) return;
    const ticket = ++revision;
    busy.value = mode;
    error.value = message.value = "";
    try {
      const response = await invoke<FactorAccount | null>("factor_login", {
        request,
      });
      if (ticket !== revision) return;
      if (validAccount(response)) account.value = response;
      else if (response === null && mode === "signup")
        message.value =
          "확인 메일이 도착하면 이메일 인증을 마친 뒤 로그인해 주세요.";
      else throw Error();
    } catch (e) {
      if (ticket === revision) {
        if (e === "로그인을 취소했습니다.") message.value = e;
        else error.value = failure(e);
      }
    } finally {
      if (ticket === revision) busy.value = "";
    }
  }
  function credentials(
    mode: "login" | "signup",
    email: string,
    password: string,
  ) {
    if (
      !options.value.emailEnabled ||
      (mode === "signup" && !options.value.signupEnabled)
    )
      return;
    return attempt(mode, {
      kind: "password",
      email: email.trim(),
      password,
      signup: mode === "signup",
    });
  }
  function social(id: string) {
    if (options.value.providers.includes(id))
      return attempt(id, { kind: "social", provider: id });
  }
  async function cancel() {
    if (!options.value.providers.includes(busy.value)) return;
    try {
      await invoke("factor_cancel");
    } catch {
      error.value = "로그인 취소를 확인하지 못했습니다.";
    }
  }
  async function exit(expired = false) {
    const generation = account.value?.generation;
    if (!generation || busy.value) return;
    ++revision;
    busy.value = "logout";
    error.value = "";
    try {
      await invoke("factor_logout", { generation });
    } catch (e) {
      if (e !== "FACTOR_SESSION_EXPIRED" && !expired) {
        busy.value = "";
        error.value =
          "로그아웃을 완료하지 못했습니다. 다시 시도하거나 앱을 종료해 주세요.";
        return;
      }
    }
    account.value = null;
    resetProfile();
    options.value = blank();
    busy.value = "";
    message.value = expired
      ? "FACTOR 세션이 만료되었습니다. 다시 로그인해 주세요."
      : "로그아웃했습니다.";
    await boot();
  }
  async function pulse() {
    const generation = account.value?.generation;
    if (!generation || busy.value || pulsePending) return;
    const ticket = revision;
    pulsePending = true;
    try {
      await invoke("factor_pulse", { generation });
    } catch {
      if (ticket === revision) await exit(true);
    } finally {
      pulsePending = false;
    }
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  onMounted(() => {
    void boot();
    timer = setInterval(pulse, 30000);
    window.addEventListener("focus", pulse);
    document.addEventListener("visibilitychange", pulse);
  });
  onUnmounted(() => {
    ++revision;
    clearInterval(timer);
    window.removeEventListener("focus", pulse);
    document.removeEventListener("visibilitychange", pulse);
  });
  return {
    account,
    options,
    providers,
    busy,
    loading,
    error,
    message,
    boot,
    credentials,
    social,
    cancel,
    logout: () => exit(),
  };
}
