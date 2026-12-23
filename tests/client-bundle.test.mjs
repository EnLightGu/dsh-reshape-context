import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const source = readFileSync(join(root, 'lib/client.js'), 'utf8')
let clipboardWrites = []

function loadFactory() {
  let entry
  clipboardWrites = []
  const window = { __ModuleLoader__: { load(record) { entry = record } } }
  vm.runInNewContext(source, {
    window,
    navigator: { clipboard: { writeText: async text => { clipboardWrites.push(text) } } },
  })
  assert.ok(entry, 'the module must call window.__ModuleLoader__.load')
  return entry
}

function loadPlugin() {
  const entry = loadFactory()
  const required = []
  let hookIndex = 0
  const stateSlots = []
  const refSlots = []
  const reactStub = {
    createElement(type, props, ...children) {
      return { type, props, children }
    },
    useId() { return ':r0:' },
    useState(initial) {
      const index = hookIndex++
      if (!(index in stateSlots)) {
        stateSlots[index] = typeof initial === 'function' ? initial() : initial
      }
      const setState = (next) => {
        stateSlots[index] = typeof next === 'function' ? next(stateSlots[index]) : next
      }
      return [stateSlots[index], setState]
    },
    useRef(initial) {
      const index = hookIndex++
      if (!(index in refSlots)) refSlots[index] = { current: initial }
      return refSlots[index]
    },
    useEffect() {
      hookIndex++
    },
  }
  const plugin = entry.factory((name) => {
    required.push(name)
    if (name !== 'react') throw new Error(`unexpected shared module: ${name}`)
    return reactStub
  })
  function render(component, props) {
    hookIndex = 0
    return component(props)
  }
  return { entry, plugin, required, render, stateSlots, refSlots }
}

function findNode(node, predicate) {
  if (node === null || node === undefined || typeof node !== 'object') return undefined
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findNode(child, predicate)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (predicate(node)) return node
  for (const child of node.children ?? []) {
    const found = findNode(child, predicate)
    if (found !== undefined) return found
  }
  return undefined
}

function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (node === null || node === undefined || typeof node !== 'object') return ''
  if (Array.isArray(node)) return node.map(textOf).join('')
  return (node.children ?? []).map(textOf).join('')
}

function findAll(node, predicate, found = []) {
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, found)
    return found
  }
  if (node === null || node === undefined || typeof node !== 'object') return found
  if (predicate(node)) found.push(node)
  for (const child of node.children ?? []) findAll(child, predicate, found)
  return found
}

