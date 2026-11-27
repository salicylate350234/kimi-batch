# dsh-kimi-batch

Kimi（Moonshot）Batch API 的 DeepSeek Harness 插件：**左侧栏面板 + 四个工具**，用批量价（标准价 60%）跑大规模异步任务。

模型默认 `kimi-k3.1-pro`，面板里可切换账号可见的批量模型（自动过滤 highspeed）。

## 功能

**左侧栏「批处理任务」面板**

- **BYOK**：面板内粘贴 API Key，写进 harness 凭据库（`.credentials.yaml`），支持保存/清除、只写不读、显示掩码与来源
- **测试连接**：一次 `GET /v1/models`，显示延迟、可用模型，不产生推理费用
- **提交表单**：提示词（一行一条）、system、模型、思考强度、最大输出token（含「最大」= 1048576 一键按钮）、截止日期
- **任务表**：状态（校验中/运行中/收尾中/已完成/已过期/已取消）、进度、失败数、创建时间，可取消，5 秒自动刷新
- **结果区**：点任务行逐条查看回答；空答案会标出结束原因与思考长度
- **状态指示**：面板标题右侧 5 个球——运行中黑球依次跳动、成功绿球、失败红球 + 错误码；侧栏图标右下角同色角标（每 10 秒刷新）

**模型工具（agent 可调用）**

| 工具 | 作用 |
| --- | --- |
| `kimi_batch_submit` | 用 `requests` 数组或现成 `.jsonl` 提交；自动改写模型、剔除 batch 禁用的采样参数、校验 `custom_id` 唯一与 100MB 上限 |
| `kimi_batch_status` | 按 id 查或列最近任务，可 `waitSeconds` 短等 0–55 秒 |
| `kimi_batch_fetch` | 下载 `output.jsonl`（有错误文件时一并下载）并汇总条数与前几条结果 |
| `kimi_batch_cancel` | 取消校验中/运行中/收尾中的任务 |

**加号菜单「Kimi 批任务」**

输入框的 `+` 菜单（与 `/` 同一入口）里有「Kimi 批任务」一行：点开弹出参数弹窗（模型 / 思考强度 / 最大输出token / 截止时间 / 提示词），确认后把这次请求交给当前会话的模型，由它调用 `kimi_batch_submit` 提交——请求走 agent，因此对话里能看到完整的提交过程。

**完成后自动唤醒**

提交后会把这次等待登记成一个后台任务（`kimi` 作业），按 15 秒轮询批任务状态；任务结束时由作业完成通知唤醒会话里的模型，让它调用 `kimi_batch_fetch` 取回并汇总结果，不需要你手动追问。若当前组合没有作业控制器，则自动退回定时投递（schedule）唤醒。

## 安装

1. 把整个目录放到任意位置（不要放进 `node_modules`）。
2. DSH → 设置 → 插件 → **添加插件** → 选择这个目录。
3. 刷新页面；左侧栏出现 Kimi 图标和「批处理任务」。

也可以用 `plugin_manager` 的 `install_bundle`，`target` 填这个目录的绝对路径。

## 使用

1. 打开「批处理任务」，在顶部 **API Key（BYOK）** 里粘贴 `sk-...`，点 **测试连接** 确认可用模型。
2. 每行写一条提示词，选好模型、思考强度、输出上限、截止日期，点 **提交批任务**。
3. 任务在后台异步跑；面板 5 秒刷新一次，状态球与侧栏角标同步变化。
4. 完成后点任务行查看逐条回答；完整结果同时保存到工作区 `kimi-batch/<batchId>/output.jsonl`。

## 参数说明

- **思考强度 `reasoning_effort`**：`low` / `high` / `max`，默认 `max`。K3 系列始终思考，三档控制思考深度与 token 消耗；非 K3 模型不发送此字段。
- **最大输出token `max_completion_tokens`**：K3 默认 131072，上限 1048576。到顶时 `finish_reason` 为 `length`，正文可能为空——长任务请给足额度或降低思考强度。
- **截止日期 `completion_window`**：24h / 3d / 7d，超时任务变 `expired`。
- 批量接口禁止 `temperature`、`top_p`、`n`、`presence_penalty`、`frequency_penalty`，插件会自动剔除。

## 限制

- 单个输入文件 ≤ 100MB，一个批次只能一个模型，`custom_id` 必须唯一。
- 只有批量定价内列出的模型可用（如 `kimi-k3.1-pro`、`kimi-k3`）；highspeed 变体不在其中。
- 批处理是异步文件作业，没有流式输出；进度只能轮询。

## 开发

```bash
node --check index.js && node --check client.js && node --check kimi.js
node scripts/selftest.mjs        # 纯逻辑单测
node test/mock-kimi.test.mjs     # 本地 mock Kimi 服务，端到端跑四个工具
```

`scripts/` 下的真接口脚本需要 `MOONSHOT_API_KEY`（环境变量或 `~/.dsh/.credentials.yaml`）。

## 目录

| 文件 | 作用 |
| --- | --- |
| `index.js` | Host 插件：四个工具 + `/kimi-batch/api/*` 路由（面板后端） |
| `client.js` | 浏览器插件：侧栏入口、面板、状态球与角标 |
| `kimi.js` | 纯逻辑：请求整形、JSONL 规范化、结果统计 |
| `cordis.patch.yml` | 插件行与配置（`apiKeyEnv`、`baseURL`） |

## License

MIT
