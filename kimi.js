/**
 * Pure request/result shaping for the Kimi (Moonshot) Batch API.
 *
 * This module has no harness imports and no I/O, so it can be unit-tested with
 * plain Node. The batch model is fixed here: every request body this module
 * emits names `kimi-k3.1-pro`, and batch-forbidden sampling keys are dropped.
 */

/** The only model these tools submit. Batch pricing lists it; highspeed variants are excluded. */
export const MODEL = 'kimi-k3.1-pro'

/** The one endpoint a batch may target. */
export const BATCH_ENDPOINT = '/v1/chat/completions'

/** Accepted completion windows, matching the Kimi Batch API. */
export const COMPLETION_WINDOWS = ['24h', '3d', '7d']

/**
 * Sampling keys the Batch API refuses. They are stripped rather than rejected,
 * so a JSONL authored for the realtime API still uploads.
 */
export const FORBIDDEN_BODY_KEYS = ['temperature', 'top_p', 'n', 'presence_penalty', 'frequency_penalty']

/** Statuses after which a batch never changes again. */
export const TERMINAL_STATUSES = ['completed', 'failed', 'expired', 'cancelled']

/** Upper bound the Batch API accepts for one input file. */
export const MAX_INPUT_BYTES = 100 * 1024 * 1024

/**
 * @param {unknown} status - a batch status string.
 * @returns {boolean} whether the batch has finished.
 */
export function isTerminal(status) {
  return TERMINAL_STATUSES.includes(String(status))
}

/**
 * @param {string} text - any string.
 * @param {number} limit - maximum code points to keep.
 * @returns {string} the text, truncated with an ellipsis when longer.
 */
export function truncate(text, limit) {
  const chars = Array.from(String(text))
  if (chars.length <= limit) return chars.join('')
  return `${chars.slice(0, limit).join('')}…`
}

/**
 * @param {Record<string, unknown>} body - a Chat Completions request body.
 * @returns {Record<string, unknown>} the body without batch-forbidden sampling keys.
 */
export function stripForbiddenKeys(body) {
  const copy = { ...body }
  for (const key of FORBIDDEN_BODY_KEYS) delete copy[key]
  return copy
}

/**
 * Build one batch line from a compact request description.
 * @param {{ id?: string, system?: string, prompt?: string, max_completion_tokens?: number, reasoning_effort?: string }} entry - one caller-supplied request.
 * @param {number} index - zero-based position, used for the default id.
 * @param {{ maxCompletionTokens?: number, reasoningEffort?: string, model?: string }} [options] - defaults applied to every line.
 * @returns {Record<string, unknown>} the JSONL line.
 */
export function buildRequestLine(entry, index, options = {}) {
  const id = typeof entry?.id === 'string' && entry.id.trim() !== '' ? entry.id.trim() : `req-${index + 1}`
  const messages = []
  if (typeof entry?.system === 'string' && entry.system.trim() !== '') {
    messages.push({ role: 'system', content: entry.system })
  }
  messages.push({ role: 'user', content: String(entry?.prompt ?? '') })
  const model = typeof options.model === 'string' && options.model.trim() !== '' ? options.model.trim() : MODEL
  /** @type {Record<string, unknown>} */
  const body = { model, messages }
  const maxTokens = Number(entry?.max_completion_tokens ?? options.maxCompletionTokens)
  if (Number.isFinite(maxTokens) && maxTokens > 0) body.max_completion_tokens = Math.trunc(maxTokens)
  const effort = entry?.reasoning_effort ?? options.reasoningEffort
  if (typeof effort === 'string' && effort.trim() !== '') body.reasoning_effort = effort.trim()
  return {
    custom_id: id,
    method: 'POST',
    url: BATCH_ENDPOINT,
    body,
  }
}

/**
 * Validate and normalize one line of an operator-supplied JSONL file.
 * @param {string} line - raw text of one line.
 * @param {number} index - zero-based line position, for messages.
 * @param {Set<string>} seen - ids already used in this file.
 * @returns {Record<string, unknown>} the normalized line.
 */
