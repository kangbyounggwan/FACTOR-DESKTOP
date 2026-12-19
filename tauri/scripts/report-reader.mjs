// Adapt only the pinned desktop bundle. Message creation timestamps, timeout
// handling, report polling and the authoritative service response stay intact.
function remove(code, pattern, count = 1) {
  const matches = code.match(pattern)
  if (matches?.length !== count) throw Error('Pinned report reader mismatch: ' + pattern)
  return code.replace(pattern, '')
}

export function quietProgress(code) {
  code = remove(code, /const now = ref\(Date.now\(\)\);[\s\S]*?(?=const cur = computed)/)
  code = remove(code, /\n +<span v-if="secs >= 3" [^\n]+/)
  code = remove(code, /\n +return secs\.value >= 3 \?[^\n]+;/)
  return code.replace('const w = PHASE_TEXT', 'return PHASE_TEXT')
    .replace('computed, onBeforeUnmount, onMounted, ref', 'computed')
}

export function quietSteps(code) {
  code = remove(code, /const now = ref\(Date.now\(\)\);[\s\S]*?(?=const list = computed)/)
  code = remove(code, /const secs = computed[\s\S]*?\n\}\);\n/)
  code = remove(code, /\n +return [^\n]*secs\.value[^\n]+;/)
  return code.replace('computed, onBeforeUnmount, onMounted, ref, watch', 'computed, ref')
    .replace('const head = making.value', 'return making.value')
}

export function quietReportCard(code) {
  code = remove(code, /const now = ref\(Date.now\(\)\);[\s\S]*?const elapsedText = computed[\s\S]*?\n\}\);\n/)
  code = remove(code, /    clearInterval\(clock\);\n/)
  code = remove(code, /const ETA = .*;\n/)
  code = remove(code, /\n +<span class="crc-eta t-muted">[^\n]+/g, 2)
  code = remove(code, /const backDuration = computed[^\n]+\n/)
  code = remove(code, /\n +:duration-text="backDuration"/)
  code = remove(code, /\n +<span v-if="elapsedText">[^\n]+/)
  return code.replace('elapsedText || readText', 'readText').replace('cardSteps, fmtElapsed,', 'cardSteps,')
}

export function quietReportBack(code) {
  code = remove(code, /    durationText: [^\n]+\n/)
  return remove(code, /\n +<template v-if="durationText">[\s\S]*?<\/template>/)
}
