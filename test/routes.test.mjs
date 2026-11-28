/**
 * Route-level test for the Host half's browser API: `/submit`, `/credential`,
 * `/params`, `/result`, and the same-origin gate. The tools are covered by
 * `mock-kimi.test.mjs`; this file covers the panel's own paths, which is where
 * the `system` and model plumbing used to be dropped without any test noticing.
 *
 * Run with: node test/routes.test.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { apply } from '../index.js'

const API_KEY = 'test-key'

let uploadedText = ''
let createdBatch = null
let outputText = ''
let requestsSeen = []

function sendJson(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(value))
}

const kimi = http.createServer((request, response) => {
  const chunks = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', () => {
    const raw = Buffer.concat(chunks)
    const url = new URL(request.url, 'http://127.0.0.1')
    requestsSeen.push(`${request.method} ${url.pathname}`)

    if (request.headers.authorization !== `Bearer ${API_KEY}`) {
      sendJson(response, 401, { error: { message: 'bad key' } })
      return
    }
    if (request.method === 'POST' && url.pathname === '/v1/files') {
      uploadedText = raw.toString('utf8')
      sendJson(response, 200, { id: 'file-in' })
      return
    }
    if (request.method === 'POST' && url.pathname === '/v1/batches') {
      createdBatch = JSON.parse(raw.toString('utf8'))
      sendJson(response, 200, { id: 'batch-route', status: 'validating' })
      return
    }
    if (request.method === 'GET' && url.pathname === '/v1/batches') {
      sendJson(response, 200, {
        data: [{
          id: 'batch-route',
          status: 'completed',
          request_counts: { total: 2, completed: 2, failed: 0 },
          output_file_id: 'file-out',
          error_file_id: null,
          created_at: 1700000000,
        }],
      })
      return
    }
    if (request.method === 'GET' && url.pathname === '/v1/batches/batch-route') {
      sendJson(response, 200, {
        id: 'batch-route',
        status: 'completed',
        request_counts: { total: 2, completed: 2, failed: 0 },
        output_file_id: 'file-out',
        error_file_id: null,
        created_at: 1700000000,
      })
      return
    }
    if (request.method === 'GET' && url.pathname === '/v1/files/file-out/content') {
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.end(outputText)
      return
    }
    if (request.method === 'GET' && url.pathname === '/v1/models') {
      sendJson(response, 200, { data: [{ id: 'kimi-k3.1-pro' }, { id: 'kimi-k3' }] })
      return
    }
    sendJson(response, 404, { error: { message: `no route ${request.method} ${url.pathname}` } })
  })
})

await new Promise(resolve => kimi.listen(0, '127.0.0.1', resolve))
const baseURL = `http://127.0.0.1:${kimi.address().port}/v1`

const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'kimi-routes-test-'))
process.env.MOONSHOT_API_KEY = API_KEY

/** The plugin's own listener; it hands every request to the registered route. */
let captured = null
const plugin = http.createServer((request, response) => {
  if (captured === null) {
    response.writeHead(503)
    response.end()
    return
  }
  void captured.handler(request, response)
})
await new Promise(resolve => plugin.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${plugin.address().port}`

const credential = { value: '', writable: true }
/** Captures the JobSpec the plugin registers for a panel submission. */
let startedJob = null
const jobs = {
  start(spec) {
    startedJob = spec
    // Run the producer so its poll loop and settlement are exercised too.
    startedJob.done = spec.run({ append: () => {}, updateProgress: () => {} }).done
    return 'job-1'
  },
}
const services = {
  workingDirectory: { ensure: async () => workspace },
  webServer: {
    register: (route) => { captured = route; return () => { captured = null } },
    getOrigin: () => origin,
  },
  credentials: {
    describe: async () => ({
      configured: credential.value !== '',
      writable: credential.writable,
      source: credential.value === '' ? undefined : 'file',
      masked: credential.value === '' ? undefined : 'sk-…test',
    }),
    set: async (_ref, value) => { credential.value = value },
    unset: async () => { credential.value = '' },
  },
  jobs,
  commands: undefined,
  schedule: undefined,
}

const tools = new Map()
const ctx = {
  get: name => services[name],
  effect: factory => { const dispose = factory(); return () => { dispose?.() } },
  tools: { register: definition => { tools.set(definition.name, definition) } },
}
apply(ctx, {
  apiKeyEnv: 'MOONSHOT_API_KEY',
  baseURL,
  // The test listener is loopback, so no opt-in is needed; this proves the
  // option is accepted and parsed without weakening the default policy.
  allowedHosts: [''],
})

assert.deepEqual([...tools.keys()].sort(), [
  'kimi_batch_cancel',
  'kimi_batch_fetch',
  'kimi_batch_status',
  'kimi_batch_submit',
])
assert.equal(captured?.kind, 'prefix')
assert.equal(captured?.path, '/kimi-batch/api')

/** @param {string} pathname @param {{method?: string, body?: unknown, headers?: Record<string, string>}} [options] */
function call(pathname, options = {}) {
  const { method = 'GET', body, headers = {} } = options
  const payload = body === undefined ? undefined : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1',
      port: plugin.address().port,
      path: pathname,
      method,
      headers: {
        host: `127.0.0.1:${plugin.address().port}`,
        ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }),
        ...headers,
      },
    }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let value
        try {
          value = text === '' ? {} : JSON.parse(text)
        } catch {
          value = { raw: text }
        }
        resolve({ status: response.statusCode, value })
      })
    })
    request.on('error', reject)
    if (payload !== undefined) request.write(payload)
    request.end()
  })
}

const sameOrigin = { origin }

// --- same-origin gate -------------------------------------------------------
assert.equal((await call('/kimi-batch/api/state')).status, 200)
assert.equal(
  (await call('/kimi-batch/api/state', { headers: { host: 'evil.example' } })).status,
  403,
  'a foreign Host header is refused',
)
assert.equal(
  (await call('/kimi-batch/api/state', { headers: { ...sameOrigin, origin: 'null' } })).status,
  403,
  'a sandboxed iframe (Origin: null) is refused',
)
assert.equal(
  (await call('/kimi-batch/api/state', { headers: { ...sameOrigin, origin: 'https://evil.example' } })).status,
  403,
  'a foreign Origin is refused',
)
// The Desktop carrier forwards requests with no Origin at all; DSH's own /api
// fence accepts those on the strength of the Host fence, and so does this one.
assert.equal(
  (await call('/kimi-batch/api/params', { method: 'POST', body: { model: 'kimi-k3' } })).status,
  200,
  'a request without Origin (Desktop carrier) is accepted',
)
assert.equal(
  (await call('/kimi-batch/api/state', { headers: { ...sameOrigin, 'sec-fetch-site': 'cross-site' } })).status,
  403,
  'a cross-site fetch label is refused even when the Origin matches',
)
assert.equal(
  (await call('/kimi-batch/api/state', { headers: { ...sameOrigin, origin: `http://localhost:${plugin.address().port}` } })).status,
  403,
  'an Origin that does not match Host is refused',
)

