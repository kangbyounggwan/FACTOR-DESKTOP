import fs from 'node:fs'
import { join } from 'node:path'
import { fieldGuide } from './field-guide.mjs'
import { root } from './report.mjs'
import { execFileSync } from 'node:child_process'

const read = (p) => fs.readFileSync(p, 'utf8')
const version = JSON.parse(read('package.json')).version
// package-verify.ps1 passes the release folder so both scripts always use the same one.
const output = process.argv[2] || join('artifacts', 'verify-' + version)
if (!fs.existsSync(join(output, 'build-manifest.json'))) throw Error('No release build in ' + output)
const manifest = JSON.parse(read(join(output, 'build-manifest.json')))
if (manifest.version !== version) throw Error('Release version mismatch')
const notices = new Map()
notices.set('DeepSeek Harness (adapted execution loop)', read('integrations/factor-mes/DEEPSEEK-NOTICE.txt'))
notices.set('Service icons', read('src/service-icons/SOURCES.txt'))
notices.set('Sign-in icons', read('src/auth-icons/SOURCES.txt'))
function notice(folder, name, license) {
  if (notices.has(name)) return
  const files = fs
    .readdirSync(folder)
    .filter((s) => /^(licen[sc]e|copying|notice|copyright)([.\-_].*)?$/i.test(s))
  if (name.startsWith('pretendard@')) files.push('dist/LICENSE.txt')
  const texts = files.filter((s) => fs.statSync(join(folder, s)).isFile()).map((s) => read(join(folder, s)))
  notices.set(name, [license, ...texts].join('\n\n'))
}
for (const path of manifest.reportCache ? ['.', root] : ['.']) {
  const lock = JSON.parse(read(join(path, 'package-lock.json')))
  for (const [id, info] of Object.entries(lock.packages)) {
    if (!id || info.dev || !fs.existsSync(join(path, id, 'package.json'))) continue
    const pkg = JSON.parse(read(join(path, id, 'package.json')))
    notice(join(path, id), pkg.name + '@' + pkg.version, info.license || pkg.license)
  }
}
const metadata = JSON.parse(
  execFileSync(
    'cargo',
    [
      'metadata',
      '--format-version',
      '1',
      '--locked',
      '--offline',
      '--filter-platform',
      'x86_64-pc-windows-msvc',
      '--manifest-path',
      'src-tauri/Cargo.toml',
    ],
    { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 },
  ),
)
for (const pkg of metadata.packages) {
  if (pkg.source) notice(join(pkg.manifest_path, '..'), pkg.name + '@' + pkg.version, pkg.license)
}
fs.writeFileSync(
  join(output, 'NOTICE.txt'),
  (manifest.track === 'cloud' ? 'FACTOR Desktop ' : 'FACTOR Seohan Verify ') +
    version +
    ' · Third-party software\n\n' +
    [...notices.keys()]
      .sort()
      .map((k) => '--- ' + k + ' ---\n' + notices.get(k))
      .join('\n\n'),
)
if (manifest.track === 'seohan' && !manifest.fieldPC) fs.writeFileSync(join(output, 'START.html'), fieldGuide(manifest))
