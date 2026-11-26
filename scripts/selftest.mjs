/**
 * Offline self-test for the pure batch shaping logic.
 * Run with: node scripts/selftest.mjs
 */

import assert from 'node:assert/strict'

import {
  BATCH_ENDPOINT,
  MODEL,
  buildRequestLine,
  isTerminal,
  normalizeJsonl,
  serializeRequests,
  summarizeResults,
  truncate,
} from '../kimi.js'

assert.equal(MODEL, 'kimi-k3.1-pro')

const line = buildRequestLine({ id: 'a', system: 'sys', prompt: 'hi' }, 0)
assert.equal(line.custom_id, 'a')
assert.equal(line.method, 'POST')
assert.equal(line.url, BATCH_ENDPOINT)
assert.equal(line.body.model, MODEL)
assert.deepEqual(line.body.messages, [
  { role: 'system', content: 'sys' },
  { role: 'user', content: 'hi' },
])

const defaultId = buildRequestLine({ prompt: 'x' }, 4)
assert.equal(defaultId.custom_id, 'req-5')

const tuned = buildRequestLine({ prompt: 'long answer' }, 0, { maxCompletionTokens: 64000, reasoningEffort: 'low' })
assert.equal(tuned.body.max_completion_tokens, 64000)
assert.equal(tuned.body.reasoning_effort, 'low')
assert.equal(buildRequestLine({ prompt: 'x', max_completion_tokens: 1000 }, 0).body.max_completion_tokens, 1000)
assert.equal('max_completion_tokens' in buildRequestLine({ prompt: 'x' }, 0).body, false)

const normalized = normalizeJsonl([
  JSON.stringify({
    custom_id: 'a',
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'kimi-k2.6', temperature: 0.2, top_p: 0.9, n: 2, messages: [{ role: 'user', content: 'x' }] },
  }),
  '',
  JSON.stringify({ custom_id: 'b', body: { messages: [{ role: 'user', content: 'y' }] } }),
].join('\n'))

assert.equal(normalized.length, 2)
assert.equal(normalized[0].body.model, MODEL)
assert.equal('temperature' in normalized[0].body, false)
assert.equal('top_p' in normalized[0].body, false)
assert.equal('n' in normalized[0].body, false)
assert.equal(normalized[1].body.model, MODEL)
assert.equal(normalized[1].url, BATCH_ENDPOINT)

assert.throws(() => normalizeJsonl('', 'x'), /no requests/)
assert.throws(() => normalizeJsonl('{not json}'), /not valid JSON/)
assert.throws(
  () => normalizeJsonl([JSON.stringify({ custom_id: 'a', body: {} }), JSON.stringify({ custom_id: 'a', body: {} })].join('\n')),
  /duplicate custom_id/,
)

const serialized = serializeRequests(normalized)
assert.ok(serialized.endsWith('\n'))
assert.equal(serialized.trim().split('\n').length, 2)

const summary = summarizeResults([
  JSON.stringify({ custom_id: 'a', response: { status_code: 200, body: { choices: [{ message: { content: 'ok' } }] } }, error: null }),
  JSON.stringify({ custom_id: 'b', response: { status_code: 400, body: { error: 'bad' } }, error: 'bad' }),
  JSON.stringify({
    custom_id: 'c',
    response: {
      status_code: 200,
      body: {
        choices: [{ message: { content: '', reasoning_content: 'think'.repeat(100) }, finish_reason: 'length' }],
        usage: { completion_tokens: 16000 },
      },
    },
    error: null,
  }),
  'garbage',
  '',
].join('\n'))
assert.deepEqual(
  { total: summary.total, ok: summary.ok, empty: summary.empty, failed: summary.failed },
  { total: 4, ok: 1, empty: 1, failed: 2 },
)
assert.match(summary.preview[2].text, /finish_reason=length/)
assert.equal(summary.preview.length, 4)

assert.equal(isTerminal('completed'), true)
assert.equal(isTerminal('in_progress'), false)
assert.equal(truncate('abcdef', 3), 'abc…')

console.log('selftest ok')