test('the client manifest, export and bundle are declared', () => {
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-locale'))
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-settings'))
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-settings-general'))
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-plugin-manager'))
  assert.equal(manifest.exports['./client'], './lib/client.js')
  assert.equal(manifest.version, '1.0.0-rc.6')

  const checked = spawnSync(process.execPath, ['--check', join(root, 'lib/client.js')], { encoding: 'utf8' })
  assert.equal(checked.status, 0, checked.stderr)

  // The page uses only Theme aliases for colour; only the small inline icon art
  // keeps literal brand colours. Keep the on-state thumb readable in light mode
  // (brand and label-primary are the same near-black there, so it needs bg-base).
  const cssStart = source.indexOf('const CSS = [')
  const cssEnd = source.indexOf("].join('')", cssStart)
  assert.ok(cssStart >= 0 && cssEnd > cssStart, 'CSS literal must stay discoverable for this check')
  const cssLiteral = source.slice(cssStart, cssEnd)
  assert.doesNotMatch(cssLiteral, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i)
  assert.match(cssLiteral, /\.dsh-reshape-conversation-switch\[aria-checked="true"\] \.dsh-reshape-conversation-track\{/)
  assert.doesNotMatch(cssLiteral, /\.dsh-reshape-conversation-switch\.is-on/)
  assert.match(cssLiteral, /\.dsh-reshape-page\{[^}]*container-type:inline-size/)
  assert.match(cssLiteral, /@container \(max-width: 600px\)\{\.dsh-reshape-form-grid\{grid-template-columns:minmax\(0,1fr\)/)
  assert.match(cssLiteral, /\.dsh-reshape-main\{[^}]*overflow:auto/)
  assert.match(cssLiteral, /\.dsh-reshape-main-inner\{[^}]*max-width:960px/)
})

test('the module-loader record has the stable bundle id and declares its slot and remote command services', () => {
  const { entry, plugin, required } = loadPlugin()
  assert.equal(entry.id, 'dsh-reshape-context')
  assert.deepEqual(required, ['react'])
  assert.deepEqual([...plugin.inject], ['slots', 'locale', 'configForms', 'remote', 'remote.commands', 'sessions'])
  assert.equal(typeof plugin.apply, 'function')
})

test('the browser half registers a global sidebar settings panel, settings section and conversation entry without catalog or bundle-page tabs', () => {
  const { plugin } = loadPlugin()
  const registered = []
  const injectedNames = []
  const effects = []
  let localeRegistration
  let localeNamespace
  let servedNamespaces
  let localeDisposed = 0
  let slotDisposed = 0
  const refreshedSessions = []
  const formStub = { kind: 'form', set() {}, mutate() {} }
  const commandsStub = { execute() {} }

  const ctx = {
    effect(run) {
      effects.push(run())
    },
    locale: {
      register(namespace, dictionaries) {
        localeRegistration = { namespace, dictionaries }
        return () => { localeDisposed += 1 }
      },
      bind(namespace) {
        localeNamespace = namespace
        return (key) => `t:${key}`
      },
    },
    configForms: {
      get(namespace) {
        assert.equal(namespace, 'reshape-context-compaction')
        return formStub
      },
      whileServed(namespaces, run) {
        servedNamespaces = namespaces
        return run()
      },
    },
    slots: {
      inject(name, run) {
        injectedNames.push(name)
        return run()
      },
      register(options, component) {
        registered.push({ options, component })
        return () => { slotDisposed += 1 }
      },
    },
    remote: { commands: commandsStub },
    sessions: {
      refreshProjections(id) {
        refreshedSessions.push(id)
        return Promise.resolve()
      },
    },
  }

  plugin.apply(ctx)

  assert.equal(localeRegistration.namespace, 'reshapeContext')
  assert.deepEqual(
    Object.keys(localeRegistration.dictionaries.zh).sort(),
    Object.keys(localeRegistration.dictionaries.en).sort(),
  )
  const compareKeys = new Set([...source.matchAll(/['"](compare[A-Z][A-Za-z0-9]+)['"]/g)].map(match => match[1]))
  assert.ok(compareKeys.size >= 45, 'comparison strings are localized instead of hard-coded')
  for (const key of compareKeys) {
    assert.ok(key in localeRegistration.dictionaries.zh, `Chinese dictionary lacks ${key}`)
    assert.ok(key in localeRegistration.dictionaries.en, `English dictionary lacks ${key}`)
  }
  assert.equal(localeNamespace, 'reshapeContext')
  assert.deepEqual([...servedNamespaces], ['reshape-context-compaction'])
  assert.equal(registered.length, 5)
  assert.deepEqual([...injectedNames].sort(), [
    'conversation.input.left', 'conversation.input.overlay', 'main', 'settings.section', 'sidebar.panellist',
  ])
  assert.equal(registered.some(entry => entry.options.name === 'plugins.tab'), false,
    'plugins.tab is for plugin catalog/discovery tabs, not this configuration page')
  assert.equal(registered.some(entry => entry.options.name === 'plugins.bundle.config'), false,
    'the installed bundle description page must stay separate from the settings page')

  const section = registered.find(entry => entry.options.name === 'settings.section')
  assert.ok(section)
  assert.equal(section.options.id, 'reshape-context')
  assert.equal(section.options.order, 25)
  assert.equal(section.options.locale, 'reshapeContext')
  assert.equal(section.options.label(), 't:navTitle')
  assert.equal(typeof section.component, 'function')

  const mainPanel = registered.find(entry => entry.options.name === 'main')
  assert.ok(mainPanel)
  assert.equal(mainPanel.options.key, 'reshape-context')
  assert.equal(mainPanel.options.locale, 'reshapeContext')
  assert.equal(typeof mainPanel.component, 'function')
  assert.notEqual(mainPanel.component, section.component)

  const sidebar = registered.find(entry => entry.options.name === 'sidebar.panellist')
  assert.ok(sidebar)
  assert.equal(sidebar.options.id, mainPanel.options.key,
    'the sidebar entry id must select the matching main panel key')
  assert.equal(sidebar.options.id, 'reshape-context')
  assert.equal(sidebar.options.order, 30)
  assert.equal(sidebar.options.locale, 'reshapeContext')
  assert.equal(sidebar.options.label(), 't:navTitle')
  assert.equal(typeof sidebar.component, 'function')
  assert.notEqual(sidebar.component, mainPanel.component)
  assert.equal('inject' in sidebar.options, false,
    'the sidebar only draws an icon and resolves its label from list metadata')

  const conversation = registered.find(entry => entry.options.name === 'conversation.input.left')
  assert.ok(conversation)
  assert.equal(conversation.options.id, 'reshape-context')
  assert.equal(conversation.options.order, 10)
  assert.equal(conversation.options.locale, 'reshapeContext')
  assert.equal(conversation.options.label(), 't:conversationLabel')
  assert.equal(typeof conversation.component, 'function')
  assert.notEqual(conversation.component, section.component)

  const progress = registered.find(entry => entry.options.name === 'conversation.input.overlay')
  assert.ok(progress)
  assert.equal(progress.options.id, 'reshape-context-progress')
  assert.equal(progress.options.order, 20)
  assert.equal(progress.options.locale, 'reshapeContext')
  assert.equal(typeof progress.component, 'function')
  assert.equal(progress.options.label(), 't:sidebarTitle')

  for (const entry of [section, mainPanel, conversation, progress]) {
    const face = entry.options.inject()
    assert.equal(face.reshapeForm, formStub)
    assert.equal(face.reshapeCommands, commandsStub, 'the conversation panel uses the official command gateway')
    assert.equal(face.hooks.reshapeConfig, formStub, 'the hook source must be the shared config form')
    assert.equal(typeof face.reshapeRefreshProjections, 'function')
  }
  section.options.inject().reshapeRefreshProjections('session-one')
  assert.deepEqual(refreshedSessions, ['session-one'],
    'the page reads one projection through the public session refresh API without opening the session')

  assert.equal(effects.length, 2)
  effects[1]()
  assert.equal(slotDisposed, 5)
  effects[0]()
  assert.equal(localeDisposed, 1)
})

test('the global sidebar icon is a size-aware, currentColor glyph derived from the bundle mark', () => {
  const { plugin, render } = loadPlugin()
  const icon = render(plugin.__testing.SidebarIcon, { size: 18, active: true })
  assert.equal(icon.type, 'svg')
  assert.equal(icon.props.width, 18)
  assert.equal(icon.props.height, 18)
  assert.equal(icon.props['aria-hidden'], 'true')
  assert.equal(icon.props.focusable, 'false')
  assert.equal(icon.props.viewBox, '0 0 24 24')
  const paths = findAll(icon, node => node.type === 'path')
  assert.equal(paths.length, 2, 'four context lines plus two inward arrows')
  for (const path of paths) {
    assert.equal(path.props.fill, 'none')
    assert.equal(path.props.stroke, 'currentColor')
    assert.equal(path.props.strokeLinecap, 'round')
    assert.equal(path.props.strokeLinejoin, 'round')
  }
  assert.equal(findAll(icon, node => node.type === 'rect').length, 0,
    'the host draws the sidebar tile and focus state, so the glyph has no background tile')
  assert.equal(render(plugin.__testing.SidebarIcon, {}).props.width, 20)
})

function inspectorNode(seq, category, text, extra = {}) {
  return {
    seq, category, sourceKind: null, chars: text.length, text, truncated: false,
    hiddenReasoningChars: 0, blockTypes: ['text'], ...extra,
  }
}

function conversationProps(snapshot, options = {}) {
  const props = {
    t: key => key,
    sessionId: 'session-inspector',
    reshapeForm: options.form || { async mutate() { return true } },
    reshapeCommands: options.commands,
    useReshapeConfig: select => select(snapshot),
    useProjection: key => options.projections ? options.projections[key] : undefined,
    useDocumentPortal: () => function Portal() {},
  }
  return props
}

test('the composer entry opens a session inspector and saves explicit modes through the shared form', async () => {
  const { plugin, render } = loadPlugin()
  const Component = plugin.__testing.ConversationToggle
  let snapshot = {
    status: 'ready', writable: true,
    value: { mode: 'auto', enabled: true },
  }
  const mutations = []
  const form = {
    async mutate(ops) {
      mutations.push(ops)
      snapshot = { ...snapshot, value: { ...snapshot.value, ...Object.fromEntries(ops.map(op => [op.path[0], op.value])) } }
      return true
    },
  }
  const props = conversationProps(snapshot, { form })
  // The closure reads the mutable snapshot, just like a subscribed form hook.
  props.useReshapeConfig = select => select(snapshot)
  let tree = render(Component, props)
  const trigger = () => findNode(tree, node => node.props?.['data-reshape-conversation-toggle'] !== undefined)
  const dialog = () => findNode(tree, node => node.props?.role === 'dialog')
  const modeInput = key => findNode(tree, node => node.props?.['data-reshape-inspector-mode'] === key)

  assert.equal(trigger().type, 'button')
  assert.equal(trigger().props.role, undefined, 'the composer entry opens context instead of acting as a binary switch')
  assert.equal(trigger().props['aria-haspopup'], 'dialog')
  assert.equal(trigger().props['aria-expanded'], false)
  assert.match(textOf(trigger()), /conversationLabel · modeAuto/)
  assert.equal(trigger().props.disabled, false)
  assert.match(trigger().props.className, /is-auto/)
  assert.equal(dialog(), undefined)

  trigger().props.onClick()
  tree = render(Component, props)
  assert.equal(trigger().props['aria-expanded'], true)
  assert.ok(dialog())
  assert.equal(dialog().props['aria-modal'], 'true')
  const title = findNode(dialog(), node => node.type === 'h2')
  assert.equal(title.props.id, dialog().props['aria-labelledby'])
  assert.equal(findAll(dialog(), node => node.type === 'input' && node.props?.type === 'radio').length, 3)
  assert.deepEqual(['auto', 'manual', 'preview'].map(key => modeInput(key).props.checked), [true, false, false])
  assert.equal(findNode(dialog(), node => node.props?.['data-reshape-action'] !== undefined), undefined,
    'automatic mode shows guidance, not a manual or preview button')

  let saving = modeInput('preview').props.onChange()
  tree = render(Component, props)
  assert.equal(modeInput('preview').props.disabled, true)
  assert.equal(modeInput('preview').props['aria-busy'], true)
  assert.equal(modeInput('auto').props.disabled, true)
  assert.equal(trigger().props.disabled, false, 'the opener stays available while the mode write is pending')
  await saving
  tree = render(Component, props)
  assert.deepEqual(JSON.parse(JSON.stringify(mutations)), [[
    { op: 'set', path: ['mode'], value: 'preview' },
    { op: 'set', path: ['enabled'], value: false },
  ]])
  assert.equal(modeInput('preview').props.checked, true)
  assert.equal(modeInput('preview').props.disabled, false)
  assert.equal(modeInput('preview').props['aria-busy'], undefined)
  assert.equal(snapshot.value.mode, 'preview')
  assert.equal(snapshot.value.enabled, false)
  assert.ok(findAll(tree, node => textOf(node) === 'modeSavedPreview').length > 0)
  assert.match(textOf(trigger()), /modePreview/)

  findNode(tree, node => node.props?.['data-reshape-close'] !== undefined).props.onClick()
  tree = render(Component, props)
  assert.equal(dialog(), undefined)
  assert.equal(trigger().props['aria-expanded'], false)
})

test('the inspector invokes the portal hook and renders its dialog through the returned component', () => {
  const { plugin, render } = loadPlugin()
  const Component = plugin.__testing.ConversationToggle
  let hookCalls = 0
  const PortalComponent = function Portal() {}
  const props = conversationProps(
    { status: 'ready', writable: true, value: { mode: 'auto', enabled: true } },
  )
  props.useDocumentPortal = () => { hookCalls += 1; return PortalComponent }
  let tree = render(Component, props)
  assert.equal(hookCalls, 1, 'the slot hook must be invoked, not used as a component itself')
  findNode(tree, node => node.props?.['data-reshape-conversation-toggle'] !== undefined).props.onClick()
  tree = render(Component, props)
  assert.ok(findNode(tree, node => node.type === PortalComponent), 'the dialog mounts through the portal component returned by the hook')
  assert.ok(findNode(tree, node => node.props?.role === 'dialog'))
  assert.equal(hookCalls, 2)
})

test('the inspector shows applied before/after and the current surface, omitting hidden reasoning and marking excerpts', async () => {
  const { plugin, render } = loadPlugin()
  const Component = plugin.__testing.ConversationToggle
  const beforeUser = inspectorNode(2, 'user', 'ORIGINAL-USER-TEXT')
  const beforeAssistant = inspectorNode(3, 'assistant', 'ORIGINAL-ASSISTANT-TEXT', { hiddenReasoningChars: 123 })
  const after = inspectorNode(4, 'checkpoint', '<compacted-summary>COMPRESSED-CHECKPOINT</compacted-summary>')
  const system = inspectorNode(1, 'system', 'SYSTEM-EXCERPT', { truncated: true, chars: 9000 })
  const later = inspectorNode(5, 'assistant', 'LATER-VISIBLE-ANSWER', {
    truncated: true, chars: 7777, hiddenReasoningChars: 456, blockTypes: ['reasoning', 'text'],
  })
  const projections = {
    reshapeContextInspector: {
      version: 3, surface: [system, after, later], pending: null, totalCompactions: 3, lastAttempt: null,
      lastCompaction: {
        compactionId: 'c1', summarySeq: 2, replacementSeq: 4, provider: 'strata', model: 'summary-model',
        shadowedTokens: 777, before: [beforeUser, beforeAssistant], after,
      },
    },
    contextPressure: { projectedTokens: 1234, contextWindow: 32000 },
  }
  const snapshot = { status: 'ready', writable: true, value: { mode: 'auto', enabled: true } }
  const props = conversationProps(snapshot, { projections })
  let tree = render(Component, props)
  findNode(tree, node => node.props?.['data-reshape-conversation-toggle'] !== undefined).props.onClick()
  tree = render(Component, props)
  const dialog = findNode(tree, node => node.props?.role === 'dialog')
  let text = textOf(dialog)
  assert.ok(findNode(dialog, node => node.props?.['data-reshape-compare'] === 'applied'))
  assert.equal(findNode(dialog, node => node.props?.['data-reshape-compare'] === 'preview'), undefined)
  assert.ok(text.includes('compareTitle'))
  assert.ok(text.includes('compareScope'))
  assert.ok(text.includes('beforeTitle') && text.includes('afterTitle'))
  assert.ok(text.includes('shadowedTokens') === false)
  assert.ok(text.includes('777') && text.includes('strata / summary-model'))
  const compareNodes = findAll(dialog, node => node.props?.['data-reshape-compare-node'] !== undefined)
  assert.deepEqual(compareNodes.map(node => node.props['data-reshape-compare-node']), ['user', 'assistant', 'checkpoint'])
  assert.ok(compareNodes.some(node => textOf(node).includes('ORIGINAL-USER-TEXT')))
  assert.ok(compareNodes.some(node => textOf(node).includes('ORIGINAL-ASSISTANT-TEXT')))
  assert.ok(compareNodes.some(node => textOf(node).includes('COMPRESSED-CHECKPOINT')))

  const current = findNode(dialog, node => node.props?.['data-reshape-current-context'] !== undefined)
  assert.ok(textOf(current).includes('currentContextTitle'))
  assert.ok(textOf(current).includes('3 contextNodes'))
  assert.ok(textOf(current).includes('totalCompactions 3'))
  assert.ok(textOf(current).includes('1234 / 32000'))
  const nodes = findAll(current, node => node.props?.['data-reshape-node'] !== undefined)
  assert.deepEqual(nodes.map(node => node.props['data-reshape-node']), ['1', '4', '5'])
  assert.deepEqual(nodes.map(node => node.props['data-reshape-node-category']), ['system', 'checkpoint', 'assistant'])
  const last = textOf(nodes[2])
  assert.ok(last.includes('LATER-VISIBLE-ANSWER'))
  assert.ok(last.includes('nodeTruncated') && last.includes('nodeReasoningOmitted'))
  assert.ok(last.includes('456') && last.includes('7777'))
  assert.equal(text.includes('HIDDEN-SECRET-THOUGHT'), false)
  assert.equal(JSON.stringify(tree).includes('reasoning-secret'), false)
})

test('the inspector renders the latest committed summary attempt with safe counts, usage, timing and route', () => {
  const { plugin, render } = loadPlugin()
  const Component = plugin.__testing.ConversationToggle
  const projections = {
    reshapeContextInspector: {
      version: 3,
      surface: [inspectorNode(1, 'system', 'SYSTEM'), inspectorNode(9, 'checkpoint', 'CHECKPOINT')],
      lastCompaction: null,
      totalCompactions: 1,
      pending: null,
      lastAttempt: {
        compactionId: 'c-success', trigger: 'manual', status: 'succeeded',
        startedSeq: 6, startedAtMs: 1000, finishedSeq: 9, elapsedMs: 160882,
        reason: null, timeoutMs: null, provider: 'strata-local', model: 'inkling-2-mini-sq-15',
        summaryChars: 540, shadowedTokens: 370, shadowedNodes: 4, maxTokens: 3072,
        usage: { inputTokens: 1875, outputTokens: 1297, totalTokens: 20580, cacheReadTokens: 17408 },
        replacementSeq: 8,
        rawOutput: 'DO_NOT_RENDER_RAW_OUTPUT', error: 'DO_NOT_RENDER_RAW_ERROR',
      },
    },
  }
  const snapshot = { status: 'ready', writable: true, value: { mode: 'manual', enabled: false } }
  let tree = render(Component, conversationProps(snapshot, { projections }))
  findNode(tree, node => node.props?.['data-reshape-conversation-toggle'] !== undefined).props.onClick()
  tree = render(Component, conversationProps(snapshot, { projections }))
  const dialog = findNode(tree, node => node.props?.role === 'dialog')
  const section = findNode(dialog, node => node.props?.['data-reshape-last-attempt'] === 'succeeded')
  assert.ok(section)
  const text = textOf(section)
  for (const key of [
    'attemptTitle', 'attemptSucceededTag', 'attemptSuccessCommitted', 'attemptManual',
    'attemptElapsed', 'attemptProviderLabel', 'strata-local / inkling-2-mini-sq-15',
    'attemptSummaryChars', '540', 'attemptShadowed', '370 tokens', '4 shadowedNodesLabel',
    'attemptUsageLabel', 'attemptUsageInput', '1875', 'attemptUsageOutput', '1297',
    'attemptUsageTotal', '20580', 'attemptUsageCacheRead', '17408', '160882 ms', 'attemptScope',
  ]) assert.ok(text.includes(key), `successful attempt card should contain ${key}`)
  assert.equal(JSON.stringify(tree).includes('DO_NOT_RENDER_RAW_OUTPUT'), false)
  assert.equal(JSON.stringify(tree).includes('DO_NOT_RENDER_RAW_ERROR'), false)
})

test('the inspector distinguishes failed reasons and interrupted attempts before and after replacement', () => {
  const { plugin, render } = loadPlugin()
  const Component = plugin.__testing.ConversationToggle
  const snapshot = { status: 'ready', writable: true, value: { mode: 'auto', enabled: true } }
  const renderAttempt = attempt => {
    const projections = {
      reshapeContextInspector: {
        version: 3, surface: [inspectorNode(1, 'system', 'SYSTEM')], lastCompaction: null,
        totalCompactions: attempt && attempt.replacementSeq !== null ? 1 : 0, pending: null, lastAttempt: attempt,
      },
    }
    let tree = render(Component, conversationProps(snapshot, { projections }))
    findNode(tree, node => node.props?.['data-reshape-conversation-toggle'] !== undefined).props.onClick()
    tree = render(Component, conversationProps(snapshot, { projections }))
    const dialog = findNode(tree, node => node.props?.role === 'dialog')
    return { tree, dialog, section: findNode(dialog, node => node.props?.['data-reshape-last-attempt'] !== undefined) }
  }
  const base = {
    compactionId: 'c1', trigger: 'automatic', startedSeq: 4, startedAtMs: 1000,
    finishedSeq: null, elapsedMs: null, reason: null, timeoutMs: null,
    provider: null, model: null, summaryChars: null, shadowedTokens: null,
    shadowedNodes: null, maxTokens: null, usage: null, replacementSeq: null,
  }

  let shown = renderAttempt({ ...base, status: 'running' })
  assert.equal(shown.section.props['data-reshape-last-attempt'], 'running')
  assert.ok(textOf(shown.section).includes('attemptRunningTag'))
  assert.ok(textOf(shown.section).includes('attemptRunningDetail'))
  assert.ok(textOf(shown.section).includes('attemptAutomatic'))

  shown = renderAttempt({
    ...base, status: 'failed', reason: 'timeout', timeoutMs: 300000, finishedSeq: 7, elapsedMs: 600049,
    error: 'RAW PROVIDER ERROR sk-MUST-NOT-LEAK',
  })
  assert.equal(shown.section.props['data-reshape-last-attempt'], 'failed')
  assert.equal(shown.section.props['data-reshape-attempt-reason'], 'timeout')
  let text = textOf(shown.section)
  for (const key of [
    'attemptFailedTag', 'attemptReasonTimeout', 'attemptTimeoutAfter', '300000 ms',
    '600049 ms', 'attemptFailedDetail',
  ]) assert.ok(text.includes(key), `timeout failure card should contain ${key}`)
  assert.equal(JSON.stringify(shown.tree).includes('RAW PROVIDER ERROR'), false)
  assert.equal(JSON.stringify(shown.tree).includes('sk-MUST-NOT-LEAK'), false)

  shown = renderAttempt({ ...base, status: 'failed', reason: 'changed', replacementSeq: 8 })
  text = textOf(shown.section)
  assert.ok(text.includes('attemptReasonChanged'))
  assert.ok(text.includes('attemptFailedAfterReplace'))
  assert.equal(text.includes('attemptFailedDetail'), false)

  shown = renderAttempt({ ...base, status: 'interrupted', reason: 'interrupted' })
  text = textOf(shown.section)
  assert.equal(shown.section.props['data-reshape-attempt-reason'], 'interrupted')
  assert.ok(text.includes('attemptInterruptedTag') && text.includes('attemptInterruptedBefore'))
  assert.equal(text.includes('attemptInterruptedAfter'), false)
  assert.equal(text.includes('attemptFailedDetail'), false)

  shown = renderAttempt({ ...base, status: 'interrupted', reason: 'interrupted', replacementSeq: 8 })
  text = textOf(shown.section)
  assert.ok(text.includes('attemptInterruptedAfter'))
  assert.equal(text.includes('attemptInterruptedBefore'), false)

  shown = renderAttempt({ ...base, status: 'succeeded' })
  assert.ok(textOf(shown.section).includes('attemptSucceededDetail'))
  assert.equal(textOf(shown.section).includes('attemptSuccessCommitted'), false)

  shown = renderAttempt(null)
  assert.equal(shown.section.props['data-reshape-last-attempt'], 'empty')
  assert.ok(textOf(shown.section).includes('attemptEmpty'))
})

test('preview is a read-only command result held in component memory; switching to manual clears it and enables apply', async () => {
  const { plugin, render } = loadPlugin()
  const Component = plugin.__testing.ConversationToggle
  let snapshot = { status: 'ready', writable: true, value: { mode: 'preview', enabled: false } }
  const form = {
    async mutate(ops) {
      snapshot = { ...snapshot, value: { ...snapshot.value, ...Object.fromEntries(ops.map(op => [op.path[0], op.value])) } }
      return true
    },
  }
  const calls = []
  let resolvePreview
  const commands = {
    execute(sessionId, line, attachments) {
      calls.push([sessionId, line, attachments])
      if (line === '/reshape-preview') return new Promise(resolve => { resolvePreview = resolve })
      return Promise.resolve({ ok: true, value: { result: { kind: 'success', text: 'APPLIED-BY-HOST' } } })
    },
  }
  const projections = {
      reshapeContextInspector: { version: 3, surface: [inspectorNode(9, 'user', 'LIVE-CURRENT-CONTEXT')], lastCompaction: null, totalCompactions: 0, pending: null, lastAttempt: null },
  }
  const props = conversationProps(snapshot, { form, commands, projections })
  props.useReshapeConfig = select => select(snapshot)
  let tree = render(Component, props)
  const action = name => findNode(tree, node => node.props?.['data-reshape-action'] === name)
  const modeInput = key => findNode(tree, node => node.props?.['data-reshape-inspector-mode'] === key)
  findNode(tree, node => node.props?.['data-reshape-conversation-toggle'] !== undefined).props.onClick()
  tree = render(Component, props)
  assert.ok(action('preview'))
  assert.equal(action('manual-apply'), undefined)
  assert.equal(action('preview').props.disabled, false)

  const pending = action('preview').props.onClick()
  tree = render(Component, props)
  assert.equal(action('preview').props['aria-busy'], true)
  assert.equal(action('preview').props.disabled, true)
  assert.equal(textOf(action('preview')), 'previewActionBusy')
  assert.equal(modeInput('manual').props.disabled, true, 'mode changes wait while an action is running')
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['session-inspector', '/reshape-preview', []]])
  resolvePreview({ ok: true, value: { result: { kind: 'success', text: '## 重塑上下文预览（未应用）\n\nCANDIDATE-PREVIEW' } } })
  await pending
  tree = render(Component, props)
  const dialog = findNode(tree, node => node.props?.role === 'dialog')
  assert.ok(findNode(dialog, node => node.props?.['data-reshape-compare'] === 'preview'))
  assert.equal(findNode(dialog, node => node.props?.['data-reshape-compare'] === 'applied'), undefined)
  assert.match(textOf(findNode(dialog, node => node.props?.['data-reshape-preview-text'] !== undefined)), /CANDIDATE-PREVIEW/)
  assert.ok(textOf(dialog).includes('previewTag'))
  assert.ok(textOf(dialog).includes('previewOriginalTitle') && textOf(dialog).includes('LIVE-CURRENT-CONTEXT'))
  assert.equal(findNode(dialog, node => node.props?.['data-reshape-action-notice'] !== undefined).props['data-reshape-action-notice'], 'success')
  assert.match(textOf(findNode(dialog, node => node.props?.['data-reshape-action-notice'] !== undefined)), /previewSucceeded/)
  assert.equal(action('preview').props['aria-busy'], undefined)
  assert.equal(action('preview').props.disabled, false)

  let changing = modeInput('manual').props.onChange()
  tree = render(Component, props)
  assert.equal(modeInput('manual').props.disabled, true)
  await changing
  tree = render(Component, props)
  assert.equal(modeInput('manual').props.checked, true)
  assert.equal(findNode(tree, node => node.props?.['data-reshape-compare'] === 'preview'), undefined,
    'a preview must not survive the mode switch that would allow applying it')
  assert.ok(findNode(tree, node => node.props?.['data-reshape-compare'] === 'empty'))
  assert.equal(action('preview'), undefined)
  assert.ok(action('manual-apply'))

  await action('manual-apply').props.onClick()
  tree = render(Component, props)
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['session-inspector', '/reshape-preview', []],
    ['session-inspector', '/reshape-retry', []],
  ])
  assert.equal(textOf(findNode(tree, node => node.props?.['data-reshape-action-notice'] !== undefined)), 'APPLIED-BY-HOST')
  assert.equal(findNode(tree, node => node.props?.['data-reshape-preview-text'] !== undefined), undefined)
  assert.equal(JSON.stringify(tree).includes('CANDIDATE-PREVIEW'), false)
})

test('mode refusals, gateway failures and read-only projections report actionable states without closing the dialog', async () => {
  {
    const { plugin, render } = loadPlugin()
    const Component = plugin.__testing.ConversationToggle
    let snapshot = { status: 'ready', writable: true, value: { mode: 'auto', enabled: true } }
    let outcome = 'refuse'
    const form = {
      async mutate() {
        if (outcome === 'throw') throw new Error('offline')
        return false
      },
    }
    const props = conversationProps(snapshot, { form })
    props.useReshapeConfig = select => select(snapshot)
    let tree = render(Component, props)
    findNode(tree, node => node.props?.['data-reshape-conversation-toggle'] !== undefined).props.onClick()
    tree = render(Component, props)
    const manual = () => findNode(tree, node => node.props?.['data-reshape-inspector-mode'] === 'manual')
    await manual().props.onChange()
    tree = render(Component, props)
    assert.equal(manual().props.checked, false)
    assert.ok(findAll(tree, node => node.props?.role === 'status' && textOf(node) === 'modeRefused').length > 0)
    assert.ok(findNode(tree, node => node.props?.role === 'dialog'))
    outcome = 'throw'
    await findNode(tree, node => node.props?.['data-reshape-inspector-mode'] === 'preview').props.onChange()
    tree = render(Component, props)
    assert.equal(manual().props.checked, false)
    assert.ok(findAll(tree, node => node.props?.role === 'status' && textOf(node) === 'modeError').length > 0)
    assert.equal(findNode(tree, node => node.props?.['data-reshape-inspector-mode'] === 'preview').props.disabled, false)
  }
  {
    const { plugin, render } = loadPlugin()
    const Component = plugin.__testing.ConversationToggle
    const snapshot = { status: 'ready', writable: true, value: { mode: 'preview', enabled: false } }
    let gateway = 'refused'
    const commands = {
      async execute() {
        if (gateway === 'refused') return { ok: false, error: { code: 'busy', message: 'agent is busy' } }
        if (gateway === 'throw') throw new Error('socket closed')
        if (gateway === 'skipped') return { ok: true, value: { result: { kind: 'success', text: '未生成预览：当前没有可整理的最近一轮。当前上下文没有改变。' } } }
        return { ok: true, value: { result: { kind: 'error', text: 'PROVIDER-ERROR-TEXT' } } }
      },
    }
    const props = conversationProps(snapshot, { commands })
    let tree = render(Component, props)
    const action = () => findNode(tree, node => node.props?.['data-reshape-action'] === 'preview')
    findNode(tree, node => node.props?.['data-reshape-conversation-toggle'] !== undefined).props.onClick()
    tree = render(Component, props)
    await action().props.onClick()
    tree = render(Component, props)
    let notice = findNode(tree, node => node.props?.['data-reshape-action-notice'] !== undefined)
    assert.equal(notice.props.role, 'alert')
    assert.match(textOf(notice), /actionFailed.*agent is busy/)
    assert.ok(findNode(tree, node => node.props?.role === 'dialog'))
    assert.equal(findNode(tree, node => node.props?.['data-reshape-compare'] === 'preview'), undefined)

    gateway = 'throw'
    await action().props.onClick()
    tree = render(Component, props)
    notice = findNode(tree, node => node.props?.['data-reshape-action-notice'] !== undefined)
    assert.equal(notice.props.role, 'alert')
    assert.match(textOf(notice), /actionFailed.*socket closed/)
    assert.equal(action().props.disabled, false)

    gateway = 'skipped'
    await action().props.onClick()
    tree = render(Component, props)
    notice = findNode(tree, node => node.props?.['data-reshape-action-notice'] !== undefined)
    assert.equal(notice.props.role, 'status')
    assert.equal(notice.props['data-reshape-action-notice'], 'warn')
    assert.match(textOf(notice), /未生成预览/)
    assert.equal(findNode(tree, node => node.props?.['data-reshape-compare'] === 'preview'), undefined)

    gateway = 'error'
    await action().props.onClick()
    tree = render(Component, props)
    notice = findNode(tree, node => node.props?.['data-reshape-action-notice'] !== undefined)
    assert.equal(notice.props.role, 'alert')
    assert.equal(textOf(notice), 'PROVIDER-ERROR-TEXT')
  }
  for (const status of ['loading', 'unavailable']) {
    const { plugin, render } = loadPlugin()
    const props = conversationProps({ status, writable: false, value: null })
    const tree = render(plugin.__testing.ConversationToggle, props)
    const trigger = findNode(tree, node => node.props?.['data-reshape-conversation-toggle'] !== undefined)
    assert.equal(trigger.props.disabled, true)
    assert.ok(trigger.props.title.length > 0)
    assert.ok(textOf(findNode(tree, node => node.props?.role === 'status')).length > 0)
  }
  {
    const { plugin, render } = loadPlugin()
    const snapshot = { status: 'ready', writable: false, value: { mode: 'preview', enabled: false } }
    const commands = { async execute() { return { ok: true, value: { result: { kind: 'success', text: '未生成预览：当前没有可整理的最近一轮。当前上下文没有改变。' } } } } }
    const props = conversationProps(snapshot, { commands })
    let tree = render(plugin.__testing.ConversationToggle, props)
    const trigger = findNode(tree, node => node.props?.['data-reshape-conversation-toggle'] !== undefined)
    assert.equal(trigger.props.disabled, false, 'a read-only config can still open the Inspector')
    trigger.props.onClick()
    tree = render(plugin.__testing.ConversationToggle, props)
    assert.ok(findNode(tree, node => node.props?.role === 'dialog'))
    assert.equal(findNode(tree, node => node.props?.['data-reshape-inspector-mode'] === 'preview').props.disabled, true)
    assert.ok(findNode(tree, node => node.props?.['data-reshape-compare'] === 'empty'))
    const currentContext = findNode(tree, node => node.props?.['data-reshape-current-context'] !== undefined)
    assert.equal(currentContext.type, 'details')
    assert.equal(currentContext.props.open, undefined, 'raw context is folded by default to keep the inspector focused')
    assert.equal(currentContext.children[0].type, 'summary')
    assert.ok(textOf(currentContext).includes('noProjection'))
    await findNode(tree, node => node.props?.['data-reshape-action'] === 'preview').props.onClick()
    tree = render(plugin.__testing.ConversationToggle, props)
    assert.ok(findNode(tree, node => node.props?.['data-reshape-action-notice'] !== undefined))
  }
})

test('the control page no longer offers separate rescue switches or a pressure threshold', async () => {
  const { plugin, render } = loadPlugin()
  const { ReshapePage } = plugin.__testing
  let snapshot = {
    status: 'ready',
    writable: true,
    value: {
      enabled: true,
      maxOutputTokens: 8192,
      summaryBudgetMode: 'auto',
      compressionLevel: 'balanced',
      maxRepairAttempts: 1,
      timeoutMs: 60000,
      maxStagedCalls: 16,
    },
  }
  const mutations = []
  const form = {
    async mutate(ops) {
      mutations.push(ops)
      snapshot = { ...snapshot, value: { ...snapshot.value, ...Object.fromEntries(ops.map(op => [op.path[0], op.value])) } }
      return true
    },
  }
  const props = { t: key => key, reshapeForm: form, useReshapeConfig: select => select(snapshot) }
  let tree = render(ReshapePage, props)
  const inputFor = key => findNode(tree, node => node.type === 'input' && String(node.props?.id).endsWith('-' + key))
  const overview = key => findNode(tree, node => node.props?.['data-reshape-overview'] === key)
  const switchNodes = () => findAll(tree, node => node.props?.role === 'switch')

  assert.equal(switchNodes().length, 0, 'rescue toggle is gone')
  assert.equal(findNode(tree, node => node.props?.['data-reshape-setting'] !== undefined), undefined)
  assert.equal(inputFor('pressureThresholdRatio'), undefined, 'pressure threshold input is gone')
  assert.equal(overview('autoSafety'), undefined)
  assert.equal(overview('threshold'), undefined)
  assert.deepEqual(
    Object.keys(plugin.__testing.toDraft(snapshot.value)).sort(),
    ['compressionLevel', 'maxOutputTokens', 'maxRepairAttempts', 'maxStagedCalls', 'summaryBudgetMode', 'timeoutMs'],
  )
  assert.equal(plugin.__testing.FIELD_SPECS.some(spec => spec.key === 'pressureThresholdRatio'), false)
  assert.equal('TOGGLE_SPECS' in plugin.__testing, false)

  inputFor('maxOutputTokens').props.onChange({ target: { value: '2048' } })
  tree = render(ReshapePage, props)
  const save = findAll(tree, node => node.type === 'button').find(node => textOf(node) === 'save')
  await save.props.onClick()
  assert.deepEqual(JSON.parse(JSON.stringify(mutations)), [[
    { op: 'set', path: ['maxOutputTokens'], value: 2048 },
  ]])
})

test('drafts are converted and validated without touching the host', () => {
  const { plugin } = loadPlugin()
  const { toDraft, validateDraft } = plugin.__testing
  const accepted = {
    maxOutputTokens: 1600, summaryBudgetMode: 'fixed', compressionLevel: 'deep',
    timeoutMs: 60000, maxRepairAttempts: 1, maxStagedCalls: 16,
  }

  assert.deepEqual({ ...toDraft(accepted) }, {
    summaryBudgetMode: 'fixed', maxOutputTokens: '1600', compressionLevel: 'deep',
    timeoutMs: '60000', maxRepairAttempts: '1', maxStagedCalls: '16',
  })
  const valid = validateDraft({
    summaryBudgetMode: 'auto', maxOutputTokens: ' 2048 ', compressionLevel: 'light',
    timeoutMs: '90000', maxRepairAttempts: '0', maxStagedCalls: '24',
  })
  assert.equal(valid.ok, true)
  assert.deepEqual({ ...valid.values }, {
    summaryBudgetMode: 'auto', maxOutputTokens: 2048, compressionLevel: 'light',
    timeoutMs: 90000, maxRepairAttempts: 0, maxStagedCalls: 24,
  })
  assert.equal(validateDraft({ ...toDraft(accepted) }).ok, true, 'the saved defaults must round-trip')

  const notInteger = validateDraft({
    ...toDraft(accepted), maxOutputTokens: '12.5', timeoutMs: '', maxRepairAttempts: 'yes', maxStagedCalls: '1.5',
  })
  assert.equal(notInteger.ok, false)
  assert.deepEqual({ ...notInteger.errors }, {
    maxOutputTokens: 'invalidInteger', timeoutMs: 'invalidInteger', maxRepairAttempts: 'invalidInteger',
    maxStagedCalls: 'invalidInteger',
  })

  const outOfRange = validateDraft({
    ...toDraft(accepted), maxOutputTokens: '12', timeoutMs: '700000', maxRepairAttempts: '2', maxStagedCalls: '0',
  })
  assert.deepEqual({ ...outOfRange.errors }, {
    maxOutputTokens: 'invalidRange', timeoutMs: 'invalidRange', maxRepairAttempts: 'invalidRange',
    maxStagedCalls: 'invalidRange',
  })
  const badChoices = validateDraft({
    ...toDraft(accepted), summaryBudgetMode: 'sometimes', compressionLevel: 'ultra',
  })
  assert.deepEqual({ ...badChoices.errors }, {
    summaryBudgetMode: 'invalidChoice', compressionLevel: 'invalidChoice',
  })
})

test('the control page shows only mode + defaults at first, saves an advanced draft with Ctrl/Cmd+S and restores the recommended setup in one click', async () => {
  const { plugin, render } = loadPlugin()
  const { ReshapePage } = plugin.__testing
  let snapshot = {
    status: 'ready',
    writable: true,
    value: {
      enabled: false,
      maxOutputTokens: 4096,
      summaryBudgetMode: 'fixed',
      compressionLevel: 'deep',
      maxRepairAttempts: 0,
      timeoutMs: 45000,
      maxStagedCalls: 16,
    },
  }
  const mutations = []
  const form = {
    async mutate(ops) {
      mutations.push(ops)
      snapshot = {
        ...snapshot,
        value: { ...snapshot.value, ...Object.fromEntries(ops.map(op => [op.path[0], op.value])) },
      }
      return true
    },
  }
  const props = { t: key => key, reshapeForm: form, useReshapeConfig: select => select(snapshot) }
  let tree = render(ReshapePage, props)
  const inputFor = key => findNode(tree, node => node.type === 'input' && String(node.props?.id).endsWith('-' + key))
  const selectFor = key => findNode(tree, node => node.type === 'select' && node.props?.['data-reshape-control'] === key)
  const action = name => findNode(tree, node => node.props?.['data-reshape-action'] === name)
  const overview = key => findNode(tree, node => node.props?.['data-reshape-overview'] === key)
  const noticeTexts = () => findAll(tree, node => String(node.props?.className).includes('dsh-reshape-feedback'))
    .map(textOf)

  assert.equal(textOf(findNode(tree, node => node.props?.className === 'dsh-reshape-overview-title')), 'overviewLabel')
  assert.equal(textOf(overview('mode')), 'overviewMode · modeManual')
  assert.equal(textOf(overview('summaryBudgetMode')), 'overviewBudget · budgetShortFixed')
  assert.equal(textOf(overview('compressionLevel')), 'overviewCompression · compressionShortDeep')
  assert.equal(selectFor('summaryBudgetMode').props.value, 'fixed')
  assert.equal(selectFor('compressionLevel').props.value, 'deep')
  assert.equal(findNode(tree, node => node.props?.['data-reshape-quick-control'] === 'compressionLevel'), selectFor('compressionLevel'),
    'the summary-detail choice is still the single canonical control')
  assert.equal(selectFor('compressionLevel').props['data-reshape-quick-control'], 'compressionLevel')
  const advanced = findNode(tree, node => node.props?.['data-reshape-advanced'] !== undefined)
  assert.equal(advanced.type, 'details')
  assert.equal(advanced.props.open, undefined, 'the advanced form starts collapsed until the user asks for it')
  const quickSection = findNode(tree, node => node.type === 'section'
    && String(node.props?.['aria-labelledby']).endsWith('-auto'))
  assert.equal(findNode(quickSection, node => node.props?.['data-reshape-control'] === 'compressionLevel'), undefined,
    'summary detail is not competing with the primary mode choice')
  assert.equal(findNode(advanced, node => node.props?.['data-reshape-control'] === 'compressionLevel'), selectFor('compressionLevel'))
  assert.equal(findAll(tree, node => node.props?.['data-reshape-setting'] !== undefined).length, 0,
    'the removed rescue switch is not rendered anywhere')
  assert.equal(textOf(findNode(advanced, node => node.props?.className === 'dsh-reshape-advanced-tip')), 'paramsTip')
  assert.equal(findAll(tree, node => node.props?.['data-reshape-control'] === 'compressionLevel').length, 1,
    'moving the canonical control must not introduce a duplicate')
  assert.ok(findNode(advanced, node => node.props?.id?.endsWith('-maxOutputTokens')), 'advanced values stay available inside the disclosure')
  assert.equal(findAll(tree, node => node.props?.className === 'dsh-reshape-field').length, 5,
    'the advanced grid has five less-common parameters')
  assert.equal(textOf(findNode(tree, node => node.props?.['data-reshape-recommended-state'] === 'custom')), 'quickCustomState')
  assert.deepEqual(
    selectFor('summaryBudgetMode').children.map(option => option.props.value), ['auto', 'fixed'],
  )
  assert.deepEqual(
    selectFor('compressionLevel').children.map(option => option.props.value), ['light', 'balanced', 'deep'],
  )
  assert.ok(findNode(tree, node => node.props?.className === 'dsh-reshape-form-grid'))
  assert.deepEqual(
    findAll(tree, node => node.props?.className === 'dsh-reshape-unit').map(textOf),
    ['maxOutputTokensUnit', 'timeoutMsUnit', 'maxRepairAttemptsUnit', 'maxStagedCallsUnit'],
  )
  assert.equal(findNode(tree, node => node.props?.className === 'dsh-reshape-dirty'), undefined)
  assert.equal(action('defaults').props.disabled, false, 'non-default saved values can be reset to recommended')
  assert.equal(textOf(findNode(tree, node => node.props?.className === 'dsh-reshape-shortcut')), 'shortcutHint')

  inputFor('maxOutputTokens').props.onChange({ target: { value: '2048' } })
  tree = render(ReshapePage, props)
  assert.equal(inputFor('maxOutputTokens').props.value, '2048')
  assert.equal(textOf(findNode(tree, node => node.props?.className === 'dsh-reshape-dirty')), 'dirtyBadge')
  assert.equal(action('save').props.disabled, false)
  assert.equal(overview('compressionLevel').children.includes('overviewCompression · compressionShortDeep'), true,
    'the summary reflects saved values, not the draft')
  assert.equal(overview('summaryBudgetMode').children.includes('overviewBudget · budgetShortFixed'), true,
    'the saved budget mode stays in the overview while the draft is being edited')

  const page = findNode(tree, node => node.props?.className === 'dsh-reshape-page')
  let prevented = 0
  const event = (metaKey) => ({
    key: 'S', ctrlKey: !metaKey, metaKey, altKey: false,
    preventDefault() { prevented += 1 },
  })
  const firstSave = page.props.onKeyDown(event(false))
  const duplicateSave = page.props.onKeyDown(event(true))
  assert.equal(typeof firstSave?.then, 'function')
  assert.equal(duplicateSave, undefined, 'a second shortcut while saving does not start another write')
  await firstSave
  assert.equal(prevented, 2)
  assert.equal(mutations.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(mutations[0])), [
    { op: 'set', path: ['maxOutputTokens'], value: 2048 },
  ])
  tree = render(ReshapePage, props)
  assert.equal(inputFor('maxOutputTokens').props.value, '2048')
  assert.equal(selectFor('summaryBudgetMode').props.value, 'fixed')
  assert.equal(selectFor('compressionLevel').props.value, 'deep')
  assert.equal(findNode(tree, node => node.props?.className === 'dsh-reshape-dirty'), undefined)
  assert.equal(noticeTexts().includes('savedParams'), true)
  assert.equal(action('defaults').props.disabled, false, 'the custom setup can still be reset')
  assert.equal(action('save').props.disabled, true)

  prevented = 0
  const cleanPage = findNode(tree, node => node.props?.className === 'dsh-reshape-page')
  assert.equal(cleanPage.props.onKeyDown(event(false)), undefined)
  assert.equal(prevented, 1, 'Ctrl+S is intercepted by the page even when there is nothing to save')
  assert.equal(mutations.length, 1)

  // One click writes the recommended values and switches to automatic mode.
  // No staging dialog or second Save step is required.
  await action('defaults').props.onClick()
  tree = render(ReshapePage, props)
  assert.equal(mutations.length, 2)
  assert.deepEqual(JSON.parse(JSON.stringify(mutations[1])), [
    { op: 'set', path: ['summaryBudgetMode'], value: 'auto' },
    { op: 'set', path: ['maxOutputTokens'], value: 8192 },
    { op: 'set', path: ['compressionLevel'], value: 'balanced' },
    { op: 'set', path: ['timeoutMs'], value: 60000 },
    { op: 'set', path: ['maxRepairAttempts'], value: 1 },
    { op: 'set', path: ['mode'], value: 'auto' },
    { op: 'set', path: ['enabled'], value: true },
  ])
  assert.deepEqual([
    inputFor('maxOutputTokens').props.value,
    inputFor('timeoutMs').props.value,
    inputFor('maxRepairAttempts').props.value,
    inputFor('maxStagedCalls').props.value,
  ], ['8192', '60000', '1', '16'])
  assert.equal(selectFor('summaryBudgetMode').props.value, 'auto')
  assert.equal(selectFor('compressionLevel').props.value, 'balanced')
  assert.equal(snapshot.value.enabled, true)
  assert.equal(textOf(overview('summaryBudgetMode')), 'overviewBudget · budgetShortAuto')
  assert.equal(textOf(overview('compressionLevel')), 'overviewCompression · compressionShortBalanced')
  assert.equal(textOf(findNode(tree, node => node.props?.['data-reshape-recommended-state'] === 'recommended')), 'quickResetState')
  assert.equal(noticeTexts().includes('recommendedApplied'), true)
  assert.equal(noticeTexts().includes('savedParams'), false)
  assert.equal(action('defaults').props.disabled, true, 'nothing remains to restore')
  assert.equal(action('save').props.disabled, true)

  prevented = 0
  assert.equal(findNode(tree, node => node.props?.className === 'dsh-reshape-page').props.onKeyDown(event(false)), undefined)
  assert.equal(prevented, 1)
  assert.equal(mutations.length, 2)
})

test('compression level is one-step live while budget mode stays an advanced staged choice and both round-trip', async () => {
  const { plugin, render } = loadPlugin()
  const { ReshapePage } = plugin.__testing
  let snapshot = {
    status: 'ready',
    writable: true,
    value: {
      enabled: true,
      maxOutputTokens: 8192,
      summaryBudgetMode: 'auto',
      compressionLevel: 'balanced',
      maxRepairAttempts: 1,
      timeoutMs: 60000,
      maxStagedCalls: 16,
    },
  }
  const calls = []
  const form = {
    async mutate(ops) {
      calls.push(['mutate', ops])
      snapshot = {
        ...snapshot,
        value: { ...snapshot.value, ...Object.fromEntries(ops.map(op => [op.path[0], op.value])) },
      }
      return true
    },
    async set(key, value) {
      calls.push(['set', key, value])
      snapshot = { ...snapshot, value: { ...snapshot.value, [key]: value } }
      return true
    },
  }
  const props = { t: key => key, reshapeForm: form, useReshapeConfig: select => select(snapshot) }
  let tree = render(ReshapePage, props)
  const selectFor = key => findNode(tree, node => node.type === 'select' && node.props?.['data-reshape-control'] === key)
  const action = name => findNode(tree, node => node.props?.['data-reshape-action'] === name)
  const overview = key => findNode(tree, node => node.props?.['data-reshape-overview'] === key)

  await selectFor('compressionLevel').props.onChange({ target: { value: 'light' } })
  tree = render(ReshapePage, props)
  assert.equal(selectFor('compressionLevel').props.value, 'light')
  assert.equal(selectFor('summaryBudgetMode').props.value, 'auto')
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['set', 'compressionLevel', 'light'],
  ])
  assert.equal(snapshot.value.compressionLevel, 'light')
  assert.equal(textOf(overview('compressionLevel')), 'overviewCompression · compressionShortLight')
  assert.equal(findNode(tree, node => node.props?.className === 'dsh-reshape-dirty'), undefined)
  assert.equal(action('save').props.disabled, true, 'the common one-step choice did not create an unsaved draft')
  assert.ok(findAll(tree, node => String(node.props?.className).includes('dsh-reshape-feedback'))
    .some(node => textOf(node) === 'compressionSaved'))

  selectFor('summaryBudgetMode').props.onChange({ target: { value: 'fixed' } })
  tree = render(ReshapePage, props)
  await action('save').props.onClick()
  tree = render(ReshapePage, props)
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1])), ['mutate', [
    { op: 'set', path: ['summaryBudgetMode'], value: 'fixed' },
  ]])
  assert.equal(calls.length, 2, 'compression did not get written a second time')
  assert.equal(calls[0][0], 'set')
  assert.equal(calls[0][1], 'compressionLevel')
  assert.equal(calls[0][2], 'light')
  assert.equal(snapshot.value.summaryBudgetMode, 'fixed')
  assert.equal(snapshot.value.compressionLevel, 'light')
  assert.equal(textOf(overview('summaryBudgetMode')), 'overviewBudget · budgetShortFixed')
  assert.equal(textOf(overview('compressionLevel')), 'overviewCompression · compressionShortLight')
  assert.equal(selectFor('summaryBudgetMode').props.disabled, false)
  assert.equal(selectFor('compressionLevel').props.disabled, false)
})

