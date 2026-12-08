# 界面可依赖的能力清单（后端事实提取）

- 项目：`D:\project\github\ai-orchestrator`
- 取证方式：只读源码，逐文件分段读完整（未修改任何源码）。中文展示名优先取已有前端 `D:\project\github\ai-orchestrator\web\app.js` 的常量；后端没有的写“不存在”。
- 主要取证文件：`src/contract.ts`、`src/catalog.ts`、`src/model-endpoint.ts`、`src/environment.ts`、`src/web/server.ts`、`src/web/read.ts`、`src/task-graph.ts`、`src/worker-status.ts`、`src/provider-probe.ts`；为标注判定来源另读：`src/automation.ts`、`src/tasks.ts`、`src/workflow.ts`、`src/jev.ts`、`src/auto-config.ts`、`src/runner.ts`、`src/protection.ts`、`src/worktree.ts`。

## 0. 传输层约束（所有界面接口共用）

| 事实 | 证据 |
|---|---|
| 只绑定回环地址：`host` 必须是 `127.0.0.1`/`::1`/`localhost`，默认端口 `8787`，返回 `url/port/close` | `web/server.ts:79-82`、`web/server.ts:228-243`、`WebOptions` `36` |
| 每个请求校验 `Host` 头（含端口），不合法 → `403 invalid_host` | `web/server.ts:96-101` |
| 写操作（`PUT /api/settings/*`、`POST /api/settings/providers/{models,test}`、`POST /api/tasks/:id/actions`、`POST /api/environment/test`）校验 `Origin === http://<authority>`，否则 `403 invalid_origin`；并要求 `content-type: application/json`，否则 `415 unsupported_media_type` | `web/server.ts:105`、`123-130`、`155-162` |
| 请求体上限 32768 字节 → `413 payload_too_large`；非法 JSON → `400 invalid_json` | `web/server.ts:64-77` |
| 错误统一体：`{ "error": { "code": string, "message": string } }` | `web/server.ts:60-62` |
| 所有 JSON 响应递归过一遍 `redactor`：命中已知密钥或 7 条凭据正则的**子串**替换为 `[REDACTED]` | `web/server.ts:38-51`、`protection.ts:7-14`、`protection.ts:39-47` |
| 非 GET/POST/PUT 一律 `405 method_not_allowed`（即不存在 DELETE/取消接口） | `web/server.ts:185` |
| 未实现的 `/api/*` → `404 not_found`；静态资源仅 `/`、`/index.html`、`/app.js`、`/styles.css`、`/favicon.svg` | `web/server.ts:17-24`、`218-226` |

现有 GET 接口全集：`/api/health`、`/api/tasks`、`/api/tasks/:id`、`/api/environment`、`GET /api/settings/{router,models,providers}`。

---

## 1. 任务状态枚举

后端任务状态**只有 8 个**，定义在 `web/read.ts:15`（`statuses` 常量），中文名来自 `web/app.js:18` 的 `STATUS_LABELS`。

| status | 中文展示名 | 判定来源（真实代码路径） | 归类 |
|---|---|---|---|
| `queued` | 排队中 | `automation.status='queued'`（提交即写入，`automation.ts:109-110`） | 进行中/排队 |
| `running` | 执行中 | `automation.status='running'`（`automation.ts:376` 领取任务） | 进行中 |
| `blocked` | 阻塞 | `automation.status='blocked'`（`automation.ts:38-41`） | 阻塞 |
| `failed` | 失败 | `automation.status='failed'`（`automation.ts:328`、`383`） | 失败 |
| `done` | 已完成 | `automation.status='done'`（`automation.ts:198`），或 `tasks.closed=1` 且无 automation 行 | 已完成 |
| `open` | 进行中 | 无 automation 行且 `tasks.closed=0`（`task-graph.ts:47` 默认值） | 进行中 |
| `retry_waiting` | 等待重试 | **派生值**：`automation.status='queued'` 且 `next_retry_at != null`（`task-graph.ts:47`） | 排队（等待自动重试） |
| `waiting_on_child` | 等待子任务 | **派生值**：`automation.status='queued'` 且存在未完成子任务（`task-graph.ts:38-46`） | 阻塞类（非失败） |

判定链（实体状态 → 对外状态）：

1. `web/read.ts:173-186` `taskStatus()`：有 `auto_status` 就直接用；否则 `closed=1 → done`；否则最新 call 出现 `unknown → blocked`；出现 `running → running`；否则 `open`。
2. `web/read.ts:382-389` `taskSummary()`：`task.auto_status ? actions.status : base.status`，即自动任务最终状态以 `taskActionState` 为准 → 因此界面能收到 `retry_waiting` / `waiting_on_child`。
3. `task-graph.ts:33-49` `taskActionState()`：
   - `status==='queued'` 且有未完成子任务 → 子任务 `failed|blocked` 时返回 `blocked` 且 `blocker.code='child_blocked'`，否则 `waiting_on_child` 且 `blocker.code='waiting_on_child'`，并带 `blocker.child_task_id` / `blocker.child_status`；
   - 否则 `queued && next_retry_at!=null → retry_waiting`；
   - 否则原样 `automation.status`，无行时 `closed ? 'done' : 'open'`。

分组语义（界面分栏必须按这个来，`web/read.ts:399-409`）：

| 语义 | 取值 | 证据 |
|---|---|---|
| `active`（进行中/活跃） | `queued`、`running`、`open`、`retry_waiting`、`waiting_on_child` | `read.ts:402`、`408` |
| `exceptions`（异常） | **只有 `blocked`、`failed`** | `read.ts:409` |
| 具体状态过滤 | `all`、`active`、`exceptions` 或 8 个 status 之一，其它值静默回落 `all` | `read.ts:404` |
| `counts` 落键 | `all/active/queued/running/blocked/failed/done/open` 预置，其余状态按出现动态加键（如 `retry_waiting`） | `read.ts:399-403` |

注意（易画错）：

