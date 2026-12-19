<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { LegacyIssue } from "./legacy-cards";

// Both chat surfaces share the decoder and viewer, but have separate native
// permissions. Only the parent knows which authenticated surface is active.
const props = defineProps<{
  item: Pick<LegacyIssue, "title" | "photo" | "photo_full" | "photo_cap">;
  generation?: number;
  read: (address: string) => Promise<ArrayBuffer>;
}>();
const button = ref<HTMLButtonElement>();
const modal = ref<HTMLDialogElement>();
const preview = ref("");
const larger = ref("");
const failed = ref(false);
const fullFailed = ref(false);
const loading = ref(false);
const loadingFull = ref(false);
let observer: IntersectionObserver | undefined;
let version = 0;
let zoom = 0;
let visible = false;
const label = () => props.item.photo_cap || "현상 사진";
const originalVisible = () =>
  !!larger.value ||
  (!!preview.value && !props.item.photo.endsWith("&width=480"));

function release(target: typeof preview) {
  if (target.value) URL.revokeObjectURL(target.value);
  target.value = "";
}
function dismiss() {
  ++zoom;
  loadingFull.value = false;
  fullFailed.value = false;
  release(larger);
  if (modal.value?.open) modal.value.close();
}
function clear() {
  ++version;
  dismiss();
  release(preview);
  failed.value = loading.value = false;
}
async function load(full = false) {
  const address = full ? props.item.photo_full : props.item.photo;
  const busy = full ? loadingFull : loading;
  const error = full ? fullFailed : failed;
  const target = full ? larger : preview;
  const session = version;
  const instance = zoom;
  const current = () => session === version && (!full || instance === zoom);
  if (!address || busy.value || target.value) return;
  error.value = false;
  busy.value = true;
  try {
    const bytes = await props.read(address);
    if (!current()) return;
    // Rust verifies both the MIME type and the file signature. No URL from
    // a report is ever used directly as an image, link or navigation target.
    const prefix = new Uint8Array(bytes, 0, 1)[0];
    const type = (
      {
        255: "image/jpeg",
        137: "image/png",
        71: "image/gif",
        82: "image/webp",
      } as Record<number, string>
    )[prefix];
    if (!type) throw new Error();
    const src = URL.createObjectURL(new Blob([bytes], { type }));
    try {
      const image = new Image();
      image.src = src;
      await image.decode();
      if (
        !image.naturalWidth ||
        !image.naturalHeight ||
        image.naturalWidth * image.naturalHeight > 40_000_000
      )
        throw new Error();
      if (current()) target.value = src;
    } finally {
      if (target.value !== src) URL.revokeObjectURL(src);
    }
  } catch {
    if (current()) error.value = true;
  } finally {
    if (current()) busy.value = false;
  }
}
function inspect() {
  if (!preview.value) {
    void load();
    return;
  }
  modal.value?.showModal();
  if (props.item.photo_full && props.item.photo_full !== props.item.photo)
    void load(true);
}
watch(
  () => [props.item, props.generation],
  () => {
    clear();
    if (visible) void load();
  },
);
onMounted(() => {
  if (!button.value) return;
  if (typeof IntersectionObserver === "undefined") {
    visible = true;
    void load();
    return;
  }
  observer = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) {
      visible = true;
      observer?.disconnect();
      void load();
    }
  });
  observer.observe(button.value);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  clear();
});
</script>

<template>
  <button
    ref="button"
    class="thumb"
    :data-state="
      preview ? 'ready' : failed ? 'error' : loading ? 'loading' : 'idle'
    "
    type="button"
    data-testid="issue-photo"
    :aria-label="
      failed
        ? '사진 다시 불러오기'
        : label() + (preview ? ' 확대' : ' 불러오기')
    "
    :title="failed ? '사진을 불러오지 못했습니다. 다시 시도하세요.' : label()"
    :aria-busy="loading"
    @click="inspect"
  >
    <img v-if="preview" :src="preview" alt="" />
    <template v-else-if="failed"
      ><span>로드 실패</span><strong>다시 시도</strong></template
    >
    <template v-else>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        width="18"
        height="18"
        aria-hidden="true"
      >
        <rect x="3" y="3" width="18" height="18" rx="3" />
        <path d="m3 17 5-5 4 4 5-6 4 5" />
        <circle cx="9" cy="8" r="1.5" />
      </svg>
      <span v-if="loading">불러오는 중</span>
    </template>
  </button>
  <Teleport to="body">
    <dialog
      ref="modal"
      class="issue-viewer"
      data-testid="issue-viewer"
      :aria-label="label()"
      @close="dismiss"
      @click.self="dismiss"
    >
      <figure v-if="preview">
        <header>
          <span>{{ item.title }}</span>
          <button
            type="button"
            aria-label="사진 닫기"
            autofocus
            @click="dismiss"
          >
            <svg
              viewBox="0 0 24 24"
              width="18"
              height="18"
              stroke="currentColor"
              stroke-width="1.8"
              aria-hidden="true"
            >
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </header>
        <img
          :src="larger || preview"
          :alt="label()"
          :data-resolution="originalVisible() ? 'original' : 'preview'"
        />
        <figcaption>
          {{ label() }}
          <span v-if="loadingFull" role="status">원본 불러오는 중</span>
          <button v-else-if="fullFailed" type="button" @click="load(true)">
            원본 다시 시도
          </button>
          <span v-else role="status" data-testid="issue-resolution">{{
            originalVisible() ? "원본" : "미리보기"
          }}</span>
        </figcaption>
      </figure>
    </dialog>
  </Teleport>
</template>

<style scoped>
.thumb {
  display: flex;
  justify-content: center;
  align-items: center;
  cursor: pointer;
  flex-direction: column;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 1px solid #e5e5e8;
  border-radius: 8px;
  background: #f6f6f7;
  color: #595c65;
  font-size: 11px;
  gap: 3px;
  line-height: 1.35;
  white-space: normal;
  overflow: hidden;
}
.thumb strong {
  color: #2157b4;
}
.thumb:focus-visible,
.issue-viewer button:focus-visible {
  outline: 2px solid #2458cc;
  outline-offset: -3px;
}
.thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  cursor: zoom-in;
}
.thumb:hover {
  border-color: #999ea6;
}
.issue-viewer {
  margin: auto;
  inset: 0;
  line-height: 1.5;
  border: none;
  border-radius: 14px;
  padding: 0;
  max-width: 94vw;
  max-height: 94vh;
  color: #202124;
  background: white;
  box-shadow: 0 18px 60px #0002;
}
.issue-viewer::backdrop {
  background: rgb(13 14 18 / 66%);
}
.issue-viewer figure {
  margin: 0;
  width: min(900px, 92vw);
}
.issue-viewer header,
.issue-viewer figcaption {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  min-height: 48px;
  font-size: 14px;
  overflow-wrap: anywhere;
}
.issue-viewer header {
  font-weight: 600;
}
.issue-viewer header span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.issue-viewer figcaption {
  font-size: 13px;
  color: #53545c;
  flex-wrap: wrap;
}
.issue-viewer button {
  flex: none;
  padding: 6px;
  border-radius: 6px;
}
.issue-viewer button:hover {
  background: #f2f2f4;
}
.issue-viewer img {
  display: block;
  width: 100%;
  object-fit: contain;
  max-height: calc(90vh - 124px);
  background: #f6f6f7;
}
</style>
