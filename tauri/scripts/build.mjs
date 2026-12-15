import { writeFileSync, mkdirSync, copyFileSync, readFileSync, rmSync, cpSync, existsSync, statSync, readdirSync } from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import os from 'node:os'
import { loadProfile, siteProfile, config } from './profile.mjs'
import {
  bundle, revision, sourceFingerprint, distFingerprint, sha256, tar, releaseVersion, gitState,
  acquireBuildLock, buildEnvironment, verifyDependencies,
} from './report.mjs'
import { verificationKey } from './mcp-admin.mjs'

const track = process.argv[2]
const verify = process.argv.includes('--verify')
const field = process.argv.includes('--seohan-pc')
const localReport = process.argv.includes('--local-report')
if (localReport && !field) throw Error('Local reporting is only available on the Seohan field PC')
const site = process.argv.includes('--site') || field
if (site && (track !== 'seohan' || !verify)) throw Error('The site preset is for Seohan verification only')
const desktop = process.argv[3] === 'desktop'
const debug = process.argv.includes('--debug')
const bundled = !process.argv.includes('--no-bundle')
if (field && (!desktop || !verify || bundled || track !== 'seohan'))
  throw Error('Seohan PC requires the portable Seohan verification build')
if (verify && track !== 'seohan') throw Error('Verification is only available for Seohan')
const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 16)) throw Error('Node 22.16 or later is required')
// package.json, package-lock.json, tauri.conf.json, Cargo.toml and Cargo.lock must name one version.
const version = releaseVersion()
const buildId = randomUUID()
const started = Date.now()
// dist, .cache/shell and .cache/track.json are shared: hold the workspace for the whole build.
acquireBuildLock(resolve('.cache', 'build.lock'), { pid: process.pid, buildId })
const output = `artifacts/${field ? 'seohan-pc' : site ? 'seohan' : verify ? 'verify' : track === 'seohan' ? 'enterprise' : track}-${version}`
if (desktop) {
  mkdirSync(output, { recursive: true })
  rmSync(resolve(output, 'build-manifest.json'), { force: true })
}
const sourceHash = sourceFingerprint()
const profile = site ? siteProfile() : loadProfile(track)
if (track === 'seohan' && !verify && desktop && (!profile.api || !profile.chat))
  throw Error('Configure profiles/seohan.local.json or use npm run desktop:verify')
if (verify) {
  // A release build never creates a signing key: policies signed with the existing key must stay valid.
  const signing = resolve(process.env.LOCALAPPDATA, 'FactorDev', 'signing')
  const supplied = process.env.FACTOR_VERIFY_POLICY_PUBLIC_KEY
  if(supplied!==undefined&&!/^[a-f0-9]{64}$/.test(supplied))throw Error('Invalid FACTOR_VERIFY_POLICY_PUBLIC_KEY')
  if (!supplied && !existsSync(resolve(signing, 'verify-admin.pem')))
    throw Error('Supply FACTOR_VERIFY_POLICY_PUBLIC_KEY or restore the existing verification signing key in ' + signing)
  Object.assign(profile, {
    verification: true,
    identifier: profile.identifier + '.verify',
    product: 'FACTOR Seohan Verify',
    api: site ? profile.api : null,
    chat: site ? profile.chat : null,
    storage: site ? profile.storage : null,
    anomaly: null,
    approved: [],
    policyKey: supplied || verificationKey(signing),
  })
}
const workerName = 'FACTOR Seohan Data.exe'
const worker = resolve('artifacts', 'Seohan-PC', workerName)
if (field) {
  Object.assign(profile, {
    product: 'FACTOR Seohan PC', identifier: 'kr.io.factor.workspace.seohan.pc',
    fieldDataSha256: sha256(worker),
    ...(localReport ? {api:'http://127.0.0.1:8765/rapi',chat:'http://127.0.0.1:8765/chat-api'} : {}),
  })
}
const conf = config(profile)
const { env, removed } = buildEnvironment()
// The installed shell tooling must equal the lockfile and the npm archives before any of it runs.
const shellDependencies = desktop ? verifyDependencies(resolve('.')) : null
const run = (file, args, environment = env) =>
  execFileSync(process.execPath, [file, ...args], { stdio: 'inherit', env: environment })