// --- /submit carries system, model, and the K3-only effort ------------------
{
  const response = await call('/kimi-batch/api/submit', {
    method: 'POST',
    headers: sameOrigin,
    body: {
      prompts: ['第一条提示词', '第二条提示词'],
      system: '你是分类助手',
      model: 'kimi-k3',
      reasoning_effort: 'low',
      max_completion_tokens: 131072,
      completion_window: '3d',
      sessionId: 'session-current',
    },
  })
  assert.equal(response.status, 200)
  assert.equal(response.value.batchId, 'batch-route')
  assert.equal(response.value.total, 2)
  assert.equal(response.value.model, 'kimi-k3')
  assert.equal(response.value.wake, true, 'a named session gets a completion wake')
  assert.equal(startedJob.owner, 'session-current')
  assert.equal(startedJob.kind, 'kimi')
  assert.match(startedJob.label, /batch-route/)

  // The upload is multipart/form-data; the JSONL lines are the part body.
  const lines = uploadedText.split('\n')
    .map(line => line.trim())
    .filter(line => line.startsWith('{'))
    .map(line => JSON.parse(line))
  assert.equal(lines.length, 2)
  for (const line of lines) {
    assert.equal(line.method, 'POST')
    assert.equal(line.url, '/v1/chat/completions')
    assert.equal(line.body.model, 'kimi-k3')
    assert.equal(line.body.reasoning_effort, 'low')
    assert.equal(line.body.max_completion_tokens, 131072)
    assert.deepEqual(line.body.messages.map(message => message.role), ['system', 'user'])
    assert.equal(line.body.messages[0].content, '你是分类助手')
  }
  assert.equal(lines[0].custom_id, 'req-1')
  assert.equal(lines[1].custom_id, 'req-2')
  assert.equal(createdBatch.completion_window, '3d')
  assert.equal(createdBatch.endpoint, '/v1/chat/completions')
}

// --- /submit validation -----------------------------------------------------
{
  const empty = await call('/kimi-batch/api/submit', { method: 'POST', headers: sameOrigin, body: { prompts: [] } })
  assert.equal(empty.status, 400)
  assert.equal(empty.value.code, 'prompts-empty')
  const badModel = await call('/kimi-batch/api/submit', {
    method: 'POST',
    headers: sameOrigin,
    body: { prompts: ['x'], model: 'kimi k3' },
  })
  assert.equal(badModel.status, 400)
  assert.equal(badModel.value.code, 'model-invalid')

  // Without a Session id the panel keeps working, but no wake is promised.
  const anonymous = await call('/kimi-batch/api/submit', {
    method: 'POST',
    headers: sameOrigin,
    body: { prompts: ['x'] },
  })
  assert.equal(anonymous.status, 200)
  assert.equal(anonymous.value.wake, false)
}

