// The response store always receives the complete server text immediately.
// Only the visual presentation catches up. Never invent an answer or schedule
// one timer per token. Both Vue applications import this same module.
import { computed, onBeforeUnmount, ref, watch } from 'vue'

const segmenter =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('ko', { granularity: 'grapheme' })
    : null
const MAX_ANIMATED_LENGTH = 8192
const FRAME_MS = 22
export const MAX_REVEAL_MS = 360

function cutAt(text, index) {
  if (index >= text.length) return text.length
  // Don't slice an emoji, Hangul Jamo cluster, a grouped number or a decimal.
  if (!segmenter) return text.length
  const segments = segmenter.segment(text)
  const endOf = (i) => {
    const part = segments.containing(i)
    return part.index + part.segment.length
  }
  let end = endOf(Math.max(0, index - 1))
  if (/[0-9.,+\-]/.test(text[end - 1])) {
    const more =
      text
        .slice(end)
        .match(/^[0-9.,:/%+\-]*(?:개|건|대|원|초|분|시간|명|톤|kg|ms)?/u)?.[0]
        .length || 0
    if (more) end = endOf(end + more - 1)
  }
  return end
}

export function createReveal(
  write,
  clock = {
    now: () => performance.now(),
    schedule: (fn, ms) => setTimeout(fn, ms),
    cancel: (timer) => clearTimeout(timer),
  },
) {
  let target = '',
    shown = 0,
    start = 0,
    base = 0,
    timer = null
  function stop() {
    if (timer !== null) clock.cancel(timer)
    timer = null
  }
  function flush() {
    stop()
    shown = target.length
    write(target, false)
  }
  function tick() {
    timer = null
    const elapsed = Math.max(0, clock.now() - start)
    const span = Math.min(
      MAX_REVEAL_MS,
      Math.max(1, (target.length - base) * 11),
    )
    if (elapsed >= span) return flush()
    const next = base + Math.ceil(((target.length - base) * elapsed) / span)
    shown = cutAt(target, Math.max(shown, next))
    if (shown >= target.length) return flush()
    write(target.slice(0, shown), true)
    timer = clock.schedule(tick, Math.min(FRAME_MS, span - elapsed))
  }
  function set(next, immediate = false) {
    const previous = target
    target = next
    // Replacements include stop/error/blocked states. Purge stale text at once.
    if (
      immediate ||
      !next ||
      next.length > MAX_ANIMATED_LENGTH ||
      !next.startsWith(previous)
    )
      return flush()
    if (next === previous) return
    if (timer !== null) {
      // An advancing stream never pushes the current animation deadline back.
      if (clock.now() - start >= MAX_REVEAL_MS) flush()
      return
    }
    // For a large block display a short opening line or the first phrase in the
    // same paint. A single small network delta is its own typing effect.
    const first = next
      .slice(0, 36)
      .match(/^.{3,30}?(?:[.!?。]\s|\n)/u)?.[0]?.length
    const count = previous ? 6 : first || (next.length > 120 ? 18 : 6)
    base = shown = cutAt(next, Math.min(next.length, shown + count))
    if (shown >= next.length) return flush()
    start = clock.now()
    write(next.slice(0, shown), true)
    timer = clock.schedule(tick, FRAME_MS)
  }
  return { set, flush, stop }
}

export function useTypingReveal(getText, { instant = () => false } = {}) {
  const state = ref({ text: '', typing: false })
  const reveal = createReveal((text, typing) => {
    if (text !== state.value.text || typing !== state.value.typing)
      state.value = { text, typing }
  })
  const motion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')
  const immediate = () =>
    !!(motion?.matches || globalThis.document?.hidden || instant())
  const sync = () => {
    if (immediate()) reveal.flush()
  }
  motion?.addEventListener?.('change', sync)
  globalThis.document?.addEventListener('visibilitychange', sync)
  watch(
    [() => String(getText() ?? ''), instant],
    ([text]) => reveal.set(text, immediate()),
    { immediate: true },
  )
  onBeforeUnmount(() => {
    reveal.stop()
    motion?.removeEventListener?.('change', sync)
    globalThis.document?.removeEventListener('visibilitychange', sync)
  })
  return {
    visible: computed(() => state.value.text),
    typing: computed(() => state.value.typing),
    flush: reveal.flush,
  }
}
