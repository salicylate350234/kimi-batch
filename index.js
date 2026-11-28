/**
 * dsh-kimi-batch — Kimi (Moonshot) Batch API tools for DeepSeek Harness.
 *
 * Batch jobs are asynchronous file jobs, not streaming model calls, so this
 * plugin does not register a provider adapter: it registers tools an agent uses
 * to submit a JSONL job, poll it, download its results, or cancel it. One batch
 * carries exactly one model (default `kimi-k3.1-pro`); batch pricing excludes
 * the highspeed variants.
 *
 * The plugin imports nothing outside Node's standard library, so it loads from
 * the profile without resolving harness packages from its own directory.
 * Optional collaborating services are looked up with `ctx.get`, so the plugin
 * still loads in a composition that provides no command registry, credential
 * store, web server, schedule, or job controller.
 *
 * @module dsh-kimi-batch
 */

import fs from 'node:fs/promises'
import path from 'node:path'

import {
  BATCH_ENDPOINT,
  COMPLETION_WINDOWS,
  MAX_INPUT_BYTES,
  MODEL,
  buildRequestLine,
  isTerminal,
  normalizeJsonl,
  serializeRequests,
  summarizeResults,
  truncate,
} from './kimi.js'

/** Cordis plugin name. */
export const name = 'kimi-batch'

/**
 * Services this plugin cannot work without. Everything else — `credentials`,
 * `commands`, `webServer`, `schedule`, `jobs` — is optional and resolved with
 * `ctx.get(...)` at the point of use.
 */
export const inject = ['tools']

/** Endpoint used when the profile sets none. */
const DEFAULT_BASE_URL = 'https://api.moonshot.cn/v1'

/** Workspace-relative directory that receives the JSONL this plugin writes. */
const OUTPUT_DIR = path.join('.dsh', 'kimi-batch')

/** Model ids the Batch API accepts: a single token, one model per batch. */
const MODEL_PATTERN = /^[A-Za-z0-9._:-]+$/

/** Upper bound on rows the panel renders for one result file. */
const RESULT_ROW_LIMIT = 500

/**
 * An argument problem the model can correct by calling again.
 * @param {string} message - what is wrong and what to pass instead.
 * @returns {Error} the failure to throw from a tool body.
 */
function invalidArguments(message) {
  const error = new Error(message)
  error.name = 'ToolArgsError'
  return error
}

/**
 * A route failure that answers with a specific HTTP status instead of the
 * generic upstream-failure code, so the panel can tell a bad request from a
 * Kimi API error. The stable `code` lets the browser half localize the message
 * instead of echoing this Host-side text.
 * @param {number} status - HTTP status to answer with.
 * @param {string} message - fallback text a non-localizing client shows.
 * @param {string} [code] - stable error id the panel translates.
 * @returns {Error} the failure to throw from a route body.
 */
function httpError(status, message, code = '') {
  const error = new Error(message)
  error.status = status
  if (code !== '') error.code = code
  return error
}

/**
 * @param {unknown} value - a candidate number.
 * @param {number} min - inclusive lower bound.
 * @param {number} max - inclusive upper bound.
 * @returns {number} the clamped integer.
 */
function clampInt(value, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return min
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

/**
 * Resolve the API key through the harness credential seam, then the environment.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {string} ref - credential reference such as `MOONSHOT_API_KEY`.
 * @returns {Promise<string>} the secret value.
 */
async function resolveApiKey(ctx, ref) {
  const store = serviceOf(ctx, 'credentials')
  if (store !== undefined && typeof store.resolve === 'function') {
    try {
      const hit = await store.resolve(ref)
      const value = hit?.value
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
    } catch {
      // An unresolvable reference falls through to the environment.
    }
  }
  const fromEnv = process.env[ref]
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  throw invalidArguments(
    `Kimi API key not configured: save "${ref}" in the harness credential store`
    + ' (.credentials.yaml) or export the variable, then retry.',
  )
}

/**
 * Build one Batch API client bound to the profile's endpoint and key reference.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {{ apiKeyEnv: string, baseURL: string }} cfg - resolved plugin config.
 * @returns {{ request: (options: object) => Promise<any> }} the client.
 */
export function createClient(ctx, cfg) {
  const base = String(cfg.baseURL || DEFAULT_BASE_URL).replace(/\/+$/, '')
  const ref = String(cfg.apiKeyEnv || 'MOONSHOT_API_KEY')

  async function request({ method = 'GET', apiPath, json, form, signal, expectText = false }) {
    const apiKey = await resolveApiKey(ctx, ref)
    /** @type {Record<string, string>} */
    const headers = { authorization: `Bearer ${apiKey}` }
    let body
    if (form !== undefined) {
      body = form
    } else if (json !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(json)
    }
    let response
    try {
      response = await fetch(`${base}${apiPath}`, { method, headers, body, signal })
    } catch (error) {
      if (signal?.aborted) throw new Error(`Kimi API ${method} ${apiPath} was cancelled`)
      throw new Error(`Kimi API ${method} ${apiPath} failed: ${error?.message ?? String(error)}`)
    }
    const text = await response.text()
    if (!response.ok) {
      throw new Error(`Kimi API ${method} ${apiPath} returned HTTP ${response.status}: ${truncate(text, 700)}`)
    }
    if (expectText) return text
    if (text.trim() === '') return {}
    try {
      return JSON.parse(text)
    } catch {
      throw new Error(`Kimi API ${method} ${apiPath} returned a non-JSON body: ${truncate(text, 300)}`)
    }
  }

  return { request }
}

/**
 * @param {unknown} batch - one batch object from the API.
 * @returns {{ id: string, status: string, total: number, completed: number, failed: number, outputFileId: string, errorFileId: string, createdAt: number }}
 *   the fields the tools expose.
 */
function mapBatch(batch) {
  const counts = (batch && typeof batch === 'object' && batch.request_counts) || {}
  const text = (value) => (typeof value === 'string' ? value : '')
  return {
    id: String(batch?.id ?? ''),
    status: String(batch?.status ?? 'unknown'),
    total: Number(counts.total ?? 0),
    completed: Number(counts.completed ?? 0),
    failed: Number(counts.failed ?? 0),
    outputFileId: text(batch?.output_file_id),
    errorFileId: text(batch?.error_file_id),
    createdAt: Number(batch?.created_at ?? 0),
  }
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {{ agent?: unknown, signal?: AbortSignal }} exec - tool execution context.
 * @returns {Promise<string>} the calling session's working directory.
 */
/**
 * Resolve the working directory service, preferring the optional lookup and
 * falling back to a directly provided service for embedded callers.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @returns {{ ensure?: (agent: unknown, signal?: AbortSignal) => Promise<string> } | undefined} the service.
 */
function directoryService(ctx) {
  try {
    const viaGet = serviceOf(ctx, 'workingDirectory')
    if (viaGet !== undefined) return viaGet
  } catch {
    // Fall through to the direct property.
  }
  try {
    return ctx.workingDirectory
  } catch {
    return undefined
  }
}

async function workingDir(ctx, exec) {
  try {
    const directory = directoryService(ctx)
    if (exec?.agent !== undefined && typeof directory?.ensure === 'function') {
      return await directory.ensure(exec.agent, exec.signal)
    }
  } catch {
    // Fall back to the host process directory.
  }
  return process.cwd()
}

/**
 * Write one file inside a directory, creating the directory first.
 * @param {string} dir - directory to create.
 * @param {string} fileName - file name inside it.
 * @param {string} content - UTF-8 text to write.
 * @returns {Promise<string>} the created path.
 */
async function writeFile(dir, fileName, content) {
  await fs.mkdir(dir, { recursive: true })
  const file = path.join(dir, fileName)
  await fs.writeFile(file, content, 'utf8')
  return file
}

/** Prefix owning every browser-facing route the panel calls. */
const API_PREFIX = '/kimi-batch/api'

/**
 * @param {import('node:http').ServerResponse} res - response to answer.
 * @param {number} status - HTTP status.
 * @param {unknown} value - JSON body.
 * @returns {void}
 */
function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(body)
}

/**
 * @param {import('node:http').IncomingMessage} req - request to read.
 * @returns {Promise<Record<string, unknown>>} the parsed JSON body.
 */
async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 2 * 1024 * 1024) throw httpError(413, 'request body exceeds 2 MiB', 'body-too-large')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  let value
  try {
    value = JSON.parse(text)
  } catch {
    throw httpError(400, 'request body is not valid JSON', 'body-invalid-json')
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw httpError(400, 'request body must be a JSON object', 'body-not-object')
  }
  return value
}

