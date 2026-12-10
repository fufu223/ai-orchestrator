# AI Orchestrator

![平台](https://img.shields.io/badge/platform-Windows%20x64-0078D6)
![运行时](https://img.shields.io/badge/Node.js-24%20LTS-339933)
![语言](https://img.shields.io/badge/TypeScript-5.9-3178C6)
![协议](https://img.shields.io/badge/MCP-STDIO-6C5CE7)
![版本](https://img.shields.io/badge/version-1.0.0-FB7299)

AI Orchestrator 是本机 Codex 的多模型任务编排器。它通过 MCP STDIO 接收任务，把任务、步骤、事件和模型调用保存在本机 SQLite；换一个会话后，用任务号即可读回已验证事实、模型意见、未知调用和待办。V1 的目标是让 JEV 决策层负责“做什么”，本地调度核心负责“怎么做”。

> **官网**：<https://fufu223.github.io/ai-orchestrator/>　源码在 [`site/`](site/)，本地预览 `npm.cmd run site` → `http://127.0.0.1:3000`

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

- `workspace_write` 使用任务专属 detached checkout（`AI_ORCHESTRATOR_HOME/checkouts`），不直接改动用户当前分支。
- 本地 Runner 支持受信任命令与 Docker 沙箱：关闭网络、只读根文件系统、丢弃 capabilities，并限制进程数与内存；需要在该工作树的 `runners.json` 中配置。

### 敏感信息保护

- 发送前与响应后检查凭据和已配置密钥，命中时返回 `sensitive_data` 及字段规则。
- 日志与错误信息脱敏，模型响应和验证输出同样经过保护检查。

## 架构

| 组件 | 职责 | 状态 |
| --- | --- | --- |
| Codex 与 MCP Server | 通过 STDIO 建档、恢复任务、记录进度和委派模型 | 当前可用 |
| 本机 SQLite | 持久化任务、步骤、事件与模型调用，使用 WAL、外键和短事务 | 当前可用 |
| 手动工作流 | `start_workflow` 固定阶段，Codex 在本地执行应用补丁、测试和写文档 | 当前可用 |
| 自动工作流 | `submit_task` 调用 JEV 选择角色，Worker 依次执行模型步骤与本地步骤 | 当前可用（需配置 router、角色模型与 Worker） |
| 远程模型 API | OpenAI 兼容端点，按角色或默认项解析供应商与模型 | 当前可用 |
| JEV 决策层 | 任务角色评分、工作流选择与本地模型路由 | 当前可用（仅输出角色评分与选择结果） |
| Worker 执行 | 独立进程原子领取 step，调用模型并记录结果 | 当前可用（`npm run worker`） |
| Git checkout 与 Runner | detached checkout 隔离工作区，本地检查与 Docker 测试 | 当前可用（需配置 `runners.json`） |
| Web 任务监控 | 查看运行健康、任务详情与异常，管理角色模型和界面主题 | 当前可用（`npm run web`） |

模型请求在事务外执行，已完成的调用会复用结果，避免重复计费。自动工作流在 JEV 决策失败、配置缺失或本地验证失败时会暂停并记录明确原因，可用 `resolve_task` 恢复。

## 环境要求

- Windows 10 / 11（x64）
- Git
- [Node.js 24 LTS](https://nodejs.org/dist/latest-v24.x/)（`24.12` 或更新的 `24.x`）
- Codex CLI，用于注册 MCP Server

## 安装稳定版与本地开发

日常安装从 [GitHub Releases](https://github.com/fufu223/ai-orchestrator/releases) 选择正式版本，例如 `v1.0.0`，下载对应 Windows x64 ZIP 和 `SHA256SUMS.txt`。用 `Get-FileHash -Algorithm SHA256` 校验 ZIP 后解压，并从解压目录运行 `npm.cmd run setup -- connection`。将输出中的绝对路径配置到 MCP 宿主的用户级设置。启动 Worker 和 Web 设置页需要本机 Node 24。

维护者在单独的开发工作树构建和测试。推送匹配项目版本、且指向 `main` 上提交的 `vMAJOR.MINOR.PATCH` 标签后，GitHub 先跑 Windows 回归与 Docker 集成测试，再打包并发布正式 ZIP。分支保护可将两个 CI 检查设为合并条件。开发工作树的启动路径可以注册一次并供本机所有业务项目共用。

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd test
npm.cmd run setup -- connection
```

| 命令 | 用途 |
| --- | --- |
| `npm.cmd run build` | 编译 TypeScript 到 `dist/` |
| `npm.cmd test` | 编译并运行 `test/*.test.mjs` |
| `npm.cmd start` | 启动 MCP Server，通常由 Codex 拉起 |
| `npm.cmd run web` | 启动只读 Web 任务监控，默认 `http://127.0.0.1:8787` |
| `npm.cmd run site` | 本地预览官网首页，默认 `http://127.0.0.1:3000` |
| `npm.cmd run setup -- install` | 注册 MCP 并生成本机配置模板 |
| `npm.cmd run setup -- configure` / `check` | 生成或检查本机模型配置 |
| `npm.cmd run setup -- prune-checkouts` | 清理已完成或失败任务的隔离检出目录 |
| `npm.cmd run worker` | 启动自动工作流 Worker（`--once` 只处理一轮） |

在已初始化 Git 且有初始提交的业务项目中，把[项目会话指令](examples/project-instructions.md)加入 `AGENTS.md`。重启 Codex 后，新会话即可使用注册好的工具。基础建档与恢复只需要本机 MCP，不依赖远程服务。

## Web 任务监控

监控页和 MCP Server、Worker 共用本机 SQLite。健康与任务页面只读。模型设置保存到同一 AI Orchestrator 配置目录。

```powershell
npm.cmd run build
npm.cmd run web
# AI Orchestrator monitor: http://127.0.0.1:8787
```

- **默认地址**：`http://127.0.0.1:8787`，只监听回环地址；用 `AI_ORCHESTRATOR_WEB_PORT` 改端口，用 `AI_ORCHESTRATOR_HOME` 指向其他任务库。
- **Node 版本**：项目要求 Node 24。若启动报 `No such built-in module: node:sqlite`，说明当前终端的 `node` 版本过低（`npm.cmd` 会优先使用自身目录的 node）。改用 Node 24 打开新终端，或临时把 Node 24 放到 PATH 前面：

  ```powershell
  $env:PATH = '<Node24 安装目录>;' + $env:PATH
  npm.cmd run web
  ```

  也可以直接运行 `<Node24 安装目录>\node.exe dist\web\cli.js`。
- **独立进程**：`npm.cmd run web` 启动独立 HTTP 服务，`Ctrl+C` 关闭；与 Codex 拉起的 MCP Server 进程互不影响。
- **嵌入 MCP 进程（可选）**：设置 `AI_ORCHESTRATOR_WEB=1` 后再启动 MCP Server，会在同一进程启动监控；地址只写入 stderr，STDIO 仍只承载 MCP JSON-RPC。端口被占用时只记录 stderr，不中断 MCP。
- **健康与任务**。首页显示本机监控连接状态、最近 500 个任务的状态统计和最多 6 个异常。点击状态或异常即可进入任务列表或详情。JEV 决策、Worker 详情和事件记录可按需展开。
- **界面主题**。顶部可切换黑色或白色主题，浏览器会记住选择。
- **供应商设置**。在「设置 → 新增供应商」配置 Base URL 或完整端点、API Key 或密钥环境变量、模型别名和上游模型 ID。可选 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 和 Gemini。远程地址使用 HTTPS，本机回环地址可使用 HTTP。配置保存在本机 `config.json` 的 `providers` 中。
- **模型设置**。按角色选择已配置的目录模型，或沿用角色专用连接并填写模型名称。保存会写入本机 `config.json` 的 `role_models`。选择「使用默认配置」可移除覆盖。之后固定模型路由的任务将使用更新后的选择，已固定路由的任务会继续使用原选择。
- **读取与测试**。供应商表单的「读取模型」使用当前连接参数查询上游目录，可将选中的模型加入草稿。每个模型行都有「测试连接」，会发送一条短请求并显示结果与耗时。测试可能消耗供应商额度。若供应商未提供目录接口，可手动填写模型 ID。
- **自动刷新**。健康和任务页面每 3 秒刷新一次，可关闭。页面隐藏时暂停轮询。
- **本机访问**。设置写入和连接检查要求同源 JSON 请求。供应商列表显示密钥配置状态，API Key 不会回显，监控内容会按本机凭据规则脱敏。
- **并发一致性**：独立连接同样启用 WAL、`busy_timeout` 与外键；多进程读取与 Worker 写入互不阻塞。数据库版本升级只新增 `tasks.created` 与查询索引，历史任务在升级时回填创建时间。

监控页以数据库实际记录为准：JEV 只保存角色评分（noul）、选中角色和调整说明，本地没有任务类型、复杂度分级和选择理由字段，页面不会补造这些值；尚未执行的阶段只显示等待中。

![任务列表与状态筛选](docs/monitor-list.png)

![任务详情、JEV 决策与生命周期](docs/monitor-detail.png)

![手动工作流的阶段与事件记录](docs/monitor-tracked.png)

## 官网

`site/` 是项目官网的静态实现，零构建、零依赖：`node site/serve.js` 就能跑，也可以直接交给任意静态托管。内容与仓库文档同源——特性、五阶段工作流、架构图、9 个 MCP 工具表和监控页截图都取自本 README 与 `docs/`，不额外编造能力。

```powershell
npm.cmd run site
# AI Orchestrator site: http://127.0.0.1:3000
```

- **页面结构**：Hero 定位与终端时序演示、六项特性、五阶段工作流、架构总览、MCP 工具表、监控页截图、四步快速开始。
- **主题**：暗色优先并跟随系统偏好；顶部按钮切换后记在浏览器本地，`?theme=light` / `?theme=dark` 可强制指定，便于分享与截图。
- **静态服务**：`site/serve.js` 提供 MIME、404、路径穿越防护与缓存头，默认只监听 `127.0.0.1:3000`；`PORT` 与 `HOST` 环境变量可覆盖。HTML 不缓存，CSS/JS 缓存 1 小时。
- **在线地址**：<https://fufu223.github.io/ai-orchestrator/>，由 [`.github/workflows/pages.yml`](.github/workflows/pages.yml) 在 `main` 上的 `site/` 变更后自动发布到 GitHub Pages。
- **自托管**：Cloudflare Pages、Nginx、对象存储等直接指向 `site/` 即可，无需构建步骤；站内引用全部是相对路径，可部署在子路径下。

## 目录结构

| 路径 | 用途 |
| --- | --- |
| `src/server.ts` | MCP 服务入口、工具注册与资源读取 |
| `src/tasks.ts` `src/workflow.ts` | 任务建档、进度重放、阶段推进与恢复 |
| `src/catalog.ts` `src/provider.ts` `src/delegation.ts` | 配置解析、端点校验与角色模型调用 |
| `src/database.ts` `src/protection.ts` `src/worktree.ts` | SQLite 事务、敏感信息保护与工作树快照 |
| `src/automation.ts` `src/jev.ts` `src/runner.ts` `src/worker.ts` `src/setup.ts` | 自动工作流、JEV 路由、本地执行、Worker 与安装命令 |
| `src/web/` | 只读监控 API、HTTP 服务与独立启动入口 |
| `web/` | 监控页静态资源（HTML、CSS、原生 JS） |
| `site/` | 官网静态资源与本地静态服务，GitHub Pages 的发布源 |
| `test/` | 验收测试、自动工作流测试与 Web 监控测试 |
| `examples/` | 配置模板与项目交接规则 |
| `docs/` | 架构图、监控页截图与文档资源 |
| `dist/` | 编译产物，构建生成，不纳入版本库 |

## 配置

### 手动模式

本机配置文件为 `%LOCALAPPDATA%\ai-orchestrator\config.json`；设置 `AI_ORCHESTRATOR_HOME` 后使用该目录中的 `config.json`。可用 `providers` 定义 OpenAI 兼容端点，用 `default` 选择 `供应商/模型`，并按需用 `roles` 覆盖默认项。参考[配置示例](examples/config.example.json)。

```json
{
  "roles": {
    "analysis": { "base_url": "https://provider.example.invalid/v1", "model": "your-model-id", "api_key": "" }
  }
}
```

密钥建议放在环境变量中，并在 Codex 的 `config.toml` 通过 `env_vars` 转发变量名。

### 自动模式

在自动模式下，`config.json` 增加 `router` 与至少一个 `analysis` 角色；路由选中其他角色时补齐对应配置。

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

可在任意项目外运行 `npm run setup -- connection`（Node 24），输出 MCP 宿主需要的 Node 可执行文件、服务入口和共享配置目录的绝对路径。把这组参数注册到宿主的用户级 MCP 设置一次。Codex 可以用 `npm run setup -- install` 注册。MCP、Worker 和 Web 使用同一个 `AI_ORCHESTRATOR_HOME`，默认是 `%LOCALAPPDATA%\ai-orchestrator`。业务项目只传各自的 Git 工作树绝对路径和任务目标。

在 Web 的「模型设置 → 任务决策」保存 OpenCode Go API Key 和决策代理 URL。密钥保存在本机配置目录，API 仅返回密钥状态。留空保留已有密钥，可以用「清除本机保存的密钥」切回环境变量。`router.key_env` 是兼容选项，值为环境变量名称。已有环境变量可用 `npm run setup -- import-router-key -- --proxy http://127.0.0.1:7890` 迁入本机配置。省略 `--proxy` 保留已有代理配置。

代理仅应用于 JEV 决策请求。角色模型、Web 读取供应商模型和连接测试均直连。使用系统级透明代理的环境由系统网络配置决定。本地验证在 `runners.json` 中以工作树绝对路径为键配置 `check`（受信任命令）与 `test`（Docker 镜像）。

已有角色配置默认使用非流式响应，单次等待上限为 180 秒。支持 SSE 的供应商可在「模型设置 → 供应商」启用流式响应。流式默认在连续 45 秒没有收到正文或可识别的推理增量时超时，HTTP 响应头和保活事件不刷新计时。任务详情显示等待或生成状态，以及最近一次模型进度。`config.json` 的 `providers.<名称>` 和直连 `roles.<角色>` 支持 `stream`、`idle_timeout_ms` 和 `request_timeout_ms`，后者只应用于非流式。JEV 和连接测试各用独立的时限。

超时或中断后保留调用记录和当前阶段。明确未发出或被拒绝的请求可按重试策略自动重试。可能已执行的调用继续使用针对原调用的授权恢复。供应商需要提供可查询的原请求标识和查询能力，才能直接确认上游结果。

#### Windows 上的 `configuration_required` 排查

角色通过 `key_env` 取密钥时，Worker 读取的是自己的进程环境。在 Windows 用户环境里新增或更新变量后，已打开的终端、桌面宿主和 Worker 可能仍保留旧环境。使用 Node 24 时，可以在启动 Worker 的同一个 PowerShell 窗口中导入已保存的变量。将变量名替换成角色配置中的 `key_env`。

```powershell
$env:OPENCODE_GO_API_KEY = [Environment]::GetEnvironmentVariable('OPENCODE_GO_API_KEY', 'User')
if ([string]::IsNullOrWhiteSpace($env:OPENCODE_GO_API_KEY)) {
  throw '请先在 Windows 用户环境中设置 OPENCODE_GO_API_KEY。'
}
npm.cmd run setup -- check
npm.cmd run worker
```

先停止旧 Worker，再启动加载了变量的 Worker。`setup -- configure` 只补配置骨架并显示检查结果，需要手动提供凭据。`setup -- check` 将分析以外缺少配置的角色列为 `Optional`，因此即使命令成功退出，也要检查报错角色是否显示为 `Configured`。启动 Worker 后，用 `resolve_task` 的 `resume` 操作恢复原任务 ID。

## 工作流

### 手动工作流

用 `start_workflow` 指定阶段及顺序，可用 `overrides` 调整本次模型选择。每步通过 `resume_task` 读取指派、产物和工作树状态；Codex 抽取必要事实交给下一步。

开发模型返回补丁，Codex 本地检查并应用。测试模型设计用例，Codex 执行构建和测试，在 `run_tests` 步骤用 `record_progress` 记录 `execution`，包括命令、实际退出码和结果摘要。非零退出码会生成修复和重新测试步骤。文档模型返回草稿，本地写入并确认后结案。

### 自动工作流

`submit_task` 使用幂等键返回同一个任务 ID。JEV 选择角色后，Worker 执行分析和后续阶段。开发任务先完成分析，再应用补丁并执行配置的测试。分析模型可以请求有范围限制的只读取证，并引用证据编号提交结论。需要把仓库证据发送给模型时，在该角色的 `evidence_worktrees` 中配置工作树的绝对路径。

提交子任务时，可以通过 `parent_task_id`、`parent_step_id` 和 `relation` 指明父任务、父阶段及关系。分析模型也可以委派一个独立的只读子任务。Worker 等待子任务完成，并把结论交回父阶段。监控页的主列表按根任务展示，任务详情可进入关联的子任务。

可确认未处理的临时失败会按 `retry_policy` 退避重试，默认最多三次尝试。监控页支持提前重试。需要补配置时，补齐后可继续原任务。上游结果未知时，监控页会提示可能已经计费，确认后用 `RETRY <call_id>` 重发对应调用。

## MCP 工具

| 工具 | 用途 | 状态 |
| --- | --- | --- |
| `start_workflow` | 创建按顺序执行的角色阶段，并固定本次任务的模型选择 | 当前可用 |
| `create_task` | 原子创建任务和首步，重复使用同一幂等键会返回原任务 | 当前可用 |
| `record_progress` | 记录本地验证、决策和事件，并推进下一步 | 当前可用 |
| `delegate_model` | 调用已配置的角色模型，证据默认不外发 | 当前可用 |
| `resume_task` | 读取任务事实、事件、模型意见、未知调用、待办和工作树漂移 | 当前可用 |
| `submit_task` | 提交自动任务并返回任务号与当前状态 | 当前可用 |
| `find_tasks` | 按绝对工作树路径和关键词查找已有任务候选 | 当前可用 |
| `continue_task` | 检查任务下一步、恢复阻塞项或接手失败的本地补丁检出目录 | 当前可用 |
| `resolve_task` | 补齐配置或忽略失败子任务后恢复任务，授权未知调用 `RETRY <call_id>`，执行 `retry_now` 或 `cancel` | 当前可用 |

## 验证与回归

| 范围 | 命令 |
| --- | --- |
| 构建 | `npm.cmd run build` |
| 验收测试 | `npm.cmd test` |
| Docker 用例 | `$env:AI_ORCHESTRATOR_TEST_DOCKER='<docker.exe 绝对路径>'; npm.cmd test` |

`npm.cmd test` 先编译 TypeScript，再用独立 MCP 子进程、临时 Git 工作树、临时任务库和模拟 HTTP 端点验证幂等、进程竞争、断线恢复、敏感信息拦截与工作流推进；Web 监控测试覆盖 STDIO 与嵌入服务共存、真实任务时间线、未知调用、失败验证、实时更新、并发读写、重启持久化与 v4→v6 迁移。Docker 用例需要本机可用的 Docker CLI 与镜像，未配置时跳过。真实供应商的模型质量、权限与用量由单独的真实调用验收。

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
