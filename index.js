/**
 * dsh-kimi-batch — Kimi (Moonshot) Batch API tools for DeepSeek Harness.
 *
 * Batch jobs are asynchronous file jobs, not streaming model calls, so this
 * plugin does not register a provider adapter: it registers tools an agent uses
 * to submit a JSONL job, poll it, download its results, or cancel it. The model
 * is fixed to `kimi-k3.1-pro`; batch pricing excludes the highspeed variants.
 *
 * The plugin imports nothing outside Node's standard library, so it loads from
 * the profile without resolving harness packages from its own directory.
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

/** Services this plugin registers against. */
export const inject = ['tools', 'workingDirectory', 'credentials', 'commands']

/** Endpoint used when the profile sets none. */
const DEFAULT_BASE_URL = 'https://api.moonshot.cn/v1'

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
  const store = ctx.get('credentials')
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
async function workingDir(ctx, exec) {
  try {
    if (exec?.agent !== undefined && typeof ctx.workingDirectory?.ensure === 'function') {
      return await ctx.workingDirectory.ensure(exec.agent, exec.signal)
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
    if (size > 2 * 1024 * 1024) throw new Error('request body exceeds 2 MiB')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  const value = JSON.parse(text)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('request body must be a JSON object')
  return value
}

/**
 * Project one result file into rows the panel renders.
 * @param {string} text - output JSONL contents.
 * @returns {Array<Record<string, unknown>>} at most 500 rows.
 */
function resultRows(text) {
  const rows = []
  for (const raw of String(text).split(/\r?\n/)) {
    if (rows.length >= 500) break
    const line = raw.trim()
    if (line === '') continue
    let data
    try {
      data = JSON.parse(line)
    } catch {
      continue
    }
    const choice = data?.response?.body?.choices?.[0]
    const content = typeof choice?.message?.content === 'string' ? choice.message.content : ''
    const reasoning = Array.from(String(choice?.message?.reasoning_content ?? '')).length
    rows.push({
      customId: String(data?.custom_id ?? ''),
      statusCode: Number(data?.response?.status_code ?? 0),
      finishReason: String(choice?.finish_reason ?? ''),
      content,
      reasoningNote: content === ''
        ? `结束原因=${choice?.finish_reason ?? '未知'}，思考 ${reasoning} 字符`
        : '',
    })
  }
  return rows
}

/**
 * Parse a `/kimi` command line: leading `--model=`, `--effort=`, `--tokens=`,
 * `--window=` flags (in any order) plus the free-form requirement.
 * @param {unknown} input - the command's raw input.
 * @returns {{ model: string, effort: string, tokens: number | undefined, window: string, requirement: string }}
 *   the parameters plus the requirement text.
 */
function parseKimiInput(input) {
  const parsed = { model: MODEL, effort: 'max', tokens: undefined, window: '24h', requirement: '' }
  const words = String(input ?? '').trim().split(/\s+/).filter(word => word !== '')
  const rest = []
  for (const word of words) {
    const match = /^--(model|effort|tokens|window)=(.+)$/.exec(word)
    if (match === null) {
      rest.push(word)
      continue
    }
    const [, key, value] = match
    if (key === 'model') parsed.model = value
    if (key === 'effort' && ['low', 'high', 'max'].includes(value)) parsed.effort = value
    if (key === 'tokens' && Number(value) > 0) parsed.tokens = Math.trunc(Number(value))
    if (key === 'window' && COMPLETION_WINDOWS.includes(value)) parsed.window = value
  }
  parsed.requirement = rest.join(' ').trim()
  return parsed
}

/**
 * Register the browser-facing routes the Kimi batch panel polls and calls.
 * Every route requires the `x-kimi-batch` header, which a cross-origin page
 * cannot send without a preflight this server never approves.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {{ request: (options: object) => Promise<any> }} client - Batch API client.
 * @returns {void}
 */
function registerApi(ctx, client, cfg, hooks = {}) {
  const webServer = ctx.get('webServer')
  if (webServer === undefined || typeof webServer.register !== 'function') return
  const keyRef = cfg.apiKeyEnv

  const handler = async (req, res) => {
    const origin = req.headers.origin
    let sameOrigin = false
    try {
      sameOrigin = origin !== undefined && origin === webServer.getOrigin()
    } catch {
      sameOrigin = false
    }
    if (origin === 'null' || sameOrigin) {
      res.setHeader('access-control-allow-origin', String(origin))
      res.setHeader('vary', 'origin')
      res.setHeader('access-control-allow-headers', 'x-kimi-batch, content-type')
      res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS')
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    if (req.headers['x-kimi-batch'] !== '1') {
      sendJson(res, 403, { error: 'forbidden: missing x-kimi-batch header' })
      return
    }
    const url = new URL(req.url ?? '/', 'http://localhost')
    const route = url.pathname.slice(API_PREFIX.length)
    try {
      if (route === '/credential') {
        const store = ctx.get('credentials')
        if (store === undefined || typeof store.describe !== 'function' || typeof store.set !== 'function') {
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
        if (req.method === 'POST') {
          const body = await readJsonBody(req)
          const value = String(body.apiKey ?? '').trim()
          if (value.length < 10 || /\s/.test(value)) {
            throw new Error('API Key 格式不正确：不能为空，也不能包含空格')
          }
          await store.set(keyRef, value)
          sendJson(res, 200, { saved: true })
          return
        }
        if (req.method === 'DELETE') {
          await store.unset(keyRef)
          sendJson(res, 200, { cleared: true })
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
          if (stored === undefined) throw new Error('参数存储不可用')
          if (typeof body.model === 'string' && body.model.trim() !== '') stored.model = body.model.trim()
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
      if (route === '/send' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const sessionId = String(body.sessionId ?? '').trim()
        if (sessionId === '') throw new Error('缺少会话 id，无法把请求交给模型')
        const model = typeof body.model === 'string' && body.model.trim() !== '' ? body.model.trim() : MODEL
        const effort = typeof body.reasoning_effort === 'string' ? body.reasoning_effort : 'max'
        const maxTokens = Number(body.max_completion_tokens)
        const completionWindow = typeof body.completion_window === 'string' ? body.completion_window : '24h'
        const instruction = [
          '[KIMI BATCH] 用户通过「Kimi 批任务」弹窗设定了本次批任务的参数；提示词由你根据当前对话上下文自己撰写。',
          `模型：${model}；思考强度：${effort}；`
          + `最大输出token：${Number.isFinite(maxTokens) && maxTokens > 0 ? Math.trunc(maxTokens) : '不设置'}；`
          + `截止时间：${completionWindow}。`,
          '请据此调用 kimi_batch_submit：requests 由你决定，并带上同样的 model / reasoning_effort / '
          + 'max_completion_tokens / completion_window。一个批次只能用一个模型。',
          '提交后只回报 batch id 和条数，不要等待完成——任务结束时会自动收到通知。',
        ].join('\n')
        const armed = typeof hooks.scheduleOnce === 'function'
          ? await hooks.scheduleOnce(sessionId, 'Kimi 批任务提交', instruction)
          : false
        if (!armed) throw new Error('当前配置没有可用的定时投递服务，无法把请求交给模型')
        sendJson(res, 200, { scheduled: true })
        return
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
        if (prompts.length === 0) throw new Error('prompts must contain at least one non-empty line')
        const requested = typeof body.model === 'string' ? body.model.trim() : ''
        const model = /^[A-Za-z0-9._:-]+$/.test(requested) ? requested : MODEL
        const maxTokens = Number(body.max_completion_tokens)
        // reasoning_effort belongs to the K3 series; older models take `thinking` instead.
        const effort = typeof body.reasoning_effort === 'string' && model.startsWith('kimi-k3')
          ? body.reasoning_effort
          : undefined
        const lines = prompts.map((prompt, index) => buildRequestLine({ prompt }, index, {
          maxCompletionTokens: Number.isFinite(maxTokens) && maxTokens > 0 ? Math.trunc(maxTokens) : undefined,
          reasoningEffort: effort,
          model,
        }))
        const payload = serializeRequests(lines)
        if (Buffer.byteLength(payload, 'utf8') > MAX_INPUT_BYTES) throw new Error('input exceeds the 100 MiB Batch API limit')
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
        sendJson(res, 200, { batchId: String(batch?.id ?? ''), total: lines.length })
        return
      }
      if (route === '/result' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const batchId = String(body.batchId ?? '').trim()
        if (batchId === '') throw new Error('batchId is required')
        const batch = mapBatch(await client.request({ apiPath: `/batches/${encodeURIComponent(batchId)}` }))
        if (batch.outputFileId === '') {
          sendJson(res, 200, { batchId, status: batch.status, rows: [], ok: 0, empty: 0, failed: 0 })
          return
        }
        const text = await client.request({
          apiPath: `/files/${encodeURIComponent(batch.outputFileId)}/content`,
          expectText: true,
        })
        const summary = summarizeResults(text)
        sendJson(res, 200, {
          batchId,
          status: batch.status,
          rows: resultRows(text),
          ok: summary.ok,
          empty: summary.empty,
          failed: summary.failed,
        })
        return
      }
      if (route === '/cancel' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const batchId = String(body.batchId ?? '').trim()
        if (batchId === '') throw new Error('batchId is required')
        const batch = await client.request({ method: 'POST', apiPath: `/batches/${encodeURIComponent(batchId)}/cancel` })
        sendJson(res, 200, { batchId, status: String(batch?.status ?? 'unknown') })
        return
      }
      sendJson(res, 404, { error: `no route ${req.method} ${url.pathname}` })
    } catch (error) {
      sendJson(res, 502, { error: error?.message ?? String(error) })
    }
  }

  ctx.effect(() => webServer.register({ kind: 'prefix', path: API_PREFIX, handler }))
}

/**
 * Register the Kimi batch tools.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {{ apiKeyEnv?: string, baseURL?: string }} [config] - bundle configuration.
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
    const schedule = ctx.get('schedule')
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
    const jobs = ctx.get('jobs')
    if (jobs === undefined || typeof jobs.start !== 'function') return false
    try {
      jobs.start({
        kind: 'kimi',
        label: `Kimi 批任务 ${batchId}`,
        owner: sessionId,
        run: (job) => {
          let settled = false
          /** @type {(outcome: Record<string, unknown>) => void} */
          let resolveDone = () => {}
          const done = new Promise(resolve => { resolveDone = resolve })
          const finish = (outcome) => {
            if (settled) return
            settled = true
            resolveDone(outcome)
          }
          void (async () => {
            try {
              for (;;) {
                let batch
                try {
                  batch = mapBatch(await client.request({ apiPath: `/batches/${encodeURIComponent(batchId)}` }))
                } catch {
                  await new Promise(resolve => setTimeout(resolve, 20000))
                  continue
                }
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
                await new Promise(resolve => setTimeout(resolve, 15000))
              }
            } catch (error) {
              finish({ status: 'failed', detail: error?.message ?? String(error) })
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
   * composition provides no job controller.
   * @param {string} batchId - created batch.
   * @param {string} sessionId - owning session, when known.
   */
  function trackBatch(batchId, sessionId) {
    if (typeof batchId !== 'string' || batchId === '') return
    if (typeof sessionId !== 'string' || sessionId === '') return
    if (startBatchJob(sessionId, batchId)) return
    wakeQueue.set(batchId, sessionId)
    if (wakeTimer === null) {
      wakeTimer = setInterval(() => { void flushWakeQueue() }, 30000)
      wakeTimer.unref?.()
    }
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      if (wakeTimer !== null) clearInterval(wakeTimer)
      wakeTimer = null
    })
  }

  /** Parameters saved from the dialog; `/kimi` lines without flags use them. */
  const commandParams = { model: MODEL, effort: 'max', tokens: undefined, window: '24h' }

  registerApi(ctx, client, cfg, { scheduleOnce, commandParams })

  if (ctx.commands !== undefined && typeof ctx.commands.register === 'function') {
    ctx.commands.register({
      name: 'kimi',
      description: '提交 Kimi 批任务：写清你要做什么，模型据此生成请求',
      input: { hint: '<要做什么>' },
      handler: async ({ agent, rawInput }) => {
        const sessionId = agent?.session?.id
        if (typeof sessionId !== 'string' || sessionId === '') {
          return { kind: 'error', text: '当前会话不可用，无法把任务交给模型' }
        }
        const parsed = parseKimiInput(rawInput)
        if (parsed.model === MODEL && parsed.effort === 'max' && parsed.tokens === undefined && parsed.window === '24h') {
          // No flags on the line: fall back to the parameters saved from the dialog.
          parsed.model = commandParams.model
          parsed.effort = commandParams.effort
          parsed.tokens = commandParams.tokens
          parsed.window = commandParams.window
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

  ctx.tools.register({
    name: 'kimi_batch_submit',
    description:
      `Upload one JSONL job to the Kimi Batch API and create the batch (model fixed to ${MODEL}; `
      + 'batch jobs are asynchronous and finish later). Build the file from `requests`, or upload an '
      + 'existing `jsonl` file, which is normalized: the model is forced, batch-forbidden sampling '
      + 'keys are dropped, and ids must be unique. Returns the batch id for the status and fetch tools.',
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
        max_completion_tokens: {
          type: 'integer',
          description: 'Output cap for every request built from `requests`. Omit to use the model default (131072 for K3, max 1048576). A thinking model that reaches the cap returns empty content with finish_reason "length".',
        },
        reasoning_effort: {
          type: 'string',
          enum: ['low', 'high', 'max'],
          description: 'Reasoning strength for every request built from `requests`. Defaults to the model default (max). Lower effort leaves more of the output cap for the answer.',
        },
        completion_window: {
          type: 'string',
          enum: [...COMPLETION_WINDOWS],
          description: 'How long the batch may run before it expires. Defaults to 24h; larger windows raise completion odds for big jobs.',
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
          const line = buildRequestLine(entry, index, { maxCompletionTokens, reasoningEffort })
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
        lines = normalizeJsonl(text)
      }

      const payload = serializeRequests(lines)
      const bytes = Buffer.byteLength(payload, 'utf8')
      if (bytes > MAX_INPUT_BYTES) {
        throw invalidArguments(`input is ${bytes} bytes; the Batch API limit is ${MAX_INPUT_BYTES} bytes per file`)
      }

      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const requestsFile = await writeFile(path.join(cwd, 'kimi-batch'), `${stamp}-requests.jsonl`, payload)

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
        model: MODEL,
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
      + 'into the workspace, and summarize counts plus the first rows. Read the saved file for the full results.',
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
      const dir = path.join(cwd, 'kimi-batch', batchId)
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
