// Local/CI release gate. Run after `npm run pack`; no network or extra dependency.
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = path => readFileSync(join(root, path))
const json = path => JSON.parse(read(path).toString('utf8'))
const ok = (condition, message) => {
  if (!condition) throw new Error(`release verification failed: ${message}`)
}

const pkg = json('package.json')
const lock = json('package-lock.json')
ok(lock.version === pkg.version && lock.packages[''].version === pkg.version,
  `package-lock versions must both equal package.json ${pkg.version}`)
ok(read('src/client.js').equals(read('lib/client.js')),
  'lib/client.js differs from src/client.js; run npm run build')
for (const entry of readdirSync(root)) {
  const path = join(root, entry)
  ok(!statSync(path).isFile() || statSync(path).size > 0, `unexpected zero-byte root file: ${entry}`)
}
for (const doc of ['README.md', 'HANDOFF.md', 'DESIGN.md', 'AGENTS.md', 'CHANGELOG.md']) {
  ok(read(doc).subarray(0, 5000).toString('utf8').includes(pkg.version),
    `${doc} must state the current version ${pkg.version} near the top`)
}

const archive = join(root, 'dist', `dsh-reshape-context-${pkg.version}.tgz`)
const entries = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' })
  .trim().split(/\r?\n/).filter(Boolean)
const required = [
  'package/package.json',
  'package/lib/index.js',
  'package/lib/index.d.ts',
  'package/lib/client.js',
  'package/cordis.patch.yml',
  'package/presets/standard.patch.yml',
  'package/locale/en.json',
  'package/LICENSE',
  'package/THIRD_PARTY_NOTICES.txt',
  'package/README.md',
  'package/HANDOFF.md',
  'package/DESIGN.md',
  'package/AGENTS.md',
  'package/CHANGELOG.md',
  'package/docs/README.md',
  'package/docs/USER_GUIDE.md',
  'package/docs/DEVELOPER_GUIDE.md',
]
for (const name of required) ok(entries.includes(name), `missing archive entry: ${name}`)
const allowed = /^package\/(package\.json|cordis\.patch\.yml|icon\.svg|LICENSE|THIRD_PARTY_NOTICES\.txt|README\.md|HANDOFF\.md|DESIGN\.md|AGENTS\.md|CHANGELOG\.md|docs\/(README|USER_GUIDE|DEVELOPER_GUIDE)\.md|scripts\/(copy-client|generate-preset-patches)\.mjs|(?:lib|presets|locale)\/.+)$/
for (const name of entries) ok(allowed.test(name), `unexpected archive entry: ${name}`)
const packed = JSON.parse(execFileSync('tar', ['-xOzf', archive, 'package/package.json'], { encoding: 'utf8' }))
ok(packed.version === pkg.version, `archive package.json is ${packed.version}, expected ${pkg.version}`)
console.log(`release ok: ${pkg.version}, ${entries.length} archive files`)
