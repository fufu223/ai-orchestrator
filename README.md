# AI Orchestrator V1

在本机 Codex 中给多步开发任务建档、记录验证结果、按需委派第二模型。换一个会话后说“继续任务 `<task_id>`”，即可读回证据、外部意见和待办。调度器使用 MCP STDIO 和本地 SQLite，对业务 Git 工作树只执行只读命令。

## 安装和接入

需要 Git 和独立的 Node.js 24 LTS（24.12 或更新的 24.x）。Windows 可从 [Node.js 官方下载](https://nodejs.org/dist/latest-v24.x/)取得 ZIP，核对同目录 `SHASUMS256.txt` 后解压。以下 PowerShell 命令在本工具仓库根目录执行，示例路径按安装位置替换。

```powershell
$nodeDir = 'C:\Tools\node24'
$env:Path = "$nodeDir;$env:Path"
node --version
npm.cmd ci
npm.cmd test
codex mcp add ai-orchestrator -- (Join-Path $nodeDir 'node.exe') (Resolve-Path dist/server.js).Path
codex mcp get ai-orchestrator
```

打开有初始提交的业务项目，参考 [会话指令示例](examples/project-instructions.md)。建档和恢复只需要本机 MCP。举例，在虚构的图书馆网站项目中输入“只读核对首页展示的开放时间与已发布文件，给我任务号”，接着说“请第二模型复核，只发送摘要”。

## 按项目分配角色

对于多模型开发，首先在本工具目录运行 `npm run roles -- list`。它列出 Cockpit 和 CC Switch 中支持的供应商 ID 和模型。Cockpit 支持 `chat_completions` 配置，CC Switch 支持 OpenCode 的 `@ai-sdk/openai-compatible` 配置。委派读取指定条目的地址和鉴权，通过该端点调用模型。管理工具可以继续使用自己的当前供应商。

在本工具目录为业务工作树选择角色，例如：

```powershell
npm run roles -- set 'C:\Projects\Library' analysis cockpit <provider-id> <model-id>
npm run roles -- set 'C:\Projects\Library' development cockpit <provider-id> <model-id>
npm run roles -- set 'C:\Projects\Library' testing cc-switch <provider-id> <model-id>
npm run roles -- set 'C:\Projects\Library' documentation cc-switch <provider-id> <model-id>
npm run roles -- show 'C:\Projects\Library'
```

使用 CC Switch 中 DeepSeek Harness 的 OpenCode Go 条目时，可用 `cc-switch-dsh opencode-go deepseek-v4.1-flash high` 作为 `set` 的最后四个参数。`high` 对应项目角色的推理档位。此适配支持 Flash 的 Chat Completions 接口，优先使用该条目设置的地址，留空时采用模型目录公布的 `https://opencode.ai/inference/go/openai/v1`。

角色选择保存在业务工作树根目录的 `.ai-orchestrator.roles.json`，内容只有来源、供应商 ID 和模型 ID。`orchestrator://managers` 提供相同的可选清单。角色文件由仓库所有者管理，首次使用业务项目时检查每个角色的配置目标。模型请求发送当前步骤的摘要，项目代码、环境变量与完整日志保留在本机。只使用本地角色模型时，完成一次 MCP 注册即可。

在项目里说“按项目角色实现这个功能，跑测试，再更新文档”。Codex 用 `start_workflow` 选择本次需要的阶段，建档时可用 `overrides` 临时调整某个角色。任务持久化本次分工，后续修改项目默认分工影响新任务。每步通过 `resume_task` 取得指派和产物，由 Codex 抽取必要事实交给下一步。

开发模型返回补丁，Codex 本地检查并应用。测试模型设计用例，Codex 执行构建和测试，在 `run_tests` 步骤用 `record_progress` 记录 `execution`，其中包括命令、实际退出码和结果摘要。非零退出码会生成修复和重新测试步骤。文档模型返回草稿，本地写入并确认后结案。`unknown` 调用使用下文的人工重发流程。

## 独立端点配置（可选）

本机配置文件为 `%LOCALAPPDATA%\ai-orchestrator\config.json`。每个供应商配置一次兼容 Chat Completions 的 `base_url` 和密钥变量名 `key_env`，旗下模型共用这套连接。`models` 可以直接列 API 模型名；当各家叫法不同时，可以写成 `{ "你常用的简称": "这家的API模型名" }`。旧版按角色填写完整端点的配置仍可直接使用。参见[多供应商配置示例](examples/config.example.json)。

`default` 指定日常使用的 `供应商/模型简称`。所有角色共用这一选择，有需要时才用 `roles` 单独指定某个角色。例如使用示例配置时：

| 在 Codex 中说 | 选择 |
| --- | --- |
| 请第二模型复核 | `primary/reasoner`（默认） |
| 请 fast 复核 | `primary/fast`（只指定模型） |
| 这次复核用 secondary 的 reasoner | 使用 `secondary` 的端点和密钥，上游模型名为 `vendor/reasoner-v2` |
| 列出我配置的模型和供应商 | 读取本机 MCP 资源 `orchestrator://models`，列出简称和默认选择，无需调用模型 |

只点名模型时，优先用该角色默认选择的供应商。若它没有该模型，且只有一家供应商提供，就选该供应商；有多个候选时再询问。若只点名供应商，沿用该角色的模型简称。改变默认值会影响新委派，已发出的未知调用按 `retry_input` 记录的选择重试。

在 Windows 用户环境变量中设置供应商的密钥。在 Codex 的 `config.toml` 已有的 `[mcp_servers.ai-orchestrator]` 段中，`env_vars` 列出要转发的变量名。示例两家同时使用时为 `["AI_ORCHESTRATOR_REVIEW_KEY", "SECONDARY_MODEL_KEY"]`，从能读取新环境变量的 Codex 进程开始新会话。同一供应商添加模型只需更新 `models`。 [Codex MCP 配置](https://developers.openai.com/codex/mcp/)

外发字段为当前步骤目标、约束、事实和问题。`evidence` 默认关闭。需要附片段时，在对应供应商的 `evidence_worktrees` 列出允许外发的 Git 根目录绝对路径。摘要也应人工脱敏，规则可识别常见凭据和已配置的密钥，业务机密的语义需由操作者判断。任务库含业务记录，保留在当前用户本机。

## MCP 工具

| 工具 | 用法和重放行为 |
| --- | --- |
| `start_workflow` | 输入工作树、任务目标和标题、幂等键、按顺序列出的 `stages` 和可选 `overrides`。Workflow 自动安排模型和本地执行步骤。 |
| `create_task` | 输入 `title`、`goal`、`worktree`、`first_step` 和可选的 `idempotency_key`。步骤包含 `kind` 和 `description`。重放同一建档键返回相同任务和首步 UUID。 |
| `record_progress` | 输入任务号、步骤号、稳定事件键、`category`、`summary` 和可选 `evidence`。`note` 留痕，`complete_local` 完成本地步骤，`follow_up` 从完成步骤建立后续步骤，`close_task` 在所有步骤完成后结案。同一事件重放可取回原下一步 ID。 |
| `delegate_model` | 对已有模型步骤传入 `role`、`goal`、`question` 和可选的 `constraints`、`facts`、`evidence` 数组。结果含调用 ID、状态、实际配置的模型、端点别名、耗时及可用的 Token 用量。 |
| `resume_task` | 按任务号读取事实 `verified_facts`、事件 `events`、模型意见 `model_opinions`、未知调用 `unknown_calls` 和待办 `todo`。现场比对涵盖路径、分支、HEAD 和 Git 状态项摘要，同一已修改文件内的内容变化仍需自行复核。 |

SQLite 使用 WAL、外键和短事务。领取步骤和写调用记录一起提交，网络请求在事务以外执行。SDK 关闭自动重试。`running` 表示另一个进程正在执行，读取 `done` 会复用结果。连接中断、响应被拦截或发现原进程已退出时返回 `unknown`，上游可能已计费。

## 故障排查

| 返回结果 | 如何继续 |
| --- | --- |
| `sensitive_data` | 根据 `field` 和 `rule` 定位，去掉凭据或替换为 `[REDACTED]`。请求在发送前被拦截时仍可在原步骤继续。若是响应命中，请查看该调用的 `diagnostic`。 |
| `key_conflict` | 用原内容重放。确属另一事件时使用新的事件键。 |
| `provider_unconfigured` / `missing_key` | 核对本机角色名、JSON、环境变量及 Codex 的 `env_vars`，修复后可继续同一步骤。 |
| `unknown` | 用 `resume_task` 查看调用号及 `retry_input`。用户明确同意这次可能重复计费的重发后，用原参数、`retry_of_call_id` 和 `user_authorization: "RETRY <call_id>"` 委派。同一原调用的直接重试最多一次。该字段由受信任的本机 Codex 转达用户确认。 |
| `worktree_unavailable` | 检查路径、Git 和初始提交。恢复已有任务仍可读取历史记录。 |

## 验收

`npm test` 从 TypeScript 编译开始，用独立的 MCP 子进程、临时 Git 工作树、临时任务库和可计数的 HTTP 模拟端点复验。覆盖建档与进度重放、事件冲突、工作树变化、双进程竞争、断线、进程退出、人工重发、外发拦截及响应与日志保护。真实服务商的模型质量、权限与用量由单独的真实调用验收。
