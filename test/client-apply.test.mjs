/**
 * Static smoke test for the browser half. It loads client.js with a stubbed
 * module loader and a stubbed Cordis context, then runs apply() to prove the
 * bundle parses, registers its slots, and exposes one working command action.
 *
 * Run with: node test/client-apply.test.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8')

const registered = []
const contributions = []
const injectedDeps = []

const reactStub = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  Fragment: Symbol('Fragment'),
  useReducer: () => [{}, () => {}],
  useState: value => [value, () => {}],
  useEffect: () => {},
  useCallback: fn => fn,
  useMemo: fn => fn(),
}

globalThis.window = {
  __ModuleLoader__: {
    load({ id, factory }) {
      const module = factory(specifier => {
        if (specifier === 'react') return reactStub
        throw new Error(`unexpected require(${specifier})`)
      })
      assert.equal(typeof module.apply, 'function', 'bundle exports apply')
      const ctx = {
        slots: {
          inject: (_name, factory) => factory(),
          register: (options) => { registered.push(options.name); return () => {} },
        },
        inject: (deps, callback) => {
          injectedDeps.push(deps)
          callback({ commandUi: { register(contribution) { contributions.push(contribution); return () => {} } } })
        },
        layout: { selectPanel: () => {} },
        get: () => undefined,
      }
      module.apply(ctx, { composerCommand: true })
      assert.ok(id.length > 0)
    },
  },
}

// Evaluate the bundle the way the browser does.
new Function(source)()
await new Promise(resolve => setTimeout(resolve, 0))

assert.deepEqual(registered.sort(), ['main', 'sidebar.panellist'])
assert.deepEqual(injectedDeps, [['commandUi']])
assert.equal(contributions.length, 1)

const contribution = contributions[0]
assert.equal(contribution.name, 'kimi-batch')
assert.equal(contribution.ui.kind, 'action')
assert.equal(typeof contribution.ui.run, 'function')
assert.equal(contribution.icon, undefined)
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

console.log('client-apply ok')