- `waiting_on_child` **不在 exceptions**，也不是 `blocked`；但子任务失败时会变成 `blocked`（`blocker.code='child_blocked'`）。界面若把“等待子任务”画成红色错误态就错了。
- `retry_waiting` 在数据库里仍是 `queued`，界面应展示“等待重试 + 时间”，而不是“排队中”。
- `unknown` 与 `waiting` **不是任务状态**：`unknown` 是 **call 状态**（`tasks.ts:83-89`），`waiting` 是 **步骤状态**（`read.ts:94-104`）。`STATUS_LABELS` 里的 `waiting/unknown` 只用于步骤/调用展示。
- 任务状态里没有 `paused`、`cancelled`、`archived`、`draft`（全文件搜索无匹配）。

---

## 2. 阶段枚举（phase）

后端 `Phase` 类型只有 8 个值 + `router` = **9 个**：`type Phase = Role | 'apply_patch' | 'run_tests' | 'write_docs'`（`workflow.ts:11`），`Role = ['analysis','development','testing','documentation','review']`（`contract.ts:8`）；`router` 是提交时写入第一个步骤的特殊 phase（`automation.ts:107`）。

| phase | 中文名（`web/app.js:9-10`） | 角色映射 `roleByPhase`（`web/read.ts:11-14`） | step.kind | 后端默认描述（`workflow.ts:17-23`） |
|---|---|---|---|---|
| `router` | 任务决策 | 特判为 `role='router'`（`read.ts:137`） | `model` | `Select roles with Jev` |
| `analysis` | 任务分析 | `analysis` | `model`（有 assignment）/`local` | Investigate the request and deliver an evidence-based analysis. |
| `development` | 代码开发 | `development` | `model` | Propose the implementation or repair. |
| `apply_patch` | 应用补丁 | `development` | `local` | Inspect and apply the proposed changes locally. |
| `testing` | 测试设计 | `testing` | `model` | Design test cases and expected outcomes. |
| `run_tests` | 本地测试 | `testing` | `local` | Run the project build/tests locally and record command, exit code and results. |
| `documentation` | 文档编写 | `documentation` | `model` | Draft documentation based on observed outcomes. |
| `write_docs` | 文档写入 | `documentation` | `local` | Review and write the documentation locally. |
| `review` | 代码审查 | `review` | `model` | Review the supplied facts. |

角色中文名（`web/app.js:17` `ROLE_LABELS`）：`router`=JEV、`analysis`=分析、`development`=开发、`testing`=测试、`documentation`=文档、`review`=审查。

阶段由角色展开（`workflow.ts:13-16` `stages`）：

| 角色 | 展开出的 phase 序列 |
|---|---|
| analysis | `analysis` |
| development | `development` → `apply_patch` |
| testing | `testing` → `run_tests` |
| documentation | `documentation` → `write_docs` |
| review | `review` |

只读任务（`mode='read_only'`）会有哪些阶段：

- `router` 一定存在（提交即插入）。
- `analysis` 一定存在（`automation.ts:232` 把 `analysis` 强制加入配置检查；`configured(db,dir,task,['analysis'],true)`）。
- **`development` / `apply_patch` 不会出现**：JEV 只在 `mode==='workspace_write'` 时把 `development` 纳入候选（`jev.ts:78`）。
- **`write_docs` 不会出现**：`beginAutomaticWorkflow` 在非写入模式过滤掉（`workflow.ts:39`）。注意 `documentation` 阶段本身仍可能出现。
- 可能出现：`analysis`、`testing`、`run_tests`、`documentation`、`review`。
- 因此“只读任务”的界面不应显示开发/补丁/写入阶段，也不应假设 `run_tests` 一定有独立 Docker 容器（只读时在源工作树 `root` 执行，`automation.ts:341` `const here = checkout ?? root`）。

其它可依赖事实：

- `step.label` 是后端生成的 `step-001`、`step-002`…（`read.ts:151`），不是中文名；后端 `description` 为英文。
- 后端**不返回任何中文阶段名**（中文只在 `app.js` 与部分 Fault message 里）。界面需自带映射表。
- 阶段顺序由 `tasks.workflow` 的 `remaining` 数组驱动（`workflow.ts:12`、`25-35`），`write_docs` 被过滤后 `remaining` 里就没有它。
- 自动工作流结束后 `closed=1`（`workflow.ts:27`）。

---

## 3. 任务操作 API

端点：`POST /api/tasks/:id/actions`（`web/server.ts:153-184`）。路径中的 `id` 会覆盖请求体里的 `task_id`（`server.ts:167` `{...body, task_id: id}`）。

请求体 = `contract.ts:52-58` 的 `resolve`（`strictObject`，多字段直接 `400 invalid_action`）：

| 字段 | 类型 | 约束 |
|---|---|---|
| `action` | `'resume' \| 'retry_call' \| 'retry_now'` | 必填 |
| `call_id` | uuid | **action≠resume 时必填**，resume 时必须缺省（`contract.ts:54-55`） |
| `user_authorization` | string(1..16000) | **仅 retry_call 必填**（`contract.ts:56-57`） |

各 action 的前置条件与效果（`automation.ts:118-151`）：

| action | 前置条件 | 是否二次确认 | 副作用 | 失败码 → HTTP |
|---|---|---|---|---|
| `resume` | 若状态已是 `queued`/`running`/`done` → 直接返回当前视图（幂等，无报错）；否则必须 `status==='blocked'` 且 `blocker.code ∈ {configuration_required, runner_required, worktree_changed, evidence_denied}` | 否 | `status='queued'`, `blocker=NULL` | 其它情况 `invalid_transition` → 400 |
| `retry_call` | 必须 `status==='blocked'` 且 `blocker.code==='unknown_call'` 且 `blocker.call_id===call_id` 且 `blocker.retryable===true`；已被 `retry_call` 指向或已有 `retry_of_call_id` 记录时幂等返回（提前 return，不改状态） | **是**：`user_authorization` 必须**逐字等于** `` `RETRY ${call_id}` ``，否则 `authorization_required` → **403** | `retry_call=call_id`, `next_retry_at=NULL`，插入一条 `category='user_approval'` 事件（`automation.ts:133-135`），随后走统一收尾 `status='queued', blocker=NULL`（`automation.ts:147`，三个 action 共用）；worker 再按 `retry_call` 重发同一 call（`automation.ts:216`、`284`） | `authorization_required`→403、`invalid_retry`→400 |
| `retry_now` | 必须 `call_id`；`status ∈ {queued, blocked}` 且 `blocker.code ∈ {transient_retry, transient_retry_exhausted}` 且 `blocker.call_id` 匹配；已是该重试则幂等 | 否 | `next_retry_at=NULL`, `retry_call=call_id`，随后统一 `status='queued',blocker=NULL`（`automation.ts:147`） | `invalid_retry` → 400 |

