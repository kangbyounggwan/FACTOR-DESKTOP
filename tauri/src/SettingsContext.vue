<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { Plus, RotateCw } from "@lucide/vue";
import type { WorkContext } from "./use-work-context";
import type { Fields, Rule, Setting } from "./work-context";

const props = defineProps<{ work: WorkContext; busy: boolean }>();
const disabled = computed(
  () => props.busy || props.work.loading || props.work.saving,
);
const settings: { key: Setting; title: string; hint: string }[] = [
  {
    key: "enabled",
    title: "업무 맥락 사용",
    hint: "저장한 기준을 관련 있는 대화에 반영하고, 새 기준은 저장 전에 확인합니다.",
  },
  {
    key: "profile",
    title: "로그인한 부서와 직무",
    hint: "소속을 묻거나 관련 업무 기준이 있을 때 답변에 참고합니다.",
  },
  {
    key: "history",
    title: "다른 대화의 질문",
    hint: "이 창의 일반 대화와 직접 보관한 질문에서 관련 있는 내 질문을 최대 2개 참고합니다.",
  },
  {
    key: "skills",
    title: "부서 업무 스킬",
    hint: "이 부서 이름으로 직접 저장한 스킬의 용어와 판단을 참고합니다. 소속이 바뀌면 다시 켜야 합니다.",
  },
];
const draft = ref<Fields>();
const original = ref<Rule>();
const first = ref<HTMLInputElement>();
const deleting = ref("");
const editingScope = ref<string>();
const locked = computed(
  () => disabled.value || !!draft.value || !!deleting.value,
);
async function edit(rule?: Rule) {
  editingScope.value = props.work.scope;
  original.value = rule;
  draft.value = rule
    ? { topic: rule.topic, condition: rule.condition, rule: rule.rule }
    : { topic: "", condition: "", rule: "" };
  await nextTick();
  first.value?.focus();
}
function cancel() {
  draft.value = undefined;
  original.value = undefined;
  deleting.value = "";
}
// During a refresh the affiliation is intentionally blank. Keep an unsaved
// edit if the same scope is re-verified, but never move it to another one.
watch(
  () => [props.work.scope, props.work.loading] as const,
  ([scope, loading]) => {
    if (loading) return;
    if (scope !== editingScope.value) cancel();
    else deleting.value = "";
  },
);
async function submit() {
  if (
    draft.value &&
    (await props.work.save(draft.value, original.value, editingScope.value))
  )
    cancel();
}
async function remove() {
  if (
    await (deleting.value === "questions"
      ? props.work.clearQuestions()
      : deleting.value === "all"
        ? props.work.clear()
        : props.work.remove(deleting.value))
  )
    cancel();
}
</script>
<template>
  <section
    class="context"
    aria-labelledby="memory-title"
    data-testid="context-settings"
  >
    <header>
      <div>
        <h3 id="memory-title">대화 맞춤 설정</h3>
        <p data-testid="context-affiliation" role="status">
          {{
            work.loading
              ? "소속 확인 중"
              : work.profile === undefined
                ? "소속 확인 필요"
                : work.profile === null
                  ? "활성 프로필이 없어 일반 대화만 사용합니다."
                  : work.profile.personal
                    ? "개인 계정 · 확인된 부서가 없습니다. 내 질문과 기준은 소속별 기록과 따로 관리합니다."
                    : [work.profile.department, work.profile.jobTitle]
                        .filter(Boolean)
                        .join(" · ") || "등록된 부서와 직무가 없습니다."
          }}
        </p>
      </div>
      <button
        type="button"
        class="subtle"
        :disabled="locked"
        data-testid="context-refresh"
        @click="work.refresh"
      >
        <RotateCw :size="14" aria-hidden="true" />다시 확인
      </button>
    </header>
    <template v-if="work.data">
      <p
        v-if="work.data.enabled && work.unavailable"
        class="notice"
        role="status"
        data-testid="context-unavailable"
      >
        지난 요청에서 채팅 서버가 맞춤 설정을 적용하지 못했습니다. 일반 대화는
        계속 사용할 수 있습니다.
      </p>
      <div v-for="item in settings" :key="item.key" class="pair">
        <div>
          <h4 :id="'context-' + item.key">{{ item.title }}</h4>
          <p :id="'hint-' + item.key">
            {{
              work.profile?.personal &&
              (item.key === "profile" || item.key === "skills")
                ? item.key === "profile"
                  ? "회사에서 부서와 직무를 등록하면 이 설정에 따라 참고합니다."
                  : "소속이 확인된 후 별도로 켤 수 있습니다."
                : item.hint
            }}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          class="switch"
          :aria-labelledby="'context-' + item.key"
          :aria-describedby="'hint-' + item.key"
          :aria-checked="
            item.key === 'skills' ? work.skillsEnabled : work.data[item.key]
          "
          :data-testid="'context-' + item.key"
          :disabled="
            locked ||
            (item.key !== 'enabled' && !work.data.enabled) ||
            (item.key === 'skills' && !work.profile?.department)
          "
          @click="work.toggle(item.key)"
        >
          <span />
        </button>
      </div>
      <p class="notice">
        관련 있는 정보만 질문과 함께 FACTOR AI로 보냅니다. 기업 MCP 조회 결과는
        제외합니다. 설정을 꺼도 직접 보관한 질문과 기준은 이 PC에 남습니다.
      </p>
      <details
        v-if="work.data.bookmarks.length"
        class="saved-questions"
        data-testid="context-questions"
      >
        <summary>
          보관한 질문 <span>{{ work.bookmarks.length }}</span>
        </summary>
        <p>
          같은 계정과 소속으로 로그인하면 이 PC에서 다시 쓸 수 있습니다. 답변은
          보관되지 않습니다.
        </p>
        <ul>
          <li
            v-for="b in work.bookmarks"
            :key="b.question"
            class="pair"
            data-testid="context-question"
          >
            <div class="value">{{ b.question }}</div>
            <button
              class="subtle"
              type="button"
              :disabled="locked"
              data-testid="context-forget"
              @click="work.toggleQuestion(b.question, b.scope)"
            >
              보관 해제
            </button>
          </li>
        </ul>
        <p v-if="work.otherBookmarks" class="outside">
          현재 소속에서 사용하지 않는 질문 {{ work.otherBookmarks }}개도 전체
          삭제할 때 함께 지워집니다.
        </p>
        <button
          type="button"
          class="subtle clear"
          :disabled="locked"
          data-testid="context-clear-questions"
          @click="deleting = 'questions'"
        >
          이 계정의 보관 질문 모두 삭제
        </button>
        <div
          v-if="deleting === 'questions'"
          class="confirm"
          @keydown.esc.stop="cancel"
        >
          <p>
            이 PC에 보관한 질문 {{ work.data.bookmarks.length }}개를 모두
            지울까요? 되돌릴 수 없습니다.
          </p>
          <button type="button" :disabled="disabled" @click="cancel">
            취소
          </button>
          <button
            type="button"
            :disabled="disabled"
            class="remove"
            data-testid="context-clear-questions-confirm"
            @click="remove"
          >
            모두 삭제
          </button>
        </div>
      </details>
      <header class="rules-head">
        <div>
          <h4>
            기억한 업무 기준 <span>{{ work.rules.length }}</span>
          </h4>
          <p>
            이 PC의 내 계정에만 저장됩니다. 소속이 달라지면 이전 기준은 적용되지
            않습니다.
          </p>
        </div>
        <button
          type="button"
          v-if="work.data.enabled && work.scope"
          data-testid="context-add"
          :disabled="locked"
          @click="edit()"
        >
          <Plus :size="14" aria-hidden="true" />추가
        </button>
      </header>
      <form
        v-if="draft"
        data-testid="rule-editor"
        @submit.prevent="submit"
        @keydown.esc.stop.prevent="cancel"
      >
        <label
          >업무<input
            ref="first"
            v-model.trim="draft.topic"
            data-testid="rule-topic"
            required
            maxlength="56"
            :disabled="disabled"
        /></label>
        <label
          >적용 조건<input
            v-model.trim="draft.condition"
            data-testid="rule-condition"
            required
            maxlength="100"
            :disabled="disabled"
        /></label>
        <label
          >판단 기준<textarea
            v-model.trim="draft.rule"
            data-testid="rule-text"
            rows="2"
            required
            minlength="4"
            maxlength="200"
            :disabled="disabled"
          />
        </label>
        <p>한 줄로 작성해 주세요. 개인정보와 인증 정보는 입력하지 마세요.</p>
        <div class="actions">
          <button type="button" :disabled="disabled" @click="cancel">
            취소</button
          ><button
            type="submit"
            class="save"
            data-testid="rule-submit"
            :disabled="disabled"
          >
            저장
          </button>
        </div>
      </form>
      <ul v-if="work.rules.length">
        <li v-for="r in work.rules" :key="r.id" data-testid="context-rule">
          <div class="pair">
            <div>
              <p>{{ r.topic }} · {{ r.condition }}</p>
              <div class="value">{{ r.rule }}</div>
            </div>
            <div class="actions">
              <button
                v-if="work.data.enabled"
                class="subtle"
                type="button"
                :disabled="locked"
                data-testid="context-edit"
                @click="edit(r)"
              >
                수정
              </button>
              <button
                class="subtle"
                type="button"
                :disabled="locked"
                data-testid="context-delete"
                @click="deleting = r.id"
              >
                삭제
              </button>
            </div>
          </div>
          <div
            class="confirm"
            v-if="deleting === r.id"
            @keydown.esc.stop="cancel"
          >
            <p>이 기준을 삭제할까요?</p>
            <button type="button" :disabled="disabled" @click="cancel">
              취소
            </button>
            <button
              type="button"
              class="remove"
              data-testid="context-delete-confirm"
              :disabled="disabled"
              @click="remove"
            >
              삭제
            </button>
          </div>
        </li>
      </ul>
      <p v-if="work.otherCount" class="outside">
        현재 소속에서 사용하지 않는 기준 {{ work.otherCount }}개는 전체 삭제할
        때 함께 지워집니다.
      </p>
      <button
        v-if="work.data.rules.length"
        type="button"
        class="subtle clear"
        :disabled="locked"
        data-testid="context-clear"
        @click="deleting = 'all'"
      >
        이 계정의 모든 기준 삭제
      </button>
      <div v-if="deleting === 'all'" class="confirm" @keydown.esc.stop="cancel">
        <p>
          이 PC에 저장한 내 기준 {{ work.data.rules.length }}개를 모두 지울까요?
          되돌릴 수 없습니다.
        </p>
        <button type="button" :disabled="disabled" @click="cancel">취소</button>
        <button
          type="button"
          :disabled="disabled"
          class="remove"
          data-testid="context-clear-confirm"
          @click="remove"
        >
          모두 삭제
        </button>
      </div>
    </template>
    <p v-if="work.error" role="alert" class="problem">{{ work.error }}</p>
  </section>
