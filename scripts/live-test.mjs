/**
 * Live smoke test against the real Kimi Batch API using the installed plugin's
 * own tool bodies. Reads MOONSHOT_API_KEY from the harness credential file,
 * preflights GET /models, then submits, polls, and fetches a 2-request batch.
 *
 * Run from the workspace: node kimi-batch/scripts/live-test.mjs
 */

import { apply } from '../index.js'
import { readKey } from './_key.mjs'

const BASE_URL = 'https://api.moonshot.cn/v1'

const apiKey = await readKey()
process.env.MOONSHOT_API_KEY = apiKey
console.log(`key: ${apiKey.slice(0, 7)}… len ${apiKey.length}`)

// Preflight: does this key reach the model catalog, and is the batch model listed?
{
  const response = await fetch(`${BASE_URL}/models`, { headers: { authorization: `Bearer ${apiKey}` } })
  const text = await response.text()
  console.log(`preflight GET /models -> HTTP ${response.status}`)
  if (!response.ok) {
    console.log(text.slice(0, 600))
    process.exit(1)
  }
  let ids = []
  try {
    const parsed = JSON.parse(text)
    ids = (parsed?.data ?? []).map(entry => entry.id)
  } catch {
    console.log(text.slice(0, 300))
  }
  console.log(`catalog size: ${ids.length}`)
  console.log(`has kimi-k3.1-pro: ${ids.includes('kimi-k3.1-pro')}`)
}

const workspace = process.cwd()
const tools = new Map()
const ctx = {
  get: () => undefined,
  tools: { register: definition => { tools.set(definition.name, definition) } },
  workingDirectory: { ensure: async () => workspace },
}
apply(ctx, { apiKeyEnv: 'MOONSHOT_API_KEY', baseURL: BASE_URL })

const exec = { agent: {}, signal: AbortSignal.timeout(9 * 60 * 1000) }
const call = (name, args) => tools.get(name).execute(args, exec)

console.log('\n--- submit')
const submitted = await call('kimi_batch_submit', {
  requests: [
    { id: 'smoke-1', prompt: '只回复两个字：你好' },
    { id: 'smoke-2', system: '你是一个文本分类助手，只输出分类名。', prompt: '"红烧肉"属于哪一类：科技/生活？' },
  ],
  completion_window: '24h',
})
console.log(JSON.stringify(submitted, null, 2))
console.log(`local JSONL: ${submitted.requestsFile}`)

console.log('\n--- poll')
let batch = null
const deadline = Date.now() + 6 * 60 * 1000
for (;;) {
  const status = await call('kimi_batch_status', { batchId: submitted.batchId })
  batch = status.batches[0]
  console.log(`${new Date().toISOString()}  ${batch.status}  ${batch.completed}/${batch.total}${batch.failed > 0 ? `  failed=${batch.failed}` : ''}`)
  if (['completed', 'failed', 'expired', 'cancelled'].includes(batch.status)) break
  if (Date.now() > deadline) {
    console.log('still running after the local wait budget; stopping the poll loop')
    break
  }
  await new Promise(resolve => setTimeout(resolve, 8000))
}

if (batch?.status === 'completed') {
  console.log('\n--- fetch')
  const fetched = await call('kimi_batch_fetch', { batchId: submitted.batchId })
  console.log(JSON.stringify({ ...fetched, preview: undefined }, null, 2))
  console.log('preview:')
  for (const row of fetched.preview) console.log(`  ${row.customId}: ${row.text}`)
  console.log(`\nfull file: ${fetched.outputFile}`)
} else {
  console.log(`\nbatch ${submitted.batchId} ended as ${batch?.status}; not fetched`)
}