失败映射（`web/server.ts:170-181`）：`not_found`→404（文案「找不到该自动任务。」）、`authorization_required`→403（「请确认是否重试这一次上游调用。」）、`invalid_retry`→400（「当前调用已不处于可重试状态，请刷新任务详情。」）、`invalid_transition`→400（「请先解决页面显示的阻塞原因，再继续原任务。」）、Zod 错误→400 `invalid_action`、非对象 body→`invalid_action`。

返回体（200，`automationView` + `task_id`，`automation.ts:27-36`）：

| 字段 | 含义 |
|---|---|
| `task_id` | 任务 ID |
| `status` | 与 §1 同一套派生状态 |
| `blocker` | `{code, message, call_id?, retryable?, issues?, command?}` 或 `null` |
| `next_retry_at` | 毫秒时间戳或 `null` |
| `root_task_id` / `parent_task_id` / `parent_step_id` / `relation` / `orchestration_id` | 任务树关系（`task-graph.ts:4-11`） |
| `children` | 子任务摘要数组（`task-graph.ts:51-59`） |
| `decision` | `{scores, selected, adjustments}` 或 `null` |
| `checkout` / `changes` | 隔离检出路径 / 变更摘要文本 |
| `call_counts` | **固定 6 键**：`router`、`analysis`、`development`、`testing`、`documentation`、`review` → 次数 |

注意：动作接口**不返回** `lifecycle`、`calls`、`events`、`report`、`worker`。操作成功后界面必须重新 `GET /api/tasks/:id` 才能拿到完整详情。

“取消任务”能力：**不存在**。证据：
- `contract.ts:52` 的 `action` 枚举只有 `resume/retry_call/retry_now`；
- `web/server.ts` 全部路由中没有 `cancel`/`DELETE`/`abort`，非 GET/POST/PUT 直接 `405 method_not_allowed`（`server.ts:185`）；
- 全仓库 `grep -i "cancel"` 在 `src/**.ts` 只命中 HTTP 流取消（`jev.ts:26`、`39`、`provider-probe.ts:18`、`34`、`provider.ts:110`）；
- `automation.ts` 只有 `setStatus(...,'blocked'|'done'|'failed')`，无 `cancelled` 状态。

同理**不存在**：编辑任务、删除任务、重跑整个任务（只能 resume/retry 单次调用）。

---

## 4. 健康页数据：`GET /api/health`

返回体（`web/server.ts:196-201`）：

```json
{ "ok": true, "tasks": 123, "now": 1700000000000, "counts": {...}, "exceptions": [...], "worker": {...} }
```

| 字段 | 类型 | 含义 | 证据 |
|---|---|---|---|
| `ok` | `true` | 常量，恒为 true（非健康判定） | `server.ts:199` |
| `tasks` | number | `SELECT count(*) FROM tasks`，**全库总数，不受 500 行上限影响** | `server.ts:197` |
| `now` | number | 即 `listTasks().generated_at`（`Date.now()`） | `server.ts:199`、`read.ts:413` |
| `counts` | Record<string, number> | 来自 `listTasks`：`all/active/queued/running/blocked/failed/done/open` + 动态键 | `read.ts:399-403` |
| `exceptions` | 任务摘要数组（最多 **6** 条） | `listTasks({status:'exceptions', limit:6}).tasks` | `server.ts:198` |
| `worker` | 对象 | `workerStatus(db)` 原样 | `server.ts:199` |

`exceptions` 的构成规则：
- 只含 `status ∈ {blocked, failed}` 的任务（`read.ts:409`），因此 `retry_waiting`、`waiting_on_child` **不会出现**在异常列表里；
- 数据源先取全库最新 **500** 行（`read.ts:396` `LIMIT 500`），过滤后按 `updated` 降序（`read.ts:411`），再截断到 **6** 条（`server.ts:198`）；
- 每条是**完整任务摘要对象**（与 `/api/tasks` 的 `tasks[]` 同构，见 §8 summary 字段），不是精简专用结构；
- 摘要里的 `blocker` 已过 `blockerView()` 裁剪（`read.ts:195-212`）。

`node_version` 是否包含：
- **顶层没有** `node_version`（`server.ts:199` 的键只有 `ok/tasks/now/counts/exceptions/worker`）；
- 只在 `worker.instances[].node_version`（每个在线实例一个）里出现（`worker-status.ts:44`）；
- 页面级 Node 版本要用 `GET /api/environment` 的 `runtime.node_version`（`environment.ts:73`）。

`worker` 字段（`worker-status.ts:35-46`）：

| 字段 | 类型 | 含义 |
|---|---|---|
| `state` | `'online' \| 'not_seen' \| 'offline' \| 'stale'` | 有在线实例→online；从无记录→not_seen；最新记录有 `stopped_at`→offline；否则 stale |
| `online` | number | 同时满足“心跳在 `[now-15000, now]` 内”且“本机 pid 存活”的实例数 |
| `last_seen` | number \| null | 本机所有记录中最新 `heartbeat_at`（含已停止） |
| `instances[]` | 数组 | 每项 `{ pid, started_at, heartbeat_at, node_version }` |

补充：心跳间隔 `heartbeatInterval = 3000`、过期 `heartbeatExpiry = 15000`（`worker-status.ts:5-6`）；`processAlive` 把 `EPERM` 视为存活（`worker-status.ts:29-32`）。

**不存在**的字段：
- `pending` / `queued`（健康页**没有**待办队列数；只有 `GET /api/environment` 的 `worker.queued` 才有，`environment.ts:72`）；
- `pid` 在 `worker` 顶层（只有 `instances[].pid`）；
- `last_heartbeat` 这个名字（真实字段是 `last_seen` 与 `instances[].heartbeat_at`）；
- `uptime`、`version`、`db_size`、`memory`（搜索 `src/web/server.ts`、`src/worker-status.ts` 无匹配）。

---

## 5. 设置/配置模型

### 5.1 Router（决策服务）配置 `routerConfig`