</template>
<style scoped>
.context {
  border-top: 1px solid #e5e5e5;
  padding: 22px 0 26px;
  color: #1a1c21;
  overflow-wrap: anywhere;
}
header,
.pair,
.actions,
.confirm,
button {
  display: flex;
  align-items: center;
  gap: 8px;
}
header,
.pair {
  justify-content: space-between;
  gap: 16px;
}
header {
  flex-wrap: wrap;
  margin-bottom: 10px;
}
header > div {
  flex: 1 1 180px;
}
.pair {
  padding: 11px 0;
}
h3,
h4,
p,
ul {
  margin: 0;
}
h3 {
  font-size: 17px;
  font-weight: 650;
}
h4,
.saved-questions summary {
  font-size: 15px;
  font-weight: 580;
  line-height: 1.5;
}
h4 span,
.saved-questions summary span {
  color: #65666a;
  font-weight: 450;
}
p {
  font-size: 13px;
  color: #60636a;
  line-height: 1.65;
  margin-top: 3px;
}
button {
  justify-content: center;
  border-radius: 8px;
  flex: none;
  border: 1px solid #dedfe2;
  padding: 5px 11px;
  background: white;
  min-height: 33px;
  line-height: 1.45;
  font-size: 13px;
  font-weight: 540;
  color: #33373d;
  white-space: nowrap;
}
.subtle {
  border-color: transparent;
  color: #51565c;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
button:hover:not(:disabled) {
  background: #f2f2f2;
}
.saved-questions summary:focus-visible,
button:focus-visible,
input:focus-visible,
textarea:focus-visible {
  outline: 2px solid #2156bd;
  outline-offset: 2px;
}
.switch {
  border: none;
  border-radius: 30px;
  height: 23px;
  min-height: 0;
  padding: 3px;
  width: 39px;
  justify-content: flex-start;
  background: #989da4;
}
.switch:hover:not(:disabled) {
  background: #7b7f85;
}
.switch[aria-checked="true"],
.switch[aria-checked="true"]:hover {
  background: #1c1c20;
  justify-content: flex-end;
}
.switch span {
  background: white;
  width: 17px;
  height: 17px;
  border-radius: 50%;
}
.notice,
form,
.confirm {
  padding: 12px 14px;
  background: #f6f6f7;
  border-radius: 10px;
}
.rules-head {
  margin-top: 22px;
}
.saved-questions {
  border-bottom: 1px solid #eee;
  padding: 16px 0;
}
.saved-questions summary {
  cursor: pointer;
}
.saved-questions .value {
  min-width: 0;
}
.saved-questions ul {
  margin-top: 10px;
}
ul {
  padding: 0;
  list-style: none;
}
li {
  border-top: 1px solid #eee;
}
li .pair {
  gap: 6px;
  flex-wrap: wrap;
}
.value {
  margin-top: 3px;
  font-size: 14px;
  line-height: 1.65;
}
.actions {
  flex-wrap: wrap;
  gap: 4px;
  justify-content: flex-end;
}
.actions .subtle {
  padding-inline: 7px;
}
form {
  display: grid;
  gap: 10px;
}
label {
  display: grid;
  gap: 6px;
  font-size: 14px;
}
input,
textarea {
  appearance: none;
  border: 1px solid #d6d9de;
  color: #1b1d20;
  min-width: 0;
  width: 100%;
  font: inherit;
  border-radius: 8px;
  padding: 9px 10px;
  resize: vertical;
  background: white;
}
.save,
.save:hover:not(:disabled) {
  background: #1b1c20;
  color: white;
}
.problem,
.remove,
.clear {
  color: #a13328;
}
.clear,
.problem,
.outside {
  margin-top: 10px;
}
.confirm {
  justify-content: flex-end;
  flex-wrap: wrap;
}
.confirm p {
  flex: 1 1 180px;
  margin: 0;
}
</style>
