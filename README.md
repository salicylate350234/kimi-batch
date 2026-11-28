# dsh-kimi-batch

Kimi（Moonshot）Batch API 的 DeepSeek Harness 插件：**左侧栏面板 + 四个工具**，用批量价（标准价 60%）跑大规模异步任务。

模型默认 `kimi-k3.1-pro`，工具与面板都可为单个批次另选模型；一个批次只能用一个模型，且必须是[批量推理定价](https://platform.kimi.com/docs/pricing/batch)里列出的模型（highspeed 变体不在其中）。

## 功能

**左侧栏「批处理任务」面板**

- **BYOK**：面板内粘贴 API Key，写进 harness 凭据库（`.credentials.yaml`），支持保存/清除、只写不读、显示掩码与来源
- **测试连接**：一次 `GET /v1/models`，显示延迟、可用模型，不产生推理费用
- **提交表单**：提示词（一行一条）、system（整批共用，真实写进每个请求）、模型、**思考强度滑条**（低 / 高 / 最大，可点可拖可键盘）、最大输出token（含「最大」= 1048576 一键按钮）、截止日期
- **任务表**：状态（校验中/运行中/收尾中/已完成/已过期/已取消）、进度、失败数、创建时间，可取消，5 秒自动刷新
- **结果区**：点任务行逐条查看回答；空答案会标出结束原因与思考长度；超过 500 条时明确提示只显示前 500 条
- **状态指示**：面板标题右侧 5 个球——运行中依次跳动、成功绿球、失败红球 + 错误码；侧栏图标右下角同色角标（每 10 秒刷新）

**模型工具（agent 可调用）**

| 工具 | 作用 |
| --- | --- |
| `kimi_batch_submit` | 用 `requests` 数组或现成 `.jsonl` 提交；可指定 `model`（默认 `kimi-k3.1-pro`），自动剔除 batch 禁用的采样参数，校验 `custom_id` 唯一与 100MB 上限 |
| `kimi_batch_status` | 按 id 查或列最近任务，可 `waitSeconds` 短等 0–55 秒 |
| `kimi_batch_fetch` | 下载 `output.jsonl`（有错误文件时一并下载）并汇总条数与前几条结果 |
| `kimi_batch_cancel` | 取消校验中/运行中/收尾中的任务 |

**加号菜单「kimi」→ 参数弹窗**

输入框的 `+` 菜单（与 `/` 同一入口）里那条 **kimi** 就是本插件的宿主命令；点它不再进入命令输入模式，而是直接弹出参数窗口（模型 / 思考强度 / 最大输出token / 截止时间）。**确认后弹窗关闭，输入框自动进入 `/kimi` 输入模式**（已填好 `/kimi ` 并聚焦，占位提示就是命令声明的 `<要做什么>`），你直接写需求回车即可交给当前会话的模型。参数窗口每次打开都会读回上次保存的参数，面板提交也会记住本次选择。

> 实现方式：点 kimi 走 `commandUi.decorate`（裸调用显示弹窗），确认后通过 `ctx.conversation.input.for(session).setDraft('/kimi ')` + `focus()` 把草稿交回输入机。草稿里已有无关文字时不会覆盖，弹窗会保留并提示你手敲 `/kimi`。命令面板不支持 decorate 时，插件退回注册一条独立的「Kimi 批任务参数」菜单项。

`/kimi` 也支持行内参数，未写的字段沿用弹窗保存值：`/kimi --model=kimi-k3 --effort=low --tokens=200000 --window=7d 把这段话分类`。

**界面语言与主题**

- 文案：面板、弹窗、加号菜单都走 Client locale service（命名空间 `kimi-batch`，内置中英文两套词典，含思考强度的 `低/高/最大`），Web UI 切到英文时同步变化，其他语言回落到英文；词典未就绪时先用中文渲染，不会出现裸 key。宿主命令本身只有一份字符串、没有语言维度，所以 `kimi` 行的说明与输入提示写成中英双语。
- 配色：全部使用主题 token（`--dsw-alias-bg-layer-*`、`--dsw-alias-bg-overlay`、`--dsw-alias-label-*`、`--dsw-alias-border-*`、`--dsw-alias-state-*`），随浅色/深色主题自动切换；`color-scheme` 跟随 `body[data-ds-dark-theme]`，因此**原生下拉列表的每一行**也显式着色，深色模式下不会再出现白字白底。

**完成后自动唤醒**

- **工具 / `/kimi` 提交**：`kimi_batch_submit` 会把这次等待登记成一个后台任务（`kimi` 作业），按 15 秒轮询批任务状态；任务结束时由作业完成通知唤醒会话里的模型，让它调用 `kimi_batch_fetch` 取回并汇总结果。若当前组合没有作业控制器，则自动退回定时投递（schedule）唤醒；两者都没有时不登记，提交结果里也不承诺唤醒。
- **面板直接提交**：批处理面板本身占着主视图，打开它就把对话视图顶掉了；所以插件在页面加载后持续记住"主视图最后停留的会话"，提交时把该 id 一起发给 Host，完成后同样唤醒那个会话。本次加载后从未打开过任何会话时无从唤醒，提交结果里 `wake` 为 false，面板也只做轮询展示。

## 安装

1. 把整个目录放到任意位置（不要放进 `node_modules`）。
2. DSH → 设置 → 插件 → **添加插件** → 选择这个目录。
3. 刷新页面；左侧栏出现 Kimi 图标和「批处理任务」。

也可以用 `plugin_manager` 的 `install_bundle`，`target` 填这个目录的绝对路径。

## 使用

1. 打开「批处理任务」，在顶部 **API Key（BYOK）** 里粘贴 `sk-...`，点 **测试连接** 确认可用模型。
2. 每行写一条提示词，选好模型、思考强度、输出上限、截止日期，点 **提交批任务**。
3. 任务在后台异步跑；面板 5 秒刷新一次，状态球与侧栏角标同步变化。
4. 完成后点任务行查看逐条回答；完整结果同时保存到工作区 `.dsh/kimi-batch/<batchId>/output.jsonl`。

## 参数说明

- **模型 `model`**：默认 `kimi-k3.1-pro`。必须是批量定价支持的模型，一个批次一个模型；工具会把该模型写进每一行，`jsonl` 输入同样会被改写。
- **思考强度 `reasoning_effort`**：`low` / `high` / `max`，默认 `max`。界面是一条三档滑条（点击轨道、拖动、方向键 / Home / End 都能改），换档时旋钮与填充有过渡动效；**停在 `max` 时轨道点亮为紫色，并从轨道最右端持续飘出白色星尘，向左掠过、在靠近左端时淡出**（系统开启「减少动态效果」时自动关闭粒子与动画）。仅 K3 系列接受该字段；其他模型会自动丢弃（它们用旧版的 `thinking`）。
- **最大输出token `max_completion_tokens`**：面板与弹窗的默认值就是 K3 的上限 **1048576**（1M），「最大」按钮同样设为该值；超过 1048576 的输入会被夹到该上限再提交，工具侧不传则用模型默认（K3 为 131072）。到顶时 `finish_reason` 为 `length`，正文可能为空——长任务别把限额调低。
- **截止日期 `completion_window`**：面板提供 24h / 3d / 7d 三档；接口本身接受 12h–7d，超时任务变 `expired`。
- 批量接口禁止 `temperature`、`top_p`、`n`、`presence_penalty`、`frequency_penalty`，插件会自动剔除。

## 安全

- 面板后端路由（`/kimi-batch/api/*`）用的是和 DSH 自己 `/api` 传输同一套闸门（`dsh-client-connection` 的 `api-request-trust`）：
  - `Host` 必须是本机回环名（或插件配置 `allowedHosts` 里声明的主机）——这是防 DNS rebinding 的关键；
  - 带 `sec-fetch-site: cross-site` 的请求一律拒绝；
  - 带了 `Origin` 就必须与 `Host` 完全一致；字面量 `null`（沙箱 iframe、`file:` 页面）解析失败，同样拒绝。
- **不带 `Origin` 的请求是放行的**：浏览器发起的普通读取本来就不带标记，桌面端（Electron）经由 IPC 桥转发的请求也不带——DSH 自己的 `/api` 也按这个规则放行，否则整个桌面端都不可用。
- 因此跨站页面、沙箱 iframe、DNS rebinding 都拿不到密钥状态、任务列表与结果；但**本机进程**（任何脚本）仍可自行构造请求访问这些路由，这不是用户级授权，只是浏览器侧的 CSRF/rebinding 防护。
- API Key 只写不读：面板拿到的只有 `configured / source / masked`，明文不会回显。

## 产物位置

- 提交时归一化后的请求：`<工作区>/.dsh/kimi-batch/<时间戳>-requests.jsonl`
- 下载的结果：`<工作区>/.dsh/kimi-batch/<batchId>/output.jsonl`（有错误文件时另有 `error.jsonl`）

## 限制

- 单个输入文件 ≤ 100MB，一个批次只能一个模型，`custom_id` 必须唯一。
- 只有批量定价内列出的模型可用（如 `kimi-k3.1-pro`、`kimi-k3`）；highspeed 变体不在其中。
- 批处理是异步文件作业，没有流式输出；进度只能轮询。

## 开发

```bash
node --check index.js && node --check client.js && node --check kimi.js
node dev/selftest.mjs            # 纯逻辑单测
node test/mock-kimi.test.mjs     # 本地 mock Kimi 服务，端到端跑四个工具
node test/routes.test.mjs        # 面板 HTTP 路由：system/模型透传、同源鉴权、唤醒、错误码、截断标志
node test/client-apply.test.mjs  # 浏览器半的注册、+ 菜单贡献与 en/zh 词典键对齐
```

`dev/` 下的真接口脚本（`live-test.mjs`、`watch.mjs`、`resubmit.mjs` 等）需要 `MOONSHOT_API_KEY`（环境变量或 `~/.dsh/.credentials.yaml`）；它们不会随 npm 包发布。

## 目录

| 文件 | 作用 |
| --- | --- |
| `index.js` | Host 插件：四个工具 + `/kimi-batch/api/*` 路由（面板后端） |
| `client.js` | 浏览器插件：侧栏入口、面板、参数弹窗、状态球与角标、en/zh 词典 |
| `kimi.js` | 纯逻辑：请求整形、JSONL 规范化、结果统计 |
| `cordis.patch.yml` | 插件行与配置（`apiKeyEnv`、`baseURL`、可选 `allowedHosts`） |
| `test/` | 离线测试：mock Kimi 服务、面板路由、浏览器半 |
| `dev/` | 手动调试脚本（不发布） |

## License

MIT