`GET /api/settings/router` 返回（`catalog.ts:231-241`）：`revision`、`provider`、`model`、`key_env`、`has_api_key`、`key_source`、`proxy_url`。

`PUT /api/settings/router` 请求体 = `routerUpdate`（`catalog.ts:219-223`）：`revision`（64 位小写 hex 必填）、`api_key?`、`clear_api_key?`（默认 false）、`proxy_url?`（`''` 或合法代理）。

落盘 schema（`catalog.ts:32-38`）：

| 字段 | 规则 |
|---|---|
| `provider` | **字面量** `'opencode-go'`（`z.literal`，默认同值）——不可改 |
| `model` | **字面量** `'jev-1.14'`（`z.literal`，默认同值）——不可改 |
| `key_env` | 环境变量名，`^[A-Z_][A-Z0-9_]*$`，默认 `'OPENCODE_GO_API_KEY'` |
| `api_key` | 可选；`trim` 后 6..4096，且限可见 ASCII `^[\x21-\x7e]+$` |
| `proxy_url` | 可选；`http:`/`https:`，**不能有** username/password/path（必须 `/`）/query/fragment，长度 ≤2048，保存时 `transform` 成 `new URL(value).origin` |

- 界面**不能**通过 PUT 改 `provider`/`model`/`key_env`：`routerUpdate` 是 `strictObject`，多余键 → `400 invalid_settings`（`server.ts:143`）。
- `key_source`：`'local'`（本机存了 api_key）/`'environment'`（用进程环境变量）/`'missing'`；密钥解析顺序 `api_key || process.env[key_env]`（`catalog.ts:40`）。
- `clear_api_key=true` 才会删除本机密钥（`catalog.ts:250`）；`api_key` 传空串会因 `min(6)` 被 Zod 拒绝（`400 invalid_settings`），所以“清空”只能靠 `clear_api_key`。

### 5.2 角色绑定 `role_models` 三种形态

`GET /api/settings/models` → `modelSettingsView`（`catalog.ts:205-213`）：

```json
{ "revision": "64hex", "providers": [{ "provider": "<id>", "models": ["<alias>", "..."] }],
  "roles": [ { "role": "analysis", "direct": {"provider","model"}|null,
               "base": {"provider","model"}|null, "selection": {...}|null } ] }
```

`roles[]` 固定按顺序给出 5 个角色（`role.options`），三种形态（`catalog.ts:45-51`、`281-303`）：

| 形态 | 请求体里的写法 | 语义 | `selection` 返回 |
|---|---|---|---|
| 默认/回退 | `null` | 删除该键，回到 `roles[role]` 直连或 `default` 的字符串回退 | `null` |
| direct | `{ "kind": "direct", "model": "<model>" }` | 用该角色的直连 profile（要求 `roles[role]` 是对象，否则 `invalid_role_model`→400） | 原样回显 |
| catalog | `{ "kind": "catalog", "provider": "<id>", "model": "<model>" }` | 用某供应商目录里的别名，要求 `providerHasModel` 成立，否则 `invalid_role_model`→400 | 原样回显 |

PUT 体：`{ revision, roles: { <role>: null | {kind:'direct',model} | {kind:'catalog',provider,model} } }`（`catalog.ts:49-51`）；`undefined` = 不改该角色，`null` = 恢复默认。返回新的 `modelSettingsView`（含新 `revision`）。无变化时不写盘、`revision` 不变（`catalog.ts:300`）。

前端表达依据：`listCatalog` 把三种形态都折算成 `"provider/model"` 字符串（`catalog.ts:168-183`），界面展示名可直接用 `providers[].models[]` 别名列表 + `selection` 判别当前选中项。**不存在**“按角色覆写 base_url/api_key”的接口（那只存在于 `config.json` 的 `roles` 对象里）。

### 5.3 供应商 `providers` 记录

落盘 schema（`catalog.ts:13-18` `connection` + `52-53`）：

| 字段 | 规则/含义 |
|---|---|
| `base_url` | `z.url()`；写入时还过 `validateEndpoint`（`model-endpoint.ts:10-18`）：仅 `https:`，或 `localhost/127.0.0.1/[::1]` 的 `http:`；禁 username/password/query/hash |
| `api_key` | 可选，`''` 或 6+ 个可见字符（存储用） |
| `key_env` | 可选环境变量名 `^[A-Z_][A-Z0-9_]*$` |
| `protocol` | `openai_chat` \| `openai_responses` \| `anthropic_messages` \| `gemini`，默认 `openai_chat` |
| `auth` | `auto` \| `bearer` \| `api_key` \| `none`，默认 `auto`（auto 解析：anthropic/gemini→`api_key`，其余→`bearer`，`model-endpoint.ts:20-22`） |
| `endpoint_mode` | `base` \| `full`，默认 `base`（`full` 时按原样 POST，gemini 替换 `{model}`） |
| `evidence_worktrees` | 字符串数组，默认 `[]`；**Web 设置接口不暴露、不修改**（保存时沿用旧值，`catalog.ts:364-365`），只能手改 config.json |
| `models` | 别名→真实模型 ID 的映射（`Record<string,string>`，值 ≤200 字符） |
| `label` | 可选显示名（≤160） |

`GET /api/settings/providers` 返回（`catalog.ts:315-321`）：`{ revision, providers: [{ id, label, base_url, protocol, auth, endpoint_mode, has_api_key, key_env, models:[{alias,id}] }] }` —— 注意单条是 `id` 而不是 `provider`；`label` 缺省回退成 `id`；`key_env` 缺省为 `null`。

`PUT /api/settings/providers`（`catalog.ts:305-313`）：`{ revision, id, provider: { label, base_url, protocol, auth?, endpoint_mode?, api_key?, key_env?, models: [{alias,id}] } }`。
- `models` **1..50 条**（`catalog.ts:311`）→ “models 别名数量上限 = 50”（目录下拉最多 500 个来自探测，见 §6）。别名重复 → `duplicate_model`→400（`catalog.ts:346`）。
- 供应商标识 id 不能是 `__proto__`/`constructor`/`prototype` → `invalid_provider`→400。
- 改 `base_url` 且沿用旧密钥时必须重新填 `api_key`，否则 `key_required`→400（`catalog.ts:351-352`）。
- `auth='none'` 无需密钥；否则必须 `api_key` 或 `key_env`，否则 `key_required`→400。
- 删除正被角色/默认引用的模型 → `model_in_use`→400（`catalog.ts:356-362`）。

