/**
 * Static smoke test for the browser half. It loads client.js with a stubbed
 * module loader, then runs apply() against a stubbed Cordis context to prove the
 * bundle parses and registers exactly the panel slots it should.
 *
 * The composer row is a Host command (`/kimi`), not a client contribution, so
 * the browser half registers no command surface at all.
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
const injected = []
const ctx = {
  slots: {
    inject: (_name, factory) => factory(),
    register: (slot) => { registered.push(slot.name); return () => {} },
  },
  get: () => undefined,
  inject: (deps, callback) => { injected.push(deps); callback({}) },
  layout: { selectPanel: () => {} },
}
applyFn(ctx, undefined)

assert.deepEqual(registered.sort(), ['main', 'sidebar.panellist'])
assert.deepEqual(injected, [], 'the browser half registers no command contribution')

console.log('client-apply ok')
