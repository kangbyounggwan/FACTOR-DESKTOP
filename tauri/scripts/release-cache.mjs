import {
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  unlinkSync,
} from 'node:fs'
import { basename, isAbsolute, parse, relative, resolve, sep } from 'node:path'
import { desktopTarget } from './report.mjs'

// The release version has already been checked against all five manifests.
// Use numeric components: a rebuild of 0.10.9 must never remove 0.10.10.
const versionPattern = /^\d+\.\d+\.\d+$/
function older(value, current) {
  if (!versionPattern.test(value)) return false
  const v = value.split('.').map(Number)
  if (!v.every(Number.isSafeInteger)) return false
  const i = v.findIndex((n, i) => n !== current[i])
  return i !== -1 && v[i] < current[i]
}

const stat = (path) => lstatSync(path, { throwIfNoEntry: false })
const file = (path) => stat(path)?.isFile() === true
const read = (path) => (file(path) ? readFileSync(path, 'utf8') : '')

// Never follow a redirected target, workspace, junction or nested symlink.
// Callers only pass paths assembled from enumerated, validated directory names.
function directory(root, path) {
  const rel = relative(root, path)
  return (
    rel !== '' &&
    !isAbsolute(rel) &&
    !rel.startsWith('..' + sep) &&
    rel !== '..' &&
    resolve(root, rel) === path &&
    stat(path)?.isDirectory() &&
    relative(path, realpathSync.native(path)) === ''
  )
}

function inspect(path) {
  const info = lstatSync(path)
  if (info.isDirectory()) {
    let bytes = 0
    for (const entry of readdirSync(path)) bytes += inspect(resolve(path, entry))
    return bytes
  }
  if (!info.isFile()) throw Error('link or special file')
  // A running Windows executable cannot be opened for writing. Probe before
  // deleting anything in the directory, without truncating or modifying it.
  if (process.platform === 'win32' && /\.exe$/i.test(path)) closeSync(openSync(path, 'r+'))
  return info.size
}

const cargoTag = 'Signature: 8a477f597d28d172789f06886806bc55'
const metadata = new Set(['CACHEDIR.TAG', '.rustc_info.json'])
const releaseEntries = new Set([
  'build',
  'deps',
  'incremental',
  'examples',
  '.fingerprint',
  'bundle',
  'nsis',
  '.cargo-lock',
  '.cargo-artifact-lock',
  '.cargo-build-lock',
  'factor-workspace.exe',
  'factor-workspace.d',
  'factor_workspace.pdb',
])

// Old builds used <track>-<version>/<workspace>/release. The same track
// directory can contain other workspaces, or a debug build to keep.
function pruneLegacy(root, prefix, workspace, current, remove, dryRun) {
  for (const name of readdirSync(root)) {
    if (!name.startsWith(prefix) || !older(name.slice(prefix.length), current)) continue
    const parent = resolve(root, name)
    const cache = resolve(parent, workspace)
    const release = resolve(cache, 'release')
    if (!directory(root, parent)) continue
    if (!readdirSync(parent).length) {
      if (!dryRun) rmdirSync(parent)
      continue
    }
    if (!directory(parent, cache) || !directory(cache, release)) continue
    if (
      !read(resolve(cache, 'CACHEDIR.TAG')).startsWith(cargoTag) ||
      !file(resolve(release, 'factor-workspace.d')) ||
      !file(resolve(release, 'factor-workspace.exe')) ||
      readdirSync(release).some((n) => !releaseEntries.has(n))
    )
      continue
    if (!remove(cache, release)) continue
    // Never recursively remove a shared folder. Only remove known Cargo
    // metadata once the workspace contains nothing else.
    const left = readdirSync(cache)
    if (left.every((n) => metadata.has(n) && file(resolve(cache, n)))) {
      for (const n of left) unlinkSync(resolve(cache, n))
      rmdirSync(cache)
      if (!readdirSync(parent).length) rmdirSync(parent)
    }
  }
}

