import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_COMPRESSION_LEVEL,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_SUMMARY_BUDGET_MODE,
} from '../lib/config.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const presetDir = join(root, 'presets')
const names = readdirSync(presetDir).filter(name => name.endsWith('.patch.yml')).sort()

test('every built-in preset overlay replaces exactly the isolated compaction provider', () => {
  assert.deepEqual(names, [
    'chat.patch.yml',
    'cordis.patch.yml',
    'minimal.patch.yml',
    'ptc.patch.yml',
    'standard.patch.yml',
  ])

  for (const name of names) {
    const text = readFileSync(join(presetDir, name), 'utf8')
    assert.match(text, /^- id: preset-(?:standard|chat|ptc|minimal|cordis)$/m, name)
    assert.equal((text.match(/^\s*- id: reshape-context-compaction$/gm) ?? []).length, 1, name)
    assert.equal((text.match(/^\s*name: dsh-reshape-context$/gm) ?? []).length, 1, name)
    assert.equal((text.match(/id: compaction-basic|name: '@deepseek-ai\/dsh-compaction-basic'/g) ?? []).length, 0, name)
    assert.match(text, /name: '?@deepseek-ai\/dsh-command-compact'?/m, name)
    assert.match(text, new RegExp(`^\\s*maxOutputTokens: ${DEFAULT_MAX_OUTPUT_TOKENS}$`, 'm'), name)
    assert.match(text, new RegExp(`^\\s*summaryBudgetMode: ${DEFAULT_SUMMARY_BUDGET_MODE}$`, 'm'), name)
    assert.match(text, new RegExp(`^\\s*compressionLevel: ${DEFAULT_COMPRESSION_LEVEL}$`, 'm'), name)
  }
  const hostPatch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
  assert.match(
    hostPatch,
    new RegExp(`^\\s*maxOutputTokens: ${DEFAULT_MAX_OUTPUT_TOKENS}$`, 'm'),
  )
  assert.match(hostPatch, new RegExp(`^\\s*summaryBudgetMode: ${DEFAULT_SUMMARY_BUDGET_MODE}$`, 'm'))
  assert.match(hostPatch, new RegExp(`^\\s*compressionLevel: ${DEFAULT_COMPRESSION_LEVEL}$`, 'm'))
})

test('the preset generator emits the adaptive default fields in every overlay', () => {
  const generator = readFileSync(join(root, 'scripts', 'generate-preset-patches.mjs'), 'utf8')
  assert.ok(generator.includes('summaryBudgetMode: auto'))
  assert.ok(generator.includes('compressionLevel: balanced'))
})

test('the bundle manifest lists the host patch and every preset overlay', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const patches = manifest.dsh.bundle.patch
  assert.deepEqual(patches, [
    './cordis.patch.yml',
    './presets/standard.patch.yml',
    './presets/chat.patch.yml',
    './presets/ptc.patch.yml',
    './presets/minimal.patch.yml',
    './presets/cordis.patch.yml',
  ])
  assert.ok(manifest.files.includes('presets'))
  assert.ok(manifest.files.includes('scripts/generate-preset-patches.mjs'))
  assert.ok(manifest.files.includes('HANDOFF.md'))
  assert.ok(manifest.files.includes('DESIGN.md'))
  assert.ok(!manifest.files.includes('scripts/probes'))
})
