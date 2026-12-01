# AI Orchestrator

![平台](https://img.shields.io/badge/platform-Windows%20x64-0078D6)
![运行时](https://img.shields.io/badge/Node.js-24%20LTS-339933)
![语言](https://img.shields.io/badge/TypeScript-5.9-3178C6)
![协议](https://img.shields.io/badge/MCP-STDIO-6C5CE7)
![版本](https://img.shields.io/badge/version-1.0.0-FB7299)

AI Orchestrator 是本机 Codex 的多模型任务编排器。它通过 MCP STDIO 接收任务，把任务、步骤、事件和模型调用保存在本机 SQLite；换一个会话后，用任务号即可读回已验证事实、模型意见、未知调用和待办。V1 的目标是让 JEV 决策层负责“做什么”，本地调度核心负责“怎么做”。

![架构总览](docs/architecture.png)

## 功能特性

### 任务与恢复

- 幂等建档：同一幂等键与输入返回原任务和首步 ID，事件键冲突会被拒绝。
- 断点续接：任务、步骤、事件与调用记录持久化在 SQLite，换会话后按任务号恢复。
- 状态可见：`resume_task` 返回已验证事实、模型意见、未知调用、待办和工作树漂移。
- 未知调用：连接中断、响应被拦截或进程退出时标记 `unknown`，重发需用户明确授权。

### 多模型协作

- 按 `analysis`、`development`、`testing`、`documentation`、`review` 角色委派模型。
- 角色可绑定不同供应商与模型；`orchestrator://models` 只列简称与默认项，不返回地址或密钥。
- 外发只含当前步骤目标、约束、事实和问题，证据片段默认关闭。
- 开发模型返回补丁，由 Codex 本地检查并应用；测试结果记录实际命令、退出码与摘要。

### 本地隔离与验证

- `workspace_write` 使用任务专属 detached checkout，不直接改动用户当前分支（V1 预留）。
- 本地 Runner 支持受信任命令与 Docker 沙箱：关闭网络、只读根文件系统、丢弃 capabilities，并限制进程数与内存（V1 预留）。

### 敏感信息保护

- 发送前与响应后检查凭据和已配置密钥，命中时返回 `sensitive_data` 及字段规则。
- 日志与错误信息脱敏，模型响应和验证输出同样经过保护检查。

## 架构

| 组件 | 职责 | 状态 |
| --- | --- | --- |
| Codex 与 MCP Server | 通过 STDIO 建档、恢复任务、记录进度和委派模型 | 当前可用 |
| 本机 SQLite | 持久化任务、步骤、事件与模型调用，使用 WAL、外键和短事务 | 当前可用 |
| 手动工作流 | `start_workflow` 固定阶段，Codex 在本地执行应用补丁、测试和写文档 | 当前可用 |
| 远程模型 API | OpenAI 兼容端点，按角色或默认项解析供应商与模型 | 当前可用（手动） |
| JEV 决策层 | 任务分类、复杂度评估、工作流选择与确认判断，输出 Choice、Score 与结构化结果 | V1 预留 |
| Worker 执行 | 独立进程原子领取 step，调用模型并记录结果 | V1 预留 |
| Git checkout 与 Runner | detached checkout 隔离工作区，本地检查与 Docker 测试 | V1 预留 |

当前 `main` 分支以手动工作流为主；JEV 决策层、Worker、detached checkout 与 Docker Runner 属于 V1 目标架构，代码在开发分支中。模型请求在事务外执行，已完成的调用会复用结果，避免重复计费。

## 环境要求

- Windows 10 / 11（x64）
- Git
- [Node.js 24 LTS](https://nodejs.org/dist/latest-v24.x/)（`24.12` 或更新的 `24.x`）
- Codex CLI，用于注册 MCP Server

## 快速开始

```powershell
git clone https://github.com/fufu223/ai-orchestrator.git
cd ai-orchestrator
npm.cmd ci
npm.cmd run build
npm.cmd test
codex mcp add ai-orchestrator -- (Get-Command node.exe).Source (Resolve-Path dist/server.js).Path
codex mcp get ai-orchestrator
```

| 命令 | 用途 |
| --- | --- |
| `npm.cmd run build` | 编译 TypeScript 到 `dist/` |
| `npm.cmd test` | 编译并运行 `test/*.test.mjs` |
| `npm.cmd start` | 启动 MCP Server，通常由 Codex 拉起 |
| `npm.cmd run roles -- list` | 列出手动模式可选的供应商与模型 |
| `npm.cmd run setup -- install` | 注册 MCP 并生成本机配置模板（V1 预留，开发分支） |
| `npm.cmd run worker` | 启动自动工作流 Worker（V1 预留，开发分支） |

在已初始化 Git 且有初始提交的业务项目中，把[项目会话指令](examples/project-instructions.md)加入 `AGENTS.md`。重启 Codex 后，新会话即可使用注册好的工具。基础建档与恢复只需要本机 MCP，不依赖远程服务。

## 目录结构

| 路径 | 用途 |
| --- | --- |
| `src/server.ts` | MCP 服务入口、工具注册与资源读取 |
| `src/tasks.ts` `src/workflow.ts` | 任务建档、进度重放、阶段推进与恢复 |
| `src/catalog.ts` `src/provider.ts` `src/delegation.ts` | 配置解析、端点校验与角色模型调用 |
| `src/database.ts` `src/protection.ts` `src/worktree.ts` | SQLite 事务、敏感信息保护与工作树快照 |
| `src/automation.ts` `src/jev.ts` `src/runner.ts` `src/worker.ts` `src/setup.ts` | 自动工作流、JEV 路由、本地执行、Worker 与安装命令（开发分支，V1 预留） |
| `test/` | 验收测试与自动工作流测试 |
| `examples/` | 配置模板与项目交接规则 |
| `docs/` | 架构图与文档资源 |
| `dist/` | 编译产物，构建生成，不纳入版本库 |

## 配置

### 手动模式

本机配置文件为 `%LOCALAPPDATA%\ai-orchestrator\config.json`；设置 `AI_ORCHESTRATOR_HOME` 后使用该目录中的 `config.json`。可用 `providers` 定义 OpenAI 兼容端点，用 `default` 选择 `供应商/模型`，并按需用 `roles` 覆盖默认项。参考[配置示例](examples/config.example.json)。

```powershell
npm.cmd run roles -- list
npm.cmd run roles -- set '<项目绝对路径>' analysis cockpit <provider-id> <model-id>
npm.cmd run roles -- show '<项目绝对路径>'
```

角色选择写入业务工作树的 `.ai-orchestrator.roles.json`，该文件已被忽略，不进入版本库。密钥建议放在环境变量中，并在 Codex 的 `config.toml` 通过 `env_vars` 转发变量名。

### 自动模式（V1 预留）

在开发分支中，`config.json` 增加 `router` 与至少一个 `analysis` 角色；路由选中其他角色时补齐对应配置。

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

`router.key_env` 填写环境变量名称而不是密钥值，在启动 Worker 的 PowerShell 中设置 `$env:OPENCODE_GO_API_KEY = '<your-key>'`。远程端点要求 HTTPS，本机回环地址可用 HTTP。本地验证在 `runners.json` 中以工作树绝对路径为键配置 `check`（受信任命令）与 `test`（Docker 镜像）。

## 工作流

### 手动工作流

用 `start_workflow` 指定阶段及顺序，可用 `overrides` 调整本次模型选择。每步通过 `resume_task` 读取指派、产物和工作树状态；Codex 抽取必要事实交给下一步。

开发模型返回补丁，Codex 本地检查并应用。测试模型设计用例，Codex 执行构建和测试，在 `run_tests` 步骤用 `record_progress` 记录 `execution`，包括命令、实际退出码和结果摘要。非零退出码会生成修复和重新测试步骤。文档模型返回草稿，本地写入并确认后结案。

### 自动工作流（V1 预留）

`submit_task` 以幂等键提交任务，编排器先检查路由与分析模型，再调用 JEV 选择角色并将任务入队。Worker 领取任务后按角色阶段执行模型步骤与本地步骤，失败时最多自动修复并重测一次。配置缺失时任务暂停并返回 `configuration_required`，补齐后用 `resolve_task` 的 `resume` 继续；上游状态未知时需用户明确授权 `RETRY <call_id>`。

## MCP 工具

| 工具 | 用途 | 状态 |
| --- | --- | --- |
| `start_workflow` | 创建按顺序执行的角色阶段，并固定本次任务的模型选择 | 当前可用 |
| `create_task` | 原子创建任务和首步，重复使用同一幂等键会返回原任务 | 当前可用 |
| `record_progress` | 记录本地验证、决策和事件，并推进下一步 | 当前可用 |
| `delegate_model` | 调用已配置的角色模型，证据默认不外发 | 当前可用 |
| `resume_task` | 读取任务事实、事件、模型意见、未知调用、待办和工作树漂移 | 当前可用 |
| `submit_task` | 提交自动任务并返回任务号与当前状态 | V1 预留 |
| `resolve_task` | 补齐配置后恢复任务，或授权一次指定调用的重试 | V1 预留 |

## 验证与回归

| 范围 | 命令 |
| --- | --- |
| 构建 | `npm.cmd run build` |
| 验收测试 | `npm.cmd test` |
| Docker 用例 | `$env:AI_ORCHESTRATOR_TEST_DOCKER='<docker.exe 绝对路径>'; npm.cmd test` |

`npm.cmd test` 先编译 TypeScript，再用独立 MCP 子进程、临时 Git 工作树、临时任务库和模拟 HTTP 端点验证幂等、进程竞争、断线恢复、敏感信息拦截与工作流推进。Docker 用例需要本机可用的 Docker CLI 与镜像，未配置时跳过。真实供应商的模型质量、权限与用量由单独的真实调用验收。

## 设计与协作

开发与 Agent 协作从[项目会话指令](examples/project-instructions.md)开始：用户提出实现、修复、重构或补文档时，主助手先提交任务，再按返回状态说明下一步。

```text
✨ feat(scope): 中文动宾短句      🐛 fix(scope): …      📝 docs: …
```

- 功能开发走 `feat/*` 分支，合入后打标签记录发布版本。
- 修改行为、配置或安全边界时，同步更新 README 与 `examples/`。
- `src/` 保存 TypeScript 源码，`dist/`、`node_modules/` 与 `*.sqlite*` 为本地生成目录，不纳入版本库。

## 许可证

本仓库为个人项目，未附开源许可证。
