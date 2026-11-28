/**
 * Static smoke test for the browser half. It loads client.js with a stubbed
 * module loader, then runs apply() against a stubbed Cordis context to prove the
 * bundle parses, registers its slots, contributes the parameter dialog, and
 * registers both locale dictionaries with matching keys.
 *
 * Run with: node test/client-apply.test.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8')

const reactStub = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  Fragment: Symbol('Fragment'),
  useReducer: () => [{}, () => {}],
  useState: value => [value, () => {}],
  useEffect: () => {},
  useCallback: fn => fn,
  useMemo: fn => fn(),
}

let applyFn
let moduleExports
globalThis.window = {
  __ModuleLoader__: {
    load({ factory }) {
      const module = factory(specifier => {
        if (specifier === 'react') return reactStub
        throw new Error(`unexpected require(${specifier})`)
      })
      assert.equal(typeof module.apply, 'function', 'bundle exports apply')
      assert.deepEqual(module.inject, ['slots'])
      applyFn = module.apply
      moduleExports = module
    },
  },
}

new Function(source)()
assert.equal(typeof applyFn, 'function')

/** Locale dictionaries the bundle registers, captured through the stub. */
const dictionaries = {}
const locale = {
  register(namespace, dicts) {
    dictionaries[namespace] = dicts
    return () => {}
  },
  bind: () => (key, params) => {
    const template = (dictionaries['kimi-batch']?.en ?? {})[key] ?? key
    return String(template).replace(/\{(\w+)\}/g, (match, name) => (
      params !== undefined && name in params ? String(params[name]) : match
    ))
  },
}

const registered = []
const contributions = []
const injected = []
/** Counts reads of the main-view binding, proving the sampler is wired. */
let uiSessionReads = 0
const uiSession = {
  adapter: {
    current: {
      get value() {
        uiSessionReads += 1
        return { key: 'session-1' }
      },
    },
  },
}
const services = { locale, commandUi: undefined, uiSession }
const ctx = {
  slots: {
    inject: (_name, factory) => factory(),
    register: (slot) => { registered.push(slot.name); return () => {} },
  },
  get: name => services[name],
  inject: (deps, callback) => {
    injected.push(deps)
    callback({ commandUi: { register(contribution) { contributions.push(contribution); return () => {} } } })
  },
  layout: { selectPanel: () => {} },
}
applyFn(ctx, undefined)

assert.ok(uiSessionReads >= 1, 'apply samples the main-view Session for later wake-ups')
assert.deepEqual(registered.sort(), ['main', 'shell.overlay', 'sidebar.panellist'])
// The locale service was reachable through `get`, so no fallback inject ran.
assert.deepEqual(injected, [['commandUi']])
assert.equal(contributions.length, 1)

// Locale: one namespace, English and Chinese dictionaries with identical keys,
// so no key can resolve to itself in either language.
const dicts = dictionaries['kimi-batch']
assert.ok(dicts !== undefined, 'the bundle registers its dictionary namespace')
assert.deepEqual(Object.keys(dicts).sort(), ['en', 'zh'])
const english = Object.keys(dicts.en).sort()
const chinese = Object.keys(dicts.zh).sort()
assert.deepEqual(chinese, english, 'en and zh carry the same keys')
assert.ok(english.length > 50, `dictionary is populated (${english.length} keys)`)
for (const key of english) {
  assert.equal(typeof dicts.en[key], 'string')
  assert.notEqual(dicts.en[key].trim(), '', `en ${key} is not empty`)
  assert.notEqual(dicts.zh[key].trim(), '', `zh ${key} is not empty`)
}

const contribution = contributions[0]
assert.equal(contribution.name, 'kimi-params')
assert.equal(contribution.ui.kind, 'action')
assert.equal(typeof contribution.ui.run, 'function')
// Required by CommandContribution: the menu calls it on every candidate pass.
assert.equal(typeof contribution.available, 'function')
assert.equal(contribution.available({ sessionId: 'session-1' }), true)

// Copy is read on every candidate pass, so a locale change reaches the menu.
assert.equal(contribution.label(), 'Kimi batch parameters')
assert.equal(contribution.description(), 'Set model, reasoning effort, output cap, and window; then use /kimi to describe the job')

// Opening the dialog must not throw, and it does not send anything by itself.
contribution.ui.run({ sessionId: 'session-1' })
contribution.ui.run(undefined)

