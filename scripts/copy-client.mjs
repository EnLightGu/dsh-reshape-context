#!/usr/bin/env node
/**
 * Copy the hand-written browser module after `tsc` so `lib/` stays the single
 * published runtime directory. The Client module is plain JavaScript written
 * for DSH's module loader; it is not compiled by TypeScript.
 */
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const from = resolve(root, 'src/client.js')
const to = resolve(root, 'lib/client.js')

mkdirSync(dirname(to), { recursive: true })
copyFileSync(from, to)
