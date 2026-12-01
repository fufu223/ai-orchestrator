# AI Orchestrator

AI Orchestrator 通过 MCP 接入 Codex，把多步开发任务、模型意见和验证记录保存在本机 SQLite 中。换一个会话后，用任务号即可查看已验证的事实、待办和调用记录。

[架构](#架构) · [快速开始](#快速开始) · [工作流](#工作流) · [配置](#配置) · [MCP 工具](#mcp-工具) · [验证与贡献](#验证与贡献) · [故障排查](#故障排查)

## 架构

![自动工作流架构图。Codex 通过 MCP STDIO 接入本机服务，MCP 与 Worker 共享 SQLite。Worker 调用路由和角色模型，并负责独立 Git checkout 和本地验证。](docs/architecture.png)

上图展示开发中的自动工作流。GitHub `main` 当前可用的手动工作流由 Codex 执行本地步骤，通过 MCP 记录进度和委派模型。自动工作流需要包含 `submit_task` 和 `worker` 的源码版本。

| 组件 | 职责 |
| --- | --- |
| Codex 与 MCP Server | 通过 STDIO 建档、恢复任务和记录进度。自动模式下，`submit_task` 检查配置并将任务入队。 |
| 本机 SQLite | 持久化任务、步骤、事件与模型调用。使用 WAL、外键和短事务。模型请求在事务外执行。 |
| Worker（自动模式） | 独立进程领取任务，调用 OpenCode Go 的 Jev 1.14 选择角色，再按需委派分析、开发、测试、文档或审查模型。 |
| Git checkout 与 Runner（自动模式） | `workspace_write` 需要落盘时在任务专属的 detached checkout 中应用补丁或写入草稿。只读检查使用受信任命令，开发测试使用预先配置的 Docker 镜像。 |
| 模型端点 | 路由与角色模型分别配置。角色模型使用 OpenAI 兼容接口，端点也可部署在本机回环地址。 |

自动模式下，任务先入队。Worker 领取任务后检查配置，调用 Jev 选择角色，再安排模型步骤和必要的本地步骤。开发模型生成补丁，文档模型生成草稿，Runner 可记录验证命令的退出码和结果。Codex 与 MCP Server 也运行在本机。

相同的幂等键和输入可取回原任务或事件。模型调用完成后复用已保存的结果。连接中断、响应被拦截或执行进程退出时，调用可能标记为 `unknown`。通过 `resume_task` 查询状态，再按具体调用号处理。

## 快速开始

在 Windows 上准备 Git、Codex CLI 和 [Node.js 24 LTS](https://nodejs.org/dist/latest-v24.x/)（24.12 或更新的 24.x）。在 AI Orchestrator 仓库根目录打开 PowerShell，运行以下命令。

```powershell
node --version
npm.cmd ci
npm.cmd run build
codex mcp add ai-orchestrator -- (Get-Command node.exe).Source (Resolve-Path dist/server.js).Path
codex mcp get ai-orchestrator
```

在已创建初始 Git 提交的业务项目中，参考 [项目会话指令](examples/project-instructions.md)。重启 Codex 后可试用「只读核对导出流程，记录发现并给我任务号」，随后用「继续任务 `<task_id>`」恢复记录。基础建档和恢复可直接通过本机 MCP 完成。

## 工作流

### 手动工作流

用 `start_workflow` 指定阶段及顺序，可用 `overrides` 调整本次模型选择。用 `resume_task` 查看步骤指派、模型产物和工作树状态。`orchestrator://models` 列出配置的模型及默认项。

Codex 审查并应用开发模型返回的补丁，执行测试，并用 `record_progress` 记录实际命令、退出码和结果摘要。测试失败时，工作流可建立修复和重测步骤。文档模型返回草稿后，由 Codex 写入并确认结果。

### 自动工作流（开发中）

在带 `setup` 和 `worker` 脚本的版本中，可用以下命令注册 MCP、生成本机配置模板并检查已填写的配置。若已手动注册 MCP，`install` 会保留原注册信息。`--skip-model-config` 可用于单独注册 MCP。

```powershell
npm.cmd run setup -- install
# 按配置章节填写本机模板并在 Worker 的 PowerShell 中设置路由密钥后运行：
npm.cmd run setup -- check
npm.cmd run worker
```

也可单独运行 `npm.cmd run setup -- configure` 创建或补齐模板。使用包含 `submit_task` 交接规则的项目指令，在 Codex 中提交目标、约束、验收条件、工作树绝对路径和幂等键。查询时使用返回的任务号。`read_only` 用于调查，`workspace_write` 用于明确要求修改文件的任务。Worker 根据路由结果依次执行所选角色及需要的本地步骤。开发测试失败且配置了开发角色时，最多自动修复并重测一次。

## 配置

Windows 默认配置目录为 `%LOCALAPPDATA%\ai-orchestrator`。可通过 `AI_ORCHESTRATOR_HOME` 指定其他目录。对于需要共享任务库的 MCP 与 Worker，请确保两个进程使用同一个配置目录。请将 `config.json` 和任务库保存在 Git 仓库外。

### 手动模式

本机 `config.json` 可用 `providers` 定义 OpenAI 兼容端点，用 `default` 选择 `供应商/模型`，并按需用 `roles` 覆盖默认项。支持直接填写角色的端点与模型，也支持在 Codex 配置中通过 `env_vars` 转发供应商的密钥变量名。详见 [供应商配置示例](examples/config.example.json)与 [Codex MCP 配置](https://developers.openai.com/codex/mcp/)。

在带 `roles` 脚本的版本中，可通过 `npm.cmd run roles -- list` 查看支持的 Cockpit 和 CC Switch 选项。运行 `npm.cmd run roles -- set '<项目绝对路径>' analysis cockpit <provider-id> <model-id>` 保存角色选择到业务工作树的 `.ai-orchestrator.roles.json`，运行 `npm.cmd run roles -- show '<项目绝对路径>'` 查看当前绑定。

### 自动模式（开发中）

在通过 `setup` 生成的 `config.json` 中配置 `router` 和至少一个 `analysis` 角色。路由选择了其他角色时，补齐对应角色的配置。

```json
{
  "router": {
    "provider": "opencode-go",
    "model": "jev-1.14",
    "key_env": "OPENCODE_GO_API_KEY"
  },
  "roles": {
    "analysis": {
      "base_url": "https://provider.example.invalid/v1",
      "api_key": "",
      "model": "your-analysis-model-id"
    }
  }
}
```

角色的 `base_url` 填供应商 API 基础地址，例如以 `/v1` 结尾的地址。远程端点要求 HTTPS，本机回环端点可用 HTTP。供应商支持时可设置 `reasoning_effort` 为 `low`、`high` 或 `max`。`router.key_env` 填环境变量名，在启动 Worker 的 PowerShell 中用 `$env:OPENCODE_GO_API_KEY = '<your-key>'` 设置实际密钥。若 MCP 也需要读取该变量，可在 `[mcp_servers.ai-orchestrator]` 用 `env_vars` 转发并重启 Codex。自动版本使用本机角色配置，已使用 `providers` 和 `default` 的本机配置仍可使用。

若任务需要本地验证，在同一配置目录的 `runners.json` 中以工作树绝对路径为键。`check` 接收受信任的绝对可执行文件路径和参数。`test` 接收 Docker CLI 绝对路径、已存在的镜像、容器内可执行文件和参数。Docker 验证禁用网络，使用只读根文件系统并限制权限、进程数和内存。独立 checkout 挂载到 `/workspace`。

模型调用发送当前步骤所需的目标、约束、事实和问题。证据片段默认留在本机。手动委派需要外发证据时，可在角色或供应商的 `evidence_worktrees` 中列出允许的 Git 根目录绝对路径。建议在提交摘要及证据前脱敏。

## MCP 工具

| 工具 | 用途 |
| --- | --- |
| `create_task` | 原子创建任务和首步。相同幂等键及输入返回原任务和步骤 ID。 |
| `start_workflow` | 按指定阶段创建手动工作流并固定本次任务的模型选择。 |
| `record_progress` | 按稳定事件键记录本地验证、备注或结果，按操作推进步骤。 |
| `delegate_model` | 将当前步骤的目标和问题交给已配置的角色模型。 |
| `resume_task` | 读取已验证事实、模型意见、未知调用、待办和工作树漂移。 |
| `submit_task`（开发中） | 以幂等键提交自动任务，返回任务号和当前状态。 |
| `resolve_task`（开发中） | 补齐配置后继续自动任务，或针对指定 `unknown` 调用授权一次重试。 |

## 验证与贡献

```powershell
npm.cmd ci
npm.cmd test
```

测试先编译 TypeScript，再使用独立 MCP 子进程、临时 Git 工作树、临时任务库和模拟 HTTP 端点验证幂等、进程竞争、调用恢复与敏感数据拦截。自动工作流版本还覆盖配置暂停、Worker 领用和执行结果记录。

提交代码变更时请附上验证结果，并同步更新受影响的用法和示例。报告问题时可提供 Node.js 版本、复现步骤和脱敏的错误信息。[提交 Issue](https://github.com/fufu223/ai-orchestrator/issues)

## 故障排查

| 状态或错误 | 处理方式 |
| --- | --- |
| `configuration_required` | 按返回的路径和字段补齐配置并运行 `setup check`，然后用 `resolve_task` 的 `resume` 继续。 |
| `provider_unconfigured` 或 `missing_key` | 检查端点、模型 ID 和密钥来源。路由密钥由配置指定的环境变量提供。 |
| `runner_required` | 给对应工作树配置 `check` 或 `test`，然后恢复任务。 |
| `unknown` | 用 `resume_task` 查看调用号和原参数。上游可能已计费，需由用户明确授权 `RETRY <call_id>`。手动任务使用 `delegate_model` 和 `retry_of_call_id`，自动任务使用 `resolve_task`。每个原调用最多直接重发一次。 |
| `sensitive_data` | 根据 `field` 和 `rule` 对输入脱敏。若响应命中保护规则，请查阅调用诊断。 |
| `key_conflict` | 使用相同幂等键和输入重放。新任务或事件使用新键。 |
| `worktree_unavailable` | 核对路径、Git 和初始提交。已有任务的历史记录仍可通过 `resume_task` 查询。 |