// Cargo's per-package layout keeps a fresh set of binary, resource and
// build-script directories for each version, even in a shared target.
// Match by embedded versions and exact dependency fingerprints, never mtime.
function prunePackage(root, target, version, current, remove) {
  const app = resolve(target, 'release/build/factor-workspace')
  if (
    !directory(root, target) ||
    !directory(target, app) ||
    !read(resolve(target, 'CACHEDIR.TAG')).startsWith(cargoTag)
  )
    return
  const versions = new Map(),
    scripts = new Map()
  const expired = new Set(),
    keep = new Set()
  let complete = true
  for (const key of readdirSync(app)) {
    if (!/^[a-f0-9]{16}$/.test(key)) continue
    const dir = resolve(app, key)
    const fp = resolve(dir, 'fingerprint')
    const out = resolve(dir, 'out')
    if (
      !directory(app, dir) ||
      !directory(dir, fp) ||
      !directory(dir, out) ||
      !readdirSync(dir).every((n) => ['fingerprint', 'out', 'run'].includes(n))
    ) {
      complete = false
      continue
    }
    if (file(resolve(fp, 'bin-factor-workspace.json'))) {
      const dep = read(resolve(out, 'factor_workspace.d'))
      const v = /^# env-dep:CARGO_PKG_VERSION=(\d+\.\d+\.\d+)$/m.exec(dep)?.[1]
      if (v) versions.set(dir, v)
      else complete = false
    } else if (file(resolve(fp, 'run-build-script-build-script-build.json'))) {
      const rc = read(resolve(out, 'resource.rc'))
      const v = /VALUE\s+"FileVersion",\s*"(\d+\.\d+\.\d+)"/.exec(rc)?.[1]
      if (v) versions.set(dir, v)
      else complete = false
      // JSON numeric fingerprints are u64. Keep their source digits intact.
      const info = JSON.parse(
        read(resolve(fp, 'run-build-script-build-script-build.json')),
        (_, value, context) => (typeof value === 'number' ? context.source : value),
      )
      const ids = info.deps.filter((d) => d[1] === 'build_script_build').map((d) => d[3])
      if (!ids.length) complete = false
      for (const id of ids) (older(v, current) ? expired : keep).add(id)
    } else {
      const hex = read(resolve(fp, 'build-script-build-script-build')).trim()
      if (/^[a-f0-9]{16}$/.test(hex)) scripts.set(dir, Buffer.from(hex, 'hex').readBigUInt64LE().toString())
      else complete = false
    }
  }
  if (![...versions.values()].includes(version)) return
  for (const [dir, v] of versions) if (older(v, current)) remove(app, dir)
  if (complete)
    for (const [dir, id] of scripts) {
      if (expired.has(id) && !keep.has(id)) remove(app, dir)
    }
}

// Called only after the new release and its manifest are complete, while the
// workspace lock is held. A busy/unknown cache must not fail a good build.
export function pruneReleaseCaches(
  build,
  {
    folder = '.',
    root = process.env.CARGO_TARGET_DIR || 'src-tauri/target',
    dryRun = false,
    warn = console.warn,
  } = {},
) {
  const result = { paths: [], bytes: 0 }
  const { version, kind, track, verify } = build
  if (kind !== 'release' || typeof version !== 'string' || !versionPattern.test(version)) return result
  const current = version.split('.').map(Number)
  if (!current.every(Number.isSafeInteger)) return result
  root = resolve(root)
  const target = desktopTarget(build, folder, root)
  const remove = (parent, path) => {
    try {
      if (!directory(root, parent) || !directory(parent, path)) return false
      const bytes = inspect(path)
      if (!dryRun) rmSync(path, { recursive: true, force: false })
      result.paths.push(relative(root, path))
      result.bytes += bytes
      return !dryRun
    } catch (e) {
      warn('Skipped release cache', relative(root, path), e.code || 'unverified contents')
      return false
    }
  }
  try {
    if (
      root === parse(root).root ||
      !stat(root)?.isDirectory() ||
      relative(root, realpathSync.native(root))
    )
      return result
    if (
      !directory(root, target) ||
      !file(resolve(target, 'release/factor-workspace.exe')) ||
      !read(resolve(target, 'CACHEDIR.TAG')).startsWith(cargoTag)
    )
      return result
    pruneLegacy(root, (verify ? 'verify' : track) + '-', basename(target), current, remove, dryRun)
    prunePackage(root, target, version, current, remove)
  } catch (e) {
    warn('Skipped release cache cleanup', e.code || 'unverified layout')
  }
  return result
}
