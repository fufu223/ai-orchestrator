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

## 连接真实模型

本机配置和数据库默认放在 `%LOCALAPPDATA%\ai-orchestrator`。测试可用 `AI_ORCHESTRATOR_HOME` 指定单独目录。把 [示例配置](examples/config.example.json) 放到本机目录并命名为 `config.json`。填写兼容 Chat Completions 的 `base_url` 和实际 `model`。`key_env` 只填写存放密钥的环境变量名。可分别设置 `analysis`、`review`、`documentation` 三个角色。

在 Windows 用户环境变量中配置 `AI_ORCHESTRATOR_REVIEW_KEY`。为 Codex 的 `config.toml` 中已有的 `[mcp_servers.ai-orchestrator]` 段添加 `env_vars = ["AI_ORCHESTRATOR_REVIEW_KEY"]`，从能读取新环境变量的 Codex 进程开始新会话。[Codex MCP 配置](https://developers.openai.com/codex/mcp/)

外发字段为当前步骤目标、约束、事实和问题。`evidence` 默认关闭。需要附片段时，在对应角色的 `evidence_worktrees` 列出允许外发的 Git 根目录绝对路径。摘要也应人工脱敏，规则可识别常见凭据和已配置的密钥，业务机密的语义需由操作者判断。任务库含业务记录，保留在当前用户本机。

## 四个工具

| 工具 | 用法和重放行为 |
| --- | --- |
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
