<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { Check, LoaderCircle, ServerCog, Trash2, X } from "@lucide/vue";
import { serviceIcons } from "./service-icons";
import type { PluginPrompt } from "./plugin-dialog";
import "./plugin-dialog.css";

const props = defineProps<{ view: PluginPrompt }>();
const emit = defineEmits<{ primary: []; dismiss: [] }>();
const dialog = ref<HTMLDialogElement>();
const title = ref<HTMLElement>();
const id = useId();
const icon = computed(() => {
  const service = props.view.service;
  return service && Object.hasOwn(serviceIcons, service)
    ? serviceIcons[service]
    : "";
});
const badge = computed(() => {
  switch (props.view.tone) {
    case "busy":
      return LoaderCircle;
    case "error":
      return X;
    case "success":
      return Check;
    case "danger":
      return Trash2;
    default:
      return null;
  }
});
function dismiss() {
  if (!props.view.locked) emit("dismiss");
}
function focusStep() {
  const box = dialog.value;
  if (!box?.open) return;
  const inner = box.querySelector(".plugin-dialog-inner");
  if (inner) inner.scrollTop = 0;
  const field = box.querySelector<HTMLElement>(
    "[data-initial-focus]:not(:disabled)",
  );
  // Never select the destructive action or restart an authorization on Enter.
  (field ?? title.value)?.focus({ preventScroll: true });
}
onMounted(() => {
  dialog.value?.showModal();
  focusStep();
});
watch(() => props.view.step, focusStep, { flush: "post" });
onBeforeUnmount(() => dialog.value?.close());
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="plugin-dialog"
      data-testid="plugin-dialog"
      :data-modal="view.step"
      :data-tone="view.tone"
      :data-service="view.service || 'server'"
      :data-wide="!!view.wide"
      aria-modal="true"
      :aria-labelledby="id + '-title'"
      :aria-describedby="id + '-description'"
      @cancel.prevent="dismiss"
    >
      <div class="plugin-dialog-inner">
        <button
          v-if="!view.locked"
          class="plugin-dialog-close"
          type="button"
          aria-label="창 닫기"
          data-testid="plugin-dialog-close"
          @click="dismiss"
        >
          <X aria-hidden="true" />
        </button>
        <div class="plugin-dialog-icon" aria-hidden="true">
          <img v-if="icon" :src="icon" alt="" draggable="false" />
          <ServerCog v-else />
          <span v-if="badge" class="plugin-dialog-badge"
            ><component :is="badge"
          /></span>
        </div>
        <h2
          ref="title"
          class="plugin-dialog-title"
          tabindex="-1"
          :id="id + '-title'"
        >
          {{ view.title }}
        </h2>
        <p
          class="plugin-dialog-description"
          :id="id + '-description'"
          aria-live="polite"
          aria-atomic="true"
        >
          {{ view.description }}
        </p>
        <div v-if="$slots.default" class="plugin-dialog-body"><slot /></div>
        <div class="plugin-dialog-actions">
          <button
            v-if="view.secondary && !view.locked"
            class="plugin-dialog-secondary"
            data-testid="plugin-dialog-secondary"
            type="button"
            @click="dismiss"
          >
            {{ view.secondary }}
          </button>
          <button
            v-if="view.primary"
            class="plugin-dialog-primary"
            type="button"
            data-testid="plugin-dialog-primary"
            :disabled="view.locked || view.primaryDisabled"
            @click="emit('primary')"
          >
            {{ view.primary }}
          </button>
        </div>
      </div>
    </dialog>
  </Teleport>
</template>
