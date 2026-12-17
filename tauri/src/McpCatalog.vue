<script setup lang="ts">
import { computed, ref, watch, nextTick } from "vue";
import PluginDialog from "./PluginDialog.vue";
import type { PluginPrompt } from "./plugin-dialog";
import AccountConnect from "./AccountConnect.vue";
import { type PluginAccounts } from "./plugin-accounts";
import {
  Search,
  ChevronDown,
  ArrowRight,
  ServerCog,
  RefreshCw,
  X,
} from "@lucide/vue";
import CopyText from "./CopyText.vue";
import { serviceIcons } from "./service-icons";
import { filterCatalog, type AvailablePlugin } from "./mcp-catalog.mjs";

const props = defineProps<{
  plugins: AvailablePlugin[];
  enterprise: boolean;
  accounts: PluginAccounts;
  openService?: string;
}>();
const emit = defineEmits<{
  choose: [id: string];
  login: [];
  settings: [];
  opened: [];
  connections: [];
  reload: [];
}>();
const query = ref("");
const category = ref("");
const openId = ref("");
const search = ref<HTMLInputElement>();
const items = computed(() => props.plugins.map(({ item }) => item));
const groups = computed(() => [
  ...new Set(items.value.map((item) => item.group)),
]);
const matches = computed(() => filterCatalog(query.value, "", items.value));
const filters = computed(() =>
  ["", ...groups.value].map((name) => ({
    name,
    count: matches.value.filter((item) => !name || name === item.group).length,
  })),
);
const rows = computed(() =>
  props.plugins.filter(
    ({ item }) =>
      matches.value.includes(item) &&
      (!category.value || item.group === category.value),
  ),
);
const access = computed(() => props.accounts.access);
const signedIn = computed(
  () =>
    access.value.configured &&
    access.value.authenticated &&
    !!access.value.generation,
);
const status = computed(() => {
  if (!props.enterprise) return "";
  if (!access.value.configured)
    return "회사 서버를 설정하면 계정으로 연결할 수 있는 플러그인을 확인할 수 있습니다.";
  if (!signedIn.value)
    return "리포트를 연결하면 내 계정에 허용된 플러그인이 표시됩니다.";
  if (props.accounts.loading)
    return "연결 가능한 플러그인을 확인하고 있습니다.";
  if (props.accounts.error) return props.accounts.error;
  if (props.accounts.revoked)
    return "서버가 연결을 허용하지 않아 해당 플러그인을 숨겼습니다.";
  return props.plugins.length
    ? ""
    : "현재 계정이나 회사 정책에 허용된 플러그인이 없습니다.";
});
const restricted = ref<PluginPrompt>();
const accessNotice = ref<HTMLElement>();
watch(
  () => [signedIn.value, access.value.generation] as const,
  ([signed, generation], [was, previous]) => {
    if (!signed || !was || previous !== generation)
      restricted.value = undefined;
  },
);
function closeAccess(check = false) {
  restricted.value = undefined;
  if (check) reload();
  void nextTick(() =>
    (
      accessNotice.value?.querySelector<HTMLElement>("button") ??
      search.value ??
      document.querySelector<HTMLElement>('[data-testid="browse-catalog"]')
    )?.focus(),
  );
}
function reload() {
  emit("reload");
  if (signedIn.value) void props.accounts.recheck();
}
// A role or policy change must clear the selected category, old query and open detail.
watch(items, (available) => {
  if (category.value && !groups.value.includes(category.value))
    category.value = "";
  if (openId.value && !available.some((item) => item.id === openId.value))
    openId.value = "";
  if (!available.length) query.value = "";
});
function toggle(id: string) {
  if (props.openService) emit("opened");
  openId.value = openId.value === id ? "" : id;
}
function reset() {
  query.value = "";
  category.value = "";
  search.value?.focus();
}
function focus() {
  search.value?.focus({ preventScroll: true });
}
defineExpose({ focus });
// A link from Account may arrive before the new list of permissions. Only
// expand a service still offered to this account. Never start an OAuth flow.
watch(
  [() => props.openService, () => props.accounts.loading],
  async ([service, loading]) => {
    if (!service || loading) return;
    if (
      !signedIn.value ||
      !props.plugins.some(
        ({ item, action }) => item.id === service && action.kind === "account",
      )
    ) {
      emit("opened");
      return;
    }
    openId.value = service;
    emit("opened");
    await nextTick();
    if (openId.value !== service) return;
    const row = search.value
      ?.closest(".catalog")
      ?.querySelector<HTMLElement>(
        '[data-service="' + service + '"] .service-row',
      );
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "center" });
  },
  { immediate: true, flush: "post" },
);
watch([query, category], () => {
  if (props.openService) emit("opened");
  openId.value = "";
});
</script>
<template>
  <section class="catalog" data-testid="mcp-catalog" aria-label="기본 MCP 목록">
    <div
      v-if="status"
      ref="accessNotice"
      class="access-notice"
      :class="{ empty: !plugins.length }"
      data-testid="catalog-access"
    >
      <h3 v-if="!plugins.length && !accounts.loading">연결 가능한 플러그인</h3>
      <p role="status" class="catalog-notice">{{ status }}</p>
      <button
        v-if="!access.configured"
        type="button"
        class="secondary"
        @click="emit('settings')"
      >
        일반 설정 열기
      </button>
      <button
        v-else-if="!signedIn"
        type="button"
        class="secondary"
        @click="emit('login')"
      >
        서한 리포트 연결 위치로 이동
      </button>
      <button
        v-else-if="!accounts.loading"
        type="button"
        class="secondary"
        @click="reload"
      >
        <RefreshCw :size="15" aria-hidden="true" />다시 확인
      </button>
    </div>
    <p v-if="!plugins.length && !accounts.loading" class="local-hint">
      <button type="button" class="secondary" @click="emit('connections')">
        내 연결에서 생산 계산기 열기
      </button>
    </p>
    <div v-if="plugins.length" class="find">
      <Search :size="18" aria-hidden="true" />
      <input
        ref="search"
        v-model="query"
        type="search"
        maxlength="100"
        aria-label="기본 MCP 검색"
        placeholder="연결 가능한 플러그인 검색"
        @keydown.esc="query = ''"
      />
      <button
        v-if="query"
        type="button"
        aria-label="검색어 지우기"
        @click="
          query = '';
          focus();
        "
      >
        <X :size="17" />
      </button>
    </div>
    <div
      v-if="groups.length > 1"
      class="filters"
      role="group"
      aria-label="서비스 분류"
    >
      <button
        v-for="f in filters"
        :key="f.name"
        type="button"
        :aria-pressed="category === f.name"
        :aria-label="f.name || '전체'"
        @click="category = f.name"
      >
        {{ f.name || "전체" }} <span>{{ f.count }}</span>
      </button>
    </div>
    <div v-if="rows.length" class="columns" aria-hidden="true">
      <span>서비스</span><span>주요 용도</span><span>연결 상태</span>
    </div>
    <p role="status" class="sr-only">
      {{ category || "전체" }} {{ rows.length }}개 / 기본 MCP
      {{ plugins.length }}개
    </p>
    <div v-if="plugins.length && !rows.length" class="empty">
      <h3>일치하는 서비스가 없습니다</h3>
      <button type="button" class="secondary" @click="reset">
        전체 목록 보기
      </button>
    </div>
    <div
      v-for="{ item, action } in rows"
      :key="item.id"
      class="service"
      :data-service="item.id"
      :data-group="item.group"
      :class="{ expanded: item.id === openId }"
    >
      <button
        class="service-row"
        type="button"
        :aria-expanded="item.id === openId"
        :aria-controls="'details-' + item.id"
        @click="toggle(item.id)"
      >
        <span class="service-heading">
          <span class="glyph" aria-hidden="true">
            <img
              v-if="serviceIcons[item.id]"
              :src="serviceIcons[item.id]"
              alt=""
              draggable="false"
            /><ServerCog v-else :size="20" />
          </span>
          <span>{{ item.name }}</span>
        </span>
        <span class="purpose">{{
          action.kind === "account" && item.id === "figma"
            ? "디자인 파일과 페이지 목록 확인"
            : item.summary
        }}</span>
        <span
          class="availability"
          :class="{
            expired:
              action.kind === 'account' &&
              accounts.account(item.id)?.state === 'reauth',
            ready:
              action.kind === 'account'
                ? accounts.account(item.id)?.state === 'connected'
                : action.kind === 'select',
          }"
          >{{
            action.kind === "account"
              ? accounts.label(item.id)
              : action.kind === "select"
                ? action.label
                : item.auth === "public"
                  ? "로그인 없이 연결"
                  : "토큰으로 연결"
          }}</span
        >
        <ChevronDown class="disclosure" :size="16" aria-hidden="true" />
      </button>
      <div
        :id="'details-' + item.id"
        :hidden="openId !== item.id"
        class="catalog-details"
      >
        <AccountConnect
          v-if="openId === item.id && action.kind === 'account'"
          :key="item.id + '-' + accounts.access.generation"
          :item="item"
          :accounts="accounts"
          @recheck="restricted = $event"
        />
        <template v-else-if="openId === item.id && action.kind !== 'account'">
          <div class="requirements">
            <strong
              >{{ item.group }} ·
              {{ action.kind === "select" ? "등록된 MCP" : "원격 MCP" }}</strong
            >
          </div>
          <p>{{ item.requirement }}</p>
          <p v-if="item.auth === 'factor'">
            일반 채팅과 별도 경로입니다. 등록된 도구는 연결 후 목록에서
            확인하세요.
          </p>
          <div v-if="item.endpoint" class="address">
            <code>{{ item.endpoint }}</code>
            <CopyText :text="item.endpoint" label="주소 복사" />
          </div>
          <div class="catalog-actions">
            <button
              type="button"
              class="primary"
              @click="emit('choose', item.id)"
            >
              {{
                action.kind === "select"
                  ? "내 연결에서 열기"
                  : "추가 양식에 입력"
              }}
              <ArrowRight :size="15" />
            </button>
            <CopyText
              v-if="item.reference"
              :text="item.reference"
              label="안내 링크 복사"
            />
          </div>
        </template>
      </div>
    </div>
    <PluginDialog
      v-if="restricted && signedIn"
      :view="{ ...restricted, primaryDisabled: accounts.loading }"
      @dismiss="closeAccess()"
      @primary="closeAccess(true)"
    />
  </section>