### 5.4 密钥脱敏规则（界面只能看到什么）

| 位置 | 返回内容 |
|---|---|
| `GET /api/settings/providers` | 只有 `has_api_key: boolean`（`Boolean(provider.api_key)`）与 `key_env`（或 `null`）；**从不返回 `api_key` 值**（`catalog.ts:316-320`） |
| `GET /api/settings/router` | `has_api_key: boolean` + `key_source: local\|environment\|missing` + `key_env`；**不返回 api_key**（`catalog.ts:235-240`） |
| `GET /api/settings/models` | 只有 provider/model 名，无凭据 |
| 所有 JSON 响应 | 再经 `redactor` 递归替换命中项为 `[REDACTED]`（`server.ts:38-51`）：已知密钥（config + 进程环境里 `*KEY|*TOKEN|*PASSWORD|*SECRET` 且长度≥6）+ 7 条正则（私钥头、sk-/gh/p_/xox/AKIA 令牌、Bearer/Basic 头、`api_key:` 之类赋值、URL 内嵌凭据、JWT） |

结论：界面**不可能**拿到密钥原文来“回显”；只能表达“已配置/来自环境变量/未配置”，编辑时留空表示不修改，要清除必须显式 `clear_api_key`（router）或重填（provider）。任意其它字符串仍可能含普通字符，只是会被模式匹配替换。

### 5.5 revision 与 409 冲突语义

- `revision = HMAC-SHA256(secret, config.json 原始文本)`，64 位小写 hex（`catalog.ts:185-187`、`59`）；每次写入返回新 revision（`catalog.ts:262-274`）。
- 所有写接口（router/models/providers、以及 `POST /api/settings/providers/{models,test}` 的 `saved_id` 用法）要求请求 `revision` 与会话一致，否则 `Fault('stale_settings')`（`catalog.ts:215-217`、`247`、`285`、`342`、`325`）→ **HTTP 409**（`server.ts:145`）。
- 语义 = 乐观并发：界面必须保存“读到的 revision”，409 后提示“设置已在别处更新，请重新读取后再保存。”并重拉；不能重试同一 revision。
- 额外保护：写临时文件后**再比对一次** revision，不一致就抛 409 并删除临时文件（`catalog.ts:268-272`），即两个进程同时写也不会互相覆盖。

---

## 6. 供应商测试/拉取模型 API

两个独立端点（都在设置写权限块内，需 Origin + JSON，`server.ts:117-152`）：

| 端点 | action | 作用 |
|---|---|---|
| `POST /api/settings/providers/test` | `test` | 用**草稿**连接参数发一次最小对话请求 |
| `POST /api/settings/providers/models` | `models` | 用**草稿**连接参数拉模型目录 |

请求体（`provider-probe.ts:8-14`，`strictObject`）：

| 字段 | 必填 | 规则/含义 |
|---|---|---|
| `revision` | 是 | `^[a-f0-9]{64}$`，用于 `saved_id` 复用已存密钥 |
| `saved_id` | 否 | 已保存供应商标识，用于“不重填密钥”的场景 |
| `base_url` | 是 | 1..2048，`validateEndpoint` 校验 |
| `protocol` | 是 | 4 种协议之一 |
| `auth` | 否 | 默认 `auto` |
| `endpoint_mode` | 否 | 默认 `base` |
| `api_key` | 否 | 6..4096，可见 ASCII；显式提供的密钥优先 |
| `key_env` | 否 | 环境变量名 ≤120，从 `process.env` 取值 |
| `model` | 否 | `test` 时必填，否则 `missing_model`→400 |

密钥解析顺序（`provider-probe.ts:79-83`）：`api_key` → `process.env[key_env]` → （仅 `saved_id` 存在时）已保存密钥，且要求 `base_url`/`protocol`/`endpoint_mode`/`auth` 与保存值完全一致，否则 `key_required`→400（`catalog.ts:323-332`）；仍无 → `missing_key`→400。

返回体：

| 端点 | 成功体 |
|---|---|
| `test` | `{ ok: true, model, elapsed_ms, reply }`，`reply` = 模型回复去掉密钥后**截断 240 字符**（`provider-probe.ts:68`） |
| `models` | `{ models: [{ id, name }], elapsed_ms, truncated }`；`name` 取 `display_name`/`displayName`/回退 `id`，均 ≤200 并脱敏；最多 **500** 条，超出置 `truncated:true`；最多翻 **5** 页（`provider-probe.ts:101-128`） |

探测实现细节（可依赖）：15 秒超时（`AbortSignal.timeout(15000)`）；`redirect:'error'`；`test` 请求要求模型只回 OK，anthropic 加 `max_tokens:32`，gemini 加 `generationConfig.maxOutputTokens:32`；`models` 端点：`base` 模式拼 `/models`，`full` 模式先从路径里剥掉协议后缀（gemini `:generateContent`、chat `/chat/completions`、responses `/responses`、messages `/messages`），剥不掉 → `catalog_endpoint`；gemini 过滤 `supportedGenerationMethods` 不含 `generateContent` 的项，且去掉 `models/` 前缀。

错误码 → HTTP（`server.ts:142-149`，仅 Fault 分支）：

| code | HTTP | 文案/含义 |
|---|---|---|
| `stale_settings` | 409 | revision 过期 |
| `provider_unconfigured` | 503 | config.json 整体不可解析 |
| `payload_too_large` | 413 | body > 32768 |
| `probe_timeout` | 504 | 15 秒未完成 |
| `probe_upstream` | 502 | 供应商非 2xx，消息带 HTTP 码与提示（401/403→查密钥权限；404→查地址与协议；429→限额） |
| `probe_response` | 502 | 非 JSON / 无内容 / 超 2MB / 无可用文本 / 模型目录格式无法识别 |
| `probe_network` | 502 | 无法连接 |
| `probe_busy` | 429 | 并发 ≥2（`probesRunning >= 2`） |
| `missing_key` / `key_required` / `missing_model` / `catalog_endpoint` / `duplicate_model` / `model_in_use` / `invalid_provider` / `invalid_settings`(Zod) 等 | 400 | 见各节 |
| `sensitive_data` | 400 | 回执文案被覆盖为「模型设置中不能包含凭据。」 |