export function normalizeLine(line, index, seen) {
  let parsed
  try {
    parsed = JSON.parse(line)
  } catch {
    throw new Error(`line ${index + 1} is not valid JSON`)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`line ${index + 1} must be a JSON object`)
  }
  const body = parsed.body
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error(`line ${index + 1} must carry a "body" object`)
  }
  const rawId = parsed.custom_id ?? parsed.id ?? `req-${index + 1}`
  if (typeof rawId !== 'string' || rawId.trim() === '') {
    throw new Error(`line ${index + 1} must carry a non-empty "custom_id" string`)
  }
  const customId = rawId.trim()
  if (seen.has(customId)) throw new Error(`duplicate custom_id "${customId}"`)
  seen.add(customId)
  return {
    custom_id: customId,
    method: 'POST',
    url: BATCH_ENDPOINT,
    body: { ...stripForbiddenKeys(body), model: MODEL },
  }
}

/**
 * Normalize a whole JSONL document.
 * @param {string} text - the file contents.
 * @returns {Array<Record<string, unknown>>} normalized lines; an empty file is an error.
 */
export function normalizeJsonl(text) {
  const seen = new Set()
  const lines = []
  const raw = String(text).split(/\r?\n/)
  for (let i = 0; i < raw.length; i++) {
    const line = raw[i].trim()
    if (line === '') continue
    lines.push(normalizeLine(line, i, seen))
  }
  if (lines.length === 0) throw new Error('the JSONL input contains no requests')
  return lines
}

/**
 * Serialize batch lines back into JSONL text with a trailing newline.
 * @param {Array<Record<string, unknown>>} lines - normalized lines.
 * @returns {string} the file contents.
 */
export function serializeRequests(lines) {
  return `${lines.map(line => JSON.stringify(line)).join('\n')}\n`
}

/**
 * Summarize one batch result file. A row whose HTTP status is 200 but whose
 * content is empty — usually a thinking model that spent its whole output cap
 * on reasoning and stopped with `finish_reason: "length"` — counts as `empty`,
 * not `failed`, because the request itself succeeded.
 * @param {string} text - the output or error JSONL contents.
 * @returns {{ total: number, ok: number, empty: number, failed: number, preview: Array<{ customId: string, text: string }> }}
 *   counts plus a bounded preview of the first five rows.
 */
export function summarizeResults(text) {
  const summary = { total: 0, ok: 0, empty: 0, failed: 0, preview: [] }
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '') continue
    summary.total += 1
    let data
    try {
      data = JSON.parse(line)
    } catch {
      summary.failed += 1
      if (summary.preview.length < 5) summary.preview.push({ customId: '', text: '[unparseable row]' })
      continue
    }
    const status = Number(data?.response?.status_code ?? 0)
    const choice = data?.response?.body?.choices?.[0]
    const content = choice?.message?.content
    const customId = String(data?.custom_id ?? '')
    if (status === 200 && typeof content === 'string' && content.trim() !== '' && (data?.error ?? null) === null) {
      summary.ok += 1
      if (summary.preview.length < 5) summary.preview.push({ customId, text: truncate(content.trim(), 240) })
      continue
    }
    if (status === 200 && (data?.error ?? null) === null) {
      summary.empty += 1
      if (summary.preview.length < 5) {
        const reasoning = Array.from(String(choice?.message?.reasoning_content ?? '')).length
        summary.preview.push({
          customId,
          text: `[empty answer] finish_reason=${choice?.finish_reason ?? 'unknown'}`
            + `, reasoning ${reasoning} chars, usage ${JSON.stringify(data?.response?.body?.usage ?? {})}`,
        })
      }
      continue
    }
    summary.failed += 1
    if (summary.preview.length < 5) {
      const reason = data?.error ?? data?.response?.body ?? 'no response body'
      summary.preview.push({ customId, text: `[failed] ${truncate(JSON.stringify(reason), 200)}` })
    }
  }
  return summary
}