</template>
<style scoped>
.catalog {
  --service-grid: minmax(180px, 1.05fr) minmax(160px, 1.65fr)
    minmax(108px, 0.7fr) 18px;
  min-width: 0;
  container-type: inline-size;
  color: #25262a;
}
.find {
  display: flex;
  align-items: center;
  min-height: 44px;
  padding: 0 13px;
  gap: 10px;
  background: #fff;
  border: 1px solid #dedfe2;
  border-radius: 11px;
  color: var(--muted);
  transition: border-color 0.16s;
}
.find:focus-within {
  outline: 3px solid #c3d9ff;
  border-color: var(--blue);
}
.find input {
  flex: 1;
  min-width: 0;
  border: 0;
  box-shadow: none;
  outline: none;
  padding: 0;
  margin: 0;
  background: none;
  height: 40px;
  font-size: 14px;
  color: #1c1d21;
}
.find input::placeholder {
  color: #797b84;
}
.find input::-webkit-search-cancel-button {
  display: none;
}
.find button {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  color: var(--muted);
}
.find button:hover {
  background: var(--subtle, #f5f5f6);
  color: #18191d;
}
.filters {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin: 12px 0 10px;
}
.filters button {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  min-height: 32px;
  padding: 4px 12px;
  border-radius: 16px;
  color: #4d5058;
  background: var(--subtle, #f5f5f6);
  font-size: 13px;
  font-weight: 540;
}
.filters button:hover {
  background: #ebecee;
  color: #18191d;
}
.filters button[aria-pressed="true"] {
  color: #fff;
  background: var(--blue);
}
.filters span {
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  opacity: 0.82;
}
.catalog-notice {
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--muted);
  margin: 0 0 14px;
  word-break: keep-all;
  overflow-wrap: anywhere;
}
.columns,
.service-row {
  display: grid;
  grid-template-columns: var(--service-grid);
  gap: 16px;
  align-items: center;
  text-align: left;
  padding: 11px 12px;
  color: #2c2e33;
}
.columns {
  padding-block: 8px;
  font-size: 12px;
  font-weight: 560;
  color: var(--muted);
  border-bottom: 1px solid var(--line);
}
.service {
  border-bottom: 1px solid var(--line);
}
.service-row {
  border-radius: 0;
  background: #fff;
  width: 100%;
  font-weight: 500;
  line-height: 1.5;
  cursor: pointer;
}
.service-row:hover,
.expanded,
.expanded .service-row {
  background: #f8f9fb;
  color: #2c2e33;
}
.service-row:focus-visible {
  outline-offset: -3px;
  border-radius: 8px;
}
.service-heading {
  display: flex;
  align-items: center;
  gap: 11px;
  font-weight: 620;
  font-size: 14px;
  overflow-wrap: anywhere;
  color: #1c1d21;
}
.glyph {
  display: grid;
  place-items: center;
  flex: none;
  width: 34px;
  height: 34px;
  background: transparent;
}
.glyph img {
  width: 26px;
  height: 26px;
  display: block;
  object-fit: contain;
}
.service:is([data-service="learn"], [data-service="factory"]) .glyph img {
  width: 24px;
  height: 24px;
}
.service[data-service="cloudflare"] .glyph img {
  width: 32px;
}
.purpose,
.availability {
  font-size: 13px;
  line-height: 1.55;
  color: #55585f;
  word-break: keep-all;
  overflow-wrap: anywhere;
}
.availability {
  font-size: 12px;
  font-weight: 560;
  color: var(--muted);
}
.availability.ready {
  color: #077050;
}
.availability.expired {
  color: #925300;
}
.disclosure {
  color: #8a8d94;
  transition: transform 0.16s;
}
.expanded .disclosure {
  transform: rotate(180deg);
}
.catalog-details {
  padding: 2px 35px 17px 57px;
  line-height: 1.65;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.catalog-details p {
  margin: 4px 0;
  color: #4d5058;
}
.requirements,
.catalog-actions,
.address {
  display: flex;
  align-items: center;
  gap: 6px 16px;
  flex-wrap: wrap;
}
.requirements strong {
  font-weight: 620;
  color: #2c2e33;
}
.requirements span {
  color: #895000;
}
.catalog-actions {
  margin-top: 10px;
}
.catalog-actions .primary {
  min-height: 36px;
  font-size: 13px;
  padding: 7px 12px;
  border-radius: 9px;
}
.address {
  background: white;
  padding: 5px 12px;
  margin-top: 10px;
  border: 1px solid var(--line);
  border-radius: 9px;
  justify-content: space-between;
}
.address code {
  font:
    12px/1.65 Consolas,
    monospace;
  white-space: normal;
  overflow-wrap: anywhere;
}
.access-notice:not(.empty) {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 0 16px;
  flex-wrap: wrap;
}
.access-notice:not(.empty) .catalog-notice {
  margin: 0;
}
.local-hint {
  display: flex;
  justify-content: center;
  border-top: 1px solid var(--line);
  padding: 18px 0;
}
.local-hint button {
  font-size: 13px;
  color: var(--muted);
  border: 0;
  box-shadow: none;
}
.empty {
  text-align: center;
  padding: 36px 8px;
}
.empty h3 {
  margin: 0 0 15px;
  font-size: 16px;
}
.empty .secondary {
  margin-inline: auto;
}
@container (max-width:650px) {
  .columns {
    display: none;
  }
  .service:first-of-type {
    border-top: 1px solid var(--line);
  }
  .service-row {
    grid-template-columns: minmax(0, 1fr) auto 16px;
    gap: 2px 10px;
    padding: 12px 5px;
  }
  .service-heading {
    grid-column: 1;
    grid-row: 1;
  }
  .availability {
    grid-column: 2;
    grid-row: 1;
  }
  .disclosure {
    grid-column: 3;
    grid-row: 1;
  }
  .purpose {
    grid-column: 1/4;
    grid-row: 2;
    margin-left: 45px;
  }
  .catalog-details {
    padding: 5px 10px 15px 50px;
  }
}
@container (max-width:390px) {
  .service-row {
    grid-template-columns: minmax(0, 1fr) 16px;
  }
  .purpose {
    grid-column: 1/3;
    margin-left: 0;
  }
  .availability {
    grid-column: 1;
    grid-row: 3;
  }
  .disclosure {
    grid-column: 2;
  }
  .catalog-details {
    padding: 5px 2px 15px;
  }
  .filters button {
    padding: 4px 9px;
  }
}
</style>
