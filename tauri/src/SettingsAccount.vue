<script setup lang="ts">
import { computed } from "vue";
import { Building2, ChevronRight, RefreshCw } from "@lucide/vue";
import { usePluginAccounts } from "./plugin-accounts";
import { serviceIcons } from "./service-icons";
import type { Profile } from "./api";

const props = defineProps<{
  profile?: Profile;
  companyName?: string;
  gateway?: boolean;
  authenticated: boolean;
  generation: number;
  busy: boolean;
}>();
const emit = defineEmits<{
  general: [];
  plugins: [];
  manage: [service: string];
}>();
const accounts = usePluginAccounts(() => ({
  configured: props.profile?.track === "seohan" && !!props.profile.api,
  authenticated: props.authenticated,
  generation: props.generation,
}));
const accountGroups = computed(() =>
  (["reauth", "connected"] as const)
    .map((state) => ({
      state,
      title: state === "reauth" ? "다시 연결 필요" : "사용 중",
      items: accounts.mine.filter(
        (item) => accounts.account(item.id)?.state === state,
      ),
    }))
    .filter((group) => group.items.length),
);
</script>
<template>
  <div class="account" data-testid="account-details">
    <section
      v-if="companyName || gateway"
      class="workspace-info"
      data-testid="account-enterprise"
    >
      <Building2 :size="24" aria-hidden="true" />
      <div>
        <h3>
          {{
            [companyName, gateway && "서한 지표"].filter(Boolean).join(" · ")
          }}
        </h3>
        <p>기업 MCP 연결됨 · 입력창에서 선택해 조회합니다.</p>
      </div>
      <button
        type="button"
        class="secondary"
        :disabled="busy"
        @click="emit('plugins')"
      >
        연결 관리
      </button>
    </section>
    <section v-if="profile?.track === 'seohan'" class="workspace-info">
      <Building2 :size="24" aria-hidden="true" />
      <div>
        <h3>서한 리포트</h3>
        <p data-testid="account-status">
          {{
            !profile.api
              ? "서버 설정 필요"
              : authenticated
                ? "연결됨"
                : "등록 필요"
          }}
        </p>
      </div>
      <button
        class="secondary"
        type="button"
        :disabled="busy"
        data-testid="account-action"
        @click="profile.api ? emit('plugins') : emit('general')"
      >
        {{
          !profile.api
            ? "서버 설정"
            : authenticated
              ? "연결 관리"
              : "등록 화면 열기"
        }}
      </button>
    </section>
    <p v-if="authenticated" class="scope">
      서한 리포트를 해제하면 관련 대화와 초안만 지워집니다. 일반 대화와 할 일,
      서버에 저장된 이력은 유지됩니다.
    </p>
    <section class="links">
      <div class="section-title">
        <h3>연결한 계정</h3>
        <button
          v-if="accounts.access.configured && authenticated"
          type="button"
          class="icon"
          aria-label="연결한 계정 새로고침"
          title="새로고침"
          :disabled="accounts.loading"
          @click="accounts.recheck()"
        >
          <RefreshCw :size="16" aria-hidden="true" />
        </button>
      </div>
      <p v-if="profile?.track === 'cloud'">
        기업 MCP는 플러그인에서 연결하고 관리합니다. 일반 대화에는 기업 계정이
        필요하지 않습니다.
      </p>
      <p v-else-if="!accounts.access.configured || !authenticated">
        서한 리포트를 연결하면 연결한 서비스와 재인증이 필요한 계정을 확인할 수
        있습니다.
      </p>
      <p v-else-if="accounts.loading" role="status">
        연결 상태를 확인하고 있습니다.
      </p>
      <p v-else-if="accounts.error" role="alert">{{ accounts.error }}</p>
      <p v-else-if="!accounts.mine.length">
        연결한 계정이 없습니다. MCP 및 플러그인에서 사용 가능한 서비스를
        확인하세요.
      </p>
      <template v-else>
        <div
          v-for="group in accountGroups"
          :key="group.state"
          class="group"
          role="group"
          :data-state="group.state"
          :data-testid="'account-group-' + group.state"
          :aria-labelledby="'account-group-title-' + group.state"
        >
          <h4 :id="'account-group-title-' + group.state">
            {{ group.title }}
            <span aria-hidden="true">{{ group.items.length }}</span>
          </h4>
          <ul>
            <li v-for="item in group.items" :key="item.id">
              <button
                type="button"
                class="row"
                :data-testid="'manage-' + item.id"
                @click="emit('manage', item.id)"
              >
                <span class="mark" aria-hidden="true">
                  <img
                    v-if="serviceIcons[item.id]"
                    :src="serviceIcons[item.id]"
                    alt=""
                    width="24"
                    height="24"
                  />
                </span>
                <span class="name">{{ item.name }}</span>
                <strong
                  :class="{
                    expired: accounts.account(item.id)?.state === 'reauth',
                  }"
                  >{{ accounts.label(item.id) }}</strong
                >
                <ChevronRight :size="16" aria-hidden="true" />
              </button>
            </li>
          </ul>
        </div>
      </template>
      <button
        type="button"
        class="manage"
        data-testid="account-plugins"
        @click="emit('plugins')"
      >
        MCP 및 플러그인 관리 <ChevronRight :size="15" aria-hidden="true" />
      </button>
    </section>
  </div>
