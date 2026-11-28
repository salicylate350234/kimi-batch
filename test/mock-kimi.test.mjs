/**
 * End-to-end test of the four tools against a local mock of the Kimi Batch API.
 * Uses a stubbed plugin context, so no harness process, credential store, or
 * network egress is involved.
 *
 * Run with: node test/mock-kimi.test.mjs
 */

import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { apply } from '../index.js'

const API_KEY = 'test-key'
const OUTPUT = [
  JSON.stringify({
    custom_id: 'a',
    response: { status_code: 200, body: { choices: [{ message: { content: '答案 A' } }] } },
    error: null,
  }),
  JSON.stringify({
    custom_id: 'b',
    response: { status_code: 400, body: { error: { message: 'bad request' } } },
    error: 'bad request',
  }),
].join('\n') + '\n'

const requests = []
let uploadedText = ''
let createdBatch = null

function json(response, status, value) {
  const body = JSON.stringify(value)
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(body)
}

const server = http.createServer((request, response) => {
  const chunks = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', () => {
    const raw = Buffer.concat(chunks)
    const url = new URL(request.url, 'http://127.0.0.1')
    requests.push({ method: request.method, path: `${url.pathname}${url.search}`, auth: request.headers.authorization, raw })

    if (request.headers.authorization !== `Bearer ${API_KEY}`) {
      json(response, 401, { error: { message: 'bad key' } })
      return
    }
    if (request.method === 'POST' && url.pathname === '/v1/files') {
      uploadedText = raw.toString('utf8')
      json(response, 200, { id: 'file-in', object: 'file', purpose: 'batch', bytes: raw.length })
      return
    }
    if (request.method === 'POST' && url.pathname === '/v1/batches') {
      createdBatch = JSON.parse(raw.toString('utf8'))
      json(response, 200, {
        id: 'batch-1',
        status: 'validating',
        request_counts: { total: 2, completed: 0, failed: 0 },
      })
      return
    }
    if (request.method === 'GET' && url.pathname === '/v1/batches') {
      json(response, 200, {
        data: [{
          id: 'batch-1',
          status: 'completed',
          request_counts: { total: 2, completed: 1, failed: 1 },
          output_file_id: 'file-out',
          error_file_id: 'file-err',
          created_at: 1700000000,
        }],
      })
      return
    }
    if (request.method === 'GET' && url.pathname === '/v1/batches/batch-1') {
      json(response, 200, {
        id: 'batch-1',
        status: 'completed',
        request_counts: { total: 2, completed: 1, failed: 1 },
        output_file_id: 'file-out',
        error_file_id: 'file-err',
        created_at: 1700000000,
      })
      return
    }
    if (request.method === 'POST' && url.pathname === '/v1/batches/batch-1/cancel') {
      json(response, 200, { id: 'batch-1', status: 'cancelling' })
      return
    }
    if (request.method === 'GET' && url.pathname === '/v1/files/file-out/content') {
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.end(OUTPUT)
      return
    }
    if (request.method === 'GET' && url.pathname === '/v1/files/file-err/content') {
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.end('')
      return
    }
    json(response, 404, { error: { message: `no route ${request.method} ${url.pathname}` } })
  })
})

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const baseURL = `http://127.0.0.1:${port}/v1`

const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'kimi-batch-test-'))
process.env.MOONSHOT_API_KEY = API_KEY

/** @type {Map<string, any>} */
const tools = new Map()
const services = {
  workingDirectory: { ensure: async () => workspace },
  credentials: undefined,
  commands: undefined,
  webServer: undefined,
  schedule: undefined,
  jobs: undefined,
}
const ctx = {
  get: name => services[name],
  effect: (factory) => factory(),
  tools: { register: (definition) => { tools.set(definition.name, definition) } },
}
apply(ctx, { apiKeyEnv: 'MOONSHOT_API_KEY', baseURL })

assert.deepEqual([...tools.keys()].sort(), [
  'kimi_batch_cancel',
  'kimi_batch_fetch',
  'kimi_batch_status',
  'kimi_batch_submit',
])

const exec = { agent: {}, signal: new AbortController().signal }
const call = (name, args) => tools.get(name).execute(args, exec)

// 1. Submit compact requests; forbidden sampling keys cannot appear because the
//    body is rebuilt, and the model is forced.
const submitted = await call('kimi_batch_submit', {
  requests: [
    { id: 'a', system: 'sys', prompt: '提问 A' },
    { id: 'b', prompt: '提问 B' },
  ],
  completion_window: '3d',
  max_completion_tokens: 64000,
  reasoning_effort: 'low',
})
assert.equal(submitted.batchId, 'batch-1')
assert.equal(submitted.total, 2)
assert.equal(submitted.model, 'kimi-k3.1-pro')

assert.equal(createdBatch.endpoint, '/v1/chat/completions')
assert.equal(createdBatch.completion_window, '3d')
assert.equal(createdBatch.input_file_id, 'file-in')

