/**
 * Fetch one Kimi batch job and print its answers.
 * Usage: node kimi-batch/scripts/show-result.mjs <batchId>
 */

import fs from 'node:fs/promises'
import path from 'node:path'

import { apply } from '../index.js'
import { readKey } from './_key.mjs'

const batchId = process.argv[2]
if (batchId === undefined) {
  console.error('usage: node show-result.mjs <batchId>')
  process.exit(1)
}

process.env.MOONSHOT_API_KEY = await readKey()

const tools = new Map()
apply({
  get: () => undefined,
  tools: { register: definition => { tools.set(definition.name, definition) } },
  workingDirectory: { ensure: async () => process.cwd() },
}, { apiKeyEnv: 'MOONSHOT_API_KEY', baseURL: 'https://api.moonshot.cn/v1' })

const exec = { agent: {}, signal: AbortSignal.timeout(120_000) }
const fetched = await tools.get('kimi_batch_fetch').execute({ batchId }, exec)
console.log(JSON.stringify({ ...fetched, preview: undefined }, null, 2))

const text = await fs.readFile(fetched.outputFile, 'utf8')
for (const line of text.split(/\r?\n/)) {
  if (line.trim() === '') continue
  const row = JSON.parse(line)
  const body = row?.response?.body
  const message = body?.choices?.[0]?.message
  console.log(`\n=== ${row.custom_id}  (status ${row?.response?.status_code})`)
  console.log(`model: ${body?.model}   usage: ${JSON.stringify(body?.usage)}`)
  console.log(`reasoning: ${(message?.reasoning_content ?? '').slice(0, 400)}`)
  console.log(`answer: ${message?.content ?? JSON.stringify(row.error)}`)
}
console.log(`\nfile: ${fetched.outputFile}  (${path.basename(fetched.outputFile)})`)
