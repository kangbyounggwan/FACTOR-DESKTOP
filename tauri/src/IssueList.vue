<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  useId,
  watch,
} from "vue";
import type { LegacyIssues } from "./legacy-cards";

const props = defineProps<{ card: LegacyIssues; hidePhotoNotice?: boolean }>();
const id = useId();
const items = computed(() => props.card.items ?? []);
const more = computed(
  () =>
    props.card.more_text ||
    (props.card.more > 0 ? "외 " + props.card.more + "건" : ""),
);

// Long text folds to three lines. Whether it is long depends on the width,
// so measure it instead of counting characters.
const root = ref<HTMLElement>();
const open = reactive(new Set<number>());
const long = reactive(new Set<number>());
function measure() {
  root.value
    ?.querySelectorAll<HTMLElement>("[data-reason]")
    .forEach((element) => {
      const index = Number(element.dataset.reason);
      if (open.has(index)) return;
      if (element.scrollHeight > element.clientHeight + 1) long.add(index);
      else long.delete(index);
    });
}
let watcher: ResizeObserver | undefined;
onMounted(() => {
  measure();
  if (typeof ResizeObserver === "undefined" || !root.value) return;
  watcher = new ResizeObserver(measure);
  watcher.observe(root.value);
});
onBeforeUnmount(() => watcher?.disconnect());
watch(
  () => props.card,
  async () => {
    open.clear();
    long.clear();
    await nextTick();
    measure();
  },
);
function toggle(index: number) {
  if (open.has(index)) open.delete(index);
  else open.add(index);
}
</script>
<template>
  <section
    ref="root"
    class="issue-list"
    data-testid="graph-issues"
    :aria-labelledby="id + '-title'"
  >
    <header>
      <h3 :id="id + '-title'">
        {{ card.title || "Open Issue 목록"
        }}<template v-if="card.period && !card.title.includes(card.period)">
          · {{ card.period }}</template
        >
      </h3>
      <span v-if="card.count" class="count" data-testid="graph-issues-count">{{
        card.count
      }}</span>
    </header>
    <p
      v-if="items.some((it) => it.photo || it.photo_full)"
      class="photo-info"
      data-testid="issue-photo-info"
    >
      현상 사진을 누르면 확대됩니다. 표의 첨부·결과 사진과는 별도입니다.
    </p>
    <ol v-if="items.length">
      <li v-for="(item, i) in items" :key="i" data-testid="graph-issue">
        <div class="body">
          <p
            v-if="item.severity || item.status || item.no"
            class="tags"
            data-testid="graph-issue-tags"
          >
            <span
              v-if="item.severity"
              class="grade"
              :data-grade="item.severity.slice(0, 1).toUpperCase()"
              ><span class="sr-only">등급 </span>{{ item.severity }}</span
            >
            <span v-if="item.status" class="status"
              ><span class="sr-only">상태 </span>{{ item.status }}</span
            >
            <span v-if="item.no" class="no"
              ><span class="sr-only">NCR 번호 </span>{{ item.no }}</span
            >
          </p>
          <h4>{{ item.title || "(제목 없음)" }}</h4>
          <p v-if="item.meta" class="meta">{{ item.meta }}</p>
          <p
            v-if="item.reason"
            :id="id + '-reason-' + i"
            class="reason"
            :class="{ open: open.has(i) }"
            :data-reason="i"
          >
            {{ item.reason }}
          </p>
          <button
            v-if="item.reason && (long.has(i) || open.has(i))"
            type="button"
            class="fold"
            data-testid="graph-issue-fold"
            :aria-expanded="open.has(i)"
            :aria-controls="id + '-reason-' + i"
            @click="toggle(i)"
          >
            {{ open.has(i) ? "접기" : "펼치기" }}
          </button>
          <p v-if="item.sub" class="sub">{{ item.sub }}</p>
          <p
            v-if="!hidePhotoNotice && !item.photo && !item.photo_full"
            class="sub"
            data-testid="issue-photo-unavailable"
          >
            이 답변에 현상 사진 링크가 없습니다.
          </p>
        </div>
        <div
          v-if="$slots.photo && (item.photo || item.photo_full)"
          class="photo"
        >
          <slot name="photo" :item="item" :index="i" />
        </div>
      </li>
    </ol>
    <p v-else class="none">표시할 항목이 없습니다.</p>
    <p v-if="more" class="more" data-testid="graph-issues-more">{{ more }}</p>
  </section>
