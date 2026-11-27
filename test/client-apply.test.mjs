/**
 * Static smoke test for the browser half. It loads client.js with a stubbed
 * module loader, then runs apply() against a stubbed Cordis context to prove the
 * bundle parses, registers its slots, and contributes the parameter dialog.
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

const registered = []
const contributions = []
const injected = []
const ctx = {
  slots: {
    inject: (_name, factory) => factory(),
    register: (slot) => { registered.push(slot.name); return () => {} },
  },
  get: () => undefined,
  inject: (deps, callback) => {
    injected.push(deps)
    callback({ commandUi: { register(contribution) { contributions.push(contribution); return () => {} } } })
  },
  layout: { selectPanel: () => {} },
}
applyFn(ctx, undefined)

assert.deepEqual(registered.sort(), ['main', 'shell.overlay', 'sidebar.panellist'])
assert.deepEqual(injected, [['commandUi']])
assert.equal(contributions.length, 1)

const contribution = contributions[0]
assert.equal(contribution.name, 'kimi-params')
assert.equal(contribution.ui.kind, 'action')
assert.equal(typeof contribution.ui.run, 'function')
// Required by CommandContribution: the menu calls it on every candidate pass.
assert.equal(typeof contribution.available, 'function')
assert.equal(contribution.available({ sessionId: 'session-1' }), true)

// Opening the dialog must not throw, and it does not send anything by itself.
contribution.ui.run({ sessionId: 'session-1' })
contribution.ui.run(undefined)

console.log('client-apply ok')
