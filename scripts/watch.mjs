/**
 * Watch one Kimi batch job until it reaches a terminal status, then print the
 * result summary and the first answer.
 *
 * Usage: node kimi-batch/scripts/watch.mjs <batchId> [maxMinutes]
 */

import { apply } from '../index.js'
import { readKey } from './_key.mjs'

const batchId = process.argv[2]
const maxMinutes = Number(process.argv[3] ?? 45)
if (batchId === undefined) {
  console.error('usage: node watch.mjs <batchId> [maxMinutes]')
  process.exit(1)
}

process.env.MOONSHOT_API_KEY = await readKey()

const tools = new Map()
apply({
  get: () => undefined,
  tools: { register: definition => { tools.set(definition.name, definition) } },
  workingDirectory: { ensure: async () => process.cwd() },
}, { apiKeyEnv: 'MOONSHOT_API_KEY', baseURL: 'https://api.moonshot.cn/v1' })

const exec = { agent: {}, signal: AbortSignal.timeout(maxMinutes * 60 * 1000) }
const deadline = Date.now() + maxMinutes * 60 * 1000

for (;;) {
  const job = (await tools.get('kimi_batch_status').execute({ batchId }, exec)).batches[0]
  console.log(`${new Date().toISOString()}  ${job.status}  ${job.completed}/${job.total}${job.failed > 0 ? ` failed=${job.failed}` : ''}`)
  if (['completed', 'failed', 'expired', 'cancelled'].includes(job.status)) {
    if (job.outputFileId !== '') {
      const fetched = await tools.get('kimi_batch_fetch').execute({ batchId }, exec)
      console.log(JSON.stringify({ status: job.status, ok: fetched.ok, empty: fetched.empty, failed: fetched.failed, file: fetched.outputFile }))
      for (const row of fetched.preview) console.log(`--- ${row.customId}\n${row.text.slice(0, 400)}`)
    }
    break
  }
  if (Date.now() > deadline) { console.log('watch budget exhausted; job still running'); process.exit(2) }
  await new Promise(resolve => setTimeout(resolve, 30000))
}