test('the one-step summary detail choice refuses to overwrite an unsaved advanced draft and explains the precedence', async () => {
  const { plugin, render } = loadPlugin()
  const { ReshapePage } = plugin.__testing
  let snapshot = {
    status: 'ready', writable: true,
    value: {
      enabled: true, maxOutputTokens: 8192,
      summaryBudgetMode: 'auto', compressionLevel: 'balanced', maxRepairAttempts: 1, timeoutMs: 60000, maxStagedCalls: 16,
    },
  }
  const calls = []
  const form = {
    async set(key, value) {
      calls.push(['set', key, value])
      snapshot = { ...snapshot, value: { ...snapshot.value, [key]: value } }
      return true
    },
    async mutate(ops) { calls.push(['mutate', ops]); return true },
  }
  const props = { t: key => key, reshapeForm: form, useReshapeConfig: select => select(snapshot) }
  let tree = render(ReshapePage, props)
  const selectFor = key => findNode(tree, node => node.type === 'select' && node.props?.['data-reshape-control'] === key)
  const inputFor = key => findNode(tree, node => node.type === 'input' && String(node.props?.id).endsWith('-' + key))
  const action = name => findNode(tree, node => node.props?.['data-reshape-action'] === name)
  inputFor('maxOutputTokens').props.onChange({ target: { value: '4096' } })
  tree = render(ReshapePage, props)
  assert.equal(selectFor('compressionLevel').props['aria-disabled'], true)
  assert.ok(findNode(tree, node => node.props?.id?.endsWith('-compressionLevel-dirty-hint')))
  assert.equal(textOf(findNode(tree, node => node.props?.id?.endsWith('-compressionLevel-dirty-hint'))), 'compressionDirtyHint')
  await selectFor('compressionLevel').props.onChange({ target: { value: 'light' } })
  tree = render(ReshapePage, props)
  assert.equal(calls.length, 0, 'the live enum write does not race the advanced draft')
  assert.equal(selectFor('compressionLevel').props.value, 'balanced', 'the saved value stays visible')
  assert.equal(inputFor('maxOutputTokens').props.value, '4096', 'the pending edit is preserved')
  assert.ok(findNode(tree, node => String(node.props?.className).includes('dsh-reshape-dirty')))
  action('discard').props.onClick()
  tree = render(ReshapePage, props)
  assert.equal(findNode(tree, node => node.props?.id?.endsWith('-compressionLevel-dirty-hint')), undefined)
  await selectFor('compressionLevel').props.onChange({ target: { value: 'light' } })
  tree = render(ReshapePage, props)
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['set', 'compressionLevel', 'light']])
  assert.equal(selectFor('compressionLevel').props.value, 'light')
})

