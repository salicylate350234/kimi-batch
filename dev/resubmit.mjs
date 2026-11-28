/**
 * Re-submit the input of an existing Kimi batch job: same JSONL, but
 * reasoning_effort=max and no output-token cap.
 *
 * Usage: node dev/resubmit.mjs <sourceBatchId>
 */

import fs from 'node:fs/promises'

import { apply } from '../index.js'
import { BATCH_ENDPOINT, MODEL, serializeRequests } from '../kimi.js'
import { readKey } from './_key.mjs'

const sourceBatchId = process.argv[2]
if (sourceBatchId === undefined) {
  console.error('usage: node resubmit.mjs <sourceBatchId>')
  process.exit(1)
}

process.env.MOONSHOT_API_KEY = await readKey()

const tools = new Map()
apply({
  get: () => undefined,
  tools: { register: definition => { tools.set(definition.name, definition) } },
  workingDirectory: { ensure: async () => process.cwd() },
}, { apiKeyEnv: 'MOONSHOT_API_KEY', baseURL: 'https://api.moonshot.cn/v1' })

const exec = { agent: {}, signal: AbortSignal.timeout(5 * 60 * 1000) }
const call = (name, args) => tools.get(name).execute(args, exec)

// 1. Read the source job to learn its input file.
const source = (await call('kimi_batch_status', { batchId: sourceBatchId })).batches[0]
console.log(`source ${source.id}: ${source.status} ${source.completed}/${source.total}`)

// The list projection does not carry input_file_id, so ask the API directly.
const key = process.env.MOONSHOT_API_KEY
const raw = await fetch(`https://api.moonshot.cn/v1/batches/${encodeURIComponent(sourceBatchId)}`, {
  headers: { authorization: `Bearer ${key}` },
})
if (!raw.ok) {
  console.error(`cannot read batch: HTTP ${raw.status} ${await raw.text()}`)
  process.exit(1)
}
const batch = await raw.json()
const inputFileId = batch.input_file_id
console.log(`input_file_id: ${inputFileId}`)

// 2. Download the original requests.
const fileResponse = await fetch(`https://api.moonshot.cn/v1/files/${encodeURIComponent(inputFileId)}/content`, {
  headers: { authorization: `Bearer ${key}` },
})
if (!fileResponse.ok) {
  console.error(`cannot read input file: HTTP ${fileResponse.status}`)
  process.exit(1)
}
const inputText = await fileResponse.text()
const lines = []
for (const line of inputText.split(/\r?\n/)) {
  if (line.trim() === '') continue
  const parsed = JSON.parse(line)
  const body = { ...parsed.body }
  delete body.max_tokens
  delete body.max_completion_tokens
  body.model = MODEL
  body.reasoning_effort = 'max'
  lines.push({ custom_id: parsed.custom_id, method: 'POST', url: BATCH_ENDPOINT, body })
}
console.log(`requests: ${lines.length}`)
console.log(`body keys: ${JSON.stringify(Object.keys(lines[0].body))}`)
console.log(`prompt chars: ${JSON.stringify(lines[0].body.messages).length}`)

// 3. Upload and create the new job.
const payload = serializeRequests(lines)
const form = new FormData()
form.set('purpose', 'batch')
form.set('file', new Blob([payload], { type: 'application/jsonl' }), 'requests.jsonl')
const uploadedResponse = await fetch('https://api.moonshot.cn/v1/files', {
  method: 'POST',
  headers: { authorization: `Bearer ${key}` },
  body: form,
})
if (!uploadedResponse.ok) {
  console.error(`upload failed: HTTP ${uploadedResponse.status} ${await uploadedResponse.text()}`)
  process.exit(1)
}
const uploaded = await uploadedResponse.json()
const created = await fetch('https://api.moonshot.cn/v1/batches', {
  method: 'POST',
  headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
  body: JSON.stringify({ input_file_id: uploaded.id, endpoint: BATCH_ENDPOINT, completion_window: '24h' }),
})
if (!created.ok) {
  console.error(`batch create failed: HTTP ${created.status} ${await created.text()}`)
  process.exit(1)
}
const job = await created.json()
await fs.mkdir(path.join('.dsh', 'kimi-batch'), { recursive: true })
await fs.writeFile(path.join('.dsh', 'kimi-batch', 'last-resubmit.json'), JSON.stringify({ source: sourceBatchId, batch: job.id, inputFileId }, null, 2))
console.log(JSON.stringify({ newBatchId: job.id, status: job.status, inputFileId: uploaded.id, total: lines.length }, null, 2))
