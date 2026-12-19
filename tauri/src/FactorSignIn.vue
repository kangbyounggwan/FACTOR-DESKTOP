<script setup lang="ts">
import { computed, nextTick, reactive, ref, useId, watch } from "vue";
import { ChevronDown, Compass, Eye, EyeOff } from "@lucide/vue";
import FactorExplore from "./FactorExplore.vue";
import mark from "../favicon.png";

type Provider = { id: string; label: string; icon?: string };
type Mode = "login" | "signup";

const props = defineProps<{
  providers: Provider[];
  emailEnabled: boolean;
  signupEnabled: boolean;
  loading: boolean;
  busy: string;
  error: string;
  message: string;
}>();
const emit = defineEmits<{
  credentials: [mode: Mode, email: string, password: string];
  social: [id: string];
  retry: [];
  cancel: [];
}>();

const id = useId();
const mode = ref<Mode>("login");
const email = ref("");
const addressField = ref<HTMLInputElement>();
const exploreButton = ref<HTMLButtonElement>();
const exploring = ref(false);
const invalid = ref<"email" | "password">();
const inlineError = computed(() => {
  if (invalid.value === "password") return "비밀번호를 입력해 주세요.";
  if (invalid.value !== "email") return "";
  if (!email.value.trim()) return "이메일 주소를 입력해 주세요.";
  if (!signup.value && !email.value.includes("@"))
    return "사번이나 리포트 아이디로는 로그인할 수 없습니다. FACTOR에 등록한 이메일 주소를 입력해 주세요.";
  return "이메일 주소를 확인해 주세요. 예를 들어 name@company.com처럼 입력합니다.";
});
// The password lives only in the field: read once on submit, then cleared.
const secret = ref<HTMLInputElement>();
const shown = ref(false);
const more = ref(false);
const broken = reactive(new Set<string>());

const signup = computed(() => props.signupEnabled && mode.value === "signup");
const working = computed(
  () => props.busy === "login" || props.busy === "signup",
);
// Any other busy value is the provider being signed in through the browser.
const pending = computed(() =>
  props.busy && !working.value
    ? (props.providers.find((item) => item.id === props.busy) ?? {
        id: props.busy,
        label: "",
      })
    : undefined,
);
const locked = computed(() => props.loading || !!props.busy);
const first = computed(() => props.providers.slice(0, 3));
const rest = computed(() => props.providers.slice(3));
const none = computed(() => !props.emailEnabled && !props.providers.length);