test('one-click recommended setup is a single undoable-by-refusal action that restores automatic mode', async () => {
  const { plugin, render } = loadPlugin()
  const { ReshapePage } = plugin.__testing
  const initial = {
    enabled: false, maxOutputTokens: 4096,
    summaryBudgetMode: 'fixed', compressionLevel: 'deep', maxRepairAttempts: 0, timeoutMs: 45000, maxStagedCalls: 16,
  }
  let snapshot = { status: 'ready', writable: true, value: { ...initial } }
  let accept = false
  const calls = []
  const form = {
    async mutate(ops) {
      calls.push(ops)
      if (accept) snapshot = { ...snapshot, value: { ...snapshot.value, ...Object.fromEntries(ops.map(op => [op.path[0], op.value])) } }
      return accept
    },
  }
  const props = { t: key => key, reshapeForm: form, useReshapeConfig: select => select(snapshot) }
  let tree = render(ReshapePage, props)
  const action = name => findNode(tree, node => node.props?.['data-reshape-action'] === name)
  const feedback = () => findAll(tree, node => String(node.props?.className).includes('dsh-reshape-feedback')).map(textOf)
  assert.equal(action('defaults').props.disabled, false)
  await action('defaults').props.onClick()
  tree = render(ReshapePage, props)
  const expectedOps = [
    { op: 'set', path: ['summaryBudgetMode'], value: 'auto' },
    { op: 'set', path: ['maxOutputTokens'], value: 8192 },
    { op: 'set', path: ['compressionLevel'], value: 'balanced' },
    { op: 'set', path: ['timeoutMs'], value: 60000 },
    { op: 'set', path: ['maxRepairAttempts'], value: 1 },
    { op: 'set', path: ['mode'], value: 'auto' },
    { op: 'set', path: ['enabled'], value: true },
  ]
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), expectedOps)
  assert.equal(snapshot.value.enabled, false, 'a refused reset must not pretend the values changed')
  assert.equal(action('defaults').props.disabled, false, 'the user can retry')
  assert.ok(feedback().includes('toggleRefused'))
  accept = true
  await action('defaults').props.onClick()
  tree = render(ReshapePage, props)
  assert.equal(calls.length, 2)
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1])), expectedOps)
  assert.deepEqual(snapshot.value, {
    mode: 'auto', enabled: true, maxOutputTokens: 8192,
    summaryBudgetMode: 'auto', compressionLevel: 'balanced', maxRepairAttempts: 1, timeoutMs: 60000, maxStagedCalls: 16,
  })
  assert.equal(action('defaults').props.disabled, true)
  assert.equal(findNode(tree, node => node.props?.['data-reshape-recommended-state'] === 'recommended') !== undefined, true)
  assert.ok(feedback().includes('recommendedApplied'))
})

