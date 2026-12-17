<script setup lang="ts">
// The card beside the pointer: the review alone, on white, filling the
// window the Rust side sized for it.
import AdviceReview from "./AdviceReview.vue";
import type { AdviceCard } from "./advice";

defineProps<{ state: { card: AdviceCard | null; seen: number } }>();
</script>
<template>
  <main v-if="state.card" :key="state.seen" class="advice-card">
    <AdviceReview
      :review="state.card.review"
      :app="state.card.app"
      :opinion="state.card.opinion"
      :provider="state.card.provider"
      card
    />
  </main>
</template>
<style>
html,
body {
  height: 100%;
  margin: 0;
  overflow: hidden;
  background: #fff;
}
.advice-card {
  height: 100vh;
  user-select: none;
  cursor: default;
}
</style>
