/**
 * dsh-kimi-batch — browser half.
 *
 * Registers one sidebar entry (Kimi icon + 批处理任务) and one global main panel.
 * The panel talks to the Host half over the plugin's own /kimi-batch/api routes:
 * it polls the recent-job list, submits jobs, and loads one job's answers.
 *
 * Every visible string goes through the Client locale service under the
 * `kimi-batch` namespace; until that service is reachable the module falls back
 * to the Chinese dictionary, so the panel never renders raw keys.
 */

window.__ModuleLoader__.load({
  id: 'dsh-kimi-batch',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PANEL_ID = 'kimi-batch'
    const API = '/kimi-batch/api'
    const NS = 'kimi-batch'

    /** Flat key → template. `{name}` placeholders are filled by the translator. */
    const STRINGS = {
      en: {
        'head.title': 'Batch jobs',
        'balls.running': 'Running',
        'balls.ok': 'Succeeded',
        'balls.fail': 'Failed',
        'balls.idle': 'Idle',
        'indicator.failed': '{count} failed',
        'status.validating': 'Validating',
        'status.in_progress': 'Running',
        'status.finalizing': 'Finalizing',
        'status.completed': 'Completed',
        'status.failed': 'Failed',
        'status.expired': 'Expired',
        'status.cancelling': 'Cancelling',
        'status.cancelled': 'Cancelled',
        'finish.stop': 'stopped',
        'finish.length': 'output cap reached',
        'finish.tool_calls': 'tool calls',
        'finish.content_filter': 'filtered',
        'credential.title': 'API key (BYOK)',
        'credential.loading': 'Loading…',
        'credential.unsupported': 'Unavailable',
        'credential.configured': 'Configured {masked}',
        'credential.unconfigured': 'Not configured',
        'credential.source': '· source: {source}',
        'credential.source.env': 'environment',
        'credential.source.file': 'credential file',
        'credential.source.user-env': 'user environment',
        'credential.source.project-env': 'project environment',
        'credential.placeholder': 'Paste the Kimi API key (sk-…); write-only',
        'credential.save': 'Save',
        'credential.saving': 'Saving…',
        'credential.clear': 'Clear',
        'credential.test': 'Test connection',
        'credential.testing': 'Testing…',
        'credential.testTitle': 'One GET /v1/models with the current key; no inference cost',
        'credential.testOk': 'Connected · {ms}ms · {count} models: {models}',
        'credential.testFail': 'Connection failed: {error}',
        'credential.saved': 'Saved; the next batch uses it immediately',
        'credential.cleared': 'Cleared; an environment variable with the same name still applies',
        'credential.empty': 'Paste an API key first',
        'credential.noStore': 'This composition has no credential store, so the panel cannot save a key',
        'credential.neverReveal': 'The key is written to the harness credential store (.credentials.yaml); the panel never shows it back.',
        'form.prompts': 'Prompts (one line = one request)',
        'form.promptsPlaceholder': 'First prompt\nSecond prompt',
        'form.model': 'Model',
        'form.system': 'System (optional, shared by every request)',
        'form.effort': 'Reasoning effort',
        'form.effortNonK3': 'Reasoning effort (not sent to non-K3 models)',
        'effort.low': 'Low',
        'effort.high': 'High',
        'effort.max': 'Max',
        'form.maxTokens': 'Max output tokens',
        'form.maxTitle': 'Set to 1048576 (K3 ceiling)',
        'form.maxButton': 'Max',
        'form.window': 'Completion window',
        'form.window24h': 'Within 24h',
        'form.window3d': 'Within 3 days',
        'form.window7d': 'Within 7 days',
        'form.submit': 'Submit batch',
        'form.submitting': 'Submitting…',
        'form.oneModel': 'One model per batch',
        'submit.empty': 'Enter at least one prompt line',
        'submit.created': 'Batch {id} created ({total} requests · {model})',
        'submit.createdAwake': 'Batch {id} created ({total} requests · {model}); this session wakes when it finishes',
        'jobs.title': 'Recent jobs',
        'jobs.refresh': 'Refresh',
        'jobs.empty': 'No batch jobs yet.',
        'jobs.id': 'Batch id',
        'jobs.status': 'Status',
        'jobs.progress': 'Progress',
        'jobs.failed': 'Failed',
        'jobs.created': 'Created',
        'jobs.cancel': 'Cancel',
        'result.title': 'Results',
        'result.summary': '{ok} ok · {empty} empty · {failed} failed',
        'result.truncated': 'Showing the first {limit} rows; the full file is in the workspace',
        'result.loading': 'Loading results…',
        'result.none': 'This batch has no downloadable result yet.',
        'result.http': 'HTTP {code}',
        'result.emptyAnswer': '[empty answer] {note}',
        'result.emptyNote': 'finish_reason={reason}, {chars} reasoning chars',
        'result.unknownFinish': 'unknown',
        'dialog.title': 'Kimi batch job',
        'dialog.description': 'This dialog only saves parameters. Confirming returns you to the composer with /kimi already filled in; describe the job and press Enter, and this session is woken when the batch finishes.',
        'dialog.close': 'Close',
        'dialog.save': 'Save parameters',
        'dialog.saving': 'Saving…',
        'dialog.saved': 'Saved. Type /kimi <what you need> in the composer; the model submits when you press enter.',
        'command.label': 'Kimi batch parameters',
        'command.description': 'Set model, reasoning effort, output cap, and window; then use /kimi to describe the job',
        'error.upstream': 'The Kimi API request failed.',
        'error.body-too-large': 'The request body is too large.',
        'error.body-invalid-json': 'The request body is not valid JSON.',
        'error.body-not-object': 'The request body must be a JSON object.',
        'error.credential-unsupported': 'The credential provider cannot store this key.',
        'error.credential-readonly': 'The current credential source is read-only.',
        'error.credential-format': 'The API key must be printable characters without spaces, at least 10 long.',
        'error.params-unavailable': 'Parameter storage is unavailable.',
        'error.prompts-empty': 'At least one non-empty prompt line is required.',
        'error.model-invalid': 'That model id is not valid.',
        'error.input-too-large': 'The input exceeds the 100 MiB Batch API limit.',
        'error.batch-id-required': 'A batch id is required.',
      },
      zh: {
        'head.title': '批处理任务',
        'balls.running': '运行中',
        'balls.ok': '成功',
        'balls.fail': '失败',
        'balls.idle': '空闲',
        'indicator.failed': '{count} 条失败',
        'status.validating': '校验中',
        'status.in_progress': '运行中',
        'status.finalizing': '收尾中',
        'status.completed': '已完成',
        'status.failed': '失败',
        'status.expired': '已过期',
        'status.cancelling': '取消中',
        'status.cancelled': '已取消',
        'finish.stop': '正常结束',
        'finish.length': '达到输出上限',
        'finish.tool_calls': '工具调用',
        'finish.content_filter': '内容过滤',
        'credential.title': 'API Key（BYOK）',
        'credential.loading': '读取中…',
        'credential.unsupported': '不可用',
        'credential.configured': '已配置 {masked}',
        'credential.unconfigured': '未配置',
        'credential.source': '· 来源：{source}',
        'credential.source.env': '环境变量',
        'credential.source.file': '凭据文件',
        'credential.source.user-env': '用户环境变量',
        'credential.source.project-env': '项目环境变量',
        'credential.placeholder': '粘贴 Kimi API Key（sk-…），只写不读',
        'credential.save': '保存',
        'credential.saving': '保存中…',
        'credential.clear': '清除',
        'credential.test': '测试连接',
        'credential.testing': '测试中…',
        'credential.testTitle': '用当前密钥请求一次 /v1/models，不产生推理费用',
        'credential.testOk': '连接正常 · {ms}ms · 可用模型 {count} 个：{models}',
        'credential.testFail': '连接失败：{error}',
        'credential.saved': '已保存，下一批任务立即生效',
        'credential.cleared': '已清除；若环境变量里还有同名密钥，会继续用它',
        'credential.empty': '请先粘贴 API Key',
        'credential.noStore': '当前配置没有凭据存储，无法在面板保存密钥',
        'credential.neverReveal': '密钥写入 harness 凭据库（.credentials.yaml），面板永不回显明文。',
        'form.prompts': '提示词（每行一条 = 一个请求）',
        'form.promptsPlaceholder': '第一行的提示词\n第二行的提示词',
        'form.model': '模型',
        'form.system': 'system（可选，全部请求共用）',
        'form.effort': '思考强度',
        'form.effortNonK3': '思考强度（非 K3 模型不发送）',
        'effort.low': '低',
        'effort.high': '高',
        'effort.max': '最大',
        'form.maxTokens': '最大输出token',
        'form.maxTitle': '设为 1048576（K3 系列上限）',
        'form.maxButton': '最大',
        'form.window': '截止日期',
        'form.window24h': '24 小时内',
        'form.window3d': '3 天内',
        'form.window7d': '7 天内',
        'form.submit': '提交批任务',
        'form.submitting': '提交中…',
        'form.oneModel': '一个批次只能用一个模型',
        'submit.empty': '请至少输入一行提示词',
        'submit.created': '已创建批次 {id}（{total} 条 · {model}）',
        'submit.createdAwake': '已创建批次 {id}（{total} 条 · {model}），完成后将唤醒本会话',
        'jobs.title': '最近任务',
        'jobs.refresh': '刷新',
        'jobs.empty': '还没有批任务。',
        'jobs.id': '任务 ID',
        'jobs.status': '状态',
        'jobs.progress': '进度',
        'jobs.failed': '失败',
        'jobs.created': '创建时间',
        'jobs.cancel': '取消',
        'result.title': '结果',
        'result.summary': '成功 {ok} · 空 {empty} · 失败 {failed}',
        'result.truncated': '仅显示前 {limit} 条，完整结果见工作区',
        'result.loading': '正在读取结果…',
        'result.none': '该任务还没有可下载的结果。',
        'result.http': 'HTTP {code}',
        'result.emptyAnswer': '[空答案] {note}',
        'result.emptyNote': '结束原因={reason}，思考 {chars} 字符',
        'result.unknownFinish': '未知',
        'dialog.title': 'Kimi 批任务',
        'dialog.description': '这里只保存参数，不会发送。确认后回到输入框并已填好 /kimi，直接写需求回车交给模型；任务结束会自动唤醒本会话汇总。',
        'dialog.close': '关闭',
        'dialog.save': '保存参数',
        'dialog.saving': '保存中…',
        'dialog.saved': '已保存。接着在输入框敲 /kimi 你的需求，回车后模型才会提交。',
        'command.label': 'Kimi 批任务参数',
        'command.description': '设置模型 / 思考强度 / 输出上限 / 截止时间；保存后用 /kimi 写需求',
        'error.upstream': 'Kimi 接口请求失败。',
        'error.body-too-large': '请求体过大。',
        'error.body-invalid-json': '请求体不是合法 JSON。',
        'error.body-not-object': '请求体必须是 JSON 对象。',
        'error.credential-unsupported': '当前凭据提供方不能保存这个密钥。',
        'error.credential-readonly': '当前凭据来源不可写。',
        'error.credential-format': 'API Key 应为不含空格的可打印字符，长度至少 10。',
        'error.params-unavailable': '参数存储不可用。',
        'error.prompts-empty': '至少需要一行非空提示词。',
        'error.model-invalid': '模型 id 不合法。',
        'error.input-too-large': '输入超过 Batch API 的 100 MiB 上限。',
        'error.batch-id-required': '缺少批次 id。',
      },
    }

    /** `{name}` substitution shared by the local fallback and the locale service. */
    function format(template, params) {
      if (params === undefined) return template
      return String(template).replace(/\{(\w+)\}/g, (match, name) => (
        name in params ? String(params[name]) : match
      ))
    }

    /**
     * Active translator. Starts on the Chinese dictionary so the panel renders
     * before (or without) the locale service, then points at the service's
     * bound translator once one is reachable.
     */
    let translate = (key, params) => format(STRINGS.zh[key] ?? key, params)

    /**
     * @param {string} key - dictionary key.
     * @param {Record<string, unknown>} [params] - `{name}` replacements.
     * @returns {string} the localized text, or the key when no dictionary has it.
     */
    function t(key, params) {
      return translate(key, params)
    }

    /**
     * Translate a failed route call: a known `code` becomes localized copy, and
     * anything else — including an upstream failure whose text carries the API's
     * own diagnostic — keeps the Host's message.
     * @param {any} failure - the thrown error.
     * @returns {string} text to show in the panel.
     */
    function describeFailure(failure) {
      const code = failure?.code
      if (typeof code === 'string' && code !== '' && code !== 'upstream') {
        const key = `error.${code}`
        const text = t(key)
        if (text !== key) return text
      }
      return failure?.message ?? String(failure)
    }

    /**
     * Read the Session currently shown in the main view, so a panel submission
     * can wake that Session when its batch finishes.
     * @param {any} ctx - client context.
     * @returns {string} session id, or an empty string when none is selected.
     */
    function currentSessionId(ctx) {
      try {
        const binding = ctx.get('uiSession')?.adapter?.current?.value
        const key = binding?.key
        return typeof key === 'string' ? key : ''
      } catch {
        return ''
      }
    }

    /**
     * Put the composer into the Host command's input mode by seeding `/kimi `.
     * The input machine claims the leading command token and shows its hint, so
     * the user only types the requirement and presses Enter. Unrelated draft
     * text is never overwritten.
     * @param {any} ctx - client context.
     * @param {string} sessionId - session whose composer should receive it.
     * @returns {boolean} whether the draft was seeded.
     */
    function seedComposerCommand(ctx, sessionId) {
      if (ctx === undefined || typeof sessionId !== 'string' || sessionId === '') return false
      try {
        const sessions = ctx.get('sessions')
        const actx = typeof sessions?.scope === 'function' ? sessions.scope(sessionId) : undefined
        const conversation = ctx.get('conversation')
        const input = actx === undefined ? undefined : conversation?.input?.for(actx)
        if (input === undefined || typeof input.setDraft !== 'function') return false
        const current = input.state?.getSnapshot?.()?.draft ?? ''
        if (current !== '' && !current.trimStart().startsWith('/kimi')) return false
        input.setDraft('/kimi ')
        if (typeof input.focus === 'function') input.focus()
        return true
      } catch {
        return false
      }
    }

    /** @type {(path: string, body?: unknown, method?: string) => Promise<any>} */
    async function call(path, body, method) {
      const verb = method ?? (body === undefined ? 'GET' : 'POST')
      /** @type {Record<string, string>} */
      // A Host row that predates the same-origin gate still requires this
      // marker, and a page can reload ahead of a Host restart.
      const headers = { 'x-kimi-batch': '1' }
      /** @type {RequestInit} */
      const init = { method: verb, headers }
      if (body !== undefined) {
        headers['content-type'] = 'application/json'
        init.body = JSON.stringify(body)
      }
      const response = await fetch(`${API}${path}`, init)
      const text = await response.text()
      let value
      try {
        value = text === '' ? {} : JSON.parse(text)
      } catch {
        throw new Error(`unexpected response (HTTP ${response.status})`)
      }
      if (!response.ok) {
        const error = new Error(value?.error ?? `HTTP ${response.status}`)
        if (typeof value?.code === 'string') error.code = value.code
        throw error
      }
      return value
    }

    const STYLES = `      .kb-root {
        padding: 24px; max-width: 1100px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px;
        color: var(--dsw-alias-label-primary, inherit); color-scheme: light;
      }
      body[data-ds-dark-theme] .kb-root { color-scheme: dark; }
      .kb-head { display: flex; align-items: center; gap: 12px; }
      .kb-title { font-size: 18px; font-weight: 600; margin: 0; }
      .kb-head-right { margin-left: auto; display: flex; align-items: center; gap: 10px; font-size: 12px; }
      .kb-balls { display: inline-flex; align-items: center; gap: 4px; }
      .kb-balls span { width: 6px; height: 6px; border-radius: 50%; background: currentColor; opacity: .35; }
      .kb-running span { animation: kb-bounce .9s infinite ease-in-out; opacity: .9; }
      .kb-ok span, .kb-fail span { opacity: 1; }
      .kb-card {
        border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.28)); border-radius: 10px; padding: 14px;
        display: flex; flex-direction: column; gap: 10px;
        background: var(--dsw-alias-bg-layer-1, transparent);
      }
      .kb-grid { display: grid; grid-template-columns: minmax(0,1.4fr) minmax(0,1fr); gap: 12px; }
      .kb-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
      .kb-field label { color: var(--dsw-alias-label-secondary, inherit); }
      .kb-input, .kb-select, .kb-area {
        background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,.12));
        color: var(--dsw-alias-label-primary, inherit);
        border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.3));
        border-radius: 6px; padding: 6px 8px; font: inherit; font-size: 13px;
      }
      .kb-input:focus, .kb-select:focus, .kb-area:focus {
        outline: none; border-color: var(--dsw-alias-brand-primary, rgba(122,162,255,.7));
      }
      /* The native dropdown list is painted by the browser, not by our layout:
         its rows need explicit colors or dark mode renders light text on a
         light popup. color-scheme above picks the matching popup chrome. */
      .kb-select option {
        background-color: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2, #1b202b));
        color: var(--dsw-alias-label-primary, #e8e8e8);
      }
      .kb-area { min-height: 132px; resize: vertical; font-family: ui-monospace, Consolas, monospace; }
      /* Effort slider: three stops (low / high / max). The top stop lights the
         rail violet and runs a continuous white spark stream; reduced-motion
         drops both. */
      .kb-effort { display: flex; flex-direction: column; gap: 4px; padding: 2px 0; }
      .kb-effort:focus-visible {
        outline: 2px solid var(--dsw-alias-brand-primary, #7aa2ff); outline-offset: 3px; border-radius: 6px;
      }
      .kb-effort-rail {
        position: relative; height: 6px; margin: 6px 0; border-radius: 999px;
        background: var(--dsw-alias-border-l1, rgba(128,128,128,.35));
        cursor: pointer; touch-action: none;
      }
      .kb-effort-fill {
        position: absolute; top: 0; left: 0; height: 100%; border-radius: 999px;
        background: linear-gradient(90deg, #4d93f8, #8b5cf6);
        transition: width 180ms cubic-bezier(.4,0,.2,1), background 200ms linear;
      }
      .kb-effort-thumb {
        position: absolute; top: 50%; width: 14px; height: 14px; margin: -7px 0 0 -7px;
        border-radius: 50%; background: #fff; border: 2px solid #8b5cf6;
        box-shadow: 0 1px 4px rgba(0,0,0,.35);
        transition: left 180ms cubic-bezier(.4,0,.2,1), transform 120ms ease, border-color 200ms linear;
      }
      .kb-effort:not(.is-disabled) .kb-effort-rail:active .kb-effort-thumb { transform: scale(1.3); }
      .kb-effort-stops {
        display: flex; justify-content: space-between; font-size: 11px;
        color: var(--dsw-alias-label-secondary, inherit);
      }
      .kb-effort-stops span { transition: color 160ms linear; }
      .kb-effort-stops span.is-done { color: var(--dsw-alias-label-primary, inherit); }
      .kb-effort.is-max .kb-effort-fill {
        background: linear-gradient(90deg, #8b5cf6, #d946ef);
        animation: kb-effort-glow 2.4s ease-in-out infinite;
      }
      @keyframes kb-effort-glow {
        0%, 100% { box-shadow: 0 0 8px rgba(139,92,246,.45); }
        50% { box-shadow: 0 0 16px rgba(217,70,239,.75); }
      }
      .kb-effort.is-max .kb-effort-thumb {
        border-color: #d946ef; box-shadow: 0 0 10px rgba(217,70,239,.7);
      }
      .kb-effort.is-disabled { opacity: .5; }
      .kb-effort.is-disabled .kb-effort-rail { cursor: default; }
      .kb-sparks { position: absolute; inset: 0; pointer-events: none; }
      .kb-sparks i {
        position: absolute; top: calc(50% + var(--kb-y, 0px)); left: 100%;
        width: 3px; height: 3px; margin: -1.5px 0 0 -1.5px; border-radius: 50%;
        background: #fff; opacity: 0; box-shadow: 0 0 4px rgba(255,255,255,.75);
        animation: kb-spark-fly 2.4s linear infinite;
      }
      /* Spawned at the right edge, drifting left; the tail of the curve fades the
         spark out before it reaches the far end, so the stream never piles up. */
      @keyframes kb-spark-fly {
        0% { opacity: 0; left: 100%; }
        8% { opacity: .95; }
        70% { opacity: .7; }
        100% { opacity: 0; left: 2%; }
      }
      @media (prefers-reduced-motion: reduce) {
        .kb-sparks { display: none; }
        .kb-effort.is-max .kb-effort-fill { animation: none; }
        .kb-effort-fill, .kb-effort-thumb, .kb-effort-stops span { transition: none; }
      }
      .kb-row { display: flex; align-items: center; gap: 8px; }
      .kb-btn {
        background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,.12));
        color: var(--dsw-alias-label-primary, inherit);
        border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.35));
        border-radius: 6px; padding: 6px 14px; font: inherit; font-size: 13px; cursor: pointer;
      }
      .kb-btn:hover:not(:disabled) { border-color: var(--dsw-alias-brand-primary, rgba(122,162,255,.7)); }
      .kb-btn:disabled { opacity: .5; cursor: default; }
      .kb-btn-primary {
        border-color: var(--dsw-alias-brand-primary, rgba(122,162,255,.6));
        background: rgba(122,162,255,.18);
      }
      .kb-btn-sm { padding: 2px 8px; font-size: 12px; }
      .kb-table { width: 100%; border-collapse: collapse; font-size: 13px; }
      .kb-table th, .kb-table td {
        text-align: left; padding: 6px 8px; white-space: nowrap;
        border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.18));
      }
      .kb-table th { color: var(--dsw-alias-label-secondary, inherit); font-weight: 500; }
      .kb-table tbody tr { cursor: pointer; }
      .kb-table tbody tr:hover { background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,.12)); }
      .kb-mono { font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
      .kb-err { color: var(--dsw-alias-state-error-primary, #ff6b6b); font-size: 12px; }
      .kb-muted { color: var(--dsw-alias-label-secondary, inherit); font-size: 12px; }
      .kb-item {
        border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.18)); border-radius: 8px; padding: 10px;
        background: var(--dsw-alias-bg-layer-2, transparent);
      }
      .kb-item pre {
        margin: 6px 0 0; white-space: pre-wrap; word-break: break-word; font-size: 12px;
        max-height: 260px; overflow: auto;
      }
      .kb-backdrop {
        position: fixed; inset: 0; z-index: 60; background: rgba(0,0,0,.45);
        display: flex; align-items: center; justify-content: center; padding: 24px;
      }
      .kb-dialog {
        width: min(640px, 100%); max-height: 86vh; overflow: auto;
        background: var(--dsw-alias-bg-overlay, #1b202b);
        color: var(--dsw-alias-label-primary, #e8e8e8);
        border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.35));
        border-radius: 12px; padding: 18px; display: flex; flex-direction: column; gap: 12px;
        box-shadow: 0 18px 48px rgba(0,0,0,.45); color-scheme: light;
      }
      body[data-ds-dark-theme] .kb-dialog { color-scheme: dark; }
      .kb-dialog h2 { margin: 0; font-size: 16px; font-weight: 600; }
      .kb-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; }
      @keyframes kb-bounce { 0%,80%,100% { transform: translateY(0) } 40% { transform: translateY(-5px) } }

    `

    const ICON_STYLES = `
      .kb-icon { position: relative; display: inline-flex; }
      .kb-icon-dot { position: absolute; right: -3px; bottom: -3px; width: 6px; height: 6px; border-radius: 50%;
        box-shadow: 0 0 0 1.5px rgba(0,0,0,.45), 0 0 0 1px rgba(255,255,255,.15); }
      .kb-icon-dot-running { animation: kb-blink 1s infinite ease-in-out; }
      @keyframes kb-blink { 0%,100% { opacity: .25 } 50% { opacity: 1 } }
    `

    function Icon({ size = 16 }) {
      const [state, setState] = React.useState('idle')

      React.useEffect(() => {
        let live = true
        async function load() {
          try {
            const value = await call('/state?limit=1')
            if (live) setState(indicatorOf(Array.isArray(value.jobs) ? value.jobs : []).state)
          } catch {
            if (live) setState('idle')
          }
        }
        void load()
        const timer = setInterval(() => { void load() }, 10000)
        return () => { live = false; clearInterval(timer) }
      }, [])

      const dotColor = state === 'fail'
        ? 'var(--dsw-alias-state-error-primary, #ff5c5c)'
        : state === 'ok'
          ? 'var(--dsw-alias-state-success-primary, #3ddc84)'
          : state === 'running' ? 'var(--dsw-alias-brand-primary, currentColor)' : 'transparent'

      return h(React.Fragment, null,
        h('style', null, ICON_STYLES),
        h('span', { className: 'kb-icon', style: { width: size, height: size } },
          h('svg', {
            width: size, height: size, viewBox: '0 0 64 64', 'aria-hidden': true,
            style: { display: 'block' },
          },
          h('rect', { x: 4, y: 4, width: 56, height: 56, rx: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 4 }),
          h('g', { fill: 'currentColor' },
            h('rect', { x: 16, y: 20, width: 22, height: 3.5, rx: 1.75 }),
            h('rect', { x: 16, y: 29, width: 22, height: 3.5, rx: 1.75, opacity: 0.7 }),
            h('rect', { x: 16, y: 38, width: 22, height: 3.5, rx: 1.75, opacity: 0.45 })),
          h('path', { d: 'M38 20 V 44', stroke: 'currentColor', strokeWidth: 4, strokeLinecap: 'round' }),
          h('path', { d: 'M38 32 L 50 20 M 38 32 L 50 44', stroke: 'currentColor', strokeWidth: 4, strokeLinecap: 'round', strokeLinejoin: 'round' })),
          h('span', {
            className: `kb-icon-dot${state === 'running' ? ' kb-icon-dot-running' : ''}`,
            style: { background: dotColor },
          })))
    }

    function Balls({ state }) {
      // Theme tokens keep the state colors legible in both light and dark; the
      // running dots inherit the surrounding label color.
      const color = state === 'ok'
        ? 'var(--dsw-alias-state-success-primary, #3ddc84)'
        : state === 'fail' ? 'var(--dsw-alias-state-error-primary, #ff5c5c)' : 'currentColor'
      return h('span', {
        className: `kb-balls kb-${state === 'ok' ? 'ok' : state === 'fail' ? 'fail' : state === 'running' ? 'running' : 'idle'}`,
        style: { color },
        title: t(`balls.${state === 'ok' || state === 'fail' || state === 'running' ? state : 'idle'}`),
      }, [0, 1, 2, 3, 4].map(index => h('span', { key: index, style: { animationDelay: `${index * 0.12}s` } })))
    }

    /** The three levels the Batch API accepts, weakest first. */
    const EFFORTS = ['low', 'high', 'max']

    /**
     * Three-stop effort slider: click or drag the rail, or use the arrow / Home /
     * End keys. Reaching the top stop lights the rail violet and starts a
     * continuous spark stream, the same idea as the Codex-style effort slider
     * this replaces a plain select with.
     * @param {{ value: string, disabled?: boolean, onChange: (next: string) => void }} props - controlled value.
     * @returns {any} the slider element.
     */
    function EffortSlider({ value, disabled = false, onChange }) {
      const index = Math.max(0, EFFORTS.indexOf(value))
      const railRef = React.useRef(null)
      const dragging = React.useRef(false)
      const maxed = index === EFFORTS.length - 1

      function commit(nextIndex) {
        if (disabled) return
        const clamped = Math.min(EFFORTS.length - 1, Math.max(0, nextIndex))
        if (EFFORTS[clamped] !== value) onChange(EFFORTS[clamped])
      }

      function pick(event) {
        const rail = railRef.current
        if (disabled || rail === null) return
        const rect = rail.getBoundingClientRect()
        if (rect.width <= 0) return
        const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
        commit(Math.round(ratio * (EFFORTS.length - 1)))
      }

      function onKeyDown(event) {
        if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
          event.preventDefault()
          commit(index + 1)
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
          event.preventDefault()
          commit(index - 1)
        } else if (event.key === 'Home') {
          event.preventDefault()
          commit(0)
        } else if (event.key === 'End') {
          event.preventDefault()
          commit(EFFORTS.length - 1)
        }
      }

      const fraction = EFFORTS.length > 1 ? index / (EFFORTS.length - 1) : 0
      // At the top stop the rail carries a continuous white spark stream: each
      // spark is injected at the right edge, drifts left, and fades out near the
      // far end. Negative delays start the stream mid-flight, and the irregular
      // height/duration/delay comes from a deterministic hash so no timer or
      // state churn is involved.
      const SPARK_COUNT = 24
      const hash = (seed) => {
        const value = Math.sin((seed + 1) * 12.9898) * 10000
        return value - Math.floor(value)
      }
      const sparks = maxed && !disabled
        ? h('div', { className: 'kb-sparks' }, Array.from({ length: SPARK_COUNT }, (_, spark) => h('i', {
            key: spark,
            style: {
              '--kb-y': `${(hash(spark) * 9 - 4.5).toFixed(1)}px`,
              animationDelay: `${(-hash(spark + 101) * 2.6).toFixed(2)}s`,
              animationDuration: `${(1.9 + hash(spark + 211) * 1.3).toFixed(2)}s`,
            },
          })))
        : null

      return h('div', {
        className: `kb-effort${maxed ? ' is-max' : ''}${disabled ? ' is-disabled' : ''}`,
        role: 'slider',
        tabIndex: disabled ? -1 : 0,
        'aria-label': t('form.effort'),
        'aria-valuemin': 0,
        'aria-valuemax': EFFORTS.length - 1,
        'aria-valuenow': index,
        'aria-valuetext': t(`effort.${EFFORTS[index]}`),
        'aria-disabled': disabled ? 'true' : 'false',
        onKeyDown,
      },
      h('div', {
        className: 'kb-effort-rail',
        ref: railRef,
        onPointerDown: event => {
          if (disabled) return
          dragging.current = true
          if (typeof event.currentTarget.setPointerCapture === 'function') {
            event.currentTarget.setPointerCapture(event.pointerId)
          }
          pick(event)
        },
        onPointerMove: event => { if (dragging.current) pick(event) },
        onPointerUp: () => { dragging.current = false },
        onPointerCancel: () => { dragging.current = false },
      },
      h('div', { className: 'kb-effort-fill', style: { width: `${fraction * 100}%` } }),
      h('div', { className: 'kb-effort-thumb', style: { left: `${fraction * 100}%` } }),
      sparks),
      h('div', { className: 'kb-effort-stops' },
        EFFORTS.map((level, stop) => h('span', {
          key: level,
          className: stop <= index ? 'is-done' : '',
        }, t(`effort.${level}`)))))
    }

    /** Batch status → the label the panel shows; unknown statuses print as-is. */
    function statusText(status) {      const key = `status.${status}`
      const text = t(key)
      return text === key ? status : text
    }

    /** finish_reason → the label the result rows show. */
    function finishText(reason) {
      if (reason === '') return ''
      const key = `finish.${reason}`
      const text = t(key)
      return text === key ? reason : text
    }

    /** Terminal-state → indicator state. */
    function indicatorOf(jobs) {
      const newest = jobs[0]
      if (newest === undefined) return { state: 'idle', code: '' }
      if (newest.status === 'completed') {
        return newest.failed > 0
          ? { state: 'fail', code: t('indicator.failed', { count: newest.failed }) }
          : { state: 'ok', code: '' }
      }
      if (['failed', 'expired', 'cancelled'].includes(newest.status)) {
        return { state: 'fail', code: statusText(newest.status) }
      }
      return { state: 'running', code: '' }
    }

    function Panel() {
      const [jobs, setJobs] = React.useState([])
      const [error, setError] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [prompts, setPrompts] = React.useState('')
      const [system, setSystem] = React.useState('')
      const [model, setModel] = React.useState('kimi-k3.1-pro')
      const [models, setModels] = React.useState(['kimi-k3.1-pro'])
      const [effort, setEffort] = React.useState('max')
      const [maxTokens, setMaxTokens] = React.useState('1048576')
      const [window, setWindowSize] = React.useState('24h')
      const [selected, setSelected] = React.useState(null)
      const [result, setResult] = React.useState(null)
      const [resultLoading, setResultLoading] = React.useState(false)
      const [submitted, setSubmitted] = React.useState('')
      const [credential, setCredential] = React.useState(null)
      const [keyInput, setKeyInput] = React.useState('')
      const [keyStatus, setKeyStatus] = React.useState('')
      const [keyBusy, setKeyBusy] = React.useState(false)
      const [testResult, setTestResult] = React.useState(null)
      const [testing, setTesting] = React.useState(false)

      const refresh = React.useCallback(async () => {
        try {
          const state = await call('/state?limit=20')
          setJobs(Array.isArray(state.jobs) ? state.jobs : [])
          setError('')
        } catch (failure) {
          setError(describeFailure(failure))
        }
      }, [])

      React.useEffect(() => {
        void refresh()
        const timer = setInterval(() => { void refresh() }, 5000)
        return () => clearInterval(timer)
      }, [refresh])

      React.useEffect(() => {
        let live = true
        void call('/params')
          .then(value => {
            if (!live) return
            if (typeof value.model === 'string' && value.model !== '') setModel(value.model)
            if (['low', 'high', 'max'].includes(value.reasoning_effort)) setEffort(value.reasoning_effort)
            const tokens = Number(value.max_completion_tokens)
            if (Number.isFinite(tokens) && tokens > 0) setMaxTokens(String(Math.trunc(tokens)))
            if (typeof value.completion_window === 'string' && value.completion_window !== '') {
              setWindowSize(value.completion_window)
            }
          })
          .catch(() => {})
        void call('/models')
          .then(value => {
            if (!live) return
            const listed = Array.isArray(value.models) && value.models.length > 0
              ? value.models
              : [value.default ?? 'kimi-k3.1-pro']
            // Batch pricing excludes the highspeed variants, so keep them out of the picker.
            const offered = listed.filter(id => !id.includes('highspeed'))
            const options = offered.length > 0 ? offered : listed
            setModels(options)
            setModel(current => (options.includes(current) ? current : options[0]))
          })
          .catch(() => {})
        return () => { live = false }
      }, [])

      const selectedJob = selected === null ? undefined : jobs.find(entry => entry.id === selected)
      const outputFileId = selectedJob === undefined ? '' : selectedJob.outputFileId

      // Keyed by the output file, not by the job array: every 5s poll replaces
      // `jobs`, and depending on it re-downloaded the whole result file.
      React.useEffect(() => {
        if (selected === null || outputFileId === '') {
          setResult(null)
          setResultLoading(false)
          return undefined
        }
        let live = true
        setResult(null)
        setResultLoading(true)
        void call('/result', { batchId: selected })
          .then(value => { if (live) setResult(value) })
          .catch(failure => { if (live) setError(describeFailure(failure)) })
          .finally(() => { if (live) setResultLoading(false) })
        return () => { live = false }
      }, [selected, outputFileId])

      const indicator = indicatorOf(jobs)

      React.useEffect(() => {
        void loadCredential()
      }, [])

      async function loadCredential() {
        try {
          setCredential(await call('/credential'))
        } catch {
          setCredential({ supported: false, configured: false, writable: false })
        }
      }

      async function saveKey() {
        const value = keyInput.trim()
        if (value === '') {
          setKeyStatus(t('credential.empty'))
          return
        }
        setKeyBusy(true)
        setKeyStatus('')
        try {
          await call('/credential', { apiKey: value })
          setKeyInput('')
          setKeyStatus(t('credential.saved'))
          await loadCredential()
        } catch (failure) {
          setKeyStatus(describeFailure(failure))
        } finally {
          setKeyBusy(false)
        }
      }

      async function clearKey() {
        setKeyBusy(true)
        setKeyStatus('')
        try {
          await call('/credential', undefined, 'DELETE')
          setKeyStatus(t('credential.cleared'))
          await loadCredential()
        } catch (failure) {
          setKeyStatus(describeFailure(failure))
        } finally {
          setKeyBusy(false)
        }
      }

      async function testConnection() {
        setTesting(true)
        setTestResult(null)
        try {
          const value = await call('/test', undefined, 'POST')
          setTestResult(value)
          if (value.ok && Array.isArray(value.models) && value.models.length > 0) {
            const offered = value.models.filter(id => !id.includes('highspeed'))
            const options = offered.length > 0 ? offered : value.models
            setModels(options)
            setModel(current => (options.includes(current) ? current : options[0]))
          }
        } catch (failure) {
          setTestResult({ ok: false, error: describeFailure(failure) })
        } finally {
          setTesting(false)
        }
      }

      const credentialText = credential === null
        ? t('credential.loading')
        : credential.supported === false
          ? t('credential.unsupported')
          : credential.configured
            ? t('credential.configured', { masked: credential.masked ?? '' }).trim()
            : t('credential.unconfigured')

      /** Source ids come from the credential provider; unknown ids print as-is. */
      function sourceText(source) {
        const key = `credential.source.${source}`
        const text = t(key)
        return text === key ? source : text
      }

      async function submit() {
        const lines = prompts.split('\n').map(line => line.trim()).filter(line => line !== '')
        if (lines.length === 0) { setError(t('submit.empty')); return }
        setBusy(true)
        setError('')
        setSubmitted('')
        try {
          const created = await call('/submit', {
            prompts: lines,
            system: system.trim() === '' ? undefined : system,
            model,
            reasoning_effort: effort,
            max_completion_tokens: Number(maxTokens) > 0 ? Number(maxTokens) : undefined,
            completion_window: window,
            sessionId: currentSessionIdFromContext() || undefined,
          })
          const usedModel = created.model ?? model
          setSubmitted(t(created.wake === true ? 'submit.createdAwake' : 'submit.created', {
            id: created.batchId,
            total: created.total,
            model: usedModel,
          }))
          setSelected(null)
          setResult(null)
          // Remember the choices this batch used, so the dialog opens on them.
          void call('/params', {
            model,
            reasoning_effort: effort,
            max_completion_tokens: Number(maxTokens) > 0 ? Number(maxTokens) : undefined,
            completion_window: window,
          }).catch(() => {})
          await refresh()
        } catch (failure) {
          setError(describeFailure(failure))
        } finally {
          setBusy(false)
        }
      }

      async function cancel(id) {
        try {
          await call('/cancel', { batchId: id })
          await refresh()
        } catch (failure) {
          setError(describeFailure(failure))
        }
      }

      const credentialCard = h('div', { className: 'kb-card' },
        h('div', { className: 'kb-row' },
          h('strong', null, t('credential.title')),
          h('span', { className: 'kb-muted' }, credentialText),
          credential !== null && credential.configured === true && credential.source !== ''
            ? h('span', { className: 'kb-muted' }, t('credential.source', { source: sourceText(credential.source) }))
            : null),
        h('div', { className: 'kb-row' },
          h('input', {
            className: 'kb-input',
            style: { flex: 1, minWidth: 0 },
            type: 'password',
            autoComplete: 'off',
            placeholder: t('credential.placeholder'),
            value: keyInput,
            onChange: event => setKeyInput(event.target.value),
          }),
          h('button', {
            className: 'kb-btn kb-btn-primary',
            disabled: keyBusy || credential?.writable === false,
            onClick: saveKey,
          }, keyBusy ? t('credential.saving') : t('credential.save')),
          h('button', {
            className: 'kb-btn kb-btn-sm',
            disabled: keyBusy || credential?.configured !== true,
            onClick: clearKey,
          }, t('credential.clear')),
          h('button', {
            className: 'kb-btn kb-btn-sm',
            disabled: testing,
            onClick: testConnection,
            title: t('credential.testTitle'),
          }, testing ? t('credential.testing') : t('credential.test'))),
        keyStatus !== '' ? h('div', { className: 'kb-muted' }, keyStatus) : null,
        testResult !== null
          ? h('div', { className: testResult.ok ? 'kb-muted' : 'kb-err' },
              testResult.ok
                ? t('credential.testOk', {
                    ms: testResult.latencyMs,
                    count: testResult.models.length,
                    models: testResult.models.join(', '),
                  })
                : t('credential.testFail', { error: testResult.error }))
          : null,
        credential !== null && credential.supported === false
          ? h('div', { className: 'kb-err' }, t('credential.noStore'))
          : h('div', { className: 'kb-muted' }, t('credential.neverReveal')))

      const formCard = h('div', { className: 'kb-card' },
        h('div', { className: 'kb-grid' },
          h('div', { className: 'kb-field' },
            h('label', null, t('form.prompts')),
            h('textarea', {
              className: 'kb-area',
              value: prompts,
              placeholder: t('form.promptsPlaceholder'),
              onChange: event => setPrompts(event.target.value),
            })),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            h('div', { className: 'kb-field' },
              h('label', null, t('form.model')),
              h('select', { className: 'kb-select', value: model, onChange: event => setModel(event.target.value) },
                models.map(id => h('option', { key: id, value: id }, id)))),
            h('div', { className: 'kb-field' },
              h('label', null, t('form.system')),
              h('input', { className: 'kb-input', value: system, onChange: event => setSystem(event.target.value) })),
            h('div', { className: 'kb-row' },
              h('div', { className: 'kb-field', style: { flex: 2, minWidth: 0 } },
                h('label', null, model.startsWith('kimi-k3') ? t('form.effort') : t('form.effortNonK3')),
                h(EffortSlider, {
                  value: effort,
                  disabled: !model.startsWith('kimi-k3'),
                  onChange: setEffort,
                })),
              h('div', { className: 'kb-field', style: { flex: 1 } },
                h('label', null, t('form.maxTokens')),
                h('div', { className: 'kb-row', style: { gap: 6 } },
                  h('input', {
                    className: 'kb-input',
                    style: { flex: 1, minWidth: 0 },
                    value: maxTokens,
                    onChange: event => setMaxTokens(event.target.value),
                  }),
                  h('button', {
                    className: 'kb-btn kb-btn-sm',
                    title: t('form.maxTitle'),
                    onClick: () => setMaxTokens('1048576'),
                  }, t('form.maxButton'))))),
            h('div', { className: 'kb-field' },
              h('label', null, t('form.window')),
              h('select', { className: 'kb-select', value: window, onChange: event => setWindowSize(event.target.value) },
                h('option', { value: '24h' }, t('form.window24h')),
                h('option', { value: '3d' }, t('form.window3d')),
                h('option', { value: '7d' }, t('form.window7d')))),
            h('div', { className: 'kb-row', style: { marginTop: 'auto' } },
              h('button', { className: 'kb-btn kb-btn-primary', disabled: busy, onClick: submit },
                busy ? t('form.submitting') : t('form.submit')),
              h('span', { className: 'kb-muted' }, submitted === '' ? t('form.oneModel') : submitted)))))

      const jobsCard = h('div', { className: 'kb-card' },
        h('div', { className: 'kb-row' },
          h('strong', null, t('jobs.title')),
          h('button', { className: 'kb-btn kb-btn-sm', onClick: refresh }, t('jobs.refresh'))),
        jobs.length === 0
          ? h('div', { className: 'kb-muted' }, t('jobs.empty'))
          : h('table', { className: 'kb-table' },
              h('thead', null, h('tr', null,
                h('th', null, t('jobs.id')),
                h('th', null, t('jobs.status')),
                h('th', null, t('jobs.progress')),
                h('th', null, t('jobs.failed')),
                h('th', null, t('jobs.created')),
                h('th', null, ''))),
              h('tbody', null, jobs.map(job => h('tr', {
                key: job.id,
                onClick: () => { setSelected(job.id); setResult(null) },
                style: selected === job.id ? { background: 'rgba(122,162,255,.12)' } : undefined,
              },
              h('td', { className: 'kb-mono' }, job.id),
              h('td', null, statusText(job.status)),
              h('td', null, `${job.completed}/${job.total}`),
              h('td', null, job.failed > 0 ? String(job.failed) : '—'),
              h('td', { className: 'kb-mono' }, new Date(job.createdAt * 1000).toLocaleString()),
              h('td', null, ['validating', 'in_progress', 'finalizing', 'cancelling'].includes(job.status)
                ? h('button', {
                    className: 'kb-btn kb-btn-sm',
                    onClick: event => { event.stopPropagation(); void cancel(job.id) },
                  }, t('jobs.cancel'))
                : null))))))

      const resultRows = result === null ? [] : result.rows.map(row => h('div', {
        key: row.customId,
        className: 'kb-item',
      },
      h('div', { className: 'kb-row' },
        h('span', { className: 'kb-mono' }, row.customId),
        h('span', { className: 'kb-muted' },
          t('result.http', { code: row.statusCode })
          + (row.finishReason === '' ? '' : ` · ${finishText(row.finishReason)}`))),
      h('pre', null, row.content !== ''
        ? row.content
        : t('result.emptyAnswer', {
            note: t('result.emptyNote', {
              reason: row.finishReason === '' ? t('result.unknownFinish') : finishText(row.finishReason),
              chars: row.reasoningChars ?? 0,
            }),
          }))))

      const resultCard = selected === null ? null : h('div', { className: 'kb-card' },
        h('div', { className: 'kb-row' },
          h('strong', null, t('result.title')),
          h('span', { className: 'kb-mono kb-muted' }, selected),
          result !== null
            ? h('span', { className: 'kb-muted' }, t('result.summary', {
                ok: result.ok,
                empty: result.empty,
                failed: result.failed,
              }))
            : null,
          result !== null && result.truncated === true
            ? h('span', { className: 'kb-muted' }, t('result.truncated', { limit: result.rowLimit }))
            : null),
        result === null
          ? h('div', { className: 'kb-muted' }, resultLoading ? t('result.loading') : t('result.none'))
          : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } }, resultRows))

      return h('div', { className: 'kb-root' },
        h('style', null, STYLES),
        h('div', { className: 'kb-head' },
          h('h1', { className: 'kb-title' }, t('head.title')),
          h('div', { className: 'kb-head-right' },
            indicator.code !== '' ? h('span', { className: 'kb-mono' }, indicator.code) : null,
            h(Balls, { state: indicator.state }))),
        error !== '' ? h('div', { className: 'kb-err' }, error) : null,
        credentialCard,
        formCard,
        jobsCard,
        resultCard)
    }

    // ---- 加号菜单里的「Kimi 批任务」弹窗 -------------------------------------
    const dialog = { open: false }
    const dialogListeners = new Set()
    function emitDialog() {
      for (const listener of dialogListeners) listener()
    }

    function BatchDialog() {
      const [, force] = React.useReducer(value => value + 1, 0)
      const open = dialog.open
      const [model, setModel] = React.useState('kimi-k3.1-pro')
      const [models, setModels] = React.useState(['kimi-k3.1-pro'])
      const [effort, setEffort] = React.useState('max')
      const [maxTokens, setMaxTokens] = React.useState('1048576')
      const [window, setWindowSize] = React.useState('24h')
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const [saved, setSaved] = React.useState('')

      React.useEffect(() => {
        dialogListeners.add(force)
        return () => { dialogListeners.delete(force) }
      }, [force])

      // Re-run on every open: the dialog starts from the parameters the user
      // saved last time, not from hard-coded defaults.
      React.useEffect(() => {
        if (!open) return undefined
        let live = true
        void call('/params')
          .then(value => {
            if (!live) return
            if (typeof value.model === 'string' && value.model !== '') setModel(value.model)
            if (['low', 'high', 'max'].includes(value.reasoning_effort)) setEffort(value.reasoning_effort)
            const tokens = Number(value.max_completion_tokens)
            if (Number.isFinite(tokens) && tokens > 0) setMaxTokens(String(Math.trunc(tokens)))
            if (typeof value.completion_window === 'string' && value.completion_window !== '') {
              setWindowSize(value.completion_window)
            }
          })
          .catch(() => {})
        void call('/models')
          .then(value => {
            if (!live) return
            const listed = Array.isArray(value.models) && value.models.length > 0
              ? value.models
              : [value.default ?? 'kimi-k3.1-pro']
            const offered = listed.filter(id => !id.includes('highspeed'))
            const options = offered.length > 0 ? offered : listed
            setModels(options)
            setModel(current => (options.includes(current) ? current : options[0]))
          })
          .catch(() => {})
        return () => { live = false }
      }, [open])

      if (!open) return null

      function close() {
        if (busy) return
        dialog.open = false
        emitDialog()
      }

      async function send() {
        setBusy(true)
        setError('')
        try {
          await call('/params', {
            model,
            reasoning_effort: effort,
            max_completion_tokens: Number(maxTokens) > 0 ? Number(maxTokens) : undefined,
            completion_window: window,
          })
          // Confirming hands the composer its `/kimi` input mode. The dialog only
          // stays open when that is impossible — no conversation service, or a
          // draft already holding unrelated text.
          if (seedComposerCommand(clientContext, currentSessionIdFromContext())) {
            dialog.open = false
            emitDialog()
          } else {
            setSaved(t('dialog.saved'))
          }
        } catch (failure) {
          setError(describeFailure(failure))
        } finally {
          setBusy(false)
        }
      }

      const fieldsRow = h('div', { className: 'kb-row' },
        h('div', { className: 'kb-field', style: { flex: 1 } },
          h('label', null, t('form.model')),
          h('select', { className: 'kb-select', value: model, onChange: event => setModel(event.target.value) },
            models.map(id => h('option', { key: id, value: id }, id)))),
        h('div', { className: 'kb-field', style: { flex: 2, minWidth: 0 } },
          h('label', null, t('form.effort')),
          h(EffortSlider, {
            value: effort,
            disabled: !model.startsWith('kimi-k3'),
            onChange: setEffort,
          })))

      const limitsRow = h('div', { className: 'kb-row' },
        h('div', { className: 'kb-field', style: { flex: 1 } },
          h('label', null, t('form.maxTokens')),
          h('div', { className: 'kb-row', style: { gap: 6 } },
            h('input', {
              className: 'kb-input',
              style: { flex: 1, minWidth: 0 },
              value: maxTokens,
              onChange: event => setMaxTokens(event.target.value),
            }),
            h('button', {
              className: 'kb-btn kb-btn-sm',
              title: t('form.maxTitle'),
              onClick: () => setMaxTokens('1048576'),
            }, t('form.maxButton')))),
        h('div', { className: 'kb-field', style: { flex: 1 } },
          h('label', null, t('form.window')),
          h('select', { className: 'kb-select', value: window, onChange: event => setWindowSize(event.target.value) },
            h('option', { value: '24h' }, t('form.window24h')),
            h('option', { value: '3d' }, t('form.window3d')),
            h('option', { value: '7d' }, t('form.window7d')))))

      return h('div', {
        className: 'kb-backdrop',
        onMouseDown: event => { if (event.target === event.currentTarget) close() },
      },
      h('style', null, STYLES),
      h('div', { className: 'kb-dialog', role: 'dialog', 'aria-modal': 'true' },
        h('h2', null, t('dialog.title')),
        h('div', { className: 'kb-muted' }, t('dialog.description')),
        fieldsRow,
        limitsRow,
        error !== '' ? h('div', { className: 'kb-err' }, error) : null,
        saved !== '' ? h('div', { className: 'kb-muted' }, saved) : null,
        h('div', { className: 'kb-dialog-actions' },
          h('button', { className: 'kb-btn kb-btn-sm', disabled: busy, onClick: close }, t('dialog.close')),
          h('button', { className: 'kb-btn kb-btn-primary', disabled: busy, onClick: send },
            busy ? t('dialog.saving') : t('dialog.save')))))
    }

    /** Client context captured in apply; the panel reads the open Session through it. */
    let clientContext
    /**
     * Last Session id seen in the main view. The batch panel is itself a main
     * view, so opening it unmounts the conversation that owns the Session
     * binding and `current` becomes absent — exactly when the user submits. The
     * sampler keeps the last real id so a submission still has someone to wake.
     */
    let rememberedSessionId = ''

    /**
     * Remember the main view's Session while one is bound.
     * @param {any} ctx - client context.
     * @returns {void}
     */
    function sampleMainSession(ctx) {
      try {
        const key = ctx.get('uiSession')?.adapter?.current?.value?.key
        if (typeof key === 'string' && key !== '') rememberedSessionId = key
      } catch {
        // The Session service may not be mounted yet (or at all).
      }
    }

    /**
     * @returns {string} the live main-view Session, else the last one seen.
     */
    function currentSessionIdFromContext() {
      if (clientContext !== undefined) {
        const live = currentSessionId(clientContext)
        if (live !== '') {
          rememberedSessionId = live
          return live
        }
      }
      return rememberedSessionId
    }

    return {
      inject: ['slots'],
      apply(ctx, config) {        clientContext = ctx
        const settings = config === null || config === undefined ? {} : config
        // The client half is a separate plugin instance from the Host row, so it
        // receives no row config: default to enabled and keep a kill switch.
        const composerCommand = settings.composerCommand !== false

        // Sample the main-view Session so a later panel submission can still
        // name it after the panel replaced that view.
        sampleMainSession(ctx)
        const sampler = setInterval(() => sampleMainSession(ctx), 2000)
        sampler.unref?.()
        if (typeof ctx.effect === 'function') ctx.effect(() => () => clearInterval(sampler))

        // Locale service: register once, then translate through it. The service
        // may mount after this bundle (immediately: true), so fall back to an
        // inject callback as well; until either arrives the Chinese dictionary
        // keeps the panel readable.
        let localeBound = false
        const bindLocale = (locale) => {
          if (localeBound || locale === undefined) return
          if (typeof locale.register !== 'function' || typeof locale.bind !== 'function') return
          localeBound = true
          try {
            const register = () => locale.register(NS, STRINGS)
            if (typeof ctx.effect === 'function') ctx.effect(register)
            else register()
            translate = locale.bind(NS)
          } catch {
            localeBound = false
          }
        }
        if (typeof ctx.get === 'function') bindLocale(ctx.get('locale'))
        if (!localeBound && typeof ctx.inject === 'function') {
          ctx.inject(['locale'], scope => bindLocale(scope.locale))
        }

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
        }, Panel))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 30,
          label: () => t('head.title'),
        }, Icon))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'kimi-batch-dialog',
        }, BatchDialog))

        // Clicking the Host command `kimi` in the +/slash menu opens the
        // parameter dialog instead of entering its input mode; typing
        // `/kimi <text>` still executes the command with that text, so the
        // argued form is untouched. A composition whose command surface has no
        // `decorate` keeps the older standalone row as a fallback.
        let commandRegistered = false
        const openDialog = () => {
          dialog.open = true
          emitDialog()
        }
        const decorateCommand = (commandUi) => {
          if (commandRegistered || typeof commandUi.decorate !== 'function') return false
          try {
            commandUi.decorate({
              name: 'kimi',
              available: () => true,
              ui: { kind: 'action', run: openDialog },
            })
            commandRegistered = true
            return true
          } catch {
            return false
          }
        }
        const registerCommand = (commandUi) => {
          if (commandRegistered || commandUi === undefined || typeof commandUi.register !== 'function') return undefined
          try {
            const dispose = commandUi.register({
              name: 'kimi-params',
              label: () => t('command.label'),
              description: () => t('command.description'),
              available: () => true,
              ui: { kind: 'action', run: openDialog },
            })
            commandRegistered = true
            return dispose
          } catch {
            return undefined
          }
        }
        const attachCommandUi = (commandUi) => {
          if (commandUi === undefined || commandRegistered) return
          if (decorateCommand(commandUi)) return
          registerCommand(commandUi)
        }
        if (composerCommand && typeof ctx.get === 'function') attachCommandUi(ctx.get('commandUi'))
        if (composerCommand && !commandRegistered && typeof ctx.inject === 'function') {
          ctx.inject(['commandUi'], scope => attachCommandUi(scope.commandUi))
        }
      },
      // Exported so the browser-half test can drive the composer contract
      // without rendering React; the module loader ignores extra members.
      seedComposerCommand,
    }
  },
})