function forget() {
  if (secret.value) secret.value.value = "";
  shown.value = false;
  invalid.value = undefined;
}
function explore() {
  if (locked.value) return;
  forget();
  more.value = false;
  exploring.value = true;
}
async function leaveExplore(login: boolean) {
  exploring.value = false;
  await nextTick();
  (login
    ? (addressField.value ?? exploreButton.value)
    : exploreButton.value
  )?.focus();
}
watch(
  () => props.signupEnabled,
  (allowed) => {
    if (!allowed && mode.value === "signup") {
      mode.value = "login";
      forget();
    }
  },
);
watch(() => props.emailEnabled, forget);
watch(
  () => props.busy,
  (busy, previous) => {
    if (previous === "signup" && !busy && props.message && !props.error) {
      mode.value = "login";
      forget();
    }
  },
);
function swap() {
  mode.value = signup.value ? "login" : "signup";
  forget();
}
function submit() {
  if (locked.value || !secret.value || !addressField.value) return;
  const address = email.value.trim();
  if (
    !address ||
    !addressField.value.validity.valid ||
    new TextEncoder().encode(address).length > 320
  ) {
    invalid.value = "email";
    addressField.value.focus();
    return;
  }
  const password = secret.value.value;
  if (!password) {
    invalid.value = "password";
    secret.value.focus();
    return;
  }
  forget();
  emit("credentials", signup.value ? "signup" : "login", address, password);
}
function social(provider: Provider) {
  if (!locked.value) {
    forget();
    emit("social", provider.id);
  }
}
</script>
<template>
  <FactorExplore v-if="exploring" @exit="leaveExplore" />
  <main v-else class="signin" data-testid="factor-signin" :aria-busy="locked">
    <div class="column">
      <h1>
        <img :src="mark" alt="" width="40" height="40" />
        <span><b>FACTOR</b> Desktop</span>
      </h1>

      <p v-if="message" class="note" role="status">{{ message }}</p>
      <div v-if="error && !inlineError" class="error" role="alert">
        <span>{{ error }}</span>
        <button
          v-if="!locked"
          type="button"
          data-testid="factor-retry"
          @click="emit('retry')"
        >
          다시 확인
        </button>
      </div>

      <p v-if="loading" class="state" role="status">
        <i class="spin" aria-hidden="true"></i>로그인 방법을 확인하고 있습니다.
      </p>

      <section
        v-else-if="pending"
        class="waiting"
        :aria-labelledby="id + '-wait'"
      >
        <h2 :id="id + '-wait'" role="status">
          <i class="spin" aria-hidden="true"></i>
          {{
            pending.label ? pending.label + " 로그인 진행 중" : "로그인 진행 중"
          }}
        </h2>
        <p>브라우저에서 로그인을 마치면 이 창으로 돌아옵니다.</p>
        <button
          type="button"
          class="plain"
          data-testid="factor-cancel"
          @click="emit('cancel')"
        >
          로그인 취소
        </button>
      </section>

      <section v-else-if="none" class="waiting">
        <p v-if="!error">사용할 수 있는 로그인 방법을 찾지 못했습니다.</p>
        <button
          v-if="!error"
          type="button"
          class="plain"
          data-testid="factor-retry"
          @click="emit('retry')"
        >
          다시 확인
        </button>
      </section>

      <template v-else>
        <h2 :id="id + '-title'">{{ signup ? "회원가입" : "로그인" }}</h2>

        <div
          v-if="providers.length"
          class="social"
          role="group"
          aria-label="다른 계정으로 계속하기"
        >
          <button
            v-for="provider in first"
            :key="provider.id"
            type="button"
            class="plain"
            :data-testid="'factor-social-' + provider.id"
            :disabled="locked"
            @click="social(provider)"
          >
            <img
              v-if="provider.icon && !broken.has(provider.id)"
              :src="provider.icon"
              alt=""
              width="18"
              height="18"
              @error="broken.add(provider.id)"
            />
            <i v-else class="letter" aria-hidden="true">{{
              provider.label.trim().slice(0, 1).toUpperCase()
            }}</i>
            <span>{{ provider.label }} 계정으로 계속하기</span>
          </button>
          <template v-if="rest.length">
            <button
              type="button"
              class="more"
              data-testid="factor-more"
              :aria-expanded="more"
              :aria-controls="id + '-more'"
              @click="more = !more"
            >
              다른 로그인 방법 {{ rest.length }}개
              <ChevronDown :size="15" aria-hidden="true" />
            </button>
            <div v-show="more" :id="id + '-more'" class="rest">
              <button
                v-for="provider in rest"
                :key="provider.id"
                type="button"
                class="plain"
                :data-testid="'factor-social-' + provider.id"
                :disabled="locked"
                @click="social(provider)"
              >
                <img
                  v-if="provider.icon && !broken.has(provider.id)"
                  :src="provider.icon"
                  alt=""
                  width="18"
                  height="18"
                  @error="broken.add(provider.id)"
                />
                <i v-else class="letter" aria-hidden="true">{{
                  provider.label.trim().slice(0, 1).toUpperCase()
                }}</i>
                <span>{{ provider.label }} 계정으로 계속하기</span>
              </button>
            </div>
          </template>
        </div>

        <p
          v-if="providers.length && emailEnabled"
          class="or"
          aria-hidden="true"
        >
          <span>또는</span>
        </p>

        <form
          v-if="emailEnabled"
          :aria-labelledby="id + '-title'"
          novalidate
          @submit.prevent="submit"
        >
          <label :for="id + '-email'">FACTOR 계정 이메일</label>
          <input
            :id="id + '-email'"
            ref="addressField"
            v-model="email"
            type="email"
            placeholder="name@company.com"
            inputmode="email"
            :aria-invalid="invalid === 'email'"
            :aria-describedby="invalid === 'email' ? id + '-issue' : undefined"
            @input="invalid = undefined"
            name="email"
            required
            autocomplete="username"
            autocapitalize="off"
            spellcheck="false"
            data-testid="factor-email"
            :disabled="locked"
          />
          <p
            v-if="invalid === 'email'"
            class="field-error"
            :id="id + '-issue'"
            data-testid="factor-email-error"
            role="alert"
          >
            {{ inlineError }}
          </p>
          <label :for="id + '-password'">비밀번호</label>
          <div class="secret">
            <input
              :id="id + '-password'"
              ref="secret"
              :type="shown ? 'text' : 'password'"
              :aria-invalid="invalid === 'password'"
              :aria-describedby="
                invalid === 'password' ? id + '-issue' : undefined
              "
              @input="invalid === 'password' && (invalid = undefined)"
              name="password"
              required
              :autocomplete="signup ? 'new-password' : 'current-password'"
              autocapitalize="off"
              spellcheck="false"
              data-testid="factor-password"
              :disabled="locked"
            />
            <button
              type="button"
              :aria-label="shown ? '비밀번호 숨기기' : '비밀번호 보기'"
              :title="shown ? '비밀번호 숨기기' : '비밀번호 보기'"
              :aria-pressed="shown"
              :disabled="locked"
              @click="shown = !shown"
            >
              <EyeOff v-if="shown" :size="17" aria-hidden="true" />
              <Eye v-else :size="17" aria-hidden="true" />
            </button>
          </div>
          <p
            v-if="invalid === 'password'"
            class="field-error"
            :id="id + '-issue'"
            role="alert"
          >
            {{ inlineError }}
          </p>
          <button
            type="submit"
            class="go"
            data-testid="factor-submit"
            :disabled="locked"
          >
            <i v-if="working" class="spin" aria-hidden="true"></i>
            {{
              working
                ? signup
                  ? "가입하는 중"
                  : "로그인하는 중"
                : signup
                  ? "회원가입"
                  : "로그인"
            }}
          </button>
        </form>
      </template>
      <button
        v-if="!pending && !loading"
        ref="exploreButton"
        class="plain explore-button"
        data-testid="factor-explore"
        type="button"
        :disabled="locked"
        @click="explore"
      >
        <Compass :size="17" aria-hidden="true" />로그인 없이 둘러보기
      </button>
      <p
        v-if="emailEnabled && signupEnabled && !pending && !loading"
        class="switch"
      >
        {{ signup ? "이미 계정이 있나요?" : "계정이 없나요?" }}
        <button
          type="button"
          data-testid="factor-mode"
          :disabled="locked"
          @click="swap"
        >
          {{ signup ? "로그인" : "회원가입" }}
        </button>
      </p>
    </div>
  </main>