注意：`test`/`models` 是**纯探测**，不写 config.json、不创建任务、不改任务（`environment.ts:21`、`provider-probe.ts:45`）。

---

## 7. 环境检查 API

### 7.1 `GET /api/environment`

`EnvironmentMonitor.view()`（`environment.ts:60-74`）：

| 字段 | 类型 | 含义 |
|---|---|---|
| `checked_at` | number | 本次视图生成时间 |
| `testing` | boolean | 是否有检查正在跑（`this.busy`） |
| `scope` | `'web'` | 常量：检查用的是 **Web 进程**的凭据与环境 |
| `worker.state` / `online` / `last_seen` / `instances[]` | 同 §4 `workerStatus` | 在线工作进程 |
| `worker.queued` | number | `SELECT count(*) FROM automation WHERE status='queued'` —— **唯一有队列数的地方** |
| `worker.command` | string | 可直接复制运行的启动命令（Windows PowerShell 用 `$env:...`，其他平台用 `VAR=...`；路径已按平台转义）（`environment.ts:67-71`） |
| `runtime.node_version` | string | `process.version` |
| `runtime.store` | string | SQLite 绝对路径 `<dir>/tasks.sqlite` |
| `targets[]` | 数组 | 6 个目标，见下 |

`targets[]` 每项（`environment.ts:28-66`）：

| 字段 | 含义 |
|---|---|
| `id` | `'router' \| 'analysis' \| 'development' \| 'testing' \| 'documentation' \| 'review'`（固定 6 个，顺序 = router 在前，其余按 `rolesInOrder`） |
| `configured` | 本进程是否配置齐（含密钥可用） |
| `provider` | 角色目标为 `profile.alias`；router 固定 `'opencode-go'`（未配置时也返回该值） |
| `model` | 角色为模型 ID；router 固定 `'jev-1.14'`（未配置时也返回） |
| `message` | 中文提示：router 已配置 → `'已配置决策代理'`/`'直连决策服务'`，未配置 → `'决策配置或密钥缺失，请打开决策设置。'`；角色已配置 → `'从 Web 测试'`，未配置 → `'角色模型未配置或配置无效，请打开模型设置。'` 或 `'当前 Web 进程缺少此模型的密钥。'` |
| `result` | `null` 或 `{ status: 'running'\|'passed'\|'failed', checked_at, elapsed_ms, message, shared_with: string[] }`；只有签名与当前配置一致时才回显（否则 `null`，表示“结果已过期”） |

### 7.2 `POST /api/environment/test`

- 请求体（`environment.ts:14`，`strictObject`）：`{ "targets": ["router","analysis", ...] }`，**1..6 个**合法 id；否则 `400 invalid_probe`。
- 返回：**同一个 `view()`**（不是只返回结果），HTTP 200（`server.ts:109`、`environment.ts:107`）。
- 测试的是**已保存配置**（草稿不参与）：目标由 `checkRouter(dir)` / `resolveProfile(dir,{role})` 从 `config.json` 解析，密钥取当前 Web 进程（`environment.ts:29-57`，类注释 `21` 明示“explicit probes use Web credentials and never create tasks”）。**不接受**任何 `base_url`/`api_key` 草稿字段（`strictObject` 会 400）。想测草稿请用 §6。
- 并发：同一时刻只允许一次，重复 → `probe_busy`，HTTP **429**（`server.ts:112`、`environment.ts:78`）。
- 去重：按“有效连接签名”（endpoint+协议+auth+模型+密钥+reasoning_effort，`environment.ts:52-54`）分组，同组只发一次请求；组内其它目标把对方写进 `shared_with`，`message` 先置 `'等待测试'`，测试中置 `'正在测试'`。
- 执行：两组并发（`Promise.all([consume(),consume()])`，`environment.ts:105`）；成功 `status='passed'`、`message='连接测试通过'`；失败 `status='failed'`，`message` 为 Fault 文案，否则 `'连接检查失败，请检查配置与网络。'`。
- 前置失败：`payload_too_large`→413，其余 Fault→400（`server.ts:112`）。

区别要点（界面极易画错）：**环境检查测已保存配置**（`/api/environment*`），**供应商测试测草稿**（`/api/settings/providers/test`）；前者覆盖“角色/router 整体可用性”，后者覆盖“单个供应商连接参数”。

---

## 8. 任务详情可展示字段：`GET /api/tasks/:id`

顶层键（`read.ts:434-478`）：`generated_at`、`relation`、`children`、`graph`、`actions`、`report`、`task`、`blocker`、`worker`、`jev`、`lifecycle`、`events`、`calls`、`stats`。未知 id → `404 {"error":{"code":"not_found","message":"Task not found."}}`（`server.ts:214`）。

### 8.1 请求（goal / constraints / acceptance_criteria / mode）

| 字段 | 位置 | 说明 |
|---|---|---|
| `task.goal` | 顶层 `task` | 原文裁剪到 **4000** 字符（`read.ts:443`） |
| `task.constraints` | `task` | 字符串数组，每项 ≤1000 字符、最多 20；非字符串被丢弃（`read.ts:240-249`） |
| `task.acceptance_criteria` | `task` | 同上 |
| `task.mode` | `task.mode` | `'workspace_write'`（可写）或 `'read_only'`（只读）；非法/缺失为 `null` |
| `task.worktree` | `task` | `{ root, branch, head, changed }`（`snapshotView`，`read.ts:251-260`）；`task.worktree` 在摘要里是字符串 `root`，详情里被覆盖为对象 |
| `task.workflow` | `task` | `{ remaining: string[], roles: { <role>: {provider,model,reasoning_effort?} } }` 或 `null` |
| `task.title` | `task` | ≤300 |
| `task.short_id` | `task` | id 前 8 位 |

### 8.2 报告 `report`

`report = JSON.parse(tasks.result)`（`read.ts:440`），即分析阶段写入的报告（`automation.ts:313-315`）：

| 字段 | 含义 |
|---|---|
| `outcome` | `'analysis_complete'`（写入 report 的唯一形态） |
| `conclusion` | 结论文本（≤12000） |
| `evidence_refs` | 引用到的证据 ref 数组 |
| `hypotheses` | 假设数组 |
| `open_questions` | 未解决问题数组 |
| `evidence` | `[{ ref, source }]`，只保留被 `evidence_refs` 引用的项（`automation.ts:314`） |