run('node_modules/vue-tsc/bin/vue-tsc.js', ['--noEmit'])
const { build } = await import('vite')
const { default: vue } = await import('@vitejs/plugin-vue')
await build({
  plugins: [vue()],
  define: {
    __FIELD_QUESTIONS__: field ? readFileSync('integrations/seohan-pc/questions.json','utf8') : '[]',
    __REPORT_QUESTIONS__: localReport ? readFileSync('integrations/seohan-pc/report-questions.json','utf8') : '[]',
  },
  envFile: false,
  build: { emptyOutDir: true, outDir: '.cache/shell', rollupOptions: { input: 'desktop.html' } },
})
let reportCache = null
if (track === 'seohan') reportCache = bundle(profile)
else {
  rmSync('dist', { recursive: true, force: true })
  mkdirSync('dist', { recursive: true })
}
cpSync('.cache/shell', 'dist', { recursive: true })
// Apply the same mark to Windows, the shell, and the report conversation avatar.
copyFileSync('src-tauri/icons/icon.ico', 'dist/favicon.ico')
copyFileSync('favicon.png', 'dist/favicon.png')
writeFileSync('dist/profile.json', JSON.stringify(profile))
writeFileSync('.cache/track.json', JSON.stringify(conf))
if (desktop) {
  const dist = distFingerprint()
  const args = ['build', '--config', resolve('.cache/track.json')]
  if (debug) args.push('--debug')
  if (localReport) args.push('--features','seohan-local')
  if (!bundled) args.push('--no-bundle')
  // Cargo must use src-tauri/Cargo.lock exactly as fingerprinted.
  args.push('--', '--locked')
  // One target directory per workspace and track, protected by the build lock. The outputs are
  // deleted first and must be newer than this invocation, so both copies come from this build.
  const workspace = createHash('sha256').update(resolve('.').toLowerCase()).digest('hex').slice(0, 12)
  const base = resolve(process.env.CARGO_TARGET_DIR || 'src-tauri/target', `${verify ? 'verify' : track}-${version}`, workspace)
  const kind = debug ? 'debug' : 'release'
  const binary = resolve(base, kind, 'factor-workspace.exe')
  const filename = profile.product + `_${version}_x64-setup.exe`
  const setup = resolve(base, kind, 'bundle/nsis', filename)
  rmSync(binary, { force: true })
  rmSync(resolve(base, kind, 'bundle'), { recursive: true, force: true })
  // Force the application crate, with its embedded dist, to be compiled again; dependencies stay cached.
  const records = resolve(base, kind, '.fingerprint')
  if (existsSync(records))
    for (const name of readdirSync(records))
      if (name.startsWith('factor-workspace-')) rmSync(resolve(records, name), { recursive: true, force: true })
  run('node_modules/@tauri-apps/cli/tauri.js', args, { ...env, CARGO_TARGET_DIR: base })
  if (distFingerprint() !== dist) throw Error('dist changed during the build; no manifest emitted')
  for (const file of bundled ? [binary, setup] : [binary])
    if (statSync(file).mtimeMs < started) throw Error('Stale build output: ' + file)
  const outputs = {}
  if (field) {
    copyFileSync(worker, resolve(output, workerName))
    outputs[workerName] = sha256(resolve(output, workerName))
    if (outputs[workerName] !== profile.fieldDataSha256) throw Error('On-site worker changed during build')
  }
  copyFileSync(binary, output + '/' + profile.product + '.exe')
  outputs[profile.product + '.exe'] = sha256(output + '/' + profile.product + '.exe')
  if (bundled) {
    copyFileSync(setup, output + '/' + filename)
    outputs[filename] = sha256(output + '/' + filename)
  }
  if (sha256(binary) !== outputs[profile.product + '.exe'] || (bundled && sha256(setup) !== outputs[filename]))
    throw Error('Build outputs changed while they were copied')
  if (sourceFingerprint() !== sourceHash) throw Error('Sources changed during build; no manifest emitted')
  const toolVersion = (command) => execFileSync(command, ['--version'], { encoding: 'utf8', env }).trim().split(/\r?\n/)[0]
  const npmVersion = () => {
    try { return JSON.parse(readFileSync(resolve(process.execPath, '../node_modules/npm/package.json'), 'utf8')).version } catch { return null }
  }
  const tauriConf = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'))
  writeFileSync(resolve(output, 'build-manifest.json'), JSON.stringify({
    schema: 2, buildId, built: new Date(started).toISOString(), version, track, verification: verify, site, kind,
    ...(field ? { fieldPC: true, localReport, fieldDataSha256: profile.fieldDataSha256 } : {}),
    git: gitState(), sourceFingerprint: sourceHash, reportRevision: revision, reportCache, shellDependencies,
    dist, profile: sha256('dist/profile.json'), policyKey: profile.policyKey ?? null, cargoLocked: true,
    webviewInstallMode: tauriConf.bundle?.windows?.webviewInstallMode?.type ?? 'downloadBootstrapper',
    outputs,
    tools: { node: process.version, rustc: toolVersion('rustc'), cargo: toolVersion('cargo'),
      git: toolVersion('git'), tar: toolVersion(tar),
      tauri: JSON.parse(readFileSync('node_modules/@tauri-apps/cli/package.json', 'utf8')).version,
      npm: process.env.npm_config_user_agent?.match(/npm\/([\d.]+)/)?.[1] || npmVersion() },
    environment: { os: os.version(), release: os.release(), arch: process.arch, removed },
  }, null, 2))
}