// Late-arriving services: with neither `locale` nor `commandUi` resolvable at
// apply time, the bundle waits for both through `inject`.
const lateDictionaries = {}
const lateRegistered = []
const lateInjected = []
const lateContributions = []
const lateLocale = {
  register(namespace, dicts) {
    lateDictionaries[namespace] = dicts
    return () => {}
  },
  bind: () => (key) => key,
}
const lateCtx = {
  slots: {
    inject: (_name, factory) => factory(),
    register: (slot) => { lateRegistered.push(slot.name); return () => {} },
  },
  get: () => undefined,
  inject: (deps, callback) => {
    lateInjected.push(deps)
    callback({
      locale: deps.includes('locale') ? lateLocale : undefined,
      commandUi: {
        register(contribution) { lateContributions.push(contribution); return () => {} },
      },
    })
  },
}
applyFn(lateCtx, undefined)

assert.deepEqual(lateInjected, [['locale'], ['commandUi']])
assert.deepEqual(lateRegistered.sort(), ['main', 'shell.overlay', 'sidebar.panellist'])
assert.equal(lateContributions.length, 1)
assert.deepEqual(
  Object.keys(lateDictionaries['kimi-batch']).sort(),
  ['en', 'zh'],
  'the inject fallback registers the dictionaries too',
)

// Decoration path: when the command surface can decorate the Host command,
// selecting `kimi` in the +/slash menu opens the dialog instead of adding a
// second menu row.
const decorated = []
const decorationRows = []
const decorationCtx = {
  slots: {
    inject: (_name, factory) => factory(),
    register: (slot) => { decorationRows.push(slot.name); return () => {} },
  },
  get: name => (name === 'commandUi'
    ? {
      decorate(decoration) { decorated.push(decoration); return () => {} },
      register(contribution) { decorationRows.push(`contribution:${contribution.name}`); return () => {} },
    }
    : undefined),
  inject: () => {},
}
applyFn(decorationCtx, undefined)

assert.equal(decorated.length, 1, 'the Host command is decorated exactly once')
assert.equal(decorated[0].name, 'kimi')
assert.equal(decorated[0].ui.kind, 'action')
assert.equal(typeof decorated[0].ui.run, 'function')
assert.equal(decorated[0].available({ sessionId: 'session-1' }), true)
decorated[0].ui.run({ sessionId: 'session-1' })
assert.ok(
  !decorationRows.some(entry => entry.startsWith('contribution:')),
  'the decoration replaces the standalone row instead of adding a duplicate',
)

// A surface whose decorate rejects the host name falls back to the own row.
const fallbackRows = []
const failingCtx = {
  slots: {
    inject: (_name, factory) => factory(),
    register: () => () => {},
  },
  get: name => (name === 'commandUi'
    ? {
      decorate() { throw new Error('host command not decorated') },
      register(contribution) { fallbackRows.push(contribution.name); return () => {} },
    }
    : undefined),
  inject: () => {},
}
applyFn(failingCtx, undefined)
assert.deepEqual(fallbackRows, ['kimi-params'], 'a rejected decoration still leaves a usable menu row')

// The dialog's confirm path seeds the composer with `/kimi ` so the input
// machine opens the Host command's input mode; unrelated text is preserved.
const seeded = []
let draftText = ''
const fakeInput = {
  setDraft(text) { seeded.push(`draft:${text}`) },
  focus() { seeded.push('focus') },
  state: { getSnapshot: () => ({ draft: draftText }) },
}
const composerCtx = {
  get: name => (name === 'sessions'
    ? { scope: id => ({ session: id }) }
    : name === 'conversation'
      ? { input: { for: actx => (actx.session === 'session-1' ? fakeInput : undefined) } }
      : undefined),
}
assert.equal(typeof moduleExports.seedComposerCommand, 'function')
assert.equal(moduleExports.seedComposerCommand(composerCtx, 'session-1'), true)
assert.deepEqual(seeded, ['draft:/kimi ', 'focus'])

draftText = '一段普通的消息草稿'
assert.equal(moduleExports.seedComposerCommand(composerCtx, 'session-1'), false, 'an unrelated draft is not overwritten')
assert.deepEqual(seeded, ['draft:/kimi ', 'focus'], 'no second write happened')

draftText = ''
assert.equal(moduleExports.seedComposerCommand(composerCtx, ''), false, 'a missing session id seeds nothing')
assert.equal(moduleExports.seedComposerCommand({ get: () => undefined }, 'session-1'), false, 'absent services resolve to false')

console.log('client-apply ok')
