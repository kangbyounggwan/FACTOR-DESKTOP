import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync, existsSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  verifyManifest, sha256, revision, sourceFingerprint, verifyDependencies, verifySource, tar, versions, releaseVersion,
  verifyReportAuth, desktopTarget,
  outputNames, gitState, acquireBuildLock, buildEnvironment, distFingerprint, installArguments, generated,
} from '../scripts/report.mjs'

test('Cargo reuses dependencies between releases but isolates local, field and production variants', () => {
  const track = 'cloud'
  const local = { track, factorLocal: true }
  const first = desktopTarget({ ...local, version: '1.0.0' })
  assert.equal(first, desktopTarget({ ...local, version: '1.0.1' }))
  assert.notEqual(first, desktopTarget(local, 'another-workspace'))
  assert.equal(new Set([
    first, desktopTarget({ track }), desktopTarget({ track: 'seohan' }),
    desktopTarget({ track: 'seohan', verify: true }),
    desktopTarget({ track: 'seohan', verify: true, field: true })
  ]).size, 5)
  assert.throws(() => desktopTarget({ track: '../unknown' }))
})

test('the report auth check accepts minifier identifiers but rejects mixed, anonymous and unrelated variables', () => {
  const live = 'const $v="groupware",Or=$v==="groupware",zr="factor-report.session";'
  const other = 'a="groupware",$0=a==="groupware",_$="factor-report.session";'
  const bad = 'const $x="anonymous",$g=$x==="groupware",v="factor-report.session";'
  verifyReportAuth([live])
  verifyReportAuth([other])
  for (const chunks of [[], [bad], [live, bad], [other + bad], [live.replace('Or=$v', 'Or=X')], [live.replace('factor-report.session', 'invalid')]]) {
    assert.throws(() => verifyReportAuth(chunks), /verified groupware mode/)
  }
})

