<script setup lang="ts">
// Radial projection of a splined drive shaft and its mounting flange.
function point(a: number, r: number, x = 0) {
  return [x + Math.sin(a) * r * 0.52, Math.cos(a) * r]
}
function gear(x: number, r: number, n: number) {
  return Array.from({ length: n * 4 }, (_, i) =>
    point(((i + 0.5) * Math.PI) / (n * 2), i % 4 < 2 ? r : r * 0.87, x).join(','),
  ).join(' ')
}
</script>
<template>
  <svg class="drawing" viewBox="0 0 490 236" fill="none" aria-hidden="true">
    <defs>
      <pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse">
        <path d="M24 0H0V24" stroke="#c5d7fa" stroke-width=".75" />
      </pattern>
      <linearGradient id="steel" x1="0" y1="0" x2="0" y2="1">
        <stop stop-color="#c3d8ff" />
        <stop offset=".33" stop-color="#f8fbff" />
        <stop offset=".6" stop-color="#e0edff" />
        <stop offset="1" stop-color="#97b9fb" />
      </linearGradient>
      <linearGradient id="fade">
        <stop stop-color="white" stop-opacity="0" />
        <stop stop-color="white" offset=".35" />
      </linearGradient>
      <mask id="trim"><rect width="490" height="236" fill="url(#fade)" /></mask>
    </defs>
    <rect width="490" height="236" fill="url(#grid)" mask="url(#trim)" />
    <g transform="translate(247 118) rotate(-17)" stroke="#3268cf" stroke-width="1.1" stroke-linejoin="round">
      <path d="M-226 0H222M-80 -108V106M99 -97V96" stroke-dasharray="7 4 2 4" opacity=".6" />
      <g stroke="#709bea" stroke-width=".85">
        <path
          d="M-173 -30V-92M-173 -82H-80M-178 -77l10 -10M-85 -77l10 -10M92 74H187M181 31V81M176 79l10 -10M94 79l10 -10"
        />
        <path d="M-74 95H74M70 89l9 11M74 64V102M-79 89l9 11M-143 0v62h-55" stroke-dasharray="3 3" />
      </g>
      <path d="M-176 -21H-103V21H-176a11 21 0 0 1 0 -42" fill="url(#steel)" />
      <path
        v-for="i in 7"
        :key="i"
        :d="'M' + (-176 - Math.sin(i * 0.39) * 11) + ' ' + Math.cos(i * 0.39) * 21 + 'h70'"
        stroke-width=".8"
      />
      <g v-for="x in [-123, -117, -112]" :key="x"><ellipse :cx="x" rx="14" ry="28" fill="url(#steel)" /></g>
      <path d="M-110 -27h55v54h-55a14 27 0 0 1 0 -54" fill="url(#steel)" />
      <polygon
        v-for="i in 18"
        :key="i"
        :points="gear(i - 98, 72, 26)"
        :fill="i === 18 ? '#eaf3ff' : '#aac8ff'"
        :stroke-width="i === 18 ? 1.3 : 0.55"
      />
      <ellipse cx="-80" rx="30" ry="57" fill="#f7fbff" />
      <ellipse cx="-80" rx="26" ry="51" />
      <ellipse
        v-for="i in 10"
        :key="i"
        :cx="point(i * 0.628, 45, -80)[0]"
        :cy="point(i * 0.628, 45, -80)[1]"
        rx="2.7"
        ry="5"
        fill="#90b4ff"
      />
      <path d="M-80 -36H-58V36H-80a19 36 0 0 1 0 -72" fill="url(#steel)" />
      <ellipse cx="-58" rx="19" ry="36" fill="#eaf3ff" />
      <path d="M-58 -23H74V23H-58a12 23 0 0 1 0 -46" fill="url(#steel)" />
      <path d="M-49 -14H53M-53 16H66M-61 -7h116" opacity=".65" />
      <g v-for="x in [-44, -39, 38, 43]" :key="x"><path :d="'M' + x + ' -23a12 23 0 0 0 0 46'" /></g>
      <path d="M55 -43h22v86H55a23 43 0 0 1 0 -86" fill="url(#steel)" />
      <polygon
        v-for="i in 24"
        :key="i"
        :points="gear(i + 54, 58, 22)"
        :fill="i === 24 ? '#eaf3ff' : '#b2cfff'"
        :stroke-width="i === 24 ? 1.3 : 0.55"
      />
      <ellipse cx="78" rx="23" ry="44" fill="#f2f8ff" />
      <path d="M78 -33H110V33H78a17 33 0 0 1 0 -66" fill="url(#steel)" />
      <ellipse cx="110" rx="17" ry="33" fill="#e9f2ff" />
      <path d="M110 -21H181V21H110a11 21 0 0 1 0 -42" fill="url(#steel)" />
      <path
        v-for="i in 11"
        :key="i"
        :d="'M' + (122 - Math.sin(i * 0.26) * 11) + ' ' + Math.cos(i * 0.26) * 21 + 'h59'"
        stroke-width=".9"
      />
      <polygon :points="gear(181, 22, 19)" fill="#eef6ff" />
      <ellipse cx="181" rx="6.5" ry="13" fill="#acc9ff" />
      <ellipse cx="183" rx="4.5" ry="10" fill="#dbeaff" />
      <path d="M168 0H216M181 -35V35" stroke-dasharray="6 3" opacity=".65" />
    </g>
  </svg>
</template>