test('pending page writes preserve focusability, refuse duplicates and update the snapshot on success', async () => {
  const { plugin, render } = loadPlugin()
  const { ReshapePage } = plugin.__testing
  let snapshot = {
    status: 'ready',
    writable: true,
    value: {
      enabled: true,
      maxOutputTokens: 8192,
      summaryBudgetMode: 'auto',
      compressionLevel: 'balanced',
      maxRepairAttempts: 1,
      timeoutMs: 60000,
      maxStagedCalls: 16,
    },
  }
  let releaseMutation
  let releaseSet
  let mutationCalls = 0
  let setCalls = 0
  const mutationGate = new Promise(resolve => { releaseMutation = resolve })
  const setGate = new Promise(resolve => { releaseSet = resolve })
  const form = {
    async mutate(ops) {
      mutationCalls += 1
      await mutationGate
      snapshot = {
        ...snapshot,
        value: { ...snapshot.value, ...Object.fromEntries(ops.map(op => [op.path[0], op.value])) },
      }
      return true
    },
    async set(key, value) {
      setCalls += 1
      await setGate
      snapshot = { ...snapshot, value: { ...snapshot.value, [key]: value } }
      return true
    },
  }
  const props = { t: key => key, reshapeForm: form, useReshapeConfig: select => select(snapshot) }
  let tree = render(ReshapePage, props)
  const inputFor = key => findNode(tree, node => node.type === 'input' && String(node.props?.id).endsWith('-' + key))
  const selectFor = key => findNode(tree, node => node.type === 'select' && node.props?.['data-reshape-control'] === key)
  const action = name => findNode(tree, node => node.props?.['data-reshape-action'] === name)
  const modeFor = key => findNode(tree, node => node.type === 'input' && node.props?.['data-reshape-mode'] === key)

  inputFor('maxOutputTokens').props.onChange({ target: { value: '2048' } })
  tree = render(ReshapePage, props)
  const firstSave = action('save').props.onClick()
  const duplicateSave = action('save').props.onClick()
  assert.equal(typeof duplicateSave?.then, 'function')
  await duplicateSave
  assert.equal(typeof firstSave?.then, 'function')
  assert.equal(mutationCalls, 1)
  tree = render(ReshapePage, props)
  const page = findNode(tree, node => node.props?.className === 'dsh-reshape-page')
  assert.equal(page.props['aria-busy'], true)
  assert.equal(action('save').props.disabled, false, 'the focused save button stays focusable')
  assert.equal(action('save').props['aria-disabled'], true)
  assert.equal(action('save').props['aria-busy'], true)
  assert.equal(textOf(action('save')), 'saving')
  assert.equal(action('discard').props.disabled, false)
  assert.equal(action('discard').props['aria-disabled'], true)
  assert.equal(action('defaults').props.disabled, true, 'recommended saved values need no restore')
  assert.equal(action('defaults').props['aria-disabled'], true, 'a busy write still marks the restore control busy')
  assert.equal(modeFor('auto').props.disabled, false)
  assert.equal(modeFor('auto').props['aria-disabled'], true)
  assert.equal(modeFor('auto').props['aria-busy'], undefined)
  assert.equal(inputFor('maxOutputTokens').props.disabled, false)
  assert.equal(inputFor('maxOutputTokens').props.readOnly, true)
  assert.equal(inputFor('maxOutputTokens').props['aria-busy'], true)
  assert.equal(selectFor('summaryBudgetMode').props.disabled, false, 'busy selects stay focusable')
  assert.equal(selectFor('summaryBudgetMode').props['aria-disabled'], true)
  assert.equal(selectFor('summaryBudgetMode').props['aria-busy'], true)
  selectFor('summaryBudgetMode').props.onChange({ target: { value: 'fixed' } })
  tree = render(ReshapePage, props)
  assert.equal(selectFor('summaryBudgetMode').props.value, 'auto', 'a select change is ignored while the mutation is in flight')
  await modeFor('preview').props.onChange()
  assert.equal(setCalls, 0)

  releaseMutation()
  await firstSave
  tree = render(ReshapePage, props)
  assert.equal(inputFor('maxOutputTokens').props.value, '2048')
  assert.equal(inputFor('maxOutputTokens').props.readOnly, false)
  assert.equal(selectFor('summaryBudgetMode').props['aria-disabled'], undefined)
  assert.equal(selectFor('summaryBudgetMode').props['aria-busy'], undefined)
  assert.equal(action('save').props['aria-disabled'], undefined)
  assert.equal(modeFor('auto').props['aria-busy'], undefined)
  assert.equal(findNode(tree, node => node.props?.className === 'dsh-reshape-page').props['aria-busy'], undefined)

  const firstLiveChange = selectFor('compressionLevel').props.onChange({ target: { value: 'light' } })
  const duplicateLiveChange = selectFor('compressionLevel').props.onChange({ target: { value: 'deep' } })
  assert.equal(typeof duplicateLiveChange?.then, 'function')
  await duplicateLiveChange
  assert.equal(setCalls, 1)
  tree = render(ReshapePage, props)
  assert.equal(selectFor('compressionLevel').props.disabled, false, 'the live select stays focusable while writing')
  assert.equal(selectFor('compressionLevel').props['aria-disabled'], true)
  assert.equal(selectFor('compressionLevel').props['aria-busy'], true)
  assert.equal(selectFor('summaryBudgetMode').props['aria-busy'], true)
  assert.equal(action('save').props.disabled, true, 'the clean parameter form still has native disabled semantics')
  releaseSet()
  await firstLiveChange
  tree = render(ReshapePage, props)
  assert.equal(selectFor('compressionLevel').props.value, 'light')
  assert.equal(selectFor('compressionLevel').props['aria-busy'], undefined)
  assert.equal(selectFor('compressionLevel').props['aria-disabled'], undefined)
  assert.equal(selectFor('compressionLevel').props.disabled, false)
  assert.equal(snapshot.value.compressionLevel, 'light', 'the live enum write updates the shared snapshot')
})

test('a page unmounted while saving does not clear its busy state or publish stale feedback', async () => {
  const { plugin, render, stateSlots, refSlots } = loadPlugin()
  const { ReshapePage } = plugin.__testing
  const snapshot = {
    status: 'ready',
    writable: true,
    value: {
      enabled: true,
      maxOutputTokens: 8192,
      summaryBudgetMode: 'auto',
      compressionLevel: 'balanced',
      maxRepairAttempts: 1,
      timeoutMs: 60000,
      maxStagedCalls: 16,
    },
  }
  let release
  let started
  const startedPromise = new Promise(resolve => { started = resolve })
  const form = {
    mutate() {
      started()
      return new Promise(resolve => { release = resolve })
    },
  }
  const props = { t: key => key, reshapeForm: form, useReshapeConfig: select => select(snapshot) }
  let tree = render(ReshapePage, props)
  const inputFor = key => findNode(tree, node => node.type === 'input' && String(node.props?.id).endsWith('-' + key))
  inputFor('maxOutputTokens').props.onChange({ target: { value: '2048' } })
  tree = render(ReshapePage, props)
  const aliveRef = Object.values(refSlots).find(ref => ref.current === true)
  assert.ok(aliveRef, 'the mounted-lifecycle ref starts true')
  const saving = findNode(tree, node => node.props?.['data-reshape-action'] === 'save').props.onClick()
  await startedPromise
  aliveRef.current = false // React runs the effect cleanup on unmount.
  release(true)
  await saving
  assert.equal(stateSlots[3], 'save', 'busy state is left untouched after unmount')
  assert.equal(stateSlots[4], null, 'no success/error notice is published after unmount')
  assert.equal(stateSlots[1], true, 'the unsaved draft flag is not cleared after unmount')
  assert.equal(stateSlots[0].maxOutputTokens, '2048')
})

test('the page focuses the first invalid field and keeps a refused draft for retry', async () => {
  const { plugin, render } = loadPlugin()
  const { ReshapePage } = plugin.__testing
  let snapshot = {
    status: 'ready',
    writable: true,
    value: {
      enabled: true,
      maxOutputTokens: 8192,
      summaryBudgetMode: 'auto',
      compressionLevel: 'balanced',
      maxRepairAttempts: 1,
      timeoutMs: 60000,
      maxStagedCalls: 16,
    },
  }
  let refuse = true
  const calls = []
  const form = {
    async mutate(ops) {
      calls.push(ops)
      if (refuse) return false
      snapshot = {
        ...snapshot,
        value: { ...snapshot.value, ...Object.fromEntries(ops.map(op => [op.path[0], op.value])) },
      }
      return true
    },
  }
  const props = { t: key => key, reshapeForm: form, useReshapeConfig: select => select(snapshot) }
  let tree = render(ReshapePage, props)
  const inputFor = key => findNode(tree, node => node.type === 'input' && String(node.props?.id).endsWith('-' + key))
  const errorFor = key => findNode(tree, node => node.props?.id === inputFor(key).props.id + '-error')
  const action = name => findNode(tree, node => node.props?.['data-reshape-action'] === name)
  let focusCalls = 0
  inputFor('maxOutputTokens').props.ref({ focus() { focusCalls += 1 } })
  inputFor('maxOutputTokens').props.onChange({ target: { value: '12.5' } })
  tree = render(ReshapePage, props)
  inputFor('timeoutMs').props.onChange({ target: { value: '' } })
  tree = render(ReshapePage, props)
  await action('save').props.onClick()
  tree = render(ReshapePage, props)
  assert.equal(calls.length, 0)
  assert.equal(focusCalls, 1, 'the first invalid field receives focus')
  assert.equal(textOf(errorFor('maxOutputTokens')), 'invalidInteger')
  assert.equal(textOf(errorFor('timeoutMs')), 'invalidInteger')
  assert.equal(errorFor('maxOutputTokens').props.role, 'alert')
  assert.ok(findAll(tree, node => String(node.props?.className).includes('dsh-reshape-feedback'))
    .some(node => textOf(node) === 'fixErrors'))

  inputFor('maxOutputTokens').props.onChange({ target: { value: '2048' } })
  tree = render(ReshapePage, props)
  assert.equal(errorFor('maxOutputTokens'), undefined)
  assert.ok(errorFor('timeoutMs'), 'the other field error remains until that field is fixed')
  inputFor('timeoutMs').props.onChange({ target: { value: '90000' } })
  tree = render(ReshapePage, props)
  assert.equal(errorFor('timeoutMs'), undefined)
  await action('save').props.onClick()
  tree = render(ReshapePage, props)
  assert.equal(calls.length, 1)
  assert.equal(inputFor('maxOutputTokens').props.value, '2048', 'a refused write keeps the draft')
  assert.equal(inputFor('timeoutMs').props.value, '90000')
  assert.equal(action('save').props.disabled, false)
  assert.ok(findAll(tree, node => String(node.props?.className).includes('dsh-reshape-feedback'))
    .some(node => textOf(node) === 'saveRefused'))

  refuse = false
  await action('save').props.onClick()
  tree = render(ReshapePage, props)
  assert.equal(calls.length, 2)
  assert.equal(inputFor('maxOutputTokens').props.value, '2048')
  assert.equal(action('save').props.disabled, true)
  assert.ok(findAll(tree, node => String(node.props?.className).includes('dsh-reshape-feedback'))
    .some(node => textOf(node) === 'savedParams'))
})

test('the settings page migrates legacy enabled, offers three exclusive modes, and protects an unsaved draft', async () => {
  const { plugin, render } = loadPlugin()
  const { ReshapePage } = plugin.__testing
  let snapshot = {
    status: 'ready', writable: true,
    value: {
      enabled: true, maxOutputTokens: 8192,
      summaryBudgetMode: 'auto', compressionLevel: 'balanced', maxRepairAttempts: 1, timeoutMs: 60000, maxStagedCalls: 16,
    },
  }
  const mutations = []
  const form = {
    async mutate(ops) {
      mutations.push(ops)
      snapshot = { ...snapshot, value: { ...snapshot.value, ...Object.fromEntries(ops.map(op => [op.path[0], op.value])) } }
      return true
    },
  }
  const props = { t: key => key, reshapeForm: form, useReshapeConfig: select => select(snapshot) }
  let tree = render(ReshapePage, props)
  const mode = key => findNode(tree, node => node.type === 'input' && node.props?.['data-reshape-mode'] === key)
  const action = name => findNode(tree, node => node.props?.['data-reshape-action'] === name)
  const statuses = () => findAll(tree, node => node.props?.role === 'status').map(textOf)
  assert.deepEqual(['auto', 'manual', 'preview'].map(key => mode(key).props.checked), [true, false, false],
    'an old profile with only enabled=true displays as automatic mode')

  let changing = mode('manual').props.onChange()
  tree = render(ReshapePage, props)
  assert.equal(mode('manual').props['aria-busy'], true)
  assert.equal(mode('manual').props['aria-disabled'], true)
  assert.equal(mode('manual').props.disabled, false, 'radio controls stay focusable while saving')
  await changing
  tree = render(ReshapePage, props)
  assert.equal(snapshot.value.mode, 'manual')
  assert.equal(snapshot.value.enabled, false, 'the legacy mirror is kept coherent')
  assert.deepEqual(JSON.parse(JSON.stringify(mutations[0])), [
    { op: 'set', path: ['mode'], value: 'manual' },
    { op: 'set', path: ['enabled'], value: false },
  ])
  assert.deepEqual(['auto', 'manual', 'preview'].map(key => mode(key).props.checked), [false, true, false])
  assert.ok(statuses().includes('modeSavedManual'))
  assert.equal(textOf(findNode(tree, node => node.props?.['data-reshape-overview'] === 'mode')), 'overviewMode · modeManual')

  await mode('preview').props.onChange()
  tree = render(ReshapePage, props)
  assert.equal(snapshot.value.mode, 'preview')
  assert.equal(mutations.length, 2)
  assert.deepEqual(JSON.parse(JSON.stringify(mutations[1])), [{ op: 'set', path: ['mode'], value: 'preview' }])
  assert.ok(statuses().includes('modeSavedPreview'))
  assert.ok(findAll(tree, node => node.props?.['data-reshape-current-context'] !== undefined).length === 0,
    'the settings page stays global; the per-session inspector owns context comparison')

  const inputFor = key => findNode(tree, node => node.type === 'input' && String(node.props?.id).endsWith('-' + key))
  inputFor('maxOutputTokens').props.onChange({ target: { value: '2048' } })
  tree = render(ReshapePage, props)
  assert.equal(mode('auto').props['aria-disabled'], true)
  assert.ok(findAll(tree, node => textOf(node) === 'modeDirtyHint').length > 0)
  await mode('auto').props.onChange()
  assert.equal(mutations.length, 2, 'a mode click cannot silently overwrite an advanced draft')
  assert.equal(snapshot.value.mode, 'preview')

  action('discard').props.onClick()
  tree = render(ReshapePage, props)
  await mode('auto').props.onChange()
  tree = render(ReshapePage, props)
  assert.deepEqual(JSON.parse(JSON.stringify(mutations[2])), [
    { op: 'set', path: ['mode'], value: 'auto' },
    { op: 'set', path: ['enabled'], value: true },
  ])
  assert.equal(snapshot.value.mode, 'auto')
  assert.ok(statuses().includes('modeSavedAuto'))
})

function sidebarView(overrides = {}) {
  return {
    version: 1,
    activities: [{
      id: 'attempt-manual-1', mode: 'manual', turn: 3, state: 'ready',
      elapsedMs: 1840, startedAtMs: 1700000000000,
      provider: 'example-provider', model: 'example-summarizer',
      shadowedNodes: 2, shadowedTokens: 420,
    }],
    pending: {
      attemptId: 'attempt-manual-1', turn: 3, mode: 'manual', reason: 'awaiting_review',
      summaryText: '【本轮目标】reviewed candidate\n【本轮状态】completed',
      summaryChars: 47, shadowedNodes: 2, shadowedTokens: 420,
      framedSummaryTokens: 38, elapsedMs: 1840,
      provider: 'example-provider', model: 'example-summarizer',
    },
    ...overrides,
  }
}

function sidebarProps(snapshot, view, options = {}) {
  return {
    t: key => key,
    sessionId: options.sessionId ?? 'session-sidebar',
    reshapeForm: { async mutate() { return true } },
    reshapeCommands: options.commands,
    useReshapeConfig: select => select(snapshot),
    useProjection: key => key === 'reshapeContextSidebar' ? view : undefined,
    useDocumentPortal: () => function Portal() {},
  }
}