</template>
<style scoped>
.signin {
  --ink: #1c1c1f;
  --focus: #2156bd;
  box-sizing: border-box;
  display: grid;
  width: 100%;
  height: calc(100vh - 44px);
  padding: 20px 20px 32px;
  overflow: hidden auto;
  background: #fff;
  color: var(--ink);
}
.column {
  width: 100%;
  max-width: 344px;
  margin: auto;
}
.signin :is(button, input, summary):focus-visible,
.signin input:focus {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
h1 {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 11px;
  margin: 0 0 26px;
  color: var(--ink);
  font-size: 26px;
  line-height: 1.2;
  font-weight: 400;
  letter-spacing: -0.7px;
  white-space: nowrap;
}
h1 img {
  border-radius: 9px;
}
h1 b {
  font-weight: 750;
}
h2 {
  margin: 0 0 14px;
  color: var(--ink);
  font-size: 16px;
  line-height: 1.5;
  font-weight: 650;
  letter-spacing: -0.3px;
  text-align: center;
}
p {
  margin: 0;
  color: #62656e;
  font-size: 13.5px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.note,
.error,
.state {
  margin-bottom: 14px;
  text-align: center;
}
.error {
  color: #a3332d;
  font-size: 13.5px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.error button,
.switch button {
  display: inline;
  color: var(--ink);
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.error button {
  margin-left: 6px;
}
.state,
.waiting h2 {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 9px;
}
.waiting {
  display: grid;
  justify-items: center;
  gap: 6px;
  text-align: center;
}
.waiting h2 {
  margin: 0;
}
.waiting .plain {
  width: auto;
  margin-top: 12px;
  padding: 0 18px;
}

.plain,
.go {
  width: 100%;
  min-height: 40px;
  padding: 0 14px;
  border-radius: 9px;
  font-size: 14px;
  font-weight: 550;
}
.plain {
  gap: 10px;
  border: 1px solid #d9d9dd;
  background: #fff;
  color: var(--ink);
}
.plain:not(:disabled):hover {
  background: #f5f5f6;
  color: var(--ink);
}
.plain span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.plain img {
  flex: none;
  object-fit: contain;
}
.letter {
  flex: none;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #ececee;
  color: #43464d;
  font-size: 11px;
  font-style: normal;
  font-weight: 700;
}
.social,
.rest {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
}
.rest {
  max-height: 152px;
  padding: 2px;
  margin: -2px;
  overflow: hidden auto;
}
.more {
  gap: 4px;
  justify-self: center;
  min-height: 28px;
  padding: 0 6px;
  border-radius: 6px;
  color: #55585f;
  font-size: 13px;
  font-weight: 500;
}
.more:hover {
  color: var(--ink);
}
.more svg {
  transition: transform 0.15s;
}
.more[aria-expanded="true"] svg {
  transform: rotate(180deg);
}
.or {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 14px 0 10px;
  color: #8a8d95;
  font-size: 12.5px;
}
.or::before,
.or::after {
  content: "";
  flex: 1;
  border-top: 1px solid #e6e6e9;
}

form {
  display: grid;
}
label {
  margin: 0 0 5px;
  color: #43464d;
  font-size: 13px;
  font-weight: 550;
}
input {
  width: 100%;
  height: 40px;
  margin: 0 0 12px;
  padding: 0 12px;
  border: 1px solid #d0d0d5;
  border-radius: 9px;
  background: #fff;
  color: var(--ink);
  font-size: 14px;
}
input:disabled {
  background: #f6f6f7;
  color: #74777f;
}
.signin input:focus {
  border-color: var(--focus);
  outline-offset: -1px;
}
.signin input[aria-invalid="true"] {
  outline-color: #a3332d;
  border-color: #a3332d;
}
.field-error {
  margin: -5px 0 11px;
  color: #a3332d;
  font-size: 13px;
  text-wrap: pretty;
}
.explore-button {
  margin-top: 9px;
}
.secret {
  position: relative;
}
.secret input {
  padding-right: 42px;
}
.secret button {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 32px;
  height: 32px;
  border-radius: 7px;
  color: #74777f;
}
.secret button:not(:disabled):hover {
  background: #f1f1f2;
  color: var(--ink);
}
.go {
  margin-top: 4px;
  background: var(--ink);
  color: #fff;
}
.go:hover {
  color: #fff;
}
.go:not(:disabled):hover {
  background: #34353a;
}
.switch {
  margin-top: 14px;
  text-align: center;
}
.switch button {
  margin-left: 4px;
}

.spin {
  flex: none;
  box-sizing: border-box;
  width: 14px;
  height: 14px;
  border: 1.5px solid #c9cace;
  border-top-color: #55585f;
  border-radius: 50%;
  animation: factor-signin-spin 1s linear infinite;
}
.go .spin {
  border-color: rgb(255 255 255 / 35%);
  border-top-color: #fff;
}
@keyframes factor-signin-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (max-height: 620px) {
  .signin {
    padding-block: 12px 20px;
  }
  h1 {
    margin-bottom: 16px;
    font-size: 23px;
  }
  h1 img {
    width: 34px;
    height: 34px;
  }
  h2 {
    margin-bottom: 10px;
  }
  .plain,
  .go,
  input {
    min-height: 38px;
    height: 38px;
  }
  .or {
    margin: 10px 0 6px;
  }
  input {
    margin-bottom: 9px;
  }
  .switch {
    margin-top: 10px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .spin {
    animation: none;
  }
  .more svg {
    transition: none;
  }
}
@media (forced-colors: active) {
  .plain,
  .go {
    border: 1px solid ButtonText;
  }
}
</style>