/**
 * Project one result file into rows the panel renders.
 * @param {string} text - output JSONL contents.
 * @returns {{ rows: Array<Record<string, unknown>>, truncated: boolean }} at most
 *   {@link RESULT_ROW_LIMIT} rows, plus whether the file held more.
 */
function resultRows(text) {
  const rows = []
  let total = 0
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '') continue
    total += 1
    if (rows.length >= RESULT_ROW_LIMIT) continue
    let data
    try {
      data = JSON.parse(line)
    } catch {
      continue
    }
    const choice = data?.response?.body?.choices?.[0]
    const content = typeof choice?.message?.content === 'string' ? choice.message.content : ''
    const reasoningChars = Array.from(String(choice?.message?.reasoning_content ?? '')).length
    rows.push({
      customId: String(data?.custom_id ?? ''),
      statusCode: Number(data?.response?.status_code ?? 0),
      finishReason: String(choice?.finish_reason ?? ''),
      content,
      reasoningChars,
    })
  }
  return { rows, truncated: total > rows.length }
}

/**
 * Parse a `/kimi` command line: leading `--model=`, `--effort=`, `--tokens=`,
 * `--window=` flags (in any order) plus the free-form requirement. Only the
 * flags actually present are returned, so the caller can layer them over the
 * parameters saved from the dialog instead of replacing the whole set.
 * @param {unknown} input - the command's raw input.
 * @returns {{ model?: string, effort?: string, tokens?: number, window?: string, requirement: string }}
 *   the explicit flags plus the requirement text.
 */
function parseKimiInput(input) {
  /** @type {{ model?: string, effort?: string, tokens?: number, window?: string, requirement: string }} */
  const parsed = { requirement: '' }
  const words = String(input ?? '').trim().split(/\s+/).filter(word => word !== '')
  const rest = []
  for (const word of words) {
    const match = /^--(model|effort|tokens|window)=(.+)$/.exec(word)
    if (match === null) {
      rest.push(word)
      continue
    }
    const [, key, value] = match
    if (key === 'model' && MODEL_PATTERN.test(value)) parsed.model = value
    if (key === 'effort' && ['low', 'high', 'max'].includes(value)) parsed.effort = value
    if (key === 'tokens' && Number(value) > 0) parsed.tokens = Math.trunc(Number(value))
    if (key === 'window' && COMPLETION_WINDOWS.includes(value)) parsed.window = value
  }
  parsed.requirement = rest.join(' ').trim()
  return parsed
}

/** Hostnames that always mean "this machine", in the forms a URL can carry. */
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/**
 * @param {unknown} hostname - a URL hostname (IPv6 keeps its brackets).
 * @returns {boolean} whether the hostname names the local machine.
 */
function isLoopbackHostname(hostname) {
  return LOOPBACK_HOSTNAMES.has(String(hostname).toLowerCase())
}

/**
 * @param {unknown} value - a Host header or authority.
 * @returns {string} its hostname, or an empty string when it does not parse.
 */