// --- /credential ------------------------------------------------------------
{
  assert.equal((await call('/kimi-batch/api/credential', { headers: sameOrigin })).value.configured, false)

  const tooShort = await call('/kimi-batch/api/credential', {
    method: 'POST',
    headers: sameOrigin,
    body: { apiKey: 'short' },
  })
  assert.equal(tooShort.status, 400)
  assert.equal(credential.value, '')

  const saved = await call('/kimi-batch/api/credential', {
    method: 'POST',
    headers: sameOrigin,
    body: { apiKey: 'sk-route-test-1234' },
  })
  assert.equal(saved.status, 200)
  assert.equal(credential.value, 'sk-route-test-1234')
  assert.equal((await call('/kimi-batch/api/credential', { headers: sameOrigin })).value.configured, true)

  credential.writable = false
  const readonly = await call('/kimi-batch/api/credential', {
    method: 'POST',
    headers: sameOrigin,
    body: { apiKey: 'sk-route-test-9999' },
  })
  assert.equal(readonly.status, 403, 'a non-writable source is refused before writing')
  credential.writable = true

  const cleared = await call('/kimi-batch/api/credential', { method: 'DELETE', headers: sameOrigin })
  assert.equal(cleared.status, 200)
  assert.equal(credential.value, '')
}

// --- /params round trip -----------------------------------------------------
{
  const saved = await call('/kimi-batch/api/params', {
    method: 'POST',
    headers: sameOrigin,
    body: { model: 'kimi-k3', reasoning_effort: 'high', max_completion_tokens: 1048576, completion_window: '7d' },
  })
  assert.equal(saved.status, 200)
  const read = await call('/kimi-batch/api/params', { headers: sameOrigin })
  assert.deepEqual(read.value, {
    model: 'kimi-k3',
    reasoning_effort: 'high',
    max_completion_tokens: 1048576,
    completion_window: '7d',
  })
}

// --- /result reports truncation instead of silently cutting rows ------------
{
  const rows = Array.from({ length: 501 }, (_, index) => JSON.stringify({
    custom_id: `row-${index}`,
    response: { status_code: 200, body: { choices: [{ message: { content: `答案 ${index}` }, finish_reason: 'stop' }] } },
    error: null,
  }))
  outputText = `${rows.join('\n')}\n`
  const response = await call('/kimi-batch/api/result', {
    method: 'POST',
    headers: sameOrigin,
    body: { batchId: 'batch-route' },
  })
  assert.equal(response.status, 200)
  assert.equal(response.value.rows.length, 500)
  assert.equal(response.value.truncated, true)
  assert.equal(response.value.rowLimit, 500)
  assert.equal(response.value.ok, 501)

  outputText = `${rows.slice(0, 2).join('\n')}\n`
  const small = await call('/kimi-batch/api/result', {
    method: 'POST',
    headers: sameOrigin,
    body: { batchId: 'batch-route' },
  })
  assert.equal(small.value.rows.length, 2)
  assert.equal(small.value.truncated, false)
}

// --- /cancel validation -----------------------------------------------------
{
  const missing = await call('/kimi-batch/api/cancel', { method: 'POST', headers: sameOrigin, body: {} })
  assert.equal(missing.status, 400)
  assert.equal(missing.value.code, 'batch-id-required')
  const unknown = await call('/kimi-batch/api/nope', { headers: sameOrigin })
  assert.equal(unknown.status, 404)
}

kimi.close()
plugin.close()
await fs.rm(workspace, { recursive: true, force: true })

// Regression: a plugin row that activates before the web stack must still
// register its routes once `webServer` appears. Reading it only through
// `ctx.get` at apply time left every panel request falling through to the SPA
// fallback, which answered 405 to the dialog's save.
{
  const deferred = []
  const scopeWith = (webServer) => ({
    webServer,
    effect: factory => { const dispose = factory(); return () => { dispose?.() } },
  })
  const deferredCtx = {
    effect: factory => { const dispose = factory(); return () => { dispose?.() } },
    tools: { register: () => () => {} },
    get: () => undefined,
    inject: (deps, callback) => {
      if (!deps.includes('webServer')) return
      callback(scopeWith({
        getOrigin: () => 'http://127.0.0.1:1',
        register: (route) => { deferred.push(route); return () => {} },
      }))
    },
  }
  apply(deferredCtx, { apiKeyEnv: 'MOONSHOT_API_KEY', baseURL })
  assert.equal(deferred.length, 1, 'the deferred webServer install registers the route')
  assert.equal(deferred[0].kind, 'prefix')
  assert.equal(deferred[0].path, '/kimi-batch/api')
}

console.log('routes ok')
