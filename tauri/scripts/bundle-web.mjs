import { copyFileSync, constants } from 'node:fs'
// Runs in the extracted report-web checkout with its locked Vite version.
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { reportAdapterPlugin } from './report-adapter.mjs'
const { build } = await import(pathToFileURL(resolve('node_modules/vite/dist/node/index.js')))
const {chartsOnly, seohanSite, ...options} = JSON.parse(process.argv[2])
if (!chartsOnly) await build({ ...options, plugins: [reportAdapterPlugin({seohanSite})] })
// This process runs only in a throwaway git archive. Do not mutate the pinned
// checkout or resolve a second, unverified copy of the chart packages.
const entry = resolve('factor-desktop-charts.mjs')
copyFileSync(new URL('./desktop-charts.mjs',import.meta.url), entry, constants.COPYFILE_EXCL)
await build({
  configFile: false, envFile:false, logLevel:'warn',
  // Library builds preserve process.env by default. WebView2 has no Node globals.
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {outDir: options.build.outDir, emptyOutDir:false, copyPublicDir:false,
    lib: {entry,formats:['es'],fileName:()=> 'factor-charts.js'}}
})
