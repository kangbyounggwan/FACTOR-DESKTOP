<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useId } from "vue";
import { Building2, Check, ShieldCheck, X } from "@lucide/vue";
import { providerName, type FactorAccount } from "./factor-auth";
import mark from "../favicon.png";

defineProps<{
  name: string;
  url: string;
  sharesReads: boolean;
  account: FactorAccount;
}>();
const emit = defineEmits<{ authorize: []; cancel: [] }>();
const title = useId();
const box = ref<HTMLDialogElement>();
const heading = ref<HTMLElement>();
const finished = ref(false);
function decide(allow: boolean) {
  if (finished.value || !box.value?.open) return;
  finished.value = true;
  if (allow) emit("authorize");
  else emit("cancel");
}
onMounted(() => {
  box.value?.showModal();
  // Do not turn the initiating Enter key into approval.
  heading.value?.focus({ preventScroll: true });
});
onBeforeUnmount(() => box.value?.close());
</script>

<template>
  <dialog
    ref="box"
    class="report-auth"
    data-testid="company-auth"
    :aria-labelledby="title"
    :aria-describedby="title + '-help'"
    @keydown.esc.stop.prevent="decide(false)"
    @cancel.prevent="decide(false)"
  >
    <div class="auth-body">
      <div class="brand">
        <img :src="mark" alt="" />
        <strong>FACTOR</strong>
        <span>Desktop</span>
        <button
          type="button"
          class="exit"
          aria-label="인증 취소"
          @click="decide(false)"
        >
          <X :size="19" aria-hidden="true" />
        </button>
      </div>
      <h2 ref="heading" :id="title" tabindex="-1">{{ name }} 인증</h2>
      <p :id="title + '-help'">
        이 FACTOR 계정으로 회사 자료 조회 권한을 확인합니다.
      </p>
      <div class="account-block">
        <ShieldCheck :size="21" aria-hidden="true" />
        <div>
          <span>FACTOR 계정 · {{ providerName(account.provider) }} 로그인</span>
          <strong data-testid="company-auth-account">{{
            account.email
          }}</strong>
        </div>
      </div>
      <div class="destination">
        <Building2 :size="19" aria-hidden="true" />
        <div>
          <strong>{{ name }}</strong>
          <p data-testid="company-auth-url">{{ url }}</p>
        </div>
      </div>
      <ul>
        <li><Check :size="16" aria-hidden="true" />업무 자료 읽기 전용</li>
        <li>
          <Check :size="16" aria-hidden="true" />연결 중 이 회사에 보낸 질문은
          추가 확인 없이 조회
        </li>
        <li>
          <Check :size="16" aria-hidden="true" />일반 대화와 개인 할 일은
          공유하지 않음
        </li>
      </ul>
      <p v-if="sharesReads">
        Claude에서 회사 자료를 처음 조회할 때 한 번 허용하면 연결 중 조회 결과가
        Claude에 전달됩니다. 회사 데이터 조회를 끄면 허용이 끝납니다.
      </p>
      <div class="actions">
        <button
          type="button"
          data-testid="company-auth-cancel"
          @click="decide(false)"
        >
          취소
        </button>
        <button
          type="button"
          class="accept"
          data-testid="company-auth-confirm"
          :disabled="finished"
          @keydown.enter="$event.repeat && $event.preventDefault()"
          @click="decide(true)"
        >
          인증하고 연결
        </button>
      </div>
      <p class="foot">다음 Windows 창에서 연결을 승인하면 인증을 시작합니다.</p>
    </div>
  </dialog>
</template>

<style scoped>
.report-auth {
  box-sizing: border-box;
  width: min(436px, calc(100vw - 32px));
  max-width: none;
  height: fit-content;
  max-height: calc(100dvh - 32px);
  margin: auto;
  padding: 0;
  border: 1px solid #dedfe2;
  border-radius: 20px;
  color: #18191d;
  background: #fff;
  box-shadow: 0 18px 76px #11182726;
  overflow: auto;
  overscroll-behavior: contain;
  word-break: keep-all;
  overflow-wrap: anywhere;
  font-size: 14px;
  line-height: 1.55;
  text-align: left;
}
.report-auth::backdrop {
  background: rgb(19 25 36 / 33%);
}
.auth-body {
  padding: 22px 26px;
}
.brand,
.account-block,
.destination,
li,
.actions {
  display: flex;
  align-items: center;
}
.brand {
  font-size: 15px;
  gap: 4px;
  letter-spacing: -0.02em;
}
.brand img {
  width: 23px;
  height: 23px;
  margin-right: 4px;
}
.brand span,
p,
.account-block span {
  color: #575e69;
}
.brand strong {
  font-weight: 750;
}
.report-auth h2 {
  font-size: 21px;
  line-height: 1.4;
  font-weight: 690;
  margin: 21px 0 6px;
  outline: 0;
  letter-spacing: -0.03em;
}
.report-auth p {
  font-size: 13.5px;
  margin: 0;
}
.report-auth svg {
  flex: none;
}
.account-block,
.destination {
  gap: 12px;
}
.account-block {
  margin: 19px 0 18px;
  background: #f5f6f8;
  border-radius: 12px;
  padding: 13px 15px;
}
.account-block svg {
  color: #1b58be;
}
.account-block strong {
  display: block;
  font-size: 15px;
  font-weight: 620;
}
.account-block span,
.destination p {
  font-size: 12.5px;
}
.destination {
  padding: 0 4px;
  align-items: flex-start;
}
.destination svg {
  margin-top: 2px;
}
.destination p {
  margin-top: 2px;
  word-break: break-all;
}
ul {
  margin: 15px 0 12px;
  padding: 15px 2px 0;
  border-top: 1px solid #e7e9ed;
  list-style: none;
  display: grid;
  gap: 7px;
}
li {
  gap: 9px;
  color: #333b47;
  font-size: 13.5px;
  align-items: flex-start;
}
li svg {
  color: #186756;
  margin-top: 2px;
}
.actions {
  gap: 9px;
  margin-top: 22px;
}
.report-auth button {
  min-height: 41px;
  background: #fff;
  color: inherit;
  border: 1px solid #d6d9df;
  font: inherit;
  font-weight: 570;
  padding: 7px 19px;
  cursor: pointer;
  border-radius: 10px;
}
.report-auth button:hover {
  background: #f4f5f6;
}
.report-auth .exit {
  display: grid;
  place-items: center;
  margin-left: auto;
  min-height: 34px;
  width: 34px;
  padding: 0;
  border: 0;
}
.report-auth .accept {
  flex: 1;
  color: #fff;
  background: #1c1d21;
  border-color: #1c1d21;
}
.report-auth .accept:hover {
  background: #32343a;
}
.report-auth button:focus-visible {
  outline: 3px solid #2156bd;
  outline-offset: 2px;
}
.report-auth .foot {
  margin-top: 10px;
  text-align: center;
  font-size: 12px;
}
@media (max-width: 430px), (max-height: 630px) {
  .auth-body {
    padding: 15px 18px;
  }
  .report-auth h2 {
    margin-top: 11px;
  }
  .account-block {
    margin: 14px 0;
    padding: 11px;
  }
  .actions {
    margin-top: 16px;
  }
  .report-auth button {
    padding-inline: 14px;
  }
}
</style>