function hostnameOf(value) {
  try {
    return new URL(`http://${String(value ?? '')}`).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/**
 * Whether one request may reach these routes.
 *
 * These routes carry this plugin's own credential store, so they follow the
 * same fence DSH puts in front of its `/api` transport
 * (`dsh-client-connection`'s `api-request-trust`): the Host header must name
 * this machine (or a host the profile explicitly allows), a request labelled
 * cross-site is refused, and an Origin that is present must name this exact
 * authority. An **absent** Origin is accepted — a browser read over plain HTTP
 * carries no browser markers, and the Desktop carrier forwards requests without
 * one; the Host fence above already bound those requests, and it is the header
 * a rebound page cannot forge. The opaque `null` origin (sandboxed iframe, file:
 * page) fails to parse and is refused.
 * @param {import('node:http').IncomingMessage} req - the request to judge.
 * @param {{ allowedHosts?: string[], advertised?: string }} policy - host policy.
 * @returns {boolean} whether the request may be answered.
 */
function requestAllowed(req, policy) {
  const rawHost = typeof req.headers.host === 'string' ? req.headers.host : ''
  if (rawHost === '') return false
  const hostname = hostnameOf(rawHost)
  if (hostname === '') return false
  const advertisedHostname = hostnameOf(policy.advertised)
  const declared = Array.isArray(policy.allowedHosts) ? policy.allowedHosts : []
  const hostKnown = isLoopbackHostname(hostname)
    || (advertisedHostname !== '' && hostname === advertisedHostname)
    || declared.some(entry => hostnameOf(entry) === hostname)
  if (!hostKnown) return false

  if (req.headers['sec-fetch-site'] === 'cross-site') return false

  const origin = req.headers.origin
  if (origin === undefined) return true
  let originUrl
  try {
    originUrl = new URL(String(origin))
  } catch {
    return false
  }
  const scheme = originUrl.protocol === 'https:'
    ? 'https:'
    : originUrl.protocol === 'http:' ? 'http:' : undefined
  if (scheme === undefined) return false
  let hostUrl
  try {
    hostUrl = new URL(`${scheme}//${rawHost}`)
  } catch {
    return false
  }
  return originUrl.host.toLowerCase() === hostUrl.host.toLowerCase()
}

/**
 * Register the browser-facing routes the Kimi batch panel polls and calls.
 * Every route is same-origin only (see {@link requestAllowed}); a page this
 * server did not serve never reaches the credential store, job list, or submit
 * path.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {{ request: (options: object) => Promise<any> }} client - Batch API client.
 * @returns {void}
 */
/**
 * Resolve one optional Service from a context: an injected scope exposes it as
 * a property, a plain plugin context needs the optional `get` lookup.
 * @param {import('@deepseek-ai/cordis').Context} ctx - context to read from.
 * @param {string} name - service key.
 * @returns {any} the service, or undefined when this context cannot see it.
 */
function serviceOf(ctx, name) {
  try {
    const direct = ctx[name]
    if (direct !== undefined) return direct
  } catch {
    // An undeclared property throws; the lookup below is the supported path.
  }
  try {
    return typeof ctx.get === 'function' ? ctx.get(name) : undefined
  } catch {
    return undefined
  }
}

function registerApi(ctx, webServer, client, cfg, hooks = {}) {
  if (webServer === undefined || typeof webServer.register !== 'function') return false
  const keyRef = cfg.apiKeyEnv
  /** Host policy: loopback, whatever the server advertises, plus profile opt-ins. */
  const policy = {
    allowedHosts: Array.isArray(cfg.allowedHosts) ? cfg.allowedHosts : [],
    advertised: (() => {
      try {
        return webServer.getOrigin()
      } catch {
        return ''
      }
    })(),
  }

  const handler = async (req, res) => {
    if (!requestAllowed(req, policy)) {
      // Echo the facts the fence judged: the client already sent them, and a
      // rejected request is much easier to diagnose than a bare 403.
      sendJson(res, 403, {
        error: 'forbidden: this route answers same-origin requests only',
        code: 'forbidden',
        host: String(req.headers.host ?? ''),
        origin: req.headers.origin === undefined ? 'absent' : String(req.headers.origin),
        site: req.headers['sec-fetch-site'] === undefined ? 'absent' : String(req.headers['sec-fetch-site']),
      })
      return
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'cache-control': 'no-store' })
      res.end()
      return
    }
    const url = new URL(req.url ?? '/', 'http://localhost')
    const route = url.pathname.slice(API_PREFIX.length)
    try {
      if (route === '/credential') {
        const store = serviceOf(ctx, 'credentials')
        if (store === undefined || typeof store.describe !== 'function') {
          sendJson(res, 200, { supported: false, configured: false, writable: false, source: '', masked: '', ref: keyRef })
          return
        }
        if (req.method === 'GET') {
          let info = {}
          try {
            info = (await store.describe(keyRef)) ?? {}
          } catch {
            info = {}
          }
          sendJson(res, 200, {
            supported: true,
            configured: Boolean(info.configured),
            source: String(info.source ?? ''),
            masked: String(info.masked ?? ''),
            writable: Boolean(info.writable),
            ref: keyRef,
          })
          return
        }
        if (req.method === 'POST' || req.method === 'DELETE') {
          const method = req.method === 'POST' ? 'set' : 'unset'
          if (typeof store[method] !== 'function') {
            throw httpError(503, `当前凭据提供方不支持 ${method === 'set' ? '写入' : '清除'} ${keyRef}`, 'credential-unsupported')
          }
          let info = {}
          try {
            info = (await store.describe(keyRef)) ?? {}
          } catch {
            info = {}
          }
          if (info.writable === false) {
            throw httpError(403, `凭据 ${keyRef} 当前来源不可写（${String(info.source ?? 'unknown')}）`, 'credential-readonly')
          }
          if (req.method === 'DELETE') {
            await store.unset(keyRef)
            sendJson(res, 200, { cleared: true })
            return
          }
          const body = await readJsonBody(req)
          const value = String(body.apiKey ?? '').trim()
          // Printable ASCII without spaces: every provider key this plugin
          // serves has that shape, and it rejects pasted line breaks or labels.
          if (!/^[!-~]{10,}$/.test(value)) {
            throw httpError(400, 'API Key 格式不正确：应为不含空格的可打印字符，长度至少 10', 'credential-format')
          }
          await store.set(keyRef, value)
          sendJson(res, 200, { saved: true })
          return
        }
        sendJson(res, 405, { error: '不支持的方法' })
        return
      }
      if (route === '/test' && (req.method === 'POST' || req.method === 'GET')) {
        const started = Date.now()
        try {
          const list = await client.request({ apiPath: '/models' })
          const ids = (Array.isArray(list?.data) ? list.data : [])
            .map(entry => String(entry?.id ?? ''))
            .filter(id => id !== '')
          sendJson(res, 200, { ok: true, latencyMs: Date.now() - started, models: ids })
        } catch (error) {
          sendJson(res, 200, { ok: false, latencyMs: Date.now() - started, error: error?.message ?? String(error) })
        }
        return
      }
      if (route === '/params') {
        if (req.method === 'GET') {
          sendJson(res, 200, {
            model: hooks.commandParams?.model ?? MODEL,
            reasoning_effort: hooks.commandParams?.effort ?? 'max',
            max_completion_tokens: hooks.commandParams?.tokens ?? 0,
            completion_window: hooks.commandParams?.window ?? '24h',
          })
          return
        }
        if (req.method === 'POST') {
          const body = await readJsonBody(req)
          const stored = hooks.commandParams
          if (stored === undefined) throw httpError(503, '参数存储不可用', 'params-unavailable')
          if (typeof body.model === 'string' && MODEL_PATTERN.test(body.model.trim())) stored.model = body.model.trim()
          if (typeof body.reasoning_effort === 'string' && ['low', 'high', 'max'].includes(body.reasoning_effort)) {
            stored.effort = body.reasoning_effort
          }
          const tokens = Number(body.max_completion_tokens)
          stored.tokens = Number.isFinite(tokens) && tokens > 0 ? Math.trunc(tokens) : undefined
          if (typeof body.completion_window === 'string' && COMPLETION_WINDOWS.includes(body.completion_window)) {
            stored.window = body.completion_window
          }
          sendJson(res, 200, {
            saved: true,
            model: stored.model,
            reasoning_effort: stored.effort,
            max_completion_tokens: stored.tokens ?? 0,
            completion_window: stored.window,
          })
          return
        }
      }
      if (route === '/state' && req.method === 'GET') {
        const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit') ?? 20) || 20))
        const list = await client.request({ apiPath: `/batches?limit=${limit}` })
        const data = Array.isArray(list?.data) ? list.data : []
        sendJson(res, 200, { jobs: data.map(mapBatch), now: Date.now() })
        return
      }
      if (route === '/models' && req.method === 'GET') {
        const list = await client.request({ apiPath: '/models' })
        const data = Array.isArray(list?.data) ? list.data : []
        sendJson(res, 200, {
          models: data
            .map(entry => String(entry?.id ?? ''))
            .filter(id => id !== ''),
          default: MODEL,
        })
        return
      }
      if (route === '/submit' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const prompts = Array.isArray(body.prompts) ? body.prompts.map(value => String(value)).filter(value => value.trim() !== '') : []
        if (prompts.length === 0) throw httpError(400, 'prompts must contain at least one non-empty line', 'prompts-empty')
        const requested = typeof body.model === 'string' ? body.model.trim() : ''
        if (requested !== '' && !MODEL_PATTERN.test(requested)) {
          throw httpError(400, `invalid model id "${requested}"`, 'model-invalid')
        }
        const model = requested === '' ? MODEL : requested
        // The panel's single system prompt applies to every request in the batch.
        const system = typeof body.system === 'string' && body.system.trim() !== '' ? body.system : undefined
        const maxTokens = Number(body.max_completion_tokens)
        const effort = typeof body.reasoning_effort === 'string' ? body.reasoning_effort : undefined
        const lines = prompts.map((prompt, index) => buildRequestLine({ prompt, system }, index, {
          maxCompletionTokens: Number.isFinite(maxTokens) && maxTokens > 0 ? Math.trunc(maxTokens) : undefined,
          reasoningEffort: effort,
          model,
        }))
        const payload = serializeRequests(lines)
        if (Buffer.byteLength(payload, 'utf8') > MAX_INPUT_BYTES) {
          throw httpError(413, 'input exceeds the 100 MiB Batch API limit', 'input-too-large')
        }
        const form = new FormData()
        form.set('purpose', 'batch')
        form.set('file', new Blob([payload], { type: 'application/jsonl' }), 'requests.jsonl')
        const uploaded = await client.request({ method: 'POST', apiPath: '/files', form })
        const fileId = typeof uploaded?.id === 'string' ? uploaded.id : ''
        if (fileId === '') throw new Error('file upload returned no file id')
        const window = typeof body.completion_window === 'string' && COMPLETION_WINDOWS.includes(body.completion_window)
          ? body.completion_window
          : '24h'
        const batch = await client.request({
          method: 'POST',
          apiPath: '/batches',
          json: { input_file_id: fileId, endpoint: BATCH_ENDPOINT, completion_window: window },
        })
        // The panel submits on behalf of the Session it is showing; when the
        // client could name it, its completion wakes that Session like any
        // tool submission does.
        const wakeSession = typeof body.sessionId === 'string' ? body.sessionId.trim().slice(0, 200) : ''
        const batchId = String(batch?.id ?? '')
        const wake = typeof hooks.trackBatch === 'function' ? hooks.trackBatch(batchId, wakeSession) : false
        sendJson(res, 200, { batchId, total: lines.length, model, wake })
        return
      }
      if (route === '/result' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const batchId = String(body.batchId ?? '').trim()
        if (batchId === '') throw httpError(400, 'batchId is required', 'batch-id-required')
        const batch = mapBatch(await client.request({ apiPath: `/batches/${encodeURIComponent(batchId)}` }))
        if (batch.outputFileId === '') {
          sendJson(res, 200, {
            batchId, status: batch.status, rows: [], truncated: false, rowLimit: RESULT_ROW_LIMIT,
            ok: 0, empty: 0, failed: 0,
          })
          return
        }
        const text = await client.request({
          apiPath: `/files/${encodeURIComponent(batch.outputFileId)}/content`,
          expectText: true,
        })
        const summary = summarizeResults(text)
        const projected = resultRows(text)
        sendJson(res, 200, {
          batchId,
          status: batch.status,
          rows: projected.rows,
          truncated: projected.truncated,
          rowLimit: RESULT_ROW_LIMIT,
          ok: summary.ok,
          empty: summary.empty,
          failed: summary.failed,
        })
        return
      }
      if (route === '/cancel' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const batchId = String(body.batchId ?? '').trim()
        if (batchId === '') throw httpError(400, 'batchId is required', 'batch-id-required')
        const batch = await client.request({ method: 'POST', apiPath: `/batches/${encodeURIComponent(batchId)}/cancel` })
        sendJson(res, 200, { batchId, status: String(batch?.status ?? 'unknown') })
        return
      }
      sendJson(res, 404, { error: `no route ${req.method} ${url.pathname}` })
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 502
      const code = typeof error?.code === 'string' && error.code !== ''
        ? error.code
        : (status === 502 ? 'upstream' : '')
      sendJson(res, status, {
        error: error?.message ?? String(error),
        ...(code === '' ? {} : { code }),
      })
    }
  }

  ctx.effect(() => webServer.register({ kind: 'prefix', path: API_PREFIX, handler }))
  return true
}