test('sidebar shows the turn-end manual candidate and dispatches adopt, retry and discard through the shared command gateway', async () => {
  const { plugin, render } = loadPlugin()
  const Component = plugin.__testing.ReshapeSidebar
  const snapshot = {
    status: 'ready', writable: true,
    value: { mode: 'manual', enabled: false },
  }
  const calls = []
  let releaseFirst
  const commands = {
    execute(...args) {
      calls.push(args)
      if (calls.length === 1) return new Promise(resolve => { releaseFirst = resolve })
      return Promise.resolve({ ok: true, value: { result: { kind: 'success', text: 'backend' } } })
    },
  }
  let view = sidebarView()
  const props = sidebarProps(snapshot, view, { commands })
  let tree = render(Component, props)
  assert.equal(findNode(tree, node => node.props?.role === 'complementary').props['aria-label'], 'sidebarTitle')
  assert.equal(findNode(tree, node => node.props?.['data-reshape-sidebar-current'])?.props['data-reshape-sidebar-current'], 'ready')
  assert.match(textOf(tree), /sidebarNeedReview/)
  assert.match(textOf(tree), /reviewed candidate/)
  const summary = findNode(tree, node => node.props?.['data-reshape-sidebar-summary'] !== undefined)
  assert.equal(summary.type, 'pre')
  assert.equal(summary.props.tabIndex, 0)
  assert.equal(summary.children[0], view.pending.summaryText)
  const actions = () => ['adopt', 'retry', 'discard'].map(key => findNode(tree, node => node.props?.['data-reshape-sidebar-action'] === key))
  assert.deepEqual(actions().map(node => textOf(node)), ['sidebarAdopt', 'sidebarRetry', 'sidebarDiscard'])
  assert.deepEqual(actions().map(node => node.props['aria-label']), ['sidebarAdopt', 'sidebarRetry', 'sidebarDiscard'])
  assert.ok(actions().every(node => node.props.disabled === false))
  assert.match(textOf(tree), /420 → 38 tokens/)
  assert.match(textOf(tree), /example-provider \/ example-summarizer/)
  assert.match(textOf(tree), /sidebarNoChangeYet/)

  const summaryControl = findNode(tree, node => node.type === 'summary' && node.props?.['aria-controls']?.includes('summary'))
  const disclosure = findNode(tree, node => node.type === 'details' && node.children?.some(child => child?.type === 'summary' && child.props?.['aria-controls'] === summaryControl.props['aria-controls']))
  assert.ok(disclosure)
  assert.equal(summaryControl.props['aria-expanded'], 'true')
  disclosure.props.onToggle({ currentTarget: { open: false } })
  tree = render(Component, props)
  assert.equal(findNode(tree, node => node.props?.['data-reshape-sidebar-summary'] !== undefined), undefined)
  assert.equal(findNode(tree, node => node.type === 'summary' && node.props?.['aria-expanded'] !== undefined).props['aria-expanded'], 'false')
  assert.match(textOf(tree), /sidebarShowCandidate · 47 sidebarChars/)
  const closed = findNode(tree, node => node.type === 'details' && node.children?.some(child => child?.type === 'summary' && child.props?.['aria-controls'] === summaryControl.props['aria-controls']))
  closed.props.onToggle({ currentTarget: { open: true } })
  tree = render(Component, props)
  assert.ok(findNode(tree, node => node.props?.['data-reshape-sidebar-summary'] !== undefined))

  const adoptPromise = actions()[0].props.onClick()
  tree = render(Component, props)
  assert.equal(calls.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), ['session-sidebar', '/reshape-adopt', []])
  assert.equal(textOf(actions()[0]), 'sidebarAdopting')
  assert.ok(actions().every(node => node.props.disabled === true), 'all three choices lock while an attempt is in flight')
  await actions()[1].props.onClick()
  assert.equal(calls.length, 1, 'a double click cannot dispatch a second review command')
  releaseFirst({ ok: true, value: { result: { kind: 'success', text: 'adopted' } } })
  await adoptPromise
  tree = render(Component, props)
  assert.equal(findNode(tree, node => node.props?.['data-reshape-sidebar-notice'] === 'success').children.join(''), 'sidebarAdoptDone')
  assert.equal(actions()[0].props.disabled, false)

  const retryPromise = actions()[1].props.onClick()
  view.activities[0].id = 'attempt-manual-2'
  view.pending.attemptId = 'attempt-manual-2'
  await retryPromise
  tree = render(Component, props)
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1])), ['session-sidebar', '/reshape-retry', []])
  assert.equal(findNode(tree, node => node.props?.['data-reshape-sidebar-notice'] === 'success').children.join(''), 'sidebarRetryDone')
  await actions()[2].props.onClick()
  tree = render(Component, props)
  assert.deepEqual(JSON.parse(JSON.stringify(calls[2])), ['session-sidebar', '/reshape-discard', []])
  assert.equal(findNode(tree, node => node.props?.['data-reshape-sidebar-notice'] === 'success').children.join(''), 'sidebarDiscardDone')
  assert.equal(calls.length, 3)
  view.activities[0].id = 'attempt-manual-3'
  view.pending.attemptId = 'attempt-manual-3'
  tree = render(Component, props)
  assert.equal(findNode(tree, node => node.props?.['data-reshape-sidebar-notice'] !== undefined), undefined,
    'an action success notice from an older attempt must not stick to the next turn candidate')

  const collapse = findNode(tree, node => node.props?.['data-reshape-sidebar-collapse'] !== undefined)
  assert.equal(collapse.props['aria-expanded'], 'true')
  collapse.props.onClick()
  tree = render(Component, props)
  assert.equal(findNode(tree, node => node.type === 'aside'), undefined)
  const pill = findNode(tree, node => node.props?.['data-reshape-sidebar'] === 'collapsed')
  assert.equal(pill.type, 'button')
  assert.equal(pill.props['aria-expanded'], 'false')
  assert.equal(pill.props['aria-label'], 'sidebarExpand')
  pill.props.onClick()
  tree = render(Component, props)
  assert.ok(findNode(tree, node => node.type === 'aside'))
})

test('sidebar locks review actions when the mode or conversation is not writable and reports backend refusal', async () => {
  for (const scenario of [
    { mode: 'auto', writable: true, hint: 'sidebarNeedManual' },
    { mode: 'manual', writable: false, hint: 'sidebarReadOnly' },
  ]) {
    const { plugin, render } = loadPlugin()
    const snapshot = { status: 'ready', writable: scenario.writable, value: { mode: scenario.mode, enabled: scenario.mode === 'auto' } }
    const props = sidebarProps(snapshot, sidebarView(), { commands: { execute() { throw new Error('must not be called') } } })
    const tree = render(plugin.__testing.ReshapeSidebar, props)
    assert.ok(findAll(tree, node => node.props?.['data-reshape-sidebar-action'] !== undefined).every(node => node.props.disabled === true))
    assert.match(textOf(tree), new RegExp(scenario.hint))
  }

  const { plugin, render } = loadPlugin()
  const snapshot = { status: 'ready', writable: true, value: { mode: 'manual', enabled: false } }
  const calls = []
  const commands = {
    async execute(...args) {
      calls.push(args)
      return { ok: true, value: { result: { kind: 'error', text: '候选已变化，请重试' } } }
    },
  }
  const props = sidebarProps(snapshot, sidebarView(), { commands })
  let tree = render(plugin.__testing.ReshapeSidebar, props)
  await findNode(tree, node => node.props?.['data-reshape-sidebar-action'] === 'adopt').props.onClick()
  tree = render(plugin.__testing.ReshapeSidebar, props)
  const notice = findNode(tree, node => node.props?.['data-reshape-sidebar-notice'] === 'error')
  assert.ok(notice)
  assert.match(textOf(notice), /sidebarFailedPrefix/)
  assert.match(textOf(notice), /候选已变化，请重试/)
  assert.equal(calls.length, 1)
  assert.equal(findNode(tree, node => node.props?.['data-reshape-sidebar-action'] === 'adopt').props.disabled, false,
    'a classified refusal returns control to the user')
})

test('sidebar exposes real progress states for auto turns, preview idle and bounded earlier history', () => {
  {
    const { plugin, render } = loadPlugin()
    const idle = { version: 1, activities: [], pending: null }
    const props = sidebarProps({ status: 'ready', writable: true, value: { mode: 'preview', enabled: false } }, idle)
    const tree = render(plugin.__testing.ReshapeSidebar, props)
    assert.match(textOf(tree), /sidebarPreviewIdle/)
    assert.equal(findNode(tree, node => node.props?.['data-reshape-sidebar-current'] !== undefined), undefined)
    assert.equal(findAll(tree, node => node.props?.['data-reshape-sidebar-action'] !== undefined).length, 0)
    assert.equal(findAll(tree, node => node.type === 'button').length, 1, 'only the collapse control remains')
  }
  {
    const { plugin, render } = loadPlugin()
    const running = sidebarView({
      pending: null,
      activities: [{ id: 'auto-run', mode: 'auto', turn: 4, state: 'running', startedAtMs: 1700000000000, elapsedMs: 30, shadowedNodes: 2, surfaceTokensBefore: 300 }],
    })
    const props = sidebarProps({ status: 'ready', writable: true, value: { mode: 'auto', enabled: true } }, running)
    const tree = render(plugin.__testing.ReshapeSidebar, props)
    assert.match(textOf(tree), /sidebarRunningAuto/)
    const bar = findNode(tree, node => node.props?.role === 'progressbar')
    assert.ok(bar)
    assert.equal(bar.props['aria-label'], 'sidebarRunningAuto')
    assert.equal(findAll(tree, node => node.props?.['data-reshape-sidebar-action'] !== undefined).length, 0)
    assert.match(findNode(tree, node => node.props?.['data-state'] === 'running').props.className, /is-pulse/)
  }
  {
    const { plugin, render } = loadPlugin()
    const applied = sidebarView({
      pending: null,
      activities: [
        { id: 'auto-done', mode: 'auto', turn: 4, state: 'applied', elapsedMs: 920, shadowedNodes: 2, summaryChars: 47, surfaceTokensBefore: 300, surfaceTokensAfter: 200 },
        { id: 'auto-old', mode: 'auto', turn: 3, state: 'failed', reason: 'summary_failed', elapsedMs: 400, shadowedNodes: 2, surfaceTokensBefore: 200 },
      ],
    })
    const props = sidebarProps({ status: 'ready', writable: true, value: { mode: 'auto', enabled: true } }, applied)
    const tree = render(plugin.__testing.ReshapeSidebar, props)
    assert.match(textOf(tree), /sidebarApplied/)
    assert.match(textOf(tree), /300 → 200 tokens/)
    assert.match(textOf(tree), /sidebarEarlier · 1/)
    const history = findNode(tree, node => node.props?.['data-reshape-sidebar-history'] === 'failed')
    assert.ok(history)
    assert.match(textOf(history), /sidebarHistFailed/)
    assert.match(textOf(history), /sidebarHistFailed/)
    assert.equal(findAll(tree, node => node.props?.['data-reshape-sidebar-action'] !== undefined).length, 0)
  }
})

const CC_BASE = 1_700_000_000_000

function ccNode(seq, category, text, estimatedTokens, extra = {}) {
  return {
    seq, category, sourceKind: null, chars: text.length, text, truncated: false,
    hiddenReasoningChars: 0, blockTypes: ['text'], estimatedTokens, ...extra,
  }
}

function ccMetrics(nodes) {
  const byCategory = {}
  for (const category of ['system', 'user', 'assistant', 'tool', 'context', 'checkpoint', 'other']) {
    byCategory[category] = { nodes: 0, tokens: 0, chars: 0 }
  }
  let hiddenReasoningChars = 0
  let truncatedNodes = 0
  for (const node of nodes) {
    byCategory[node.category].nodes += 1
    byCategory[node.category].tokens += node.estimatedTokens
    byCategory[node.category].chars += node.chars
    hiddenReasoningChars += node.hiddenReasoningChars
    if (node.truncated) truncatedNodes += 1
  }
  return {
    nodes: nodes.length,
    tokens: nodes.reduce((sum, node) => sum + node.estimatedTokens, 0),
    chars: nodes.reduce((sum, node) => sum + node.chars, 0),
    hiddenReasoningChars, truncatedNodes, byCategory,
  }
}

function ccView() {
  const system = ccNode(2, 'system', 'VISIBLE SYSTEM RULES', 100, { truncated: true })
  const firstUser = ccNode(3, 'user', 'FIRST VISIBLE QUESTION', 10)
  const firstAssistant = ccNode(4, 'assistant', 'FIRST VISIBLE ANSWER', 8, { hiddenReasoningChars: 29 })
  const oldCheckpoint = ccNode(9, 'checkpoint', 'OLD VISIBLE CHECKPOINT', 15)
  const secondUser = ccNode(13, 'user', 'SECOND VISIBLE QUESTION', 10)
  const secondAssistant = ccNode(14, 'assistant', 'SECOND VISIBLE ANSWER', 8)
  const thirdUser = ccNode(19, 'user', 'THIRD VISIBLE QUESTION', 10)
  const thirdAssistant = ccNode(20, 'assistant', 'THIRD VISIBLE ANSWER', 8)
  const newCheckpoint = ccNode(25, 'checkpoint', 'NEW VISIBLE CHECKPOINT', 20)
  const manualBefore = [system, firstUser, firstAssistant]
  const manualAfter = [system, oldCheckpoint]
  const autoBefore = [system, oldCheckpoint, secondUser, secondAssistant, thirdUser, thirdAssistant]
  const autoAfter = [system, oldCheckpoint, newCheckpoint]
  const manualSummaryChars = 'MANUAL CHECKPOINT'.length
  const autoSummaryChars = 'AUTOMATIC CHECKPOINT'.length
  const compactions = [
    {
      id: 1, attemptId: 1, activityId: 'manual-first', trigger: 'manual', compactionId: 'c1',
      summarySeq: 7, replacementSeq: oldCheckpoint.seq, provider: 'Route', model: 'Model',
      shadowedTokens: 110, shadowedNodes: 2, summaryChars: manualSummaryChars,
      before: manualBefore, after: manualAfter,
      beforeMetrics: ccMetrics(manualBefore), afterMetrics: ccMetrics(manualAfter),
    },
    {
      id: 2, attemptId: 3, activityId: 'auto-ok', trigger: 'automatic', compactionId: 'c2',
      summarySeq: 23, replacementSeq: newCheckpoint.seq, provider: 'Route', model: 'Model',
      shadowedTokens: 200, shadowedNodes: 4, summaryChars: autoSummaryChars,
      before: autoBefore, after: autoAfter,
      beforeMetrics: ccMetrics(autoBefore), afterMetrics: ccMetrics(autoAfter),
    },
  ]
  const activities = [
    {
      id: 'manual-first', mode: 'manual', turn: 1, state: 'adopted', reason: null,
      elapsedMs: 35_691, startedAtMs: CC_BASE + 3, provider: 'Route', model: 'Model',
      shadowedNodes: 2, summaryChars: manualSummaryChars,
      surfaceTokensBefore: null, surfaceTokensAfter: null,
    },
    {
      id: 'auto-fail', mode: 'auto', turn: 2, state: 'failed', reason: 'summary_not_smaller',
      elapsedMs: 14_572, startedAtMs: CC_BASE + 50_000, provider: null, model: null,
      shadowedNodes: 2, summaryChars: null, surfaceTokensBefore: 133, surfaceTokensAfter: null,
    },
    {
      id: 'auto-ok', mode: 'auto', turn: 3, state: 'applied', reason: null,
      elapsedMs: 16_402, startedAtMs: CC_BASE + 80_000, provider: null, model: null,
      shadowedNodes: 4, summaryChars: autoSummaryChars, surfaceTokensBefore: 151, surfaceTokensAfter: 135,
    },
  ]
  const attempts = [
    {
      id: 1, compactionId: 'c1', trigger: 'manual', status: 'succeeded', startedSeq: 7,
      startedAtMs: CC_BASE + 35_695, finishedSeq: 10, elapsedMs: 3, reason: null, timeoutMs: null,
      provider: 'Route', model: 'Model', summaryChars: manualSummaryChars, shadowedTokens: 110,
      shadowedNodes: 2, maxTokens: null, usage: null, replacementSeq: oldCheckpoint.seq,
    },
    {
      id: 2, compactionId: 'c1-fail', trigger: 'automatic', status: 'failed', startedSeq: 70,
      startedAtMs: CC_BASE + 50_001, finishedSeq: 71, elapsedMs: 14_569, reason: 'summary_failed',
      timeoutMs: null, provider: null, model: null, summaryChars: null, shadowedTokens: null,
      shadowedNodes: 2, maxTokens: null, usage: null, replacementSeq: null,
    },
    {
      id: 3, compactionId: 'c2', trigger: 'automatic', status: 'succeeded', startedSeq: 83,
      startedAtMs: CC_BASE + 80_001, finishedSeq: 86, elapsedMs: 16_401, reason: null, timeoutMs: null,
      provider: 'Route', model: 'Model', summaryChars: autoSummaryChars, shadowedTokens: 200,
      shadowedNodes: 4, maxTokens: null, usage: null, replacementSeq: newCheckpoint.seq,
    },
  ]
  return {
    version: 1, surface: autoAfter, metrics: ccMetrics(autoAfter), compactions, attempts, activities,
    totalCompactions: 2, totalAttempts: 3, totalActivities: 3,
    omittedCompactions: 0, omittedAttempts: 0, omittedActivities: 0,
  }
}