未完成分析的任务 `report` 为 `null`。**不存在** `report.summary`、`report.status`、`report.changed_files` 等字段。

### 8.3 父任务/子任务关系

| 字段 | 含义 |
|---|---|
| `relation`（顶层，等于 `task.relation` 家族） | `{ root_task_id, parent_task_id, parent_step_id, relation, orchestration_id }`（`task-graph.ts:4-11`） |
| `relation.relation` | `'root'` \| `'analysis_child'` \| `'development_child'` \| `'evidence_child'` \| `'manual_follow_up'`（`contract.ts:15`；无父时 `'root'`） |
| `children[]` | 每项：`task_id`、`title`、`root_task_id`、`parent_task_id`、`parent_step_id`、`relation`、`orchestration_id`、`status`、`blocker`、`next_retry_at`、`phase`（该子任务第一个未完成步骤的 phase，可能 `null`）、`updated`、`children_count`（`task-graph.ts:51-59`） |
| `graph.ancestors[]` | 祖先链，每项是 relation 对象 + `task_id`（带环检测，`read.ts:321-331`） |
| `graph.descendants[]` | 全部后代（广度展开，靠 `children_count` 递归，`read.ts:332-343`） |
| `children_count`（`task.summary`） | 直接子任务数 |
| `task.parent_task_id` / `parent_step_id` | 顶层摘要里也有 |

约束：子任务必须与父任务**同一工作树同一 commit**，且只读父任务不能有可写子任务（`task-graph.ts:13-24`）；父阶段必须处于 queued/paused 且该 step 未 done（否则 `invalid_parent`）。

### 8.4 JEV 决策（`jev`）

| 字段 | 含义 |
|---|---|
| `jev.mode` | `'automatic'`（有 automation 行）/ `'manual'`（`read.ts:463`）——**不是** workspace 模式 |
| `jev.router` | router 阶段最新一次 call 的视图（`viewCall`），或 `null`（任务还没有决策调用） |
| `jev.decision` | `{ scores, selected, adjustments }` 或 `null`；优先取 `automation.decision`，否则回退到最近一次 `role='router' && status='done'` 的 call.result（`read.ts:428`） |
| `jev.decision.scores` | `Record<role, number>`，0..1，来自 JEV 的 `noul` 分（`jev.ts:108`）；只保留 number |
| `jev.decision.selected` | 角色数组，**顺序固定为 `rolesInOrder`**（`jev.ts:118`） |
| `jev.decision.adjustments` | 字符串数组，每项 ≤300（`read.ts:224`）；规则：无人 ≥0.7 → 补 `analysis`；选 development 必补 analysis、testing（`jev.ts:109-117`） |
| `jev.bindings` | `Record<role, {provider, model, reasoning_effort?}>`，来自 `automation.bindings`，缺失时回退 `task.workflow.roles`（`read.ts:430`） |

选中阈值：`score >= 0.7`（`jev.ts:109`）。JEV 只评 5 个角色，只读模式下 `development` 根本不在候选里（`jev.ts:78`）。

**“route 表”不存在**：搜索 `src/**/*.ts` 与 `web/app.js` 无 `route` 字段/表结构；界面若要画“角色→模型路由表”，只能由 `jev.bindings`（角色→provider/model）+ `jev.decision.scores` 拼出；也没有 `reasoning_effort` 之外的调用参数展示字段。

### 8.5 Worker 执行环境（`worker`）

| 字段 | 类型/含义 | 证据 |
|---|---|---|
| `worker.automatic` | boolean，是否自动任务 | `read.ts:453` |
| `worker.availability` | `workerStatus(db)` 全量（同 §4） | `read.ts:454` |
| `worker.owner` | number \| null，领取任务的 **pid** | `read.ts:455` |
| `worker.alive` | boolean \| null，`kill(pid,0)` 探测（`EPERM` 视为活） | `read.ts:188-193`、`456` |
| `worker.claimed_at` | number \| null，领取时间 | `read.ts:457` |
| `worker.checkout` | string \| null，**隔离检出路径**（`<AI_ORCHESTRATOR_HOME>/checkouts/<task_id>`，detached worktree，`runner.ts:19-34`） | `read.ts:458` |
| `worker.changes` | string \| null，**`git status --short` 文本**（≤8000 存入、返回再裁 4000；含凭据时整段变 `[REDACTED]`） | `runner.ts:70-72`、`automation.ts:193-196`、`read.ts:459` |
| `worker.repairs` | number，**修复次数**（测试失败后自动回补 development+run_tests 的计数） | `read.ts:460`、`workflow.ts:47-56` |
| 源工作树 | 不在 `worker` 里：`relation` 之外的 `task.worktree`（`{root,branch,head,changed}`）与摘要 `task.worktree`（root 字符串） | `read.ts:377`、`448` |

注意：
- **没有独立 `diff` 字段**：`changes` 是 `git status --short` 摘要，不是 patch 内容；补丁全文不存在于任务详情（`applyPatch` 只落盘不返回 diff，`runner.ts:36-60`）。
- 隔离检出**只在** `mode==='workspace_write'` 且选中 development 或处于 `write_docs` 时创建（`automation.ts:336-340`）；只读任务 `checkout` 恒为 `null`，界面不应展示“隔离目录”。
- `repairs` 上限语义：已有 development 绑定时 `repairs >= 1` 即不再修，直接 `failed` + `blocker.code='tests_failed'`（`workflow.ts:47-53`）。

### 8.6 调用 `calls[]`（`viewCall`，`read.ts:46-73`）

| 字段 | 含义 |
|---|---|
| `call_id` | 调用 ID |
| `role` | `router`/`analysis`/`development`/`testing`/`documentation`/`review` |
| `status` | **有效状态**：`running` 会被降级为 `unknown`（进程已死/跨进程启动前）→ 界面据此判定“结果未知”（`tasks.ts:83-89`） |
| `attempt_no` | 第几次尝试（从 1 起） |
| `retry_of_call_id` | 重试来源，或 `null` |
| `endpoint` / `provider` | 端点字符串 + 从端点推导的供应商名（`providerOf`，`read.ts:36-40`） |
| `model` | 模型名 |
| `started` | 毫秒时间戳 |
| `elapsed_ms` | number \| null |
| `goal` | 即 `calls.summary` 裁剪 300 |
| `result` | 结果文本裁剪 **2000**，或 `null` |
| `usage` | 原始 usage 对象或 `null`（不保证字段） |
| `diagnostic` | `{ code, message(≤500), http_status?, hint?, rule? }` 或 `null` |
| `retryable` | `status==='unknown' && attempt_no===1` 才为 true |

