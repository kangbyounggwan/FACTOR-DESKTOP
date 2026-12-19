<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { createReveal } from "../scripts/live-typing.mjs";

// A complete card receipt may win the race against the first animation
// frame. Continue at the visible prefix and reserve the final layout so a
// table, photo or focused button below never moves during the reveal.
const props = defineProps<{ pieces: string[]; prefix: string }>();
const text = props.pieces.join("");
const start = text.startsWith(props.prefix) ? props.prefix.length : 0;
const limit = ref(start);
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const flush = () => writer.flush();
function detach() {
  motion.removeEventListener("change", flush);
  document.removeEventListener("visibilitychange", flush);
}
const writer = createReveal((part, typing) => {
  limit.value = start + part.length;
  if (!typing) detach();
});
motion.addEventListener("change", flush);
document.addEventListener("visibilitychange", flush);
writer.set(
  text.slice(start),
  document.hidden || motion.matches || (!!props.prefix && !start),
);
if (limit.value === text.length) detach();
onBeforeUnmount(() => {
  writer.stop();
  detach();
});
const parts = computed(() => {
  let i = 0;
  return props.pieces.map((piece) => {
    const take = Math.max(0, limit.value - i);
    i += piece.length;
    return [piece.slice(0, take), piece.slice(take)];
  });
});
</script>
<template>
  <p
    class="answer-text"
    :data-typing="limit < text.length"
    @pointerdown="flush"
  >
    <template v-for="([shown, rest], i) of parts" :key="i">
      <strong v-if="i % 2"
        >{{ shown }}<span v-if="rest" class="tail">{{ rest }}</span></strong
      >
      <template v-else
        >{{ shown }}<span v-if="rest" class="tail">{{ rest }}</span></template
      >
    </template>
  </p>
</template>
<style scoped>
@media screen {
  .tail {
    color: transparent;
    text-shadow: none;
  }
}
@media (forced-colors: active) {
  .tail {
    color: inherit;
  }
}
</style>
