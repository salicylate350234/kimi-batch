/**
 * dsh-kimi-batch — browser half.
 *
 * Registers one sidebar entry (Kimi icon + 批处理任务) and one global main panel.
 * The panel talks to the Host half over the plugin's own /kimi-batch/api routes:
 * it polls the recent-job list, submits jobs, and loads one job's answers.
 */

window.__ModuleLoader__.load({
  id: 'dsh-kimi-batch',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PANEL_ID = 'kimi-batch'
    const API = '/kimi-batch/api'

    /** @type {(path: string, body?: unknown, method?: string) => Promise<any>} */
    async function call(path, body, method) {
      const verb = method ?? (body === undefined ? 'GET' : 'POST')
      /** @type {Record<string, string>} */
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
      if (!response.ok) throw new Error(value?.error ?? `HTTP ${response.status}`)
      return value
    }

    const STYLES = `
      .kb-root { padding: 24px; max-width: 1100px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; color: inherit; }
      .kb-head { display: flex; align-items: center; gap: 12px; }
      .kb-title { font-size: 18px; font-weight: 600; margin: 0; }
      .kb-head-right { margin-left: auto; display: flex; align-items: center; gap: 10px; font-size: 12px; opacity: .85; }
      .kb-balls { display: inline-flex; align-items: center; gap: 4px; }
      .kb-balls span { width: 6px; height: 6px; border-radius: 50%; background: currentColor; opacity: .35; }
      .kb-running span { animation: kb-bounce .9s infinite ease-in-out; opacity: .9; box-shadow: 0 0 0 1px rgba(255,255,255,.55); }
      .kb-ok span, .kb-fail span { opacity: 1; }
      .kb-card { border: 1px solid rgba(128,128,128,.28); border-radius: 10px; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
      .kb-grid { display: grid; grid-template-columns: minmax(0,1.4fr) minmax(0,1fr); gap: 12px; }
      .kb-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
      .kb-field label { opacity: .7; }
      .kb-input, .kb-select, .kb-area { background: rgba(128,128,128,.12); color: inherit; border: 1px solid rgba(128,128,128,.3); border-radius: 6px; padding: 6px 8px; font: inherit; font-size: 13px; }
      .kb-area { min-height: 132px; resize: vertical; font-family: ui-monospace, Consolas, monospace; }
      .kb-row { display: flex; align-items: center; gap: 8px; }
      .kb-btn { background: rgba(122,162,255,.18); color: inherit; border: 1px solid rgba(122,162,255,.5); border-radius: 6px; padding: 6px 14px; font: inherit; font-size: 13px; cursor: pointer; }
      .kb-btn:disabled { opacity: .5; cursor: default; }
      .kb-btn-sm { padding: 2px 8px; font-size: 12px; }
      .kb-table { width: 100%; border-collapse: collapse; font-size: 13px; }
      .kb-table th, .kb-table td { text-align: left; padding: 6px 8px; border-bottom: 1px solid rgba(128,128,128,.18); white-space: nowrap; }
      .kb-table tbody tr { cursor: pointer; }
      .kb-table tbody tr:hover { background: rgba(128,128,128,.12); }
      .kb-mono { font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
      .kb-err { color: #ff6b6b; font-size: 12px; }
      .kb-muted { opacity: .6; font-size: 12px; }
      .kb-item { border: 1px solid rgba(128,128,128,.18); border-radius: 8px; padding: 10px; }
      .kb-item pre { margin: 6px 0 0; white-space: pre-wrap; word-break: break-word; font-size: 12px; max-height: 260px; overflow: auto; }
      .kb-backdrop { position: fixed; inset: 0; z-index: 60; background: rgba(0,0,0,.45); display: flex; align-items: center; justify-content: center; padding: 24px; }
      .kb-dialog { width: min(640px, 100%); max-height: 86vh; overflow: auto; background: Canvas; color: CanvasText; border: 1px solid rgba(128,128,128,.35); border-radius: 12px; padding: 18px; display: flex; flex-direction: column; gap: 12px; box-shadow: 0 18px 48px rgba(0,0,0,.45); }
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

      const dotColor = state === 'fail' ? '#ff5c5c' : state === 'ok' ? '#3ddc84' : state === 'running' ? '#ffffff' : 'transparent'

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
      const color = state === 'ok' ? '#3ddc84' : state === 'fail' ? '#ff5c5c' : '#000000'
      return h('span', {
        className: `kb-balls kb-${state === 'ok' ? 'ok' : state === 'fail' ? 'fail' : state === 'running' ? 'running' : 'idle'}`,
        style: { color },
        title: state === 'running' ? '运行中' : state === 'ok' ? '成功' : state === 'fail' ? '失败' : '空闲',
      }, [0, 1, 2, 3, 4].map(index => h('span', { key: index, style: { animationDelay: `${index * 0.12}s` } })))
    }

    /** Batch status → the label the panel shows. */
    const STATUS_TEXT = {
      validating: '校验中',
      in_progress: '运行中',
      finalizing: '收尾中',
      completed: '已完成',
      failed: '失败',
      expired: '已过期',
      cancelling: '取消中',
      cancelled: '已取消',
    }

    function statusText(status) {
      return STATUS_TEXT[status] ?? status
    }

    /** finish_reason → the label the result rows show. */
    const FINISH_TEXT = {
      stop: '正常结束',
      length: '达到输出上限',
      tool_calls: '工具调用',
      content_filter: '内容过滤',
    }

    /** Terminal-state → indicator state. */
    function indicatorOf(jobs) {
      const newest = jobs[0]
      if (newest === undefined) return { state: 'idle', code: '' }
      if (newest.status === 'completed') {
        return newest.failed > 0
          ? { state: 'fail', code: `${newest.failed} 条失败` }
          : { state: 'ok', code: '' }
      }
      if (['failed', 'expired', 'cancelled'].includes(newest.status)) {
        return { state: 'fail', code: `${statusText(newest.status)} ${newest.status.toUpperCase()}` }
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
      const [maxTokens, setMaxTokens] = React.useState('64000')
      const [window, setWindowSize] = React.useState('24h')
      const [selected, setSelected] = React.useState(null)
      const [result, setResult] = React.useState(null)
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
          setError(failure?.message ?? String(failure))
        }
      }, [])

      React.useEffect(() => {
        void refresh()
        const timer = setInterval(() => { void refresh() }, 5000)
        return () => clearInterval(timer)
      }, [refresh])

      React.useEffect(() => {
        let live = true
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

      React.useEffect(() => {
        if (selected === null) return
        const job = jobs.find(entry => entry.id === selected)
        if (job === undefined) return
        if (job.outputFileId === '') { setResult(null); return }
        let live = true
        void call('/result', { batchId: selected })
          .then(value => { if (live) setResult(value) })
          .catch(failure => { if (live) setError(failure?.message ?? String(failure)) })
        return () => { live = false }
      }, [selected, jobs])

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
          setKeyStatus('请先粘贴 API Key')
          return
        }
        setKeyBusy(true)
        setKeyStatus('')
        try {
          await call('/credential', { apiKey: value })
          setKeyInput('')
          setKeyStatus('已保存，下一批任务立即生效')
          await loadCredential()
        } catch (failure) {
          setKeyStatus(failure?.message ?? String(failure))
        } finally {
          setKeyBusy(false)
        }
      }

      async function clearKey() {
        setKeyBusy(true)
        setKeyStatus('')
        try {
          await call('/credential', undefined, 'DELETE')
          setKeyStatus('已清除；若环境变量里还有同名密钥，会继续用它')
          await loadCredential()
        } catch (failure) {
          setKeyStatus(failure?.message ?? String(failure))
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
          setTestResult({ ok: false, error: failure?.message ?? String(failure) })
        } finally {
          setTesting(false)
        }
      }

      const SOURCE_TEXT = {
        env: '环境变量',
        file: '凭据文件',
        'user-env': '用户环境变量',
        'project-env': '项目环境变量',
      }
      const credentialText = credential === null
        ? '读取中…'
        : credential.supported === false
          ? '不可用'
          : credential.configured
            ? `已配置${credential.masked ? ` ${credential.masked}` : ''}`
            : '未配置'

      async function submit() {
        const lines = prompts.split('\n').map(line => line.trim()).filter(line => line !== '')
        if (lines.length === 0) { setError('请至少输入一行提示词'); return }
        setBusy(true)
        setError('')
        try {
          await call('/submit', {
            prompts: lines,
            system: system.trim() === '' ? undefined : system,
            model,
            reasoning_effort: effort,
            max_completion_tokens: Number(maxTokens) > 0 ? Number(maxTokens) : undefined,
            completion_window: window,
          })
          setSelected(null)
          setResult(null)
          await refresh()
        } catch (failure) {
          setError(failure?.message ?? String(failure))
        } finally {
          setBusy(false)
        }
      }

      async function cancel(id) {
        try {
          await call('/cancel', { batchId: id })
          await refresh()
        } catch (failure) {
          setError(failure?.message ?? String(failure))
        }
      }

      return h('div', { className: 'kb-root' },
        h('style', null, STYLES),
        h(BatchDialog),
        h('div', { className: 'kb-head' },
          h('h1', { className: 'kb-title' }, '批处理任务'),
          h('div', { className: 'kb-head-right' },
            indicator.code !== '' ? h('span', { className: 'kb-mono' }, indicator.code) : null,
            h(Balls, { state: indicator.state }))),
        error !== '' ? h('div', { className: 'kb-err' }, error) : null,
        h('div', { className: 'kb-card' },
          h('div', { className: 'kb-row' },
            h('strong', null, 'API Key（BYOK）'),
            h('span', { className: 'kb-muted' }, credentialText),
            credential !== null && credential.configured === true && credential.source !== ''
              ? h('span', { className: 'kb-muted' }, `· 来源：${SOURCE_TEXT[credential.source] ?? credential.source}`)
              : null),
          h('div', { className: 'kb-row' },
            h('input', {
              className: 'kb-input',
              style: { flex: 1, minWidth: 0 },
              type: 'password',
              autoComplete: 'off',
              placeholder: '粘贴 Kimi API Key（sk-…），只写不读',
              value: keyInput,
              onChange: event => setKeyInput(event.target.value),
            }),
            h('button', {
              className: 'kb-btn',
              disabled: keyBusy || credential?.writable === false,
              onClick: saveKey,
            }, keyBusy ? '保存中…' : '保存'),
            h('button', {
              className: 'kb-btn kb-btn-sm',
              disabled: keyBusy || credential?.configured !== true,
              onClick: clearKey,
            }, '清除'),
            h('button', {
              className: 'kb-btn kb-btn-sm',
              disabled: testing,
              onClick: testConnection,
              title: '用当前密钥请求一次 /v1/models，不产生推理费用',
            }, testing ? '测试中…' : '测试连接')),
          keyStatus !== '' ? h('div', { className: 'kb-muted' }, keyStatus) : null,
          testResult !== null
            ? h('div', { className: testResult.ok ? 'kb-muted' : 'kb-err' },
                testResult.ok
                  ? `连接正常 · ${testResult.latencyMs}ms · 可用模型 ${testResult.models.length} 个：${testResult.models.join('、')}`
                  : `连接失败：${testResult.error}`)
            : null,
          credential !== null && credential.supported === false
            ? h('div', { className: 'kb-err' }, '当前配置没有凭据存储，无法在面板保存密钥')
            : h('div', { className: 'kb-muted' }, '密钥写入 harness 凭据库（.credentials.yaml），面板永不回显明文。')),
        h('div', { className: 'kb-card' },
          h('div', { className: 'kb-grid' },
            h('div', { className: 'kb-field' },
              h('label', null, '提示词（每行一条 = 一个请求）'),
              h('textarea', {
                className: 'kb-area',
                value: prompts,
                placeholder: '第一行的提示词\n第二行的提示词',
                onChange: event => setPrompts(event.target.value),
              })),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
              h('div', { className: 'kb-field' },
                h('label', null, '模型'),
                h('select', { className: 'kb-select', value: model, onChange: event => setModel(event.target.value) },
                  models.map(id => h('option', { key: id, value: id }, id)))),
              h('div', { className: 'kb-field' },
                h('label', null, 'system（可选，全部请求共用）'),
                h('input', { className: 'kb-input', value: system, onChange: event => setSystem(event.target.value) })),
              h('div', { className: 'kb-row' },
                h('div', { className: 'kb-field', style: { flex: 1 } },
                  h('label', null, model.startsWith('kimi-k3') ? '思考强度' : '思考强度（非 K3 模型不发送）'),
                  h('select', {
                    className: 'kb-select',
                    value: effort,
                    disabled: !model.startsWith('kimi-k3'),
                    onChange: event => setEffort(event.target.value),
                  },
                  h('option', { value: 'low' }, 'low'), h('option', { value: 'high' }, 'high'), h('option', { value: 'max' }, 'max'))),
                h('div', { className: 'kb-field', style: { flex: 1 } },
                  h('label', null, '最大输出token'),
                  h('div', { className: 'kb-row', style: { gap: 6 } },
                    h('input', {
                      className: 'kb-input',
                      style: { flex: 1, minWidth: 0 },
                      value: maxTokens,
                      onChange: event => setMaxTokens(event.target.value),
                    }),
                    h('button', {
                      className: 'kb-btn kb-btn-sm',
                      title: '设为 1048576（K3 系列上限）',
                      onClick: () => setMaxTokens('1048576'),
                    }, '最大')))),
              h('div', { className: 'kb-field' },
                h('label', null, '截止日期'),
                h('select', { className: 'kb-select', value: window, onChange: event => setWindowSize(event.target.value) },
                  h('option', { value: '24h' }, '24 小时内'), h('option', { value: '3d' }, '3 天内'), h('option', { value: '7d' }, '7 天内'))),
              h('div', { className: 'kb-row', style: { marginTop: 'auto' } },
                h('button', { className: 'kb-btn', disabled: busy, onClick: submit }, busy ? '提交中…' : '提交批任务'),
                h('span', { className: 'kb-muted' }, '一个批次只能用一个模型')))),
        ),
        h('div', { className: 'kb-card' },
          h('div', { className: 'kb-row' },
            h('strong', null, '最近任务'),
            h('button', { className: 'kb-btn kb-btn-sm', onClick: refresh }, '刷新')),
          jobs.length === 0
            ? h('div', { className: 'kb-muted' }, '还没有批任务。')
            : h('table', { className: 'kb-table' },
                h('thead', null, h('tr', null,
                  h('th', null, '任务 ID'), h('th', null, '状态'), h('th', null, '进度'),
                  h('th', null, '失败'), h('th', null, '创建时间'), h('th', null, ''))),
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
                    }, '取消')
                  : null)))))),
        selected === null ? null : h('div', { className: 'kb-card' },
          h('div', { className: 'kb-row' },
            h('strong', null, '结果'),
            h('span', { className: 'kb-mono kb-muted' }, selected),
            result !== null ? h('span', { className: 'kb-muted' }, `成功 ${result.ok} · 空 ${result.empty} · 失败 ${result.failed}`) : null),
          result === null
            ? h('div', { className: 'kb-muted' }, '该任务还没有可下载的结果。')
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                result.rows.map(row => h('div', { key: row.customId, className: 'kb-item' },
                  h('div', { className: 'kb-row' },
                    h('span', { className: 'kb-mono' }, row.customId),
                    h('span', { className: 'kb-muted' }, `HTTP ${row.statusCode}${row.finishReason === '' ? '' : ` · ${FINISH_TEXT[row.finishReason] ?? row.finishReason}`}`)),
                  h('pre', null, row.content !== '' ? row.content : `[空答案] ${row.reasoningNote}`)))))
      )
    }

    // ---- 加号菜单里的「Kimi 批任务」弹窗 -------------------------------------
    const dialog = { open: false, sessionId: '' }
    const dialogListeners = new Set()
    function emitDialog() {
      for (const listener of dialogListeners) listener()
    }

    function BatchDialog() {
      const [, force] = React.useReducer(value => value + 1, 0)
      const [prompts, setPrompts] = React.useState('')
      const [model, setModel] = React.useState('kimi-k3.1-pro')
      const [models, setModels] = React.useState(['kimi-k3.1-pro'])
      const [effort, setEffort] = React.useState('max')
      const [maxTokens, setMaxTokens] = React.useState('64000')
      const [window, setWindowSize] = React.useState('24h')
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')

      React.useEffect(() => {
        dialogListeners.add(force)
        return () => { dialogListeners.delete(force) }
      }, [force])

      React.useEffect(() => {
        if (!dialog.open) return undefined
        let live = true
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
      }, [])

      if (!dialog.open) return null

      function close() {
        if (busy) return
        dialog.open = false
        emitDialog()
      }

      async function send() {
        const lines = prompts.split('\n').map(line => line.trim()).filter(line => line !== '')
        if (lines.length === 0) {
          setError('请至少输入一行提示词')
          return
        }
        setBusy(true)
        setError('')
        try {
          await call('/send', {
            sessionId: dialog.sessionId,
            prompts: lines,
            model,
            reasoning_effort: effort,
            max_completion_tokens: Number(maxTokens) > 0 ? Number(maxTokens) : undefined,
            completion_window: window,
          })
          setPrompts('')
          dialog.open = false
          emitDialog()
        } catch (failure) {
          setError(failure?.message ?? String(failure))
        } finally {
          setBusy(false)
        }
      }

      return h('div', { className: 'kb-backdrop', onMouseDown: event => { if (event.target === event.currentTarget) close() } },
        h('style', null, STYLES),
        h('div', { className: 'kb-dialog', role: 'dialog', 'aria-modal': 'true' },
          h('h2', null, 'Kimi 批任务'),
          h('div', { className: 'kb-muted' }, '确认后由模型通过 agent 提交；任务结束时会自动唤醒本会话汇总结果。'),
          h('div', { className: 'kb-field' },
            h('label', null, '提示词（每行一条 = 一个请求）'),
            h('textarea', {
              className: 'kb-area',
              value: prompts,
              placeholder: '第一行的提示词\n第二行的提示词',
              onChange: event => setPrompts(event.target.value),
            })),
          h('div', { className: 'kb-row' },
            h('div', { className: 'kb-field', style: { flex: 1 } },
              h('label', null, '模型'),
              h('select', { className: 'kb-select', value: model, onChange: event => setModel(event.target.value) },
                models.map(id => h('option', { key: id, value: id }, id)))),
            h('div', { className: 'kb-field', style: { flex: 1 } },
              h('label', null, '思考强度'),
              h('select', {
                className: 'kb-select',
                value: effort,
                disabled: !model.startsWith('kimi-k3'),
                onChange: event => setEffort(event.target.value),
              },
              h('option', { value: 'low' }, 'low'), h('option', { value: 'high' }, 'high'), h('option', { value: 'max' }, 'max')))),
          h('div', { className: 'kb-row' },
            h('div', { className: 'kb-field', style: { flex: 1 } },
              h('label', null, '最大输出token'),
              h('div', { className: 'kb-row', style: { gap: 6 } },
                h('input', {
                  className: 'kb-input',
                  style: { flex: 1, minWidth: 0 },
                  value: maxTokens,
                  onChange: event => setMaxTokens(event.target.value),
                }),
                h('button', {
                  className: 'kb-btn kb-btn-sm',
                  title: '设为 1048576（K3 系列上限）',
                  onClick: () => setMaxTokens('1048576'),
                }, '最大'))),
            h('div', { className: 'kb-field', style: { flex: 1 } },
              h('label', null, '截止时间'),
              h('select', { className: 'kb-select', value: window, onChange: event => setWindowSize(event.target.value) },
                h('option', { value: '24h' }, '24 小时内'), h('option', { value: '3d' }, '3 天内'), h('option', { value: '7d' }, '7 天内')))),
          error !== '' ? h('div', { className: 'kb-err' }, error) : null,
          h('div', { className: 'kb-dialog-actions' },
            h('button', { className: 'kb-btn kb-btn-sm', disabled: busy, onClick: close }, '取消'),
            h('button', { className: 'kb-btn', disabled: busy, onClick: send }, busy ? '提交中…' : '交给模型发送'))))
    }

    return {
      inject: ['slots'],
      apply(ctx, config) {
        const settings = config === null || config === undefined ? {} : config
        // The client half is a separate plugin instance from the Host row, so it
        // receives no row config: default to enabled and keep a kill switch.
        const composerCommand = settings.composerCommand !== false
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
        }, Panel))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 30,
          label: '批处理任务',
        }, Icon))
        // commandUi is published by @deepseek-ai/dsh-client-ui-commands after
        // its own dependencies settle. Try the live service first and also wait
        // for it through a deferred injection; the first success wins.
        if (composerCommand) {
          let registered = false
          const registerCommand = (commandUi) => {
            if (registered || commandUi === undefined || typeof commandUi.register !== 'function') return undefined
            try {
              const dispose = commandUi.register({
                name: 'kimi-batch',
                label: () => 'Kimi 批任务',
                description: () => '批量提交到 Kimi Batch API，完成后自动唤醒模型',
                // Required by CommandContribution: the menu calls it on every
                // candidate pass, and a missing member fails the whole menu.
                available: () => true,
                ui: {
                  kind: 'action',
                  run: session => {
                    dialog.sessionId = String(session?.sessionId ?? session?.id ?? '')
                    dialog.open = true
                    emitDialog()
                    try {
                      ctx.layout?.selectPanel?.(PANEL_ID)
                    } catch {
                      // Opening the panel is a convenience; the dialog still opens.
                    }
                  },
                },
              })
              registered = true
              return dispose
            } catch {
              return undefined
            }
          }
          if (typeof ctx.get === 'function') registerCommand(ctx.get('commandUi'))
          if (!registered && typeof ctx.inject === 'function') {
            ctx.inject(['commandUi'], scope => registerCommand(scope.commandUi))
          }
        }
      },
    }
  },
})
