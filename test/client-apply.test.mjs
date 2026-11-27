/**
 * Static smoke test for the browser half. It loads client.js with a stubbed
 * module loader, then runs apply() against stubbed Cordis contexts to prove the
 * bundle parses, registers its slots, and contributes one usable command.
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
    },
  },
}

new Function(source)()
assert.equal(typeof applyFn, 'function')

/**
 * @param {{ composerCommand?: boolean, withCommandUi?: boolean }} options - stub shape.
 * @returns {{ registered: string[], contributions: object[], injected: string[][], run: Function }}
 */
function mount(options = {}) {
  const registered = []
  const contributions = []
  const injected = []
  const ctx = {
    slots: {
      inject: (_name, factory) => factory(),
      register: (slot) => { registered.push(slot.name); return () => {} },
    },
    get: (service) => (service === 'commandUi' && options.withCommandUi ? { register: c => { contributions.push(c); return () => {} } } : undefined),
    inject: (deps, callback) => {
      injected.push(deps)
      callback({
        commandUi: options.withCommandUi === false
          ? undefined
          : { register(contribution) { contributions.push(contribution); return () => {} } },
      })
    },
    layout: { selectPanel: () => {} },
  }
  applyFn(ctx, options.composerCommand === undefined ? undefined : { composerCommand: options.composerCommand })
  return { registered, contributions, injected, run: applyFn }
}

// 1. Default: panel slots plus one command contribution.
{
  const mounted = mount()
  assert.deepEqual(mounted.registered.sort(), ['main', 'shell.overlay', 'sidebar.panellist'])
  assert.deepEqual(mounted.injected, [['commandUi']])
  assert.equal(mounted.contributions.length, 1)

  const contribution = mounted.contributions[0]
  assert.equal(contribution.name, 'kimi-batch')
  assert.equal(contribution.ui.kind, 'action')
  assert.equal(typeof contribution.ui.run, 'function')
  // CommandContribution.available is required: the menu calls it per candidate
  // pass, and omitting it fails the entire + / menu at runtime.
  assert.equal(typeof contribution.available, 'function')
  assert.equal(contribution.available({ sessionId: 'session-1' }), true)
  assert.equal(typeof contribution.label, 'function')
  assert.equal(typeof contribution.description, 'function')

  // Running the action must not throw, whatever shape the session arrives in.
  contribution.ui.run({ sessionId: 'session-1' })
  contribution.ui.run({})
  contribution.ui.run(undefined)
}

// 2. An already-active service registers immediately, without a deferred wait.
{
  const mounted = mount({ withCommandUi: true })
  assert.equal(mounted.contributions.length, 1)
  assert.deepEqual(mounted.injected, [], 'no deferred injection when the service is live')
}

// 3. Kill switch.
{
  const mounted = mount({ composerCommand: false })
  assert.equal(mounted.contributions.length, 0)
  assert.deepEqual(mounted.injected, [])
  assert.deepEqual(mounted.registered.sort(), ['main', 'shell.overlay', 'sidebar.panellist'])
}

console.log('client-apply ok')