（`tasks.ts:91-99` 的 `callView` 额外有 `retry_input`/`notice`，但 Web 详情**不返回**这两个字段。）

### 8.7 事件 `events[]`（`viewEvent`，`read.ts:75-92`）

| 字段 | 含义 |
|---|---|
| `event_id` | 事件 ID |
| `step_id` | 所属步骤 |
| `category` | `verified` \| `observation` \| `decision` \| `open_question`（`contract.ts:32`）+ 系统内部类别：`router`、`retry_scheduled`、`user_approval`、`analysis_evidence`、`analysis_child`、`analysis_result` |
| `summary` | 摘要裁剪 2000 |
| `evidence` | 字符串数组，只保留前 **8** 项，每项裁剪 800 |
| `execution` | `{ command(≤500), exit_code, summary(≤800) }` 或 `null`（本地命令执行记录） |
| `created` | 毫秒时间戳或 `null` |

### 8.8 生命周期 `lifecycle[]`（步骤，`read.ts:148-169`）

| 字段 | 含义 |
|---|---|
| `step_id` / `seq` / `label` | `label` = `step-001` 形式 |
| `description` | 裁剪 500；本地步骤为英文模板句（§2） |
| `kind` | `'model'` \| `'local'` |
| `phase` | 9 种之一或 `null` |
| `role` | `router` / 角色名 / 回退到最新 call 的 role / `null` |
| `status` | `'running'` \| `'blocked'` \| `'done'` \| `'waiting'`（**这 4 个是步骤状态**，`read.ts:94-104`） |
| `provider` / `model` / `reasoning_effort` | 优先取 `step.assignment`，否则取最新 call（`reasoning_effort` 只在 assignment 有） |
| `started` / `ended` / `duration_ms` | 由 calls 与 events 推算，可能为 `null` |
| `retries` | 该步骤带 `retry_of_call_id` 的调用数 |
| `calls[]` / `events[]` | 该步骤下的明细（calls 按 `attempt_no, id` 排序；events 按 created 升序） |
| `error` | 最新 call 为 `unknown` 时的 `diagnostic`，否则 `null` |
| `prev_step_id` / `next_step_id` | 前后步骤 |

### 8.9 其它详情字段

| 字段 | 含义 |
|---|---|
| `actions` | `{ status, blocker, next_retry_at }`（即 §3 的前置状态；`blocker` 来自 `taskActionState`） |
| `blocker`（顶层） | `actions.blocker ?? blockerView(task.blocker)`；`blockerView` 输出 `{ code, message(≤500), call_id?, retryable?, issues?:[{path,field,message,role?}] (≤10), command? }`（`read.ts:195-212`） |
| `task.status/closed/role/phase/provider/model/step/steps_done/steps_total/current_step/created/updated/checkout` | 摘要字段；`current_step = {step_id,label,kind,phase,role,status,provider,model,description}`，任务 `done`/`failed` 时为 `null`（`read.ts:306-314`、`351-380`） |
| `task.steps_total` | `timeline.length + workflow.remaining.length`（未完阶段也计入） |
| `stats` | `{ steps, done, calls, retries, unknown }`（`read.ts:471-477`） |
| `generated_at` | 详情生成时间 |

列表接口 `GET /api/tasks`（`server.ts:202-209`、`read.ts:391-415`）：查询参数 `status`（见 §1）、`q`（≤120，匹配 title/goal/id 子串）、`limit`（默认 100，夹到 1..500）、`roots=1`（只看根任务）；返回 `{ tasks, counts, total, generated_at }`。数据源固定 `LIMIT 500` 最新任务（`read.ts:396`），因此 `total`/`counts` 只反映这 500 条。

---

## 9. 明确“不存在”的清单（避免原型臆造）

| 原型可能画的东西 | 结论 | 搜索范围 |
|---|---|---|
| 取消/中止任务按钮 | **不存在** | `web/server.ts` 全路由、`contract.ts:52`、`src/**/*.ts` grep `cancel` |
| 删除任务 / 归档 | **不存在** | 同上，无 DELETE 路由 |
| 任务状态 `paused`/`cancelled`/`unknown`(任务级) | **不存在** | `read.ts:15` 是唯一状态白名单 |
| 健康页“待办队列数 / pending” | **不存在**（只有 `/api/environment.worker.queued`） | `server.ts:196-201`、`worker-status.ts:35-46` |
| 健康页顶层 `node_version` | **不存在**（只在 `worker.instances[]` 与 `/api/environment.runtime`） | 同上 |
| 健康页 `last_heartbeat`（该名字） | **不存在**（真实为 `last_seen` / `instances[].heartbeat_at`） | `worker-status.ts` |
| 详情里的 `diff` / patch 全文 | **不存在**（只有 `worker.changes` = `git status --short`） | `read.ts:459`、`runner.ts:70-72` |
| JEV `route` 表 | **不存在**（用 `jev.bindings` + `jev.decision`） | `src/**/*.ts`、`web/app.js` grep `route` |
| 后端返回中文阶段名/步骤名 | **不存在**（`label` 为 `step-00N`，描述为英文） | `workflow.ts:17-23`、`read.ts:151` |
| 通过 Web 修改 router 的 provider/model/key_env | **不存在**（`literal` + `strictObject`） | `catalog.ts:32-38`、`219-223` |
| 通过 Web 修改 `evidence_worktrees` | **不存在**（保存时沿用旧值） | `catalog.ts:364-365` |
| 回显 api_key 明文 | **不存在**（只有 `has_api_key`/`key_env`/`key_source`，且全局 `[REDACTED]`） | `catalog.ts:235-240`、`316-320`、`server.ts:38-51` |
| 单任务重新执行全部阶段 | **不存在**（只能 `resume` 继续 / 单次 call 重试） | `automation.ts:118-151` |