function ccSessionSnapshot(alpha = { state: 'ready', values: { reshapeContextCompare: ccView() } }, beta) {
  const projectionsBySession = { 'session-alpha': alpha }
  if (beta) projectionsBySession['session-beta'] = beta
  return {
    phase: 'ready',
    ids: ['session-alpha', 'session-subagent', 'session-blank', 'session-beta'],
    byId: {
      'session-alpha': { id: 'session-alpha', displayTitle: 'Alpha conversation', updatedAt: 2, blank: false },
      'session-subagent': { id: 'session-subagent', displayTitle: 'Subagent', updatedAt: 1, blank: false, origin: 'subagent' },
      'session-blank': { id: 'session-blank', displayTitle: 'Blank', updatedAt: 0, blank: true },
      'session-beta': { id: 'session-beta', displayTitle: 'Beta conversation', updatedAt: 1, blank: false },
    },
    projectionsBySession,
  }
}

function ccProps(snapshot, refresh = () => Promise.resolve()) {
  return {
    t: key => key,
    idPrefix: 'qa-compare',
    useSessions: select => select(snapshot),
    reshapeRefreshProjections: refresh,
  }
}

test('comparison UI renders whole-context composition, actual attempt durations and selectable before/after detail', () => {
  const { plugin, render } = loadPlugin()
  const calls = []
  const emptyView = { ...ccView(), compactions: [], attempts: [], activities: [], totalCompactions: 0,
    totalAttempts: 0, totalActivities: 0 }
  const snapshot = ccSessionSnapshot(
    { state: 'ready', values: { reshapeContextCompare: ccView() } },
    { state: 'ready', values: { reshapeContextCompare: emptyView } },
  )
  const refresh = id => {
    calls.push(id)
    return Promise.resolve()
  }
  let tree = render(plugin.__testing.ReshapeContextCompare, ccProps(snapshot, refresh))
  const text = textOf(tree)
  const title = findNode(tree, node => node.props?.id === 'qa-compare-context-compare')
  assert.equal(title.type, 'h2')
  assert.equal(title.props.id, tree.props['aria-labelledby'])
  assert.equal(text.includes('compareTitle'), true)
  assert.equal(text.includes('compareLead'), true)
  assert.equal(text.includes('compareReadOnlyNote'), true)

  const select = findNode(tree, node => node.props?.['data-reshape-cc-session'] !== undefined)
  assert.equal(select.type, 'select')
  assert.equal(select.props.value, 'session-alpha')
  assert.deepEqual(findAll(select, node => node.type === 'option').map(option => option.props.value), ['session-alpha', 'session-beta'])
  assert.equal(textOf(select).includes('Alpha conversation'), true)
  assert.equal(text.includes('Subagent'), false, 'subagent conversations are excluded')
  assert.equal(select.props.disabled, false)

  const current = findNode(tree, node => node.props?.['data-reshape-cc-current'] !== undefined)
  assert.equal(current.props['data-reshape-cc-current-tokens'], 135)
  assert.equal(current.props['data-reshape-cc-current-nodes'], 3)
  const currentNodeDetails = findAll(current, node => node.props?.['data-reshape-cc-node'] !== undefined)
  assert.deepEqual(currentNodeDetails.map(node => node.props['data-reshape-cc-node']), [2, 9, 25])
  assert.match(textOf(current), /VISIBLE SYSTEM RULES/)
  assert.match(textOf(current), /OLD VISIBLE CHECKPOINT/)
  assert.match(textOf(current), /NEW VISIBLE CHECKPOINT/)
  assert.match(textOf(current), /compareLengthTruncated/)
  assert.match(textOf(current), /compareSizingNote/)
  const composition = findNode(current, node => node.props?.['data-reshape-cc-composition'] === 'current')
  const segments = findAll(composition, node => typeof node.props?.className === 'string' && node.props.className.includes('dsh-reshape-cc-seg'))
  assert.deepEqual(segments.map(node => node.props['data-category']), ['system', 'checkpoint'])
  assert.equal(segments[0].props.style.width, '74.074%')
  assert.equal(segments[1].props.style.width, '25.926%')
  const legend = findAll(composition, node => node.type === 'li' && node.props?.['data-category'] !== undefined)
  assert.equal(legend.length, 2)
  assert.match(textOf(composition), /compareComposition/)
  assert.match(textOf(composition), /nodeSystem/)
  assert.match(textOf(composition), /nodeCheckpoint/)

  const selected = findNode(tree, node => node.props?.['data-reshape-cc-selected'] !== undefined)
  assert.equal(selected.props['data-reshape-cc-selected'], '2')
  assert.equal(selected.props['data-reshape-cc-before-tokens'], 151)
  assert.equal(selected.props['data-reshape-cc-after-tokens'], 135)
  assert.match(textOf(selected), /151 → 135 tokens/)
  assert.match(textOf(selected), /-16 tokens \(-10\.6%\)/)
  assert.match(textOf(selected), /compareSizingNote/)
  const beforePanel = findNode(selected, node => node.props?.['data-reshape-cc-before'] !== undefined)
  const afterPanel = findNode(selected, node => node.props?.['data-reshape-cc-after'] !== undefined)
  const beforeNodes = findAll(beforePanel, node => node.props?.['data-reshape-cc-node'] !== undefined)
  const afterNodes = findAll(afterPanel, node => node.props?.['data-reshape-cc-node'] !== undefined)
  assert.deepEqual(beforeNodes.map(node => node.props['data-reshape-cc-node']), [2, 9, 13, 14, 19, 20])
  assert.deepEqual(afterNodes.map(node => node.props['data-reshape-cc-node']), [2, 9, 25])
  assert.equal(findAll(beforePanel, node => node.props?.className?.includes('dsh-reshape-cc-tag') && node.props.className.includes('is-removed')).length, 4)
  assert.equal(findAll(afterPanel, node => node.props?.className?.includes('dsh-reshape-cc-tag') && node.props.className.includes('is-checkpoint')).length, 1)
  assert.match(textOf(beforePanel), /compareLengthTruncated/)
  assert.match(textOf(beforePanel), /SECOND VISIBLE QUESTION/)
  assert.match(textOf(afterPanel), /NEW VISIBLE CHECKPOINT/)
  assert.equal(textOf(beforePanel).includes('VISIBLE REASONING BODY'), false)

  const rows = findAll(tree, node => node.props?.['data-reshape-cc-activity'] === 'activity')
  assert.equal(rows.length, 3)
  assert.deepEqual(rows.map(node => node.props['data-reshape-cc-state']), ['applied', 'failed', 'adopted'])
  assert.deepEqual(rows.map(row => row.type), ['button', 'div', 'button'],
    'successful attempts open detail; failed attempts remain a non-interactive timeline record')
  for (const row of rows.filter(row => row.type === 'button')) assert.equal(row.props.type, 'button')
  assert.match(textOf(rows[0]), /#3/)
  assert.match(textOf(rows[0]), /compareModeAuto/)
  assert.match(textOf(rows[0]), /compareStatusApplied/)
  assert.match(textOf(rows[0]), /16\.40 s/)
  assert.match(textOf(rows[1]), /#2/)
  assert.match(textOf(rows[1]), /compareStatusFailed/)
  assert.match(textOf(rows[1]), /14\.57 s/)
  assert.match(textOf(rows[1]), /attemptReasonSummaryNotSmaller/)
  assert.match(textOf(rows[2]), /#1/)
  assert.match(textOf(rows[2]), /compareModeManual/)
  assert.match(textOf(rows[2]), /compareStatusAdopted/)
  assert.match(textOf(rows[2]), /35\.69 s/)
  assert.equal(rows[0].props['aria-pressed'], true)
  assert.equal(rows[2].props['aria-pressed'], false)
  assert.equal(findAll(tree, node => node.props?.['data-reshape-cc-activity'] === 'lifecycle').length, 0,
    'linked plugin activities replace duplicate lifecycle timing rows')
  assert.equal(plugin.__testing.mergeCompareTimeline(ccView()).length, 3)

  rows[2].props.onClick()
  tree = render(plugin.__testing.ReshapeContextCompare, ccProps(snapshot, refresh))
  const manualSelected = findNode(tree, node => node.props?.['data-reshape-cc-selected'] !== undefined)
  assert.equal(manualSelected.props['data-reshape-cc-selected'], '1')
  assert.equal(manualSelected.props['data-reshape-cc-before-tokens'], 118)
  assert.equal(manualSelected.props['data-reshape-cc-after-tokens'], 115)
  assert.match(textOf(manualSelected), /118 → 115 tokens/)
  assert.match(textOf(manualSelected), /-3 tokens \(-2\.5%\)/)
  assert.match(textOf(manualSelected), /compareReasoningHidden/)
  const elapsed = findNode(tree, node => node.props?.['data-reshape-cc-selected-elapsed-ms'] !== undefined)
  assert.equal(elapsed.props['data-reshape-cc-selected-elapsed-ms'], 35_691)
  assert.match(textOf(elapsed), /35\.69 s/)
  const afterClickRows = findAll(tree, node => node.props?.['data-reshape-cc-activity'] === 'activity')
  assert.equal(afterClickRows[2].props['aria-pressed'], true)
  assert.equal(afterClickRows[0].props['aria-pressed'], false)
  assert.equal(plugin.__testing.compareDurationText(35_691), '35.69 s')
  assert.equal(plugin.__testing.compareDurationText(920), '920 ms')
  assert.equal(plugin.__testing.compareDurationText(65_432), '1m 5.4s')

  const refreshButton = findNode(tree, node => node.props?.['data-reshape-cc-refresh'] !== undefined)
  refreshButton.props.onClick()
  assert.deepEqual(calls, ['session-alpha'])
  assert.equal(refreshButton.type, 'button')
  assert.equal(refreshButton.props.type, 'button')

  findNode(tree, node => node.props?.['data-reshape-cc-session'] !== undefined).props.onChange({ target: { value: 'session-beta' } })
  tree = render(plugin.__testing.ReshapeContextCompare, ccProps(snapshot, refresh))
  assert.equal(findNode(tree, node => node.props?.['data-reshape-cc-session'] !== undefined).props.value, 'session-beta')
  assert.equal(findNode(tree, node => node.props?.['data-reshape-cc-current'] !== undefined).props['data-reshape-cc-current-tokens'], 135,
    'switching conversations keeps that conversation’s original current context')
  assert.match(textOf(tree), /compareNoCompactions/)
  assert.match(textOf(tree), /compareNoAttempts/)
  assert.ok(findNode(tree, node => node.props?.['data-reshape-cc-selected'] === 'none'))
  assert.equal(textOf(tree).includes('35.69 s'), false)
  for (const button of findAll(tree, node => node.type === 'button')) {
    assert.equal(button.props.type, 'button')
    assert.equal(button.props['data-reshape-cc-session'], undefined)
  }
  assert.equal(findAll(tree, node => node.props?.['data-reshape-cc-action'] !== undefined).length, 0)
})

test('comparison UI handles loading, read errors and missing conversations without exposing raw errors', () => {
  {
    const { plugin, render } = loadPlugin()
    const tree = render(plugin.__testing.ReshapeContextCompare, ccProps(ccSessionSnapshot({ state: 'loading' })))
    assert.match(textOf(tree), /compareReading/)
    assert.equal(findNode(tree, node => node.props?.['data-reshape-cc-refresh'] !== undefined).props.disabled, true)
    assert.equal(findNode(tree, node => node.props?.role === 'status').props['aria-busy'], true)
  }
  {
    const { plugin, render } = loadPlugin()
    const calls = []
    const snapshot = ccSessionSnapshot({
      state: 'error', error: 'SECRET_CLIENT_PROVIDER_ERROR_MESSAGE',
      values: { reshapeContextCompare: ccView() },
    })
    let tree = render(plugin.__testing.ReshapeContextCompare, ccProps(snapshot, id => {
      calls.push(id)
      return Promise.resolve()
    }))
    assert.equal(textOf(tree).includes('SECRET_CLIENT_PROVIDER_ERROR_MESSAGE'), false)
    assert.equal(JSON.stringify(tree).includes('SECRET_CLIENT_PROVIDER_ERROR_MESSAGE'), false)
    assert.match(textOf(tree), /compareReadError/)
    assert.equal(findNode(tree, node => node.props?.role === 'alert').props.role, 'alert')
    const retry = findNode(tree, node => node.type === 'button' && textOf(node) === 'compareRetry')
    assert.ok(retry)
    retry.props.onClick()
    assert.deepEqual(calls, ['session-alpha'])
  }
  {
    const { plugin, render } = loadPlugin()
    const tree = render(plugin.__testing.ReshapeContextCompare,
      ccProps(ccSessionSnapshot({ state: 'ready', values: {} })))
    assert.match(textOf(tree), /compareUnavailable/)
    assert.ok(findNode(tree, node => node.type === 'button' && textOf(node) === 'compareRetry'))
  }
  {
    const { plugin, render } = loadPlugin()
    const snapshot = ccSessionSnapshot()
    snapshot.ids = []
    snapshot.byId = {}
    snapshot.projectionsBySession = {}
    const tree = render(plugin.__testing.ReshapeContextCompare, ccProps(snapshot))
    assert.match(textOf(tree), /compareNoConversations/)
    assert.equal(findNode(tree, node => node.props?.['data-reshape-cc-session'] !== undefined).props.disabled, true)
    assert.equal(findAll(tree, node => node.props?.['data-reshape-cc-activity'] !== undefined).length, 0)
  }
})

test('comparison UI honestly degrades for aged-out node detail and for a conversation with no compression', () => {
  {
    const { plugin, render } = loadPlugin()
    const aged = ccView()
    aged.compactions = aged.compactions.map(record => ({ ...record, before: null, after: null }))
    const tree = render(plugin.__testing.ReshapeContextCompare,
      ccProps(ccSessionSnapshot({ state: 'ready', values: { reshapeContextCompare: aged } })))
    const selected = findNode(tree, node => node.props?.['data-reshape-cc-selected'] !== undefined)
    assert.equal(selected.props['data-reshape-cc-selected'], '2')
    assert.match(textOf(selected), /compareDetailsUnavailable/)
    assert.equal(findAll(selected, node => node.props?.['data-reshape-cc-node'] !== undefined).length, 0)
    assert.ok(findNode(selected, node => node.props?.['data-reshape-cc-before'] !== undefined))
    assert.ok(findNode(selected, node => node.props?.['data-reshape-cc-after'] !== undefined))
    assert.equal(findNode(selected, node => node.props?.['data-reshape-cc-before-tokens'] === 151).props['data-reshape-cc-after-tokens'], 135)
    assert.match(textOf(selected), /151 → 135 tokens/)
    assert.equal(findAll(tree, node => node.props?.['data-reshape-cc-current'] !== undefined).length, 1,
      'the current context remains fully inspectable even when historical detail has aged out')
  }
  {
    const { plugin, render } = loadPlugin()
    const original = ccView()
    original.compactions = []
    original.attempts = []
    original.activities = []
    original.totalCompactions = 0
    original.totalAttempts = 0
    original.totalActivities = 0
    const tree = render(plugin.__testing.ReshapeContextCompare,
      ccProps(ccSessionSnapshot({ state: 'ready', values: { reshapeContextCompare: original } })))
    assert.equal(textOf(tree).split('compareNoCompactions').length - 1, 2)
    assert.match(textOf(tree), /compareNoAttempts/)
    assert.ok(findNode(tree, node => node.props?.['data-reshape-cc-selected'] === 'none'))
    assert.equal(findAll(tree, node => node.props?.['data-reshape-cc-node'] !== undefined).length, 3)
    assert.equal(findAll(tree, node => node.type === 'button').length, 1, 'only the read-again button remains')
  }
})

function promptSnapshot(overrides = {}, state = {}) {
  return {
    status: state.status || 'ready',
    writable: state.writable === undefined ? true : state.writable,
    value: {
      mode: 'manual', enabled: false,
      maxOutputTokens: 8192, summaryBudgetMode: 'auto', compressionLevel: 'balanced',
      maxRepairAttempts: 1, timeoutMs: 60000, maxStagedCalls: 16,
      summarizationProvider: '', summarizationModel: '',
      structuredPromptExtra: '', repairPromptExtra: '', fallbackPromptExtra: '',
      ...overrides,
    },
  }
}

function promptProps(getSnapshot, form) {
  return {
    t: key => key, idPrefix: 'qa-prompt', reshapeForm: form,
    useReshapeConfig: select => select(getSnapshot()),
  }
}

function promptForm(getSnapshot, setSnapshot, calls, refuse = () => false) {
  return {
    async mutate(ops) {
      calls.push(ops)
      if (refuse(ops)) return false
      const snapshot = getSnapshot()
      setSnapshot({ ...snapshot, value: {
        ...snapshot.value,
        ...Object.fromEntries(ops.map(op => [op.path[0], op.value])),
      } })
      return true
    },
  }
}

test('the config page mounts the prompt manager, which renders three safe layers, baseline preview and current settings', () => {
  {
    const pageLoaded = loadPlugin()
    let snapshot = promptSnapshot()
    const form = promptForm(() => snapshot, next => { snapshot = next }, [])
    const pageTree = pageLoaded.render(pageLoaded.plugin.__testing.ReshapePage, promptProps(() => snapshot, form))
    assert.ok(findNode(pageTree, node => node.type === pageLoaded.plugin.__testing.ReshapePromptManager),
      'the config page must include the prompt manager')
  }

  const { plugin, render } = loadPlugin()
  let snapshot = promptSnapshot()
  const form = promptForm(() => snapshot, next => { snapshot = next }, [])
  let tree = render(plugin.__testing.ReshapePromptManager, promptProps(() => snapshot, form))
  assert.equal(tree.type, 'section')
  assert.equal(tree.props['data-reshape-prompt-manager'], '')
  const heading = findNode(tree, node => node.props?.id === tree.props['aria-labelledby'])
  assert.equal(heading.type, 'h2')
  assert.equal(heading.props.id, tree.props['aria-labelledby'])
  const text = textOf(tree)
  for (const key of ['promptManagerTitle', 'promptManagerLead', 'promptManagerCoreNote',
    'promptManagerConfigTitle', 'promptManagerConfigCompression', 'promptManagerConfigBudget',
    'promptManagerConfigRepair', 'promptManagerConfigTimeout', 'promptManagerConfigStaged']) {
    assert.ok(text.includes(key), `expected prompt manager copy: ${key}`)
  }
  assert.match(text, /promptManagerConfigRepair · 1 promptManagerConfigUnitRepair/)
  assert.match(text, /promptManagerConfigStaged · 16 maxStagedCallsUnit/)
  const tabs = findAll(tree, node => node.props?.['data-reshape-pm-layer'] !== undefined)
  assert.deepEqual(tabs.map(node => node.props['data-reshape-pm-layer']), ['structured', 'repair', 'fallback'])
  assert.deepEqual(tabs.map(node => node.props['aria-pressed']), [true, false, false])
  assert.equal(tabs.every(node => textOf(node).includes('promptManagerBaselineBadge')), true)
  assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-saved-count'] !== undefined)
    .props['data-reshape-pm-saved-count'], 0)
  assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-editor'] !== undefined).props.value, '')
  const preview = findNode(tree, node => node.props?.['data-reshape-pm-preview'] !== undefined)
  assert.equal(preview.props['data-reshape-pm-preview'], 'effective')
  assert.equal(textOf(preview), plugin.__testing.PROMPT_BASELINES.structured)
  assert.equal(textOf(preview), textOf(findNode(tree, node => node.props?.['data-reshape-pm-preview'] === 'effective' && node.type === 'pre')))
  assert.ok(textOf(tree).includes('promptManagerBaseline'))

  findNode(tree, node => node.props?.['data-reshape-pm-view'] === 'baseline').props.onClick()
  tree = render(plugin.__testing.ReshapePromptManager, promptProps(() => snapshot, form))
  const baseline = findNode(tree, node => node.props?.['data-reshape-pm-preview'] !== undefined)
  assert.equal(baseline.props['data-reshape-pm-preview'], 'baseline')
  assert.equal(baseline.props['aria-label'], 'promptManagerBaseline')
  assert.equal(textOf(baseline), plugin.__testing.PROMPT_BASELINES.structured)
  assert.deepEqual(findAll(tree, node => node.props?.['data-reshape-pm-view'] !== undefined)
    .map(node => node.props['aria-pressed']), [false, true])
})

test('prompt manager stages all three layers, previews drafts, saves normalized fields atomically and restores a baseline', async () => {
  const { plugin, render } = loadPlugin()
  let snapshot = promptSnapshot({
    structuredPromptExtra: '既有结构化优化规则', fallbackPromptExtra: '既有兜底规则',
  })
  const calls = []
  const form = promptForm(() => snapshot, next => { snapshot = next }, calls)
  const props = promptProps(() => snapshot, form)
  let tree = render(plugin.__testing.ReshapePromptManager, props)
  assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-saved-count'] !== undefined)
    .props['data-reshape-pm-saved-count'], 2)
  assert.equal(textOf(findNode(tree, node => node.props?.['data-reshape-pm-preview'] !== undefined)),
    plugin.__testing.promptEffectiveText('structured', '既有结构化优化规则'))

  const editorFor = () => findNode(tree, node => node.props?.['data-reshape-pm-editor'] !== undefined)
  editorFor().props.onChange({ target: { value: '  新规则A\r\n新规则B  ' } })
  tree = render(plugin.__testing.ReshapePromptManager, props)
  assert.equal(editorFor().props.value, '  新规则A\r\n新规则B  ', 'the raw draft remains editable')
  assert.equal(textOf(findNode(tree, node => node.props?.['data-reshape-pm-preview'] !== undefined)),
    plugin.__testing.promptEffectiveText('structured', '新规则A\n新规则B'),
    'effective preview follows the normalized draft before saving')
  assert.ok(textOf(findNode(tree, node => node.props?.['data-reshape-pm-layer-state'] === 'dirty')))
  findNode(tree, node => node.props?.['data-reshape-pm-view'] === 'baseline').props.onClick()
  tree = render(plugin.__testing.ReshapePromptManager, props)
  assert.equal(textOf(findNode(tree, node => node.props?.['data-reshape-pm-preview'] !== undefined)),
    plugin.__testing.PROMPT_BASELINES.structured, 'baseline view never shows the draft')
  findNode(tree, node => node.props?.['data-reshape-pm-view'] === 'effective').props.onClick()
  tree = render(plugin.__testing.ReshapePromptManager, props)
  assert.equal(calls.length, 0, 'editing and previewing never write host config')

  findNode(tree, node => node.props?.['data-reshape-pm-layer'] === 'repair').props.onClick()
  tree = render(plugin.__testing.ReshapePromptManager, props)
  assert.equal(editorFor().props.value, '')
  assert.match(textOf(tree), /promptManagerLayerRepairHint/)
  editorFor().props.onChange({ target: { value: '修复时保留有证据的原内容' } })
  tree = render(plugin.__testing.ReshapePromptManager, props)
  findNode(tree, node => node.props?.['data-reshape-pm-layer'] === 'fallback').props.onClick()
  tree = render(plugin.__testing.ReshapePromptManager, props)
  assert.equal(editorFor().props.value, '既有兜底规则')
  editorFor().props.onChange({ target: { value: '新的兜底规则' } })
  tree = render(plugin.__testing.ReshapePromptManager, props)
  assert.deepEqual(findAll(tree, node => node.props?.['data-reshape-pm-layer'] !== undefined)
    .map(node => textOf(node).includes('promptManagerDirtyBadge')), [true, true, true])
  const save = findNode(tree, node => node.props?.['data-reshape-pm-save'] !== undefined)
  assert.equal(save.props.disabled, false)
  let prevented = false
  let stopped = false
  await tree.props.onKeyDown({
    key: 's', ctrlKey: true, metaKey: false, altKey: false,
    preventDefault() { prevented = true }, stopPropagation() { stopped = true },
  })
  assert.equal(prevented, true)
  assert.equal(stopped, true)
  assert.equal(calls.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), [
    { op: 'set', path: ['structuredPromptExtra'], value: '新规则A\n新规则B' },
    { op: 'set', path: ['repairPromptExtra'], value: '修复时保留有证据的原内容' },
    { op: 'set', path: ['fallbackPromptExtra'], value: '新的兜底规则' },
  ])
  tree = render(plugin.__testing.ReshapePromptManager, props)
  assert.equal(snapshot.value.structuredPromptExtra, '新规则A\n新规则B')
  assert.equal(snapshot.value.repairPromptExtra, '修复时保留有证据的原内容')
  assert.equal(snapshot.value.fallbackPromptExtra, '新的兜底规则')
  assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-saved-count'] !== undefined)
    .props['data-reshape-pm-saved-count'], 3)
  assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-notice'] !== undefined).children[0],
    'promptManagerSaved')
  assert.equal(editorFor().props.value, '新的兜底规则')
  assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-save'] !== undefined).props.disabled, true)
  assert.equal(textOf(findNode(tree, node => node.props?.['data-reshape-pm-layer-state'] !== undefined))
    .includes('promptManagerCustomBadge'), true)

  const reset = findNode(tree, node => node.props?.['data-reshape-pm-reset'] !== undefined)
  assert.equal(reset.props.disabled, false)
  await reset.props.onClick()
  tree = render(plugin.__testing.ReshapePromptManager, props)
  assert.equal(calls.length, 2)
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1])), [{ op: 'set', path: ['fallbackPromptExtra'], value: '' }])
  assert.equal(snapshot.value.fallbackPromptExtra, '')
  assert.equal(snapshot.value.structuredPromptExtra, '新规则A\n新规则B')
  assert.equal(snapshot.value.repairPromptExtra, '修复时保留有证据的原内容')
  assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-saved-count'] !== undefined)
    .props['data-reshape-pm-saved-count'], 2)
  assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-notice'] !== undefined).children[0],
    'promptManagerResetDone')
  assert.equal(editorFor().props.value, '')
  assert.equal(textOf(findNode(tree, node => node.props?.['data-reshape-pm-preview'] !== undefined)),
    plugin.__testing.PROMPT_BASELINES.fallback)
})

