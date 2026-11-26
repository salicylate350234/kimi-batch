/**
 * List recent Kimi batch jobs with local timestamps, so a job submitted in
 * another session can be identified and checked.
 *
 * Run from the workspace: node kimi-batch/scripts/list-jobs.mjs
 */

import { apply } from '../index.js'
import { readKey } from './_key.mjs'

const BASE_URL = 'https://api.moonshot.cn/v1'

process.env.MOONSHOT_API_KEY = await readKey()

const tools = new Map()
apply({
  get: () => undefined,
  tools: { register: definition => { tools.set(definition.name, definition) } },
  workingDirectory: { ensure: async () => process.cwd() },
}, { apiKeyEnv: 'MOONSHOT_API_KEY', baseURL: BASE_URL })

const status = await tools.get('kimi_batch_status').execute(
  { limit: 20 },
  { agent: {}, signal: AbortSignal.timeout(60_000) },
)

const fmt = seconds => new Date(seconds * 1000).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })

console.log(`jobs: ${status.batches.length}`)
for (const batch of status.batches) {
  console.log([
    batch.id,
    fmt(batch.createdAt),
    batch.status,
    `${batch.completed}/${batch.total}`,
    batch.failed > 0 ? `failed=${batch.failed}` : '',
    batch.outputFileId === '' ? '' : `out=${batch.outputFileId}`,
  ].filter(Boolean).join('  '))
}
