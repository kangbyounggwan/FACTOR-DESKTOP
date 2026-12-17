import test from 'node:test'
import assert from 'node:assert/strict'
import { basename, dirname, join } from 'node:path'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { desktopTarget } from '../scripts/report.mjs'
import { pruneReleaseCaches } from '../scripts/release-cache.mjs'

const build = { kind: 'release', factorLocal: true, track: 'cloud', version: '0.10.11' }
function put(file, text = 'test') {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  return file
}
function cargo(dir) {
  put(join(dir, 'CACHEDIR.TAG'), 'Signature: 8a477f597d28d172789f06886806bc55\n# Cargo')
  put(join(dir, '.rustc_info.json'), '{}')
  put(join(dir, 'release/factor-workspace.d'))
  put(join(dir, 'release/factor-workspace.exe'))
  put(join(dir, 'release/build/crate/dep.rlib'))
  return dir
}
function setup(t) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'factor-cache-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'target'),
    folder = join(dir, 'desktop')
  const target = cargo(desktopTarget(build, folder, root))
  const workspace = basename(target)
  const warnings = []
  const clean = (overrides = {}, options = {}) =>
    pruneReleaseCaches(
      { ...build, ...overrides },
      { root, folder, warn: (...w) => warnings.push(w), ...options },
    )
  const old = (n, id = workspace) => cargo(join(root, n, id))
  return { root, folder, target, workspace, warnings, clean, old }
}

test('numeric release pruning keeps other workspaces, profiles, debug and deliverables', (t) => {
  const { folder, target, clean, old } = setup(t)
  const a = old('cloud-0.10.9'),
    b = old('cloud-0.10.10'),
    c = old('cloud-0.9.99')
  const other = old('cloud-0.10.9', '123456789abc')
  const debug = put(join(c, 'debug/build/user.rlib'))
  const exe = put(join(folder, 'artifacts/factor-local-0.10.9/FACTOR Desktop.exe'))
  const zip = put(join(folder, 'artifacts/archive.zip'))
  const keep = [
    target,
    other,
    old('verify-0.9.0'),
    old('seohan-0.9.0'),
    old('cloud-0.10.11'),
    old('cloud-0.10.12'),
    old('cloud-0.11.0'),
    old('cloud-1.0.0'),
    old('cloud-0.1.0-manual'),
    old('cloud-1.2'),
  ]
  const dry = clean({}, { dryRun: true })
  assert.equal(dry.paths.length, 3)
  assert.ok(existsSync(a) && existsSync(b))
  const result = clean()
  assert.deepEqual(result, dry)
  assert.ok(result.bytes > 0)
  assert.ok(!existsSync(a) && !existsSync(dirname(b)))
  assert.ok(!existsSync(join(c, 'release')))
  for (const dir of keep) assert.ok(existsSync(join(dir, 'release/factor-workspace.exe')), dir)
  for (const file of [exe, zip, debug, join(target, 'release/build/crate/dep.rlib')])
    assert.equal(readFileSync(file, 'utf8'), 'test')
  assert.deepEqual(clean(), { paths: [], bytes: 0 })
})

test('debug, missing output, mismatched scope, incomplete and foreign cache directories are left untouched', (t) => {
  const { target, clean, old } = setup(t)
  const good = old('cloud-0.10.9')
  const manual = old('cloud-0.10.8')
  put(join(manual, 'release/notes.txt'))
  const noTag = old('cloud-0.10.7')
  unlinkSync(join(noTag, 'CACHEDIR.TAG'))
  const partial = old('cloud-0.10.6')
  unlinkSync(join(partial, 'release/factor-workspace.d'))
  assert.deepEqual(clean({ kind: 'debug' }).paths, [])
  assert.deepEqual(clean({ factorLocal: false }).paths, [])
  assert.deepEqual(clean({ version: '0.10.20-beta' }).paths, [])
  unlinkSync(join(target, 'release/factor-workspace.exe'))
  assert.deepEqual(clean().paths, [])
  cargo(target)
  assert.equal(clean().paths.length, 1)
  assert.ok(!existsSync(good))
  for (const dir of [manual, noTag, partial]) assert.ok(existsSync(join(dir, 'release')))
})

test('a junction at the version root, workspace or inside a release never redirects deletion', (t) => {
  const { root, workspace, clean, old, warnings } = setup(t)
  const foreign = old('private', workspace)
  const link = (from, to) => symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir')
  link(dirname(foreign), join(root, 'cloud-0.10.1'))
  mkdirSync(join(root, 'cloud-0.10.2'))
  link(foreign, join(root, 'cloud-0.10.2', workspace))
  const nested = old('cloud-0.10.3')
  link(foreign, join(nested, 'release/build/link'))
  assert.deepEqual(clean().paths, [])
  assert.equal(warnings.length, 1)
  assert.equal(readFileSync(join(foreign, 'release/factor-workspace.exe'), 'utf8'), 'test')
  assert.ok(existsSync(join(nested, 'release/factor-workspace.exe')))
})

test('shared Cargo target removes app files tied exclusively to older versions', (t) => {
  const { target, clean } = setup(t)
  const base = join(target, 'release/build/factor-workspace')
  let seq = 0
  const slot = () => join(base, (++seq).toString(16).padStart(16, '0'))
  const bin = (v) => {
    const d = slot()
    put(join(d, 'fingerprint/bin-factor-workspace.json'), '{}')
    put(join(d, 'out/factor_workspace.d'), '# env-dep:CARGO_PKG_VERSION=' + v + '\r\n')
    return d
  }
  const script = (id) => {
    const d = slot(),
      digest = Buffer.alloc(8)
    digest.writeBigUInt64LE(id)
    put(join(d, 'fingerprint/build-script-build-script-build'), digest.toString('hex'))
    put(join(d, 'out/build_script_build.exe'))
    return d
  }
  const run = (v, ids) => {
    const d = slot()
    put(join(d, 'out/resource.rc'), 'VALUE "FileVersion", "' + v + '"')
    put(
      join(d, 'fingerprint/run-build-script-build-script-build.json'),
      '{"deps":[' + ids.map((id) => '[1,"build_script_build",false,' + id + ']').join(',') + ']}',
    )
    return d
  }
  // Adjacent numbers above 2^53 must not collapse to one fingerprint.
  const a = 9735275630168572610n,
    b = a + 1n,
    shared = a + 2n
  const remove = [bin('0.10.9'), run('0.10.9', [a, shared]), script(a)]
  const keep = [
    bin(build.version),
    run(build.version, [b, shared]),
    script(b),
    script(shared),
    bin('0.11.0'),
    script(a + 3n),
    cargo(join(target, 'debug')),
    cargo(join(target, 'release/build/dependency')),
  ]
  assert.equal(clean().paths.length, remove.length)
  for (const d of remove) assert.ok(!existsSync(d), d)
  for (const d of keep) assert.ok(existsSync(d), d)
  assert.deepEqual(clean(), { paths: [], bytes: 0 })
})

test('unknown Cargo metadata is nonfatal and never causes a deletion', (t) => {
  const { target, clean, warnings } = setup(t)
  const d = join(target, 'release/build/factor-workspace/1234567812345678')
  const malformed = put(join(d, 'fingerprint/run-build-script-build-script-build.json'), '{')
  put(join(d, 'out/resource.rc'), 'VALUE "FileVersion", "0.1.0"')
  assert.deepEqual(clean().paths, [])
  assert.equal(warnings.length, 1)
  assert.ok(existsSync(malformed))
})