test('prompt manager enforces length/control validation, keeps refused edits, reports failures and respects read-only state', async () => {
  {
    const { plugin, render } = loadPlugin()
    let snapshot = promptSnapshot()
    const calls = []
    let reject = true
    const form = promptForm(() => snapshot, next => { snapshot = next }, calls, () => reject)
    const props = promptProps(() => snapshot, form)
    let tree = render(plugin.__testing.ReshapePromptManager, props)
    const editorFor = () => findNode(tree, node => node.props?.['data-reshape-pm-editor'] !== undefined)

    editorFor().props.onChange({ target: { value: 'x'.repeat(4001) } })
    tree = render(plugin.__testing.ReshapePromptManager, props)
    assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-error'] !== undefined).props['data-reshape-pm-error'], 'length')
    assert.equal(editorFor().props['aria-invalid'], true)
    assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-save'] !== undefined).props.disabled, true)
    assert.match(textOf(tree), /4001 \/ 4000 promptManagerChars/)
    assert.equal(calls.length, 0)
    findNode(tree, node => node.props?.['data-reshape-pm-discard'] !== undefined).props.onClick()
    tree = render(plugin.__testing.ReshapePromptManager, props)
    assert.equal(editorFor().props.value, '')
    assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-error'] !== undefined), undefined)

    editorFor().props.onChange({ target: { value: 'bad\u0001value' } })
    tree = render(plugin.__testing.ReshapePromptManager, props)
    assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-error'] !== undefined).props['data-reshape-pm-error'], 'control')
    assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-save'] !== undefined).props.disabled, true)
    findNode(tree, node => node.props?.['data-reshape-pm-discard'] !== undefined).props.onClick()
    tree = render(plugin.__testing.ReshapePromptManager, props)

    editorFor().props.onChange({ target: { value: '可重试的新规则' } })
    tree = render(plugin.__testing.ReshapePromptManager, props)
    const save = findNode(tree, node => node.props?.['data-reshape-pm-save'] !== undefined)
    assert.equal(save.props.disabled, false)
    await save.props.onClick()
    tree = render(plugin.__testing.ReshapePromptManager, props)
    assert.equal(calls.length, 1)
    const notice = findNode(tree, node => node.props?.['data-reshape-pm-notice'] !== undefined)
    assert.equal(notice.children[0], 'promptManagerSaveFailed')
    assert.match(notice.props.className, /is-error/)
    assert.equal(editorFor().props.value, '可重试的新规则', 'a refused draft stays available for retry')
    assert.equal(snapshot.value.structuredPromptExtra, '')
    assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-save'] !== undefined).props.disabled, false)
    reject = false
    await findNode(tree, node => node.props?.['data-reshape-pm-save'] !== undefined).props.onClick()
    tree = render(plugin.__testing.ReshapePromptManager, props)
    assert.equal(calls.length, 2)
    assert.equal(snapshot.value.structuredPromptExtra, '可重试的新规则')
    assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-notice'] !== undefined).children[0], 'promptManagerSaved')
  }
  {
    const { plugin, render } = loadPlugin()
    let snapshot = promptSnapshot({ structuredPromptExtra: '只读规则' }, { writable: false })
    const calls = []
    const form = promptForm(() => snapshot, next => { snapshot = next }, calls)
    let tree = render(plugin.__testing.ReshapePromptManager, promptProps(() => snapshot, form))
    assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-editor'] !== undefined).props.disabled, true)
    assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-save'] !== undefined).props.disabled, true)
    assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-reset'] !== undefined).props.disabled, true)
    assert.ok(textOf(tree).includes('promptManagerReadOnly'))
    assert.ok(textOf(findNode(tree, node => node.props?.['data-reshape-pm-preview'] !== undefined))
      .includes('只读规则'))

    const copy = findNode(tree, node => node.props?.['data-reshape-pm-copy'] !== undefined)
    await copy.props.onClick()
    tree = render(plugin.__testing.ReshapePromptManager, promptProps(() => snapshot, form))
    assert.equal(clipboardWrites.length, 1)
    assert.equal(clipboardWrites[0], textOf(findNode(tree, node => node.props?.['data-reshape-pm-preview'] !== undefined)))
    assert.equal(findNode(tree, node => node.props?.['data-reshape-pm-copy-notice'] !== undefined).children[0], 'promptManagerCopied')
    assert.equal(calls.length, 0)
  }
  {
    const { plugin, render } = loadPlugin()
    const snapshot = promptSnapshot({}, { status: 'loading', writable: false })
    const tree = render(plugin.__testing.ReshapePromptManager, promptProps(() => snapshot, {}))
    assert.ok(textOf(tree).includes('promptManagerLoading'))
    assert.equal(textOf(findNode(tree, node => node.props?.role === 'status')), 'promptManagerLoading')
    assert.equal(findAll(tree, node => node.props?.['data-reshape-pm-editor'] !== undefined).length, 0)
  }
})