</template>
<style scoped>
.account {
  color: #1b1c20;
}
.workspace-info,
.section-title {
  display: flex;
  align-items: center;
  gap: 14px;
}
.workspace-info {
  flex-wrap: wrap;
  padding-block: 2px 18px;
}
.workspace-info div {
  flex: 1;
  min-width: 145px;
  overflow-wrap: anywhere;
}
.workspace-info button {
  min-height: 36px;
}
.section-title {
  justify-content: space-between;
  margin-bottom: 10px;
}
h3 {
  font-size: 17px;
  line-height: 1.5;
  font-weight: 650;
}
p {
  color: #62656e;
  font-size: 14px;
  line-height: 1.7;
  margin: 4px 0 0;
}
.scope {
  font-size: 13px;
}
.links {
  margin-top: 15px;
  padding-top: 26px;
  border-top: 1px solid var(--nav-line);
}
ul {
  margin: 0;
  padding: 0;
  list-style: none;
}
.group + .group {
  margin-top: 14px;
}
h4 {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  color: #62656e;
  font-size: 13px;
  font-weight: 550;
}
h4 span {
  color: #8a8d95;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.group[data-state="reauth"] h4 {
  color: #925300;
}
li + li {
  border-top: 1px solid var(--nav-line);
}
/* The whole line opens that plugin's detail page. */
.row {
  justify-content: flex-start;
  gap: 14px;
  width: calc(100% + 20px);
  min-height: 54px;
  margin-inline: -10px;
  padding: 8px 10px;
  border-radius: 9px;
  color: #1b1c20;
  font-size: 14px;
  font-weight: 550;
  text-align: left;
  outline-offset: -3px;
}
.row:hover {
  background: #f5f5f6;
  color: #1b1c20;
}
.row:active {
  background: #eeeeef;
}
li:has(.row:hover),
li:has(.row:hover) + li,
li:has(.row:focus-visible),
li:has(.row:focus-visible) + li {
  border-top-color: transparent;
}
.mark {
  flex: none;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
}
.name {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.row strong {
  flex: none;
  max-width: 50%;
  font-size: 13px;
  font-weight: 540;
  color: #146956;
  text-align: right;
}
.row strong.expired {
  color: #925300;
}
.row > svg {
  margin-left: -6px;
  color: #8a8d95;
}
.row:hover > svg {
  color: #1b1c20;
}
.manage {
  gap: 4px;
  margin-top: 16px;
  color: var(--blue);
  font-size: 14px;
  min-height: 34px;
}
.manage:hover {
  text-decoration: underline;
}
</style>