test('A legacy ready marker cannot hide modified source or lockfiles', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'factor-source-test-'))
  try {
    const cached = resolve(dir, 'cached'), pristine = resolve(dir, 'pristine')
    for (const root of [cached, pristine]) {
      mkdirSync(root); writeFileSync(resolve(root, 'source.js'), 'original')
      writeFileSync(resolve(root, 'package-lock.json'), 'pinned lock')
      writeFileSync(resolve(root, 'components.d.ts'), 'original declaration')
    }
    writeFileSync(resolve(dir, 'ready'), revision)
    const expected = verifySource(cached, pristine)
    writeFileSync(resolve(cached, 'components.d.ts'), 'generated declaration')
    assert.equal(verifySource(cached, pristine), expected)
    writeFileSync(resolve(cached, 'package-lock.json'), 'modified lock')
    assert.throws(() => verifySource(cached, pristine), /package-lock.json/)
    writeFileSync(resolve(cached, 'package-lock.json'), 'pinned lock')
    writeFileSync(resolve(cached, 'source.js'), 'modified source')
    assert.throws(() => verifySource(cached, pristine), /source.js/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('Packaging requires matching release outputs and current source fingerprint', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'factor-manifest-test-'))
  try {
    const version = releaseVersion()
    const names = outputNames(version)
    for (const name of names) writeFileSync(resolve(dir, name), name)
    const h = 'a'.repeat(64)
    const manifest = { schema: 2, buildId: 'test-build', version, kind: 'release', track: 'seohan', verification: true,
      reportRevision: revision, sourceFingerprint: sourceFingerprint(),
      reportCache: { source: h, dependencies: h, tree: 'b'.repeat(40) },
      shellDependencies: h, dist: h, profile: h, policyKey: h, cargoLocked: true,
      git: { revision: 'c'.repeat(40), dirty: true },
      tools: { node: 'test', rustc: 'test', cargo: 'test', tauri: 'test', npm: null, git: 'test', tar: 'test' },
      outputs: Object.fromEntries(names.map(name => [name, sha256(resolve(dir, name))])) }
    const save = (change = {}) => writeFileSync(resolve(dir, 'build-manifest.json'), JSON.stringify({ ...manifest, ...change }))
    save(); assert.equal(verifyManifest(dir).buildId, 'test-build')
    for (const change of [{ kind: 'debug' }, { track: 'cloud' }, { verification: false }, { reportRevision: 'old' },
      { version: '0.1.0' }, { outputs: { [names[0]]: manifest.outputs[names[0]] } }, { tools: {} },
      { sourceFingerprint: '0'.repeat(64) }, { schema: 1 }, { dist: undefined }, { shellDependencies: 'unverified' },
      { policyKey: null }, { profile: undefined }, { cargoLocked: false }, { git: {} }, { git: { revision: 'HEAD', dirty: false } },
      { reportCache: { source: h, dependencies: h } }, { reportCache: { source: 'verified', dependencies: h, tree: 'b'.repeat(40) } }]) {
      save(change); assert.throws(() => verifyManifest(dir))
    }
    save({ git: { revision: null, dirty: true } }); assert.equal(verifyManifest(dir).git.revision, null)
    save(); writeFileSync(resolve(dir, names[1]), 'stale setup from another build')
    assert.throws(() => verifyManifest(dir), /Output hash mismatch/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('Offline dependency provenance checks lock, archive integrity and installed bytes', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'factor-dependency-test-'))
  try {
    const web = resolve(dir, 'web'), cache = resolve(dir, 'cache'), pack = resolve(dir, 'package')
    mkdirSync(pack); mkdirSync(resolve(web, 'node_modules/demo'), { recursive: true })
    for (const root of [pack, resolve(web, 'node_modules/demo')]) {
      writeFileSync(resolve(root, 'package.json'), '{"name":"demo","version":"1.0.0"}')
      mkdirSync(resolve(root, 'lib/node_modules/inner'), { recursive: true })
      writeFileSync(resolve(root, 'lib/node_modules/inner/index.js'), 'shipped')
    }
    const archive = resolve(dir, 'demo.tgz')
    execFileSync(tar, ['-czf', archive, '-C', dir, 'package'])
    const digest = createHash('sha512').update(readFileSync(archive)).digest()
    const hex = digest.toString('hex'), location = resolve(cache, '_cacache/content-v2/sha512', hex.slice(0, 2), hex.slice(2, 4))
    mkdirSync(location, { recursive: true }); writeFileSync(resolve(location, hex.slice(4)), readFileSync(archive))
    const packages = { 'node_modules/demo': { version: '1.0.0', resolved: 'https://registry.npmjs.org/demo/-/demo-1.0.0.tgz', integrity: 'sha512-' + digest.toString('base64') } }
    writeFileSync(resolve(web, 'package-lock.json'), JSON.stringify({ packages }))
    writeFileSync(resolve(web, 'node_modules/.package-lock.json'), JSON.stringify({ packages }))
    assert.match(verifyDependencies(web, cache), /^[a-f0-9]{64}$/)
    // Node resolves these folders, so they are package content rather than separately verified packages.
    writeFileSync(resolve(web, 'node_modules/demo/lib/node_modules/inner/index.js'), 'replaced')
    assert.throws(() => verifyDependencies(web, cache), /content mismatch/)
    writeFileSync(resolve(web, 'node_modules/demo/lib/node_modules/inner/index.js'), 'shipped')
    mkdirSync(resolve(web, 'node_modules/demo/lib/node_modules/added'))
    writeFileSync(resolve(web, 'node_modules/demo/lib/node_modules/added/index.js'), 'injected')
    assert.throws(() => verifyDependencies(web, cache), /Unexpected dependency files/)
    rmSync(resolve(web, 'node_modules/demo/lib/node_modules/added'), { recursive: true })
    mkdirSync(resolve(web, 'node_modules/stray'))
    assert.throws(() => verifyDependencies(web, cache), /Unrecorded dependency/)
    rmSync(resolve(web, 'node_modules/stray'), { recursive: true })
    assert.match(verifyDependencies(web, cache), /^[a-f0-9]{64}$/)
    writeFileSync(resolve(web, 'node_modules/demo/package.json'), '{"name":"tampered"}')
    assert.throws(() => verifyDependencies(web, cache), /content mismatch/)
    writeFileSync(resolve(location, hex.slice(4)), 'corrupt tarball')
    assert.throws(() => verifyDependencies(web, cache), /archive unavailable/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

const temporary = (use) => {
  const dir = mkdtempSync(resolve(tmpdir(), 'factor-release-test-'))
  try { return use(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('Archives are handled by the Windows archiver regardless of PATH order', () => {
  if (process.platform !== 'win32') return
  assert.match(tar, /^[A-Za-z]:\\.*\\System32\\tar\.exe$/i)
  assert(existsSync(tar))
  const source = readFileSync('scripts/report.mjs', 'utf8') + readFileSync('scripts/build.mjs', 'utf8') + readFileSync('scripts/notices.mjs', 'utf8')
  assert(!/['"]tar['"]\s*,\s*\[/.test(source), 'tar must not be resolved through PATH')
})

test('Only one build may use the shared dist and cache at a time', () => temporary((dir) => {
  const file = resolve(dir, 'cache/build.lock')
  const release = acquireBuildLock(file, { pid: process.pid, buildId: 'first' })
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).buildId, 'first')
  assert.throws(() => acquireBuildLock(file, { pid: process.pid, buildId: 'second' }), /Another build holds/)
  release(); release()
  assert(!existsSync(file))
  // Reclaim only a known exited process. A newly created, empty lock may
  // belong to a live process which hasn't finished writing the PID yet.
  const gone = execFileSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).trim()
  writeFileSync(file, JSON.stringify({ pid: Number(gone), started: 'earlier' }))
  acquireBuildLock(file, { pid: process.pid, buildId: 'third' })()
  writeFileSync(file, 'not json')
  assert.throws(() => acquireBuildLock(file), /starting or unreadable/)
  assert.equal(readFileSync(file, 'utf8'), 'not json')
  writeFileSync(file, '')
  assert.throws(() => acquireBuildLock(file), /starting or unreadable/)
}))

test('Python bytecode generated by integration checks does not change the release source', () => temporary((dir) => {
  const base = resolve(dir, 'integrations/factor-report/factor_plugins')
  const cache = resolve(base, '__pycache__')
  mkdirSync(cache, { recursive: true })
  writeFileSync(resolve(base, 'vault.py'), 'source')
  const initial = sourceFingerprint(dir)
  writeFileSync(resolve(cache, 'vault.cpython-313.pyc'), 'test cache')
  assert.equal(sourceFingerprint(dir), initial)
  writeFileSync(resolve(cache, 'module.py'), 'still source')
  assert.notEqual(sourceFingerprint(dir), initial)
  const withCache = sourceFingerprint(dir)
  writeFileSync(resolve(base, 'vault.py'), 'changed')
  assert.notEqual(sourceFingerprint(dir), withCache)
}))

test('dist and source fingerprints notice every change outside generated folders', () => temporary((dir) => {
  mkdirSync(resolve(dir, 'dist/assets'), { recursive: true })
  writeFileSync(resolve(dir, 'dist/profile.json'), '{}'); writeFileSync(resolve(dir, 'dist/assets/app.js'), 'one')
  const before = distFingerprint(resolve(dir, 'dist'))
  assert.equal(distFingerprint(resolve(dir, 'dist')), before)
  writeFileSync(resolve(dir, 'dist/assets/app.js'), 'two')
  assert.notEqual(distFingerprint(resolve(dir, 'dist')), before)
  writeFileSync(resolve(dir, 'dist/assets/app.js'), 'one'); writeFileSync(resolve(dir, 'dist/assets/extra.js'), '')
  assert.notEqual(distFingerprint(resolve(dir, 'dist')), before)

  const source = sourceFingerprint(dir)
  for (const folder of generated) { mkdirSync(resolve(dir, folder), { recursive: true }); writeFileSync(resolve(dir, folder, 'made'), 'x') }
  assert.equal(sourceFingerprint(dir), source, 'generated folders are excluded')
  for (const folder of ['src/dist', 'src/gen', 'scripts/target', 'tests/artifacts', 'src/node_modules']) {
    mkdirSync(resolve(dir, folder), { recursive: true }); writeFileSync(resolve(dir, folder, 'file'), 'x')
    assert.notEqual(sourceFingerprint(dir), source, folder + ' is source, not a generated folder')
    rmSync(resolve(dir, folder), { recursive: true })
  }
}))

test('Every version file and release script follows package.json', () => temporary((dir) => {
  assert.equal(new Set(Object.values(versions())).size, 1, JSON.stringify(versions()))
  const version = releaseVersion()
  assert.deepEqual(outputNames(version), ['FACTOR Seohan Verify.exe', `FACTOR Seohan Verify_${version}_x64-setup.exe`])
  mkdirSync(resolve(dir, 'src-tauri'))
  for (const file of ['package.json', 'package-lock.json', 'src-tauri/tauri.conf.json', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock'])
    cpSync(file, resolve(dir, file))
  assert.equal(releaseVersion(dir), version)
  const conf = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'))
  writeFileSync(resolve(dir, 'src-tauri/tauri.conf.json'), JSON.stringify({ ...conf, version: '9.9.9' }))
  assert.throws(() => releaseVersion(dir), /tauri\.conf\.json=9\.9\.9/)
  cpSync('src-tauri/tauri.conf.json', resolve(dir, 'src-tauri/tauri.conf.json'))
  writeFileSync(resolve(dir, 'src-tauri/Cargo.toml'), readFileSync('src-tauri/Cargo.toml', 'utf8').replace(/^version = ".*"$/m, 'version = "9.9.9"'))
  assert.throws(() => releaseVersion(dir), /Cargo\.toml=9\.9\.9/)
  const escaped = version.replaceAll('.', '\\.')
  for (const file of ['scripts/package-verify.ps1', 'scripts/notices.mjs', 'scripts/build.mjs', 'scripts/report.mjs'])
    assert(!new RegExp(escaped).test(readFileSync(file, 'utf8')), file + ' must not hard-code the version')
  const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts
  for (const [name, command] of Object.entries(scripts)) assert(!new RegExp(escaped).test(command), name)
}))

test('Release configuration stays offline, locked and bounded', () => {
  const conf = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'))
  // No installer download on closed networks: WebView2 is a documented prerequisite.
  assert.deepEqual(conf.bundle.windows.webviewInstallMode, { type: 'skip' })
  assert.deepEqual(conf.bundle.targets, ['nsis'])
  const build = readFileSync('scripts/build.mjs', 'utf8')
  assert.match(build, /args\.push\('--', '--locked'\)/)
  assert.match(build, /acquireBuildLock\(/)
  assert(build.indexOf('verifyDependencies(') < build.indexOf("import('vite')"), 'shell tooling is verified before it is loaded')
  assert(build.indexOf('existsSync(resolve(signing') < build.indexOf('verificationKey(signing)'), 'a release never creates a signing key')
  assert(!/^import .* from 'vite'/m.test(build))
  const pack = readFileSync('scripts/package-verify.ps1', 'utf8')
  assert.match(pack, /WaitForExit\(\d+\)/)
  assert(!/Start-Process[^\n]*-Wait/.test(pack))
  assert.match(pack, /notices\.mjs \$dir/)
  assert.match(pack, /Publish-VerifiedArchive/)
  assert.match(readFileSync('scripts/verify-archive.ps1', 'utf8'), /\.sha256/)
  assert.match(JSON.parse(readFileSync('package.json','utf8')).scripts['pack:verify'], /--pack-verify/)
  assert.deepEqual(installArguments(false), ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--offline'])
  assert(!installArguments(true).includes('--offline') && installArguments(true).includes('--ignore-scripts'))
})

test('Windows archive reads an active program and preserves the old ZIP and digest on failure', { skip: process.platform !== 'win32' }, () => {
  const log = execFileSync('powershell.exe', ['-NoProfile','-ExecutionPolicy','Bypass','-File',
    resolve('tests/verify-archive.ps1'), '-Script', resolve('scripts/verify-archive.ps1')
  ], {encoding:'utf8',windowsHide:true,timeout:20000})
  assert.match(log, /Archive replacement checks passed/)
})

test('Child build processes do not inherit output-changing settings', () => {
  const { env, removed } = buildEnvironment({ PATH: 'p', CARGO_HOME: 'c', RUSTUP_HOME: 'r', CARGO_BUILD_JOBS: '5', CARGO_TARGET_DIR: 't',
    RUSTFLAGS: '-C x', rustc_wrapper: 'w', CARGO_PROFILE_RELEASE_LTO: 'fat', TAURI_CONFIG: '{}', TAURI_SIGNING_PRIVATE_KEY: 'k',
    NODE_OPTIONS: '--require x', VITE_CHAT_API_URL: 'https://other.invalid', CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER: 'l' })
  assert.deepEqual(Object.keys(env).sort(), ['CARGO_BUILD_JOBS', 'CARGO_HOME', 'CARGO_TARGET_DIR', 'PATH', 'RUSTUP_HOME'])
  assert.deepEqual(removed, ['CARGO_PROFILE_RELEASE_LTO', 'CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER', 'NODE_OPTIONS', 'RUSTFLAGS',
    'TAURI_CONFIG', 'TAURI_SIGNING_PRIVATE_KEY', 'VITE_CHAT_API_URL', 'rustc_wrapper'])
})

test('Git revision and dirty flag are recorded without requiring a clean tree', () => temporary((dir) => {
  const state = gitState()
  assert(state.revision === null || /^[a-f0-9]{40,64}$/.test(state.revision))
  assert.equal(typeof state.dirty, 'boolean')
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore', env: { ...process.env, GIT_CONFIG_GLOBAL: resolve(dir, 'none'), GIT_CONFIG_NOSYSTEM: '1' } })
  git('init', '-q')
  assert.deepEqual(gitState(dir), { revision: null, dirty: true })
  writeFileSync(resolve(dir, 'file'), 'x')
  git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'test')
  assert.equal(gitState(dir).dirty, false)
  assert.match(gitState(dir).revision, /^[a-f0-9]{40,64}$/)
  writeFileSync(resolve(dir, 'untracked'), 'x')
  assert.equal(gitState(dir).dirty, true)
}))
