#!/usr/bin/env node
/**
 * Embed the exact host-owned prompt baselines into the standalone browser
 * module, so the prompt manager can preview real text without a second
 * transport. Run after building and whenever a baseline prompt changes:
 *   npm run build && npm run sync:prompt-catalog && npm run build
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildPromptCatalog } from '../lib/prompt-admin.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sourcePath = join(root, 'src', 'client.js')
const source = readFileSync(sourcePath, 'utf8')
const catalog = buildPromptCatalog()
const baselines = Object.fromEntries(catalog.layers.map(layer => [layer.id, layer.baseline]))
const begin = '    // BEGIN GENERATED PROMPT BASELINES.'
const end = '    // END GENERATED PROMPT BASELINES.'
const startAt = source.indexOf(begin)
const endAt = source.indexOf(end, startAt)
if (startAt < 0 || endAt < 0) throw new Error('prompt baseline markers are missing from src/client.js')
const lineEnd = source.indexOf('\n', endAt)
if (lineEnd < 0) throw new Error('unterminated generated prompt baseline block')
const replacement = [
  '    // BEGIN GENERATED PROMPT BASELINES. Source: src/prompt-admin.ts.',
  '    // Regenerate after changing host prompt text with:',
  '    //   npm run build && npm run sync:prompt-catalog && npm run build',
  '    // tests/prompt-admin.test.mjs verifies exact equality with the host catalog.',
  `    const PROMPT_BASELINES = Object.freeze(${JSON.stringify(baselines)})`,
  '    // END GENERATED PROMPT BASELINES.',
  '',
].join('\n')
const updated = source.slice(0, startAt) + replacement + source.slice(lineEnd + 1)
writeFileSync(sourcePath, updated, 'utf8')
console.log(JSON.stringify({
  embeddedLayers: catalog.layers.map(layer => ({ id: layer.id, baselineChars: layer.baselineChars })),
  sourceBytes: Buffer.byteLength(updated),
}))