</template>
<style scoped>
.photo-info {
  margin: 4px 0 10px;
  font-size: 12.5px;
  color: #555b65;
  line-height: 1.55;
}
.issue-list {
  box-sizing: border-box;
  width: 100%;
  min-width: 260px;
  max-width: 900px;
  margin: 12px 0;
  padding: 14px 16px 6px;
  border: 1px solid #e3e3e6;
  border-radius: 12px;
  background: #fff;
  color: #1b1c20;
  /* Answer text keeps line breaks; the card lays out its own. */
  white-space: normal;
  container: issues / inline-size;
}
header {
  display: flex;
  align-items: baseline;
  gap: 12px;
  padding-bottom: 11px;
}
h3,
h4 {
  min-width: 0;
  margin: 0;
  letter-spacing: -0.2px;
  overflow-wrap: anywhere;
}
h3 {
  flex: 1;
  font-size: 15px;
  line-height: 1.45;
  font-weight: 650;
}
.count {
  flex: none;
  color: #55585f;
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
p {
  margin: 0;
  color: #62656e;
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
ol {
  margin: 0;
  padding: 0;
  list-style: none;
}
li {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 12px 0;
  border-top: 1px solid #efeff1;
}
.body {
  flex: 1;
  min-width: 0;
}
.tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 8px;
  margin-bottom: 3px;
  font-size: 12.5px;
}
.grade {
  min-width: 20px;
  padding: 0 5px;
  border: 1px solid #d6d7db;
  border-radius: 5px;
  color: #43464d;
  font-weight: 650;
  line-height: 18px;
  text-align: center;
}
.grade[data-grade="S"] {
  border-color: #e3b3ae;
  color: #a3332d;
}
.grade[data-grade="A"] {
  border-color: #e2c496;
  color: #925300;
}
.status {
  color: #34363b;
  font-weight: 600;
}
.no {
  color: #74777f;
  font-variant-numeric: tabular-nums;
}
h4 {
  font-size: 14.5px;
  line-height: 1.5;
  font-weight: 600;
}
.meta {
  font-size: 12.5px;
}
.reason {
  display: -webkit-box;
  margin-top: 6px;
  overflow: hidden;
  color: #34363b;
  font-size: 13.5px;
  line-height: 1.65;
  white-space: pre-line;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
}
.reason.open {
  display: block;
  -webkit-line-clamp: unset;
  line-clamp: unset;
}
.fold {
  display: inline-flex;
  min-height: 24px;
  margin-top: 1px;
  color: #55585f;
  font-size: 12.5px;
  font-weight: 550;
  text-decoration: underline;
  text-decoration-color: #c4c5ca;
  text-underline-offset: 3px;
}
.fold:hover {
  color: #18191d;
}
.sub {
  margin-top: 5px;
  color: #74777f;
  font-size: 12.5px;
}
/* The parent draws the thumbnail; this only keeps its place. */
.photo {
  flex: none;
  width: 84px;
  height: 84px;
  overflow: hidden;
  border-radius: 8px;
  background: #f3f3f4;
}
.photo > :deep(*) {
  max-width: 100%;
  max-height: 100%;
}
.none {
  padding: 12px 0;
  border-top: 1px solid #efeff1;
}
.more {
  padding: 10px 0 8px;
  border-top: 1px solid #efeff1;
  color: #55585f;
  font-size: 12.5px;
}

@container issues (max-width: 420px) {
  li {
    gap: 10px;
  }
  .photo {
    width: 60px;
    height: 60px;
  }
}
@media (forced-colors: active) {
  .photo {
    border: 1px solid GrayText;
  }
}
@media print {
  .issue-list {
    max-width: none;
    border-color: #999;
  }
  li {
    break-inside: avoid;
  }
  .reason {
    display: block;
    -webkit-line-clamp: unset;
    line-clamp: unset;
  }
  .fold {
    display: none;
  }
}
</style>