/**
 * Register the Kimi batch tools.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {{ apiKeyEnv?: string, baseURL?: string, allowedHosts?: string[] }} [config] - bundle configuration.
 * @returns {void}
 */
export function apply(ctx, config = {}) {
  const cfg = {
    apiKeyEnv: typeof config.apiKeyEnv === 'string' && config.apiKeyEnv.trim() !== ''
      ? config.apiKeyEnv.trim()
      : 'MOONSHOT_API_KEY',
    baseURL: typeof config.baseURL === 'string' && config.baseURL.trim() !== ''
      ? config.baseURL.trim()
      : DEFAULT_BASE_URL,
    // Extra hostnames the panel's same-origin routes accept, for a reverse
    // proxy or tunnel that reaches this GUI under another name.
    allowedHosts: Array.isArray(config.allowedHosts)
      ? config.allowedHosts.filter(entry => typeof entry === 'string' && entry.trim() !== '')
      : [],
  }
  const client = createClient(ctx, cfg)

  /** Batches waiting for a completion wake, keyed by batch id. */
  const wakeQueue = new Map()
  let wakeTimer = null

  /**
   * Deliver one instruction to a session through the schedule service, which is
   * the supported way to wake an idle agent with a user-role message.
   * @param {string} sessionId - destination session.
   * @param {string} title - task title.
   * @param {string} prompt - instruction delivered to the model.
   * @returns {Promise<boolean>} whether the task was armed.
   */
  async function scheduleOnce(sessionId, title, prompt) {
    const schedule = serviceOf(ctx, 'schedule')
    if (schedule === undefined || typeof schedule.create !== 'function') return false
    try {
      await schedule.create({
        title,
        prompt,
        timing: { kind: 'after', after_seconds: 1 },
        target: { kind: 'session', sessionId },
      }, sessionId)
      return true
    } catch {
      return false
    }
  }

  /** Wake every tracked session whose batch reached a terminal status. */
  async function flushWakeQueue() {
    for (const [batchId, sessionId] of [...wakeQueue]) {
      let batch
      try {
        batch = mapBatch(await client.request({ apiPath: `/batches/${encodeURIComponent(batchId)}` }))
      } catch {
        continue
      }
      if (!isTerminal(batch.status)) continue
      wakeQueue.delete(batchId)
      await scheduleOnce(
        sessionId,
        `Kimi 批任务 ${batch.status}`,
        `[KIMI BATCH] 批任务 ${batchId} 已结束：状态 ${batch.status}，`
        + `${batch.completed}/${batch.total} 完成${batch.failed > 0 ? `，失败 ${batch.failed}` : ''}。\n`
        + `请调用 kimi_batch_fetch({ batchId: "${batchId}" }) 取回结果，并用中文给出简明结论。`,
      )
    }
    if (wakeQueue.size === 0 && wakeTimer !== null) {
      clearInterval(wakeTimer)
      wakeTimer = null
    }
  }

  /**
   * Register the wait for one batch as a background job. When it settles the
   * shipped job controller delivers an in-session completion notice, which
   * wakes the owning model without polling or a scheduled reminder.
   * @param {string} sessionId - owning session.
   * @param {string} batchId - batch to watch.
   * @returns {boolean} whether the job was registered.
   */
  function startBatchJob(sessionId, batchId) {
    const jobs = serviceOf(ctx, 'jobs')
    if (jobs === undefined || typeof jobs.start !== 'function') return false
    try {
      jobs.start({
        kind: 'kimi',
        label: `Kimi 批任务 ${batchId}`,
        owner: sessionId,
        run: (job) => {
          let settled = false
          /** @type {(outcome: Record<string, unknown>) => void} */
          let notify = () => {}
          const done = new Promise(resolve => { notify = resolve })
          const controller = new AbortController()
          /**
           * Settle once: releases the caller and stops the poll loop's pending
           * sleep or fetch. Without the abort a kill left the loop running until
           * the batch reached a terminal status, which can be a day later.
           */
          const finish = (outcome) => {
            if (settled) return
            settled = true
            controller.abort()
            notify(outcome)
          }
          /**
           * Sleep that wakes early on settle and never holds the process open.
           * The abort listener is removed when the timer fires so a long batch
           * does not accumulate one per poll.
           */
          const pause = (ms) => new Promise((resolve) => {
            let finished = false
            const release = () => {
              if (finished) return
              finished = true
              clearTimeout(timer)
              controller.signal.removeEventListener('abort', release)
              resolve()
            }
            const timer = setTimeout(release, ms)
            timer.unref?.()
            controller.signal.addEventListener('abort', release, { once: true })
          })
          void (async () => {
            try {
              while (!settled) {
                let batch
                try {
                  batch = mapBatch(await client.request({
                    apiPath: `/batches/${encodeURIComponent(batchId)}`,
                    signal: controller.signal,
                  }))
                } catch {
                  if (settled) return
                  await pause(20000)
                  continue
                }
                if (settled) return
                job.updateProgress(`${batch.status} ${batch.completed}/${batch.total}`)
                if (isTerminal(batch.status)) {
                  job.append(`批任务 ${batchId} 已 ${batch.status}：${batch.completed}/${batch.total} 完成`
                    + `${batch.failed > 0 ? `，失败 ${batch.failed}` : ''}。请用 kimi_batch_fetch 取回并汇总。\n`)
                  finish({
                    status: 'completed',
                    result: `批任务 ${batchId} 已 ${batch.status}：${batch.completed}/${batch.total} 完成`
                      + `${batch.failed > 0 ? `，失败 ${batch.failed}` : ''}。请用 kimi_batch_fetch({ batchId: "${batchId}" }) 取回并汇总。`,
                  })
                  return
                }
                await pause(15000)
              }
            } catch (error) {
              if (!settled) finish({ status: 'failed', detail: error?.message ?? String(error) })
            }
          })()
          return {
            cancel: (reason) => finish({ status: 'killed', detail: reason ?? 'cancelled by the user' }),
            done,
          }
        },
      })
      return true
    } catch {
      return false
    }
  }

  /**
   * Remember that a batch belongs to a session, so its completion wakes it.
   * Prefers a background job; falls back to a scheduled reminder when the
   * composition provides no job controller but does provide the schedule
   * service. Without either channel the wait is not tracked and the caller is
   * told honestly, rather than being promised a wake that cannot arrive.
   * @param {string} batchId - created batch.
   * @param {string} sessionId - owning session, when known.
   * @returns {boolean} whether a completion notice can reach that session.
   */
  function trackBatch(batchId, sessionId) {
    if (typeof batchId !== 'string' || batchId === '') return false
    if (typeof sessionId !== 'string' || sessionId === '') return false
    if (startBatchJob(sessionId, batchId)) return true
    if (serviceOf(ctx, 'schedule') === undefined) return false
    wakeQueue.set(batchId, sessionId)
    if (wakeTimer === null) {
      wakeTimer = setInterval(() => { void flushWakeQueue() }, 30000)
      wakeTimer.unref?.()
    }
    return true
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      if (wakeTimer !== null) clearInterval(wakeTimer)
      wakeTimer = null
    })
  }

  /** Parameters saved from the dialog; `/kimi` lines without flags use them. */
  const commandParams = { model: MODEL, effort: 'max', tokens: undefined, window: '24h' }

  /**
   * Install the panel routes once a browser-facing server exists. A plugin that
   * activates early — a small `inject` set makes that likely — runs before the
   * web stack provides `webServer`, and `ctx.get` cannot recover on its own, so
   * the deferred `ctx.inject` below is what actually makes the routes appear.
   */
  let apiInstalled = false
  const installApi = (scope) => {
    if (apiInstalled) return
    apiInstalled = registerApi(scope, serviceOf(scope, 'webServer'), client, cfg, {
      scheduleOnce, commandParams, trackBatch,
    })
  }
  installApi(ctx)
  if (!apiInstalled && typeof ctx.inject === 'function') ctx.inject(['webServer'], installApi)

  /** The Host command row, installed the same way for the same reason. */
  let commandInstalled = false
  const installCommands = (scope) => {
    if (commandInstalled) return
    const commands = serviceOf(scope, 'commands')
    if (commands === undefined || typeof commands.register !== 'function') return
    commandInstalled = true
    commands.register({
      name: 'kimi',
      // Host command copy is a single string with no locale dimension, so it
      // carries both languages instead of guessing the reader's.
      description: '提交 Kimi 批任务 / Submit a Kimi batch job',
      input: { hint: '<要做什么 / what to do>' },
      handler: async ({ agent, rawInput }) => {
        const sessionId = agent?.session?.id
        if (typeof sessionId !== 'string' || sessionId === '') {
          return { kind: 'error', text: '当前会话不可用，无法把任务交给模型' }
        }
        const explicit = parseKimiInput(rawInput)
        // Flags on the line win; everything the user left out keeps the value
        // saved from the dialog instead of snapping back to a hard default.
        const parsed = {
          model: explicit.model ?? commandParams.model,
          effort: explicit.effort ?? commandParams.effort,
          tokens: explicit.tokens ?? commandParams.tokens,
          window: explicit.window ?? commandParams.window,
          requirement: explicit.requirement,
        }
        const instruction = [
          '[KIMI BATCH] 用户通过 /kimi 命令提出了批任务需求，提示词由你根据对话上下文和这条需求撰写。',
          parsed.requirement === '' ? '用户需求：未填写，请按当前对话上下文自行判断。' : `用户需求：${parsed.requirement}`,
          `参数（用户设定，不要改）：模型 ${parsed.model}；思考强度 ${parsed.effort}；`
          + `最大输出token ${parsed.tokens ?? '不设置'}；截止时间 ${parsed.window}。`,
          '请据此调用 kimi_batch_submit：requests 由你决定，并带上同样的 model / reasoning_effort / '
          + 'max_completion_tokens / completion_window。一个批次只能用一个模型。',
          '提交后只回报 batch id 和条数，不要等待完成——任务结束时会自动收到通知。',
        ].join('\n')
        const armed = await scheduleOnce(sessionId, 'Kimi 批任务提交', instruction)
        if (!armed) return { kind: 'error', text: '没有可用的定时投递服务，无法把请求交给模型' }
        return {
          kind: 'success',
          text: `已交给模型：${parsed.model} · 思考 ${parsed.effort} · 输出 ${parsed.tokens ?? '默认'} · ${parsed.window}`,
        }
      },
    })
  }
  installCommands(ctx)
  if (!commandInstalled && typeof ctx.inject === 'function') ctx.inject(['commands'], installCommands)

  ctx.tools.register({
    name: 'kimi_batch_submit',
    description:
      'Upload one JSONL job to the Kimi Batch API and create the batch. Batch jobs are asynchronous and '
      + `finish later, and one batch carries exactly one model (default ${MODEL}). Build the file from `
      + '`requests`, or upload an existing `jsonl` file, which is normalized: `model` is written over every '
      + 'line, batch-forbidden sampling keys are dropped, and ids must be unique. Returns the batch id for '
      + 'the status and fetch tools.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        requests: {
          type: 'array',
          description: 'Compact requests to batch. Omit when `jsonl` supplies the file.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['prompt'],
            properties: {
              id: { type: 'string', description: 'Unique custom_id; defaults to req-1, req-2, … Must be unique in the file.' },
              system: { type: 'string', description: 'System prompt for this request.' },
              prompt: { type: 'string', description: 'User message for this request.' },
            },
          },
        },
        jsonl: {
          type: 'string',
          description: 'Path to an existing .jsonl file, relative to the working directory. Each line needs custom_id, method, url, and body.',
        },
        model: {
          type: 'string',
          description: `Model every request in this batch names; defaults to ${MODEL}. It must be listed under Kimi batch pricing (for example ${MODEL} or kimi-k3); highspeed variants are not batch-priced.`,
        },
        max_completion_tokens: {
          type: 'integer',
          description: 'Output cap for every request built from `requests`. Omit to use the model default (131072 for K3); values are clamped to the documented ceiling of 1048576. A thinking model that reaches the cap returns empty content with finish_reason "length".',
        },
        reasoning_effort: {
          type: 'string',
          enum: ['low', 'high', 'max'],
          description: 'Reasoning strength for every request built from `requests`. Defaults to the model default (max). Only the K3 series accepts it; other models drop it.',
        },
        completion_window: {
          type: 'string',
          enum: [...COMPLETION_WINDOWS],
          description: 'How long the batch may run before it expires (the API accepts 12h–7d; these are its presets). Defaults to 24h; larger windows raise completion odds for big jobs.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['batchId', 'status', 'total', 'requestsFile', 'model'],
        properties: {
          batchId: { type: 'string', description: 'Created batch id.' },
          status: { type: 'string', description: 'Status reported at creation, usually validating.' },
          total: { type: 'integer', description: 'Number of requests uploaded.' },
          requestsFile: { type: 'string', description: 'Absolute path of the normalized JSONL that was uploaded.' },
          model: { type: 'string', description: 'Model every request in this batch names.' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Kimi batch ${value.batchId} created (${value.status}): ${value.total} request(s) for ${value.model}.\n`
          + `Normalized JSONL: ${value.requestsFile}`,
      }],
    },
    async execute(args, exec) {
      const hasRequests = Array.isArray(args?.requests) && args.requests.length > 0
      const hasJsonl = typeof args?.jsonl === 'string' && args.jsonl.trim() !== ''
      if (hasRequests && hasJsonl) throw invalidArguments('pass either `requests` or `jsonl`, not both')
      if (!hasRequests && !hasJsonl) throw invalidArguments('pass `requests` or `jsonl`')

      const requested = typeof args?.model === 'string' ? args.model.trim() : ''
      if (requested !== '' && !MODEL_PATTERN.test(requested)) {
        throw invalidArguments(`\`model\` must be one model id such as "${MODEL}"`)
      }
      // One batch carries exactly one model; `buildRequestLine` and
      // `normalizeJsonl` write this value over whatever a line carried.
      const model = requested === '' ? MODEL : requested

      const cwd = await workingDir(ctx, exec)
      /** @type {Array<Record<string, unknown>>} */
      let lines
      if (hasRequests) {
        const maxCompletionTokens = Number.isFinite(Number(args.max_completion_tokens)) && Number(args.max_completion_tokens) > 0
          ? Math.trunc(Number(args.max_completion_tokens))
          : undefined
        const reasoningEffort = typeof args.reasoning_effort === 'string' ? args.reasoning_effort : undefined
        const seen = new Set()
        lines = args.requests.map((entry, index) => {
          const line = buildRequestLine(entry, index, { maxCompletionTokens, reasoningEffort, model })
          const id = line.custom_id
          if (seen.has(id)) throw invalidArguments(`duplicate request id "${id}"`)
          seen.add(id)
          return line
        })
      } else {
        const file = path.resolve(cwd, args.jsonl.trim())
        let text
        try {
          text = await fs.readFile(file, 'utf8')
        } catch (error) {
          throw invalidArguments(`cannot read ${file}: ${error?.message ?? String(error)}`)
        }
        lines = normalizeJsonl(text, model)
      }

      const payload = serializeRequests(lines)
      const bytes = Buffer.byteLength(payload, 'utf8')
      if (bytes > MAX_INPUT_BYTES) {
        throw invalidArguments(`input is ${bytes} bytes; the Batch API limit is ${MAX_INPUT_BYTES} bytes per file`)
      }

      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const requestsFile = await writeFile(path.join(cwd, OUTPUT_DIR), `${stamp}-requests.jsonl`, payload)

      const form = new FormData()
      form.set('purpose', 'batch')
      form.set('file', new Blob([payload], { type: 'application/jsonl' }), 'requests.jsonl')
      const uploaded = await client.request({ method: 'POST', apiPath: '/files', form, signal: exec.signal })
      const fileId = typeof uploaded?.id === 'string' ? uploaded.id : ''
      if (fileId === '') throw new Error('Kimi file upload returned no file id')

      const window = typeof args.completion_window === 'string' && COMPLETION_WINDOWS.includes(args.completion_window)
        ? args.completion_window
        : '24h'
      const batch = await client.request({
        method: 'POST',
        apiPath: '/batches',
        json: { input_file_id: fileId, endpoint: BATCH_ENDPOINT, completion_window: window },
        signal: exec.signal,
      })
      const batchId = typeof batch?.id === 'string' ? batch.id : ''
      if (batchId === '') throw new Error('Kimi batch creation returned no batch id')
      trackBatch(batchId, exec.agent?.session?.id)

      return {
        batchId,
        status: String(batch?.status ?? 'unknown'),
        total: lines.length,
        requestsFile,
        model,
      }
    },
  })

  ctx.tools.register({
    name: 'kimi_batch_status',
    description:
      'Read one Kimi batch job by id, or list recent jobs when no id is given. Optionally wait a few '
      + 'seconds for a terminal status; a 24h job is polled in a later turn instead.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        batchId: { type: 'string', description: 'Batch id to read. Omit to list recent batches.' },
        limit: { type: 'integer', description: 'How many recent batches to list when no id is given, 1-20. Defaults to 5.' },
        waitSeconds: { type: 'integer', description: 'Seconds to wait for a terminal status, 0-55. Defaults to 0.' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['batches'],
        properties: {
          batches: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'status', 'total', 'completed', 'failed', 'outputFileId', 'errorFileId', 'createdAt'],
              properties: {
                id: { type: 'string' },
                status: { type: 'string' },
                total: { type: 'integer' },
                completed: { type: 'integer' },
                failed: { type: 'integer' },
                outputFileId: { type: 'string' },
                errorFileId: { type: 'string' },
                createdAt: { type: 'integer' },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.batches.length === 0
          ? 'No Kimi batch jobs found.'
          : value.batches.map(batch => `${batch.id}  ${batch.status}  ${batch.completed}/${batch.total} completed`
            + `${batch.failed > 0 ? `, ${batch.failed} failed` : ''}`
            + `${batch.outputFileId === '' ? '' : `  output=${batch.outputFileId}`}`
            + `${batch.errorFileId === '' ? '' : `  errors=${batch.errorFileId}`}`).join('\n'),
      }],
    },
    async execute(args, exec) {
      const read = async () => mapBatch(await client.request({
        apiPath: `/batches/${encodeURIComponent(String(args.batchId).trim())}`,
        signal: exec.signal,
      }))
      if (typeof args?.batchId === 'string' && args.batchId.trim() !== '') {
        const waitSeconds = clampInt(args.waitSeconds ?? 0, 0, 55)
        const deadline = Date.now() + waitSeconds * 1000
        let batch = await read()
        while (!isTerminal(batch.status) && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 1000))
          if (exec.signal?.aborted) throw new Error('kimi_batch_status was cancelled')
          batch = await read()
        }
        return { batches: [batch] }
      }
      const limit = clampInt(args?.limit ?? 5, 1, 20)
      const list = await client.request({ apiPath: `/batches?limit=${limit}`, signal: exec.signal })
      const data = Array.isArray(list?.data) ? list.data : []
      return { batches: data.map(mapBatch) }
    },
  })

  ctx.tools.register({
    name: 'kimi_batch_fetch',
    description:
      'Download a finished Kimi batch job\'s result JSONL (and its error file when the API reports one) '
      + 'into the workspace under `.dsh/kimi-batch/`, and summarize counts plus the first rows. Read the '
      + 'saved file for the full results.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['batchId'],
      properties: {
        batchId: { type: 'string', description: 'Batch id whose output should be downloaded.' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['batchId', 'status', 'outputFile', 'errorFile', 'total', 'ok', 'empty', 'failed', 'preview'],
        properties: {
          batchId: { type: 'string' },
          status: { type: 'string' },
          outputFile: { type: 'string', description: 'Absolute path of the downloaded result JSONL.' },
          errorFile: { type: 'string', description: 'Absolute path of the error JSONL, or empty when there is none.' },
          total: { type: 'integer' },
          ok: { type: 'integer', description: 'Rows that returned non-empty answer text.' },
          empty: { type: 'integer', description: 'Rows that succeeded but returned no answer text, usually because reasoning used up the output cap.' },
          failed: { type: 'integer' },
          preview: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['customId', 'text'],
              properties: {
                customId: { type: 'string' },
                text: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Kimi batch ${value.batchId} (${value.status}): ${value.ok}/${value.total} succeeded`
          + `${value.empty > 0 ? `, ${value.empty} empty` : ''}`
          + `${value.failed > 0 ? `, ${value.failed} failed` : ''}.\nResults: ${value.outputFile}`
          + `${value.errorFile === '' ? '' : `\nErrors: ${value.errorFile}`}`
          + (value.preview.length === 0 ? '' : `\n${value.preview.map(row => `${row.customId || '(no id)'}: ${row.text}`).join('\n')}`),
      }],
    },
    async execute(args, exec) {
      const batchId = String(args?.batchId ?? '').trim()
      if (batchId === '') throw invalidArguments('`batchId` must not be empty')
      const batch = mapBatch(await client.request({ apiPath: `/batches/${encodeURIComponent(batchId)}`, signal: exec.signal }))
      if (batch.outputFileId === '') {
        throw invalidArguments(`batch ${batchId} has no output file yet (status ${batch.status})`)
      }
      const cwd = await workingDir(ctx, exec)
      const dir = path.join(cwd, OUTPUT_DIR, batchId)
      const outputText = await client.request({
        apiPath: `/files/${encodeURIComponent(batch.outputFileId)}/content`,
        expectText: true,
        signal: exec.signal,
      })
      const outputFile = await writeFile(dir, 'output.jsonl', outputText)
      let errorFile = ''
      if (batch.errorFileId !== '') {
        const errorText = await client.request({
          apiPath: `/files/${encodeURIComponent(batch.errorFileId)}/content`,
          expectText: true,
          signal: exec.signal,
        })
        if (errorText.trim() !== '') errorFile = await writeFile(dir, 'error.jsonl', errorText)
      }
      const summary = summarizeResults(outputText)
      return {
        batchId,
        status: batch.status,
        outputFile,
        errorFile,
        total: summary.total,
        ok: summary.ok,
        empty: summary.empty,
        failed: summary.failed,
        preview: summary.preview,
      }
    },
  })

  ctx.tools.register({
    name: 'kimi_batch_cancel',
    description: 'Cancel a Kimi batch job that is still validating, running, or finalizing.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['batchId'],
      properties: {
        batchId: { type: 'string', description: 'Batch id to cancel.' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['batchId', 'status'],
        properties: {
          batchId: { type: 'string' },
          status: { type: 'string', description: 'Status right after the cancel request, usually cancelling.' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `Kimi batch ${value.batchId}: ${value.status}` }],
    },
    async execute(args, exec) {
      const batchId = String(args?.batchId ?? '').trim()
      if (batchId === '') throw invalidArguments('`batchId` must not be empty')
      const batch = await client.request({
        method: 'POST',
        apiPath: `/batches/${encodeURIComponent(batchId)}/cancel`,
        signal: exec.signal,
      })
      return { batchId, status: String(batch?.status ?? 'unknown') }
    },
  })
}