assert.match(uploadedText, /purpose/)
assert.match(uploadedText, /batch/)
assert.match(uploadedText, /"model":"kimi-k3\.1-pro"/)
assert.match(uploadedText, /"max_completion_tokens":64000/)
assert.match(uploadedText, /"reasoning_effort":"low"/)
assert.doesNotMatch(uploadedText, /"max_tokens"/)
assert.doesNotMatch(uploadedText, /temperature/)

const saved = await fs.readFile(submitted.requestsFile, 'utf8')
assert.equal(saved.trim().split('\n').length, 2)
assert.match(saved, /"custom_id":"a"/)
assert.match(saved, /"role":"system"/)
assert.ok(submitted.requestsFile.includes(path.join('.dsh', 'kimi-batch')), 'requests JSONL lands under .dsh/kimi-batch')

// 1b. A caller-chosen model reaches every line, and a non-K3 model drops the
//     K3-only thinking field instead of sending an invalid body.
const chosen = await call('kimi_batch_submit', {
  model: 'kimi-k3',
  requests: [{ prompt: '提问 C' }],
  reasoning_effort: 'high',
})
assert.equal(chosen.model, 'kimi-k3')
assert.match(uploadedText, /"model":"kimi-k3"/)
assert.doesNotMatch(uploadedText, /kimi-k3\.1-pro/)
assert.match(uploadedText, /"reasoning_effort":"high"/)

const nonK3 = await call('kimi_batch_submit', {
  model: 'kimi-k2.6',
  requests: [{ prompt: '提问 D' }],
  reasoning_effort: 'max',
})
assert.equal(nonK3.model, 'kimi-k2.6')
assert.match(uploadedText, /"model":"kimi-k2\.6"/)
assert.doesNotMatch(uploadedText, /reasoning_effort/)

// 1c. An invalid model id is an argument error, not an API call.
await assert.rejects(
  () => call('kimi_batch_submit', { model: 'kimi k3', requests: [{ prompt: 'x' }] }),
  /model/,
)

// 1d. The documented K3 ceiling is enforced, not merely documented.
await call('kimi_batch_submit', {
  requests: [{ prompt: '提问 E' }],
  max_completion_tokens: 5_000_000,
})
assert.match(uploadedText, /"max_completion_tokens":1048576/)

// 2. JSONL input path is normalized: model forced, forbidden keys dropped.
const jsonlPath = path.join(workspace, 'input.jsonl')
await fs.writeFile(jsonlPath, JSON.stringify({
  custom_id: 'x',
  method: 'POST',
  url: '/v1/chat/completions',
  body: { model: 'kimi-k2.6', temperature: 0.3, messages: [{ role: 'user', content: 'hi' }] },
}) + '\n', 'utf8')
const fromFile = await call('kimi_batch_submit', { jsonl: 'input.jsonl' })
assert.equal(fromFile.total, 1)
assert.match(uploadedText, /"model":"kimi-k3\.1-pro"/)
assert.doesNotMatch(uploadedText, /kimi-k2\.6/)
assert.doesNotMatch(uploadedText, /temperature/)

// 2b. The chosen model also rewrites a caller-supplied JSONL file.
const fromFileModel = await call('kimi_batch_submit', { jsonl: 'input.jsonl', model: 'kimi-k3' })
assert.equal(fromFileModel.model, 'kimi-k3')
assert.match(uploadedText, /"model":"kimi-k3"/)
assert.doesNotMatch(uploadedText, /kimi-k2\.6/)

// 3. Status by id and as a list.
const one = await call('kimi_batch_status', { batchId: 'batch-1' })
assert.equal(one.batches.length, 1)
assert.equal(one.batches[0].status, 'completed')
assert.equal(one.batches[0].failed, 1)
assert.equal(one.batches[0].outputFileId, 'file-out')

const listed = await call('kimi_batch_status', { limit: 3 })
assert.equal(listed.batches.length, 1)
assert.match(requests.map(r => r.path).join(','), /\/v1\/batches\?limit=3/)

// 4. Fetch downloads results and summarizes them.
const fetched = await call('kimi_batch_fetch', { batchId: 'batch-1' })
assert.equal(fetched.total, 2)
assert.equal(fetched.ok, 1)
assert.equal(fetched.empty, 0)
assert.equal(fetched.failed, 1)
assert.equal(fetched.errorFile, '')
assert.equal(fetched.preview[0].customId, 'a')
assert.equal(await fs.readFile(fetched.outputFile, 'utf8'), OUTPUT)
assert.ok(
  fetched.outputFile.startsWith(path.join(workspace, '.dsh', 'kimi-batch', 'batch-1')),
  'results land under .dsh/kimi-batch/<batchId>',
)

// 5. Cancel reports the status the API returned.
const cancelled = await call('kimi_batch_cancel', { batchId: 'batch-1' })
assert.equal(cancelled.status, 'cancelling')

// 6. Missing key fails with a corrective message rather than a stack trace.
delete process.env.MOONSHOT_API_KEY
await assert.rejects(() => call('kimi_batch_status', { batchId: 'batch-1' }), /Kimi API key not configured/)

server.close()
await fs.rm(workspace, { recursive: true, force: true })
console.log('mock-kimi ok')
