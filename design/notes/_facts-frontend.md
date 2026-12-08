# 前端界面事实清单（只读代码提取）

来源文件（全部通读）：
- `web/index.html`（171 行）
- `web/app.js`（1493 行）
- `web/styles.css`（1020 行，按要求只提取变量/圆角/字号/类名）

引用格式：`文件:行号`。所有中文字符串均为代码原文，未润色。

---

## 1. 顶栏结构

`index.html:12-34`，容器 `<header class="topbar">`。

| 位置 | 真实内容 |
|---|---|
| Logo | `<span class="dashboard-logo">✦</span>` + `<strong>AI Orchestrator</strong>`，整体是 `<a class="brand" href="#/health" aria-label="AI Orchestrator 首页">` |
| 导航 | `<nav class="primary-nav" aria-label="主导航">`，顺序固定：**健康**（`#/health`）→ **任务**（`#/tasks`）→ **环境**（`#/environment`）→ **设置**（`#/settings`） |
| 导航选中态 | `aria-current="page"` 切换；CSS 用底部 4px 边框 + 字体加粗 650 |
| 右侧控件 1 | `<span id="sync-state" class="sync is-pending">` 含 `sync-dot` + `<span id="sync-text">连接中…</span>` |
| 右侧控件 2 | `<label class="switch" title="每 3 秒刷新一次">` + checkbox `#auto-refresh`（`aria-label="自动刷新"`，默认 `checked`）+ 文字 **自动刷新** |
| 右侧控件 3 | `<button id="refresh-now" class="ghost-button">刷新</button>` |
| 右侧控件 4 | `<button id="theme-toggle" class="dashboard-theme" aria-label="切换主题" title="切换主题">☀</button>` |

注意：`#monitor-actions` 是一个 `class="top-actions"` 的 div，嵌套在另一个 `class="top-actions"` 里（`index.html:23-24`）。连接状态、自动刷新、刷新三项都在 `#monitor-actions` 内，进入设置页时整块被隐藏（`app.js:1248` `monitorActions.hidden = next.page === 'settings'`）。

### 连接状态文案（`app.js:1394-1413`）

| 条件 | `#sync-text` 文本 | 元素 class | `title` 属性文本 |
|---|---|---|---|
| 请求出错 | **连接异常** | `sync is-error` | 连接异常 |
| 自动刷新关闭 | **已暂停** | `sync is-paused` | `已暂停 · {相对时间}` 或（无同步记录时）**自动刷新已暂停** |
| 有成功同步 | **已连接** | `sync is-live` | `已同步 · {相对时间}`（如「已同步 · 刚刚」「已同步 · 3 分钟前」） |
| 尚未同步 | **连接中…** | `sync is-pending` | 连接中… |

点 `sync-dot` 颜色：pending 灰 `--faint`、live 绿、error 红、paused 琥珀。

### 主题切换（`app.js:1419-1426`）

- 深色时按钮字符 **☀**，`aria-label`/`title` = **切换浅色主题**
- 浅色时按钮字符 **◐**，`aria-label`/`title` = **切换深色主题**
- 写 `document.documentElement.dataset.theme`，持久化 key `orchestrator-monitor-theme`
- 自动刷新持久化 key `orchestrator-monitor-auto`（值 `on`/`off`）

### 页面标题（`app.js:1253`）

`{页面名} · AI Orchestrator`，页面名取值：**运行健康** / **任务** / **环境检查** / **模型设置**；任务详情页覆盖为 `{任务标题} · AI Orchestrator`（`app.js:488`）。

---

## 2. 健康页 `#/health`

结构 `index.html:36-50`；渲染 `app.js:1195-1223`。

- 页面标题：**运行健康**
- 副标题：**查看任务状态和需要处理的异常。**
- 右上链接：**查看全部任务 →**（`#/tasks`，class `outline-link`）

### 服务状态条 `#health-service`（class `health-service`，`role="status"`）

初始 HTML 文本：**正在连接本机监控…**

| 条件 | 文案 |
|---|---|
| 请求异常 | **本机监控连接异常** |
| `data.ok === false` | **本机监控异常** |
| 有数据 | **本机监控已连接** |
| 无数据 | **正在连接本机监控…** |

右侧小字（仅当返回 `now` 字段）：正常时 **检查时间 {完整时间}**，出错时 **上次检查 {完整时间}**。圆点 `health-dot`：ok 绿 / error 红 / 其余灰。

### Worker 告警条 `#health-worker-warning`

触发条件（`app.js:1201`）：`workerWarning.hidden = !data || data.worker?.online > 0` → **有数据且 `worker.online` 不大于 0 时显示**，class 为 `environment-notice`。

固定文案：**尚未检测到 Worker，自动任务会等待领取。** 后跟链接 **检查环境**（`#/environment`）。

### 计数卡 `#health-counts`（4 张，`grid-template-columns: repeat(4, …)`）

数据来源 `FILTERS.slice(1)`（`app.js:1206`），即**不含「全部」**，真实分类与顺序：

| 序号 | 卡内主文案 | 链接 | 数字 |
|---|---|---|---|
| 1 | **进行中** | `#/tasks?status=active` | `counts.active`，缺失时显示 `—` |
| 2 | **已完成** | `#/tasks?status=done` | `counts.done` |
| 3 | **失败** | `#/tasks?status=failed` | `counts.failed` |
| 4 | **阻塞** | `#/tasks?status=blocked` | `counts.blocked` |

每卡底部固定小字：**查看任务 →**。class `health-card is-{key}`，数字 `font-size: 27px`，卡高 `min-height: 114px`。

**不存在**「排队中/运行中」等其它计数卡，也**没有**「全部」卡。

### 最近异常面板

面板头：`<h2 id="exceptions-title">最近异常</h2>` + `spacer` + 链接 **模型设置 →**（`#/settings`）。

行结构（`app.js:1216-1222`，整个 `<a class="exception-row" href="#/task/{id}">`，grid 列为 `58px 1fr auto 12px`）：

| 字段 | 说明 |
|---|---|
| 状态胶囊 | `pill(task.status)`，中文取 `STATUS_LABELS` |
| 标题 | `task.title || task.short_id || task.id`（`<strong>`），无独立 ID 行 |
| 原因行 | `taskProblem(task.blocker)[0]`，即问题描述句 |
| 时间 | `relative(task.updated)`（如「3 分钟前」），`title` 为完整时间 |
| 跳转 | 右箭头 `→` 装饰，整行即链接 |

空/异常态文案（`app.js:1212`）：**最近没有阻塞或失败的任务。** / 请求错误时的 `requestMessage(error)` / 加载中 **正在读取最近异常…**。

### 页面级空态

`overview-empty` class，仅用于上面这几种空态；健康页**不存在**整页空状态插画。

---

## 3. 任务页 `#/tasks`

结构 `index.html:52-65`：`<main class="layout">` = 左侧 `<aside class="sidebar">` + 右侧 `<section id="detail">`。列宽 `var(--dashboard-rail)` = `clamp(270px, 24vw, 400px)`（旧值 384px）。

### 左侧筛选条

标题：**任务列表 (0)**（`<h1 class="dashboard-list-title">`，括号内为 `counts.all`，实时更新，`app.js:127`）。

`FILTERS`（`app.js:1-7`）真实分段与顺序，**每段都带计数**（`<span class="filter-count">`，`app.js:126`）：

| 顺序 | 文案 | key | 计数 |
|---|---|---|---|
| 1 | 全部 | `all` | `counts.all ?? 0` |
| 2 | 进行中 | `active` | `counts.active ?? 0` |
| 3 | 已完成 | `done` | `counts.done ?? 0` |
| 4 | 失败 | `failed` | `counts.failed ?? 0` |
| 5 | 阻塞 | `blocked` | `counts.blocked ?? 0` |

按钮为 `<button class="filter is-active?">`，带 `aria-pressed`、`data-filter`；选中态背景 `--dashboard-selected`、边框 `--dashboard-blue-fill`。筛选条**横向滚动、不换行**，`scrollbar-width: none`。

搜索框（`index.html:57-60`）：
- 占位符原文：**搜索任务 ID / 任务摘要…**
- `aria-label="搜索任务"`，`type="search"`，输入 250ms 防抖后请求（`app.js:1447-1453`）
- 左侧内嵌放大镜 SVG

### 列表行字段（`app.js:131-141`）

`<div class="task-list-row">` > `<a class="task is-{status} is-selected?">`：

| 顺序 | 字段 | 细节 |
|---|---|---|
| 1 | 状态点 | `<span class="dashboard-task-dot">`，12px 圆点；done 绿 / failed·blocked 红 / running·selected 青 `#5fc3df` / 其余灰 |
| 2 | 标题 | `.task-title`，15px/600，单行省略，`title` 为完整标题 |
| 3 | 时间 | `.task-age`，`relative(task.updated)`，`title` 为完整时间 |
| 4 | 状态胶囊 | `pill(task.status)`，任务页高度 28px、字号 13px |
| 5 | 步骤进度 | `<span>{steps_done} / {steps_total}</span>` |
| 6 | 子任务数 | 仅当 `children_count` 为真：**{n} 个子任务**（`.task-child-count`，蓝色） |
| 7 | 模型路由 | `.dashboard-task-model`，值为 `provider / model`；无 provider/model 时若 `current_step.kind === 'local'` 显示 **本地环境**，否则 **尚无模型记录** |

注意：列表行**不显示任务 ID**（ID 只在详情 hero 出现），也没有「任务摘要」文本字段。

滚动区骨架：4 条 `.skeleton .bar`（`app.js:146`）。
空态文案（`app.js:151,155`）：
- 请求失败：**无法读取任务列表。** + `requestMessage`
- 有筛选或搜索：**没有匹配当前筛选的任务。**
- 无筛选：**暂无任务。**`<br>`**提交任务后会自动出现在这里。**

### 右侧详情：真实区块顺序（`app.js:472-492`）

1. 刷新失败横幅（仅错误时）
2. `environment-notice`：仅当 `task.status === 'queued'` 且 `!worker.availability?.online` → **尚未检测到 Worker，任务已保存，启动后会自动领取。** + 链接 **检查环境**
3. `#dashboardHero`（含请求块、关联任务、异常横幅）
4. `.dashboard-columns.dashboard-main` = **任务执行生命周期** + **JEV 决策**（左宽 `1.69fr` / 右 `1fr`）
5. `dashboard-report` = **任务结果**（仅 `d.report != null`）
6. `.dashboard-columns.dashboard-bottom` = **Worker 执行环境**（`1.78fr`）+ **最近事件**（`1fr`）

**不存在**独立命名的「诊断横幅」组件（诊断信息只出现在 `.banner` 里）、**不存在**「请求详情」独立区块（是 hero 内默认折叠的「任务请求」）、**不存在**「报告」标题（原文是「任务结果」）、**不存在**「父子任务」卡片（是链接行）、**不存在**「调用与事件表」（调用嵌在阶段里，事件是时间线）。

#### 3.1 诊断横幅：`section aria-label="任务异常原因"` 内的 `.banner`

仅当 `d.blocker || d.actions?.blocker || task.status ∈ {failed, blocked}` 渲染（`app.js:382`）；失败时 class `banner`（红），否则 `banner-soft`（琥珀）。

内部字段顺序（`app.js:259-269`）：

| 字段 | 原文/条件 |
|---|---|
| 标题 | 失败→**失败原因**；`retry_waiting`→**重试原因**；`waiting_on_child`→**等待原因**；其余→**阻塞原因** |
| 阶段 | **阶段：**{`stepTitle(step.phase, step.description)`} |
| 原因 | `taskProblem(blocker)[0]`；`code === 'tests_failed'` 时追加 **（退出码 {n}）** |
| 诊断行 | 仅 `call.diagnostic` 存在：`diagnosticText()`，其后若有耗时追加 **耗时 {duration}。** |
| 缺失配置列表 | 仅 `blocker.issues` 非空：`<ul class="issue-list">`，每项 `<code>{field 或 path}</code> {issueText}` |
| 下一步 | `taskProblem(blocker)[1]`（如「补齐下方配置项后，继续原任务。」） |
| 处理命令 | 仅 `blocker.command` 存在：**处理命令：**`<code>{command}</code>` |

`issueText` 映射（`app.js:237-243`）：
- 字段以 `.api_key` 结尾或 `router.key_env` → **缺少密钥，请在设置中补齐。**
- 以 `.test` 结尾 → **请配置容器测试命令。**
- 以 `.check` 结尾 → **请配置本地验证命令。**
- 其它 → **请检查此项的配置是否完整且格式正确。**

`diagnosticText` HTTP 映射（`app.js:232-234`）：401→**供应商拒绝鉴权，请检查密钥。**、403→**供应商拒绝访问，请检查账号权限。**、408→**供应商返回请求超时。**、429→**供应商限制了请求频率或额度。**、503→**供应商服务暂不可用。**，其余回落 `taskProblem()[0]`，并追加 **（HTTP {status}）**。

#### 3.2 Hero 指标（`app.js:355-384`）

| 字段 | 原文 |
|---|---|
| 徽标 | `✦`（`.dashboard-emblem`，47px 字符） |
| 标题 | `task.title`（h1，`clamp(21px, 1.58vw, 27px)`） |
| 任务 ID 行 | 标签 **任务 ID** + `<code>{id}</code>` + 复制按钮 `▢`，`title`/`aria-label` = **复制任务号**，点击后按钮文字变 **已复制**，1200ms 复原 |
| 标题右侧动作 | 按钮 **任务请求**（`data-task-panel="request"`，控制 `#dashboard-request`）→ 任务动作按钮（见 §4）→ 状态胶囊 |

四个指标（`dashboard-hero-metrics`，列宽 `1.62fr 1fr 1.07fr .74fr`）：

| 指标标签 | 值 | 补充 |
|---|---|---|
| **执行进度** | `{steps_done} / {steps_total}`（28px）+ `<progress>` + 百分比 | 三段式，百分比太小时仍显示 `{n}%` |
| **当前阶段** | `stepTitle(current_step)`；无阶段时按状态给：**已完成** / **已失败** / **任务阻塞** / **等待开始** | 左侧转圈图标 |
| **当前模型** | `task.model`；无则 `current_step.kind === 'local'` 时 **本地环境**，否则 `—` | 有 provider 时 `<small>{provider}</small>` |
| **已运行时长** | `HH:MM:SS`，起点 `worker.claimed_at ?? task.created`，运行中实时跳动 | 时钟图标 |

#### 3.3 任务请求块 `#dashboard-request`（默认隐藏）

- 折叠状态由 `state.expanded` 记忆；`aria-label="任务请求"`
- meta 行：**发起于 {完整时间}**；有 `task.mode` 时追加 `MODE_LABELS` 文本：`workspace_write`→**自动 · 可写工作树**，`read_only`→**自动 · 只读**
- 内容为 `.panel.goal`：goal 正文 + 可选两组列表 **约束** / **验收条件**（两列 grid）

#### 3.4 关联任务行（`app.js:334-347`，`.dashboard-task-links`）

链接文案三种：**父任务 {id}**、子任务 `{title 或 id} · {状态中文}`、**正在等待的子任务 {id}**。无数据时不渲染。

#### 3.5 其它 hero 行

- 下次重试：仅 `actions.next_retry_at` 存在 → **下次重试** + `<time>` 完整时间
- 动作反馈：`已提交任务操作。` 或错误文案（`role="status"`）

#### 3.6 任务执行生命周期（`app.js:404-413`）

- 标题：**任务执行生命周期**，图标 `▤`
- 右侧徽章：**{done} / {steps} 阶段完成**
- 空态：**暂无执行阶段。**
- 每个阶段 `<details class="dashboard-stage is-{status}">`：
  - 圆点字符：done `✓` / running `◔` / failed `!` / blocked `!` / 其它 `·`
  - 序号：`String(seq).padStart(2,'0')`（01、02…）
  - 阶段名：`node.phase === 'router'` 时固定 **JEV 任务决策**，否则 `stepTitle()`
  - 角色徽章：`roleBadge(role)`，`router` 显示 **JEV**，其它显示英文角色名（analysis/development/…）
  - 副标题（`.dashboard-stage-desc`）：`stepDescription(phase, description)`，与阶段名相同时留空
  - 右侧：状态胶囊 + 时间（running 显示已运行 `HH:MM:SS`，否则 `HH:MM`）
  - 展开体：阶段错误 → `.dashboard-alert` 里的 `diagnosticText`；调用卡片 + 事件卡片的拼接；两者都没有时 **此阶段暂无调用或事件记录。**
- 尾部折叠：**未关联阶段的调用**（`data-section="calls"`）

##### 调用卡 `.call`（`app.js:272-286`）

首行：状态胶囊 + 角色中文（`ROLE_LABELS`）+ `第 {attempt_no} 次`（`.tag`）+ `{provider} / {model}`；次行 meta：完整开始时间、耗时、`{n} tokens`、"重试调用"（仅 `retry_of_call_id`）。其后可选诊断块 `.diag`、`<details><summary>执行结果摘要</summary>`。

##### 事件卡 `.event`（`app.js:299-305`）

`<span class="event-cat is-{category}">` 中文分类（`CATEGORY_LABELS`：已验证/观察/决策/待确认/重试授权/用户授权/已安排重试/分析取证/分析结论）+ summary + 完整时间 + 可选执行块（命令 + **退出码 {n}**）+ `<details><summary>证据 / 输出</summary>`。

#### 3.7 JEV 决策面板（`app.js:415-433`）

- 标题：**JEV 决策**，图标 `✦`（紫色方块 `#383090`）
- 右上徽章取值：有决策→**已决策**；`mode === 'manual'`→**手动**；有 router→`statusLabel(router.status)`；否则 **等待决策**
- facts（有 router 时）：**决策模型** = `provider / model`、**决策耗时** = `duration(elapsed_ms)`
- 小标题：**角色与模型路由**；每行 = 角色名 + 路由值 + 评分（`toFixed(2)`，`title="角色评分"`）；路由值回退顺序：binding → 阶段 provider/model → `本地 Runner` → **待分配**
- 无角色时：`mode === 'manual'` → **此任务由手动工作流推进。**，否则 **暂无角色与模型路由记录。**
- 折叠：**其他角色评分**（`data-section="scores"`，`dt` 为角色中文，`dd` 为两位小数或 `—`）
- 决策调整列表 `aria-label="决策调整"`

#### 3.8 Worker 执行环境（`app.js:435-450`）

- 标题：**Worker 执行环境**，图标 `▣`
- 徽章（4 态）：`worker.alive` → **进程在线**；非自动 → **手动执行**；有 owner → **进程离线**；否则 **尚未领取**
- 字段（按序，空值自动剔除）：**进程 ID**（owner）、**领取时间**（完整时间）、**源工作树**（`task.worktree.root`）、**隔离工作树**（`worker.checkout`）、**已修复**（`{n} 次`）
- 折叠：**工作树变更**（`data-section="changes"`）
- 空态：**暂无进程或工作树记录。**

#### 3.9 最近事件（`app.js:452-469`）

- 标题：**最近事件**，图标 `◷`
- 右上按钮：`全部事件` / **收起**（`state.expanded` 记忆）；仅当事件数 > 3 或存在带证据的游离事件时出现
- 行：色彩圆点（`is-{tone}`）+ `HH:MM` 时间 + 文本（关联阶段时是按钮 `data-event-step`，点击展开对应阶段并聚焦）+ 可选的记录块
- 仅显示前 3 条，其余 `hidden` 直到展开
- 合成事件：**任务创建**（tone `creation`，取 `task.created`）
- 空态：**暂无事件记录。**

#### 3.10 任务结果（`app.js:352`）

标题 **任务结果**（图标 `✓`），`<pre class="block">` 输出字符串或 `JSON.stringify(report, null, 2)`，最大高度 500px。任务无 report 时整块不渲染。

---

## 4. 任务动作按钮

`app.js:322-332`，**严格三类，按顺序匹配，互斥**，只有一个按钮：

| 条件 | 按钮文案 | `data-task-action` | 是否需二次确认 |
|---|---|---|---|
| `blocker.code === 'unknown_call'` 且 `blocker.retryable` 且 `blocker.call_id` | **确认后重试** | `retry_call`（带 `data-call-id`） | 是，`window.confirm('调用 {call_id} 的上游结果未知，可能已经计费。确认重新发送此调用？')`，并发送 `user_authorization: 'RETRY {call_id}'` |
| `blocker.code ∈ {transient_retry, transient_retry_exhausted}` 且 `blocker.call_id` | **立即重试** | `retry_now` | 否 |
| `actions.status === 'blocked'` 且 `blocker.code ∈ {configuration_required, runner_required, worktree_changed, evidence_denied}` | **继续任务** | `resume` | 否 |
| 其它任意情况 | 不渲染任何按钮 | — | — |

- 请求：`POST /api/tasks/{id}/actions`，body `{ action }` 或 `{ action, call_id }`（`app.js:507`）
- 反馈：成功 **已提交任务操作。**；失败为 `requestMessage(error)`
- **不存在**取消任务、删除任务、暂停、重跑、编辑等按钮。全仓库前端仅此一种任务操作按钮。
- 另有一个非 submit 的动作按钮 **任务请求**（`dashboard-context-button`，展开/收起请求块）

---

## 5. 环境页 `#/environment`

结构 `index.html:67-89`；渲染 `app.js:1112-1162`。

页面标题：**环境检查**（无副标题）。右上两个按钮：**重新检查**（`outline-link`）、**测试全部连接**（`primary-button`，无数据时 `disabled`，忙时文本变 **正在测试…**）。

区块顺序：

1. 摘要条 `#environment-summary`（`role="status"`，初始文本 **正在读取本机环境…**）
2. 反馈行 `#environment-feedback`（`settings-feedback`）
3. **Worker** 区块
4. **决策与角色模型** 区块
5. **本机运行环境** 区块

### 5.1 Worker 区块

- 标题：**Worker**，右上胶囊初始 **读取中**；有数据时：在线 → **{n} 个进程在线**（`pill is-done`）；离线 → `pill is-blocked`，取值：`not_seen`→**未检测到**、`offline`→**已停止**、`stale`→**心跳过期或进程已退出**、其它→**离线**
- **三个指标**（`.environment-facts`，仅这三项）：

| 标签 | 值 |
|---|---|
| **最近心跳** | `formatFull(last_seen)` 或 `—` |
| **在线进程** | 各实例 pid 用「、」连接；无则 **无** |
| **等待领取** | **{queued} 个任务** |

- 折叠块：`<details id="environment-command">`，summary = **Worker 启动命令**；`worker.online` 为 0 时默认 `open`
  - 头部小字：**使用与当前页面相同的任务库；启动后会领取原任务。**
  - 按钮：**复制命令**（成功后反馈 **已复制 Worker 启动命令。**，失败 **复制失败，请选中下方命令。**）
  - 代码块：`<pre class="block"><code>{worker.command}</code></pre>`（有复制按钮，非只读文本）

### 5.2 决策与角色模型区块

- 标题：**决策与角色模型**，右上链接 **模型设置**（`#/settings`）
- 说明：**连接测试从 Web 进程发起，会发送短请求，可能消耗额度。**
- 表格列（5 列，`thead` 原文）：**角色** / **供应商 / 模型** / **状态** / **最近测试** / **操作**

| 列 | 内容 |
|---|---|
| 角色 | `target.id === 'router'` → **JEV 决策**，否则 `ROLE_LABELS[id]`（分析/开发/测试/文档/审查） |
| 供应商 / 模型 | `<span>{provider 或 —}</span>` + `<code>{model 或 —}</code>` |
| 状态 | 胶囊文案：**未配置** / **最近测试通过** / **测试失败** / 运行中时的 `result.message` / **已配置 · 未测试**；下方 `<small>` 显示失败消息或 `target.message` |
| 最近测试 | `formatFull(checked_at)`，下方 `<small>`：**从 Web 测试** 或耗时；有共用结果时追加 **· 与{角色中文、连接}共用结果** |
| 操作 | 按钮 **测试**，失败过则 **重试**；未配置或忙时 `disabled` |

### 5.3 本机运行环境区块

标题 **本机运行环境**，`<dl class="environment-facts">`，**三个字段**：

| 标签 | 值 |
|---|---|
| **Web Node** | `runtime.node_version` |
| **任务库** | `<code>{runtime.store}</code>` |
| **最近检查** | `formatFull(checked_at)` |

### 5.4 摘要条文案（`app.js:1125-1128`）

标题四选一：**自动任务正在等待 Worker** / **尚未检测到 Worker** / **自动执行所需的基础模型配置不完整** / **基础模型连接测试有失败** / **Worker 在线，基础模型已配置**。

副句：离线时 **{queued} 个任务排队；尚未检测到处理此队列的 Worker。**；在线时 **模型可用性以最近测试结果为准，Worker 进程的密钥环境可能不同。**

状态 class：`is-ready`（在线且基础模型已配置）/ `is-waiting`。

---

## 6. 设置页 `#/settings`

结构 `index.html:91-135`。

- 页面标题：**模型设置**
- 副标题：**先配置供应商，再为不同角色选择模型。**
- 右上按钮：**重新加载**
- 反馈行 `#settings-feedback`

**不存在 Tab 结构**：没有 `role="tab"`、没有 tablist/tabpanel，三个区块是垂直堆叠的 `<section class="settings-section">`。

区块顺序：

1. **任务决策**（`#router-title`）
2. **供应商**（`#providers-title`）
3. **角色模型**（`#roles-title`，整个是 `<form id="settings-form">`，无数据时 `hidden`）

### 6.1 任务决策（Router）

- 区块标题：**任务决策**
- 说明：**所有项目共用本机 OpenCode Go 配置。代理仅用于任务决策请求。**
- 状态行 `#router-status`（`settings-feedback`）
- 表单字段（顺序）：

| 顺序 | 标签原文 | 控件 | 占位符/说明 |
|---|---|---|---|
| 1 | **OpenCode Go API Key** | `input type="password"`，`maxlength=4096`，`autocomplete="new-password"` | 占位 **留空保留已保存的密钥** |
| 2 | **决策代理 URL** | `input type="url"`，`maxlength=2048` | 占位 **留空表示直连** |
| 3 | **密钥管理** | `checkbox` + 文本 **清除本机保存的密钥** | 跨两列（`provider-wide`） |

- 页脚：`#router-key-state`（`settings-dirty`）+ 按钮 **保存决策设置**
- key 状态文案（`app.js:986-987`）：`{model} · ` + `local`→**已保存本机密钥** / `environment`→**使用进程环境变量** / `missing`→**未配置密钥**
- 交互细节：勾选「清除本机保存的密钥」时 API Key 输入框被 `disabled`；该复选框仅在 `key_source === 'local'` 时可用，否则禁用
- 保存成功：**决策设置已保存。**；409：**决策设置已在别处更新。请重新加载并核对后保存。**
- **不存在** `key_env` 展示：决策区块**没有**「密钥环境变量」字段，也不回显任何密钥字符（只有上面三态文案）。`key_env` 只出现在供应商弹窗。

### 6.2 供应商区块

- 标题：**供应商**
- 说明：**自定义 Base URL、协议和模型，不会显示已保存的密钥。**
- 右上按钮：**重新读取**、**新增供应商**（`primary-button`，加载完成前 `disabled`）
- 卡片列表（`grid-template-columns: repeat(2, …)`，每卡 `.provider-card`）：

| 位置 | 内容 |
|---|---|
| 卡头 | `<h3>{label}</h3>` + `<code>{id}</code>` + 按钮 **编辑**（`aria-label="编辑 {label}"`） |
| meta 行 | `{协议预设名} · {models.length} 个模型`，如「OpenAI Chat Completions · 3 个模型」 |
| 地址行 | `<p class="provider-address mono">{base_url}</p>` |

- **卡片不显示任何密钥字符**（不显示掩码、不显示 `••••`、不显示 key_env 值），代码中无此字段渲染。
- 空态：**还没有供应商。新增后，可在角色模型中选择对应模型。**

### 6.3 角色模型区块

- 标题：**角色模型**
- 说明：**使用默认配置可清除该角色的覆盖。**
- 每个角色一个 `<article class="setting-role">`：
  - 左：`<h2>{角色中文}</h2>`（15px/650）+ `<p class="setting-role-name mono">{role 英文 id}</p>`
  - 右：`<p class="setting-source">`，原文 **默认配置** + `<code>{provider / model 或「未配置」}</code>`
- 控件区（两列 grid），`<select data-setting-source>` 三种选项文案与交互：

| 选项 | value | 文案原文 | 出现条件 | 交互 |
|---|---|---|---|---|
| 1 | `base` | **使用默认配置** | 恒有 | 选中即把该角色草稿清空（提交时表示删除覆盖） |
| 2 | `direct` | **角色专用连接 · {provider}** | 仅当 `entry.direct` 存在 | 选中后展开额外输入 **模型名称**（`maxlength=160`），空值时禁用保存并提示 **请输入角色专用连接的模型名称。** |
| 3 | `catalog:N` | 分组标签 **目录模型**，选项文本 `{provider} / {model}` | 仅当供应商目录非空 | 选中即写入 `{kind:'catalog', provider, model}` |

- 额外选项：若当前选择是 catalog 但不在目录中，会前置 **{provider / model}（未在供应商目录中）**（value `existing`）
- 「角色专用直连」与「供应商目录模型」不是两个独立控件，而是同一个 `<select>` 里的两类 option；没有单选按钮组。
- 页脚：`#settings-dirty` 文本三态：**{n} 个角色有未保存的更改** / **没有未保存的更改** / **请输入角色专用连接的模型名称。**；按钮 **保存角色更改**（草稿为空、冲突、校验失败或忙时 `disabled`）
- 保存成功：**模型设置已保存。**；409：**模型设置已在其他地方更新。草稿已保留，请点击“重新加载”后再保存。**；重新加载确认：`window.confirm('重新加载成功后将清除未保存的更改。继续吗？')`
- 空态：**没有可配置的角色。**
- **不存在**每个角色单独的行内「保存」按钮，只有页面级一个保存按钮。

---

## 7. 供应商编辑弹窗 `#provider-dialog`

`<dialog id="provider-dialog" class="provider-dialog" aria-labelledby="provider-dialog-title">`（`index.html:137-167`），渲染逻辑 `app.js:670-694`。

- 弹窗标题：**新增供应商** / **编辑供应商**（有 provider 时）
- 右上关闭按钮：`×`（`aria-label="关闭"`）
- 反馈行 `#provider-feedback`
- 冲突按钮 `#provider-refresh-draft`（`outline-link conflict-button`，默认 `hidden`）：**读取最新配置，保留填写内容**

### 字段清单与顺序

| 序号 | 标签原文 | 控件 | 选项 / 占位 / 说明 |
|---|---|---|---|
| 1 | **预填协议与地址** | `select#provider-preset` | `自定义` / `OpenAI Chat` / `OpenAI Responses` / `Anthropic` / `Gemini`。编辑态整项 `hidden`（`app.js:676`）。选择后自动填 protocol + base_url 并把 endpoint_mode 重置为 `base` |
| 2 | **标识** | `input#provider-id`，`required`、`maxlength=160`、`pattern="[\p{L}\p{N}_.\-]+"` | 占位 **例如 my-provider**；编辑态 `readOnly` |
| 3 | **显示名称** | `input#provider-label`，`required`、`maxlength=160` | 占位 **例如 我的模型服务** |
| 4 | **Base URL** / **完整端点** | `input#provider-base-url`，`type=url`、`required`、`maxlength=2048` | 标签随 endpoint_mode 动态切换（`app.js:634`）；占位 `https://api.example.com/v1` 或 `{preset.url}{preset.path}`；提示 **自动追加 {path}** / **直接使用该地址，不追加路径。Gemini 可在路径中用 {model}。**；跨两列 |
| 5 | **API 协议** | `select#provider-protocol` | `OpenAI Chat Completions` / `OpenAI Responses` / `Anthropic Messages` / `Gemini` |
| 6 | **地址模式** | `select#provider-endpoint-mode` | `Base URL（自动拼接路径）` / `完整端点（直接使用）` |
| 7 | **认证方式** | `select#provider-auth` | `按协议自动选择` / `Bearer` / `协议对应的 Key 请求头` / `无认证` |
| 8 | **密钥环境变量** | `input#provider-key-env`，`maxlength=120`、`pattern="[A-Z_][A-Z0-9_]*"` | 占位 `MY_PROVIDER_KEY`；说明 **填写变量名后，从 MCP 或 Worker 环境读取。**；`auth=none` 时整项隐藏 |
| 9 | **API Key** | `input#provider-api-key`，`type=password`、`minlength=6`、`maxlength=4096` | 提示二选一：**留空保留已保存的密钥。修改请求地址时请重新填写。** / **填写密钥，或使用上方的环境变量。**；`auth=none` 或已填 key_env 时隐藏并禁用 |

### 模型区（标题 **模型**）

- 说明：**测试连接会向对应模型发送一条短请求，可能消耗额度。**
- 按钮：**读取模型**、**添加模型**
- 拉取模型目录（`#provider-model-catalog`，默认 `hidden`，有结果才显示）：
  - 标签 **供应商模型** + `select#provider-model-choice`（选项文本 `{name} · {id}`，name 与 id 相同时只显示 `{id}`）
  - 按钮 **加入模型列表**
  - 反馈：**已读取 {n} 个模型（仅显示部分）。** / **供应商未返回可用模型，可以手动添加。** / 加入成功 **已加入 {id}。** / 重复 **该模型已在列表中。**
- 每个模型行 `.provider-model-row`（三列 `1fr 1.4fr auto`）：

| 控件 | 标签 | 说明 |
|---|---|---|
| `input[data-model-alias]` | **模型别名** | `required`、`maxlength=160`、占位 **例如 fast** |
| `input[data-model-id]` | **模型 ID** | `required`、`maxlength=200`、占位 **例如 gpt-4.1-mini** |
| 按钮 | **测试连接** | 模型 ID 为空时禁用；成功提示 **{model} 连接成功（{ms} ms）。回复：{reply}** |
| 按钮 `×` | `aria-label="移除此模型"` | **行数 < 2 时禁用**（至少要保留一行，因此不存在真正的空列表态） |

- **模型条目上限：50**。达到 50 后「添加模型」按钮禁用，导入时报错 **最多可配置 50 个模型。**（`app.js:658, 836-837`）
- 打开弹窗时：默认塞入 1 行空模型行（`provider?.models.length ? provider.models : [{}]`，`app.js:685`）
- 测试/读取失败反馈：`requestMessage(error)`；409 时标记 stale

### 校验与 409

| 场景 | 原文 |
|---|---|
| 标识重复 | **该标识已存在，请改用其他标识，或从列表编辑现有供应商。** |
| 必填缺失 | **请填写显示名称和每个模型的别名与 ID。** |
| 别名重复 | **同一供应商内的模型别名不能重复。** |
| 缺密钥 | **请填写 API Key 或密钥环境变量，或选择无认证。** |
| 保存中 | **正在保存供应商…** |
| 保存成功 | **供应商已保存。** |
| 409 冲突 | **配置已在其他地方更新。请读取最新配置，再核对并保存。**（同时把冲突按钮显示为「读取最新配置，保留填写内容」，并禁用保存） |
| 冲突后重新读取成功 | **已读取最新版本，填写内容已保留。再次保存将更新当前配置，请先核对。** |
| 其它失败 | **保存失败，填写内容已保留。** + `requestMessage` |

### 底部按钮

`<footer class="dialog-actions">`：**取消**（`outline-link`）+ **保存供应商**（`primary-button`，`type=submit`）。

关闭行为：`close` 事件清空 API Key 输入并置 `suppliers.editor = null`；忙时按 Esc 被 `preventDefault`。

---

## 8. 键盘快捷键

**不存在任何键盘快捷键绑定。**

- `app.js` 中无 `keydown` / `keyup` / `keypress` 监听、无 `event.key` / `event.ctrlKey` / `event.metaKey` / `event.altKey` 判断
- **不存在** `Ctrl+K` / `⌘K` 命令面板（无 command palette 组件、无相关类名）
- **不存在** Windows 下的写法差异或平台嗅探（无 `navigator.platform`、无 `process.platform`）
- 唯一由事件触发的能力都是鼠标/表单事件：`click`、`submit`、`input`、`change`、`hashchange`、`visibilitychange`、`cancel`、`close`、`toggle`（`app.js:1428-1481`）
- 原生可用键盘行为仅来自 HTML：`<dialog>` 的 Esc 关闭、`<details>` 的 Enter/Space 展开、原生 `<select>`/checkbox 操作、以及 `:focus-visible` 聚焦环（`styles.css:388`）

---

## 9. CSS 变量、圆角、字号、类名清单

`styles.css` 分两层：**旧层（1-597）** + **dashboard 重皮层（598-1020）**。文件里有**两个 `:root`**（第 1 行与第 600 行），后者覆盖前者；浅色主题只覆盖 `--dashboard-*`，旧变量通过 `var(--dashboard-*)` 间接跟随。

### 9.1 旧层变量（`styles.css:1-24`，已被第 600 行的 `:root` 覆盖）

| 变量 | 值 |
|---|---|
| `--bg` | `#0a0e13` |
| `--bg-soft` | `#0d131a` |
| `--panel` | `#101820` |
| `--panel-2` | `#141d27` |
| `--panel-3` | `#0b1117` |
| `--line` | `#1e2b38` |
| `--line-soft` | `#17222d` |
| `--text` | `#e4ecf4` |
| `--muted` | `#8fa0b2` |
| `--faint` | `#5f7182` |
| `--accent` | `#6ee7d2`（青绿） |
| `--accent-soft` | `rgba(110,231,210,.12)` |
| `--blue` | `#7aa2f7` |
| `--green` | `#57d38c` / `--green-soft` `rgba(87,211,140,.12)` |
| `--amber` | `#f2b55f` / `--amber-soft` `rgba(242,181,95,.12)` |
| `--red` | `#f87171` / `--red-soft` `rgba(248,113,113,.12)` |
| `--purple` | `#b9a6ff` |
| `--radius` | `10px`（旧）→ **`12px`（新，第 602 行）** |
| `--mono` | `"Cascadia Code", "JetBrains Mono", Consolas, "SFMono-Regular", ui-monospace, monospace` |

### 9.2 生效的深色变量（`styles.css:600-645`）

| 变量 | 值 | 说明 |
|---|---|---|
| `--dashboard-bg` | `#10121e` | 映射到 `--bg` |
| `--dashboard-side` | `#191c2b` | → `--bg-soft` |
| `--dashboard-card` | `#1a1d2c` | → `--panel` |
| `--dashboard-card-dim` | `#191b28` | → `--panel-2` |
| `--dashboard-border` | `#30354b` | → `--line` |
| `--dashboard-divider` | `#2b3043` | → `--line-soft` |
| `--dashboard-text` | `#eff2fb` | → `--text` |
| `--dashboard-muted` | `#afb9d1` | → `--muted` |
| `--dashboard-faint` | `#909db9` | → `--faint` |
| `--dashboard-blue` | `#70aafe` | **主色（现代替旧青绿 accent）**，→ `--accent`、`--blue` |
| `--dashboard-blue-fill` | `#2966ce` | 实心蓝：primary 按钮、选中边框、进度填充 |
| `--dashboard-action-hover` | `#2459b3` | primary hover |
| `--dashboard-green` / `-bg` | `#65e1ac` / `#123d32` | 成功 |
| `--dashboard-red` / `-bg` | `#f58193` / `#462a39` | 失败/阻塞 |
| `--dashboard-amber` / `-bg` | `#f5bd76` / `#463628` | 警告/运行中 |
| `--dashboard-hero-glow` | `#292751` | hero 光晕 |
| `--dashboard-selected` | `#1e2d51` | 选中背景 |
| `--dashboard-track` | `#2b3152` | 进度轨道/徽章底 |
| `--dashboard-rail` | `clamp(270px, 24vw, 400px)` | 左栏宽度 |
| `--radius` | `12px` | 全局圆角（覆盖旧 `10px`） |

### 9.3 浅色主题（`styles.css:646-668`，`[data-theme="light"]`）

`--dashboard-bg #edf1f9`、`--dashboard-side #f4f7fd`、`--dashboard-card #fff`、`--dashboard-card-dim #f6f8fd`、`--dashboard-border #cbd5e7`、`--dashboard-divider #dce3f0`、`--dashboard-text #1b2944`、`--dashboard-muted #435474`、`--dashboard-faint #586988`、`--dashboard-blue #235db4`、`--dashboard-blue-fill #2864c1`、`--dashboard-green #126244` / `#e0f6ea`、`--dashboard-red #9c324b` / `#ffe8ec`、`--dashboard-amber #824716` / `#fff0dc`、`--dashboard-hero-glow #e6eaff`、`--dashboard-selected #deebff`、`--dashboard-track #e0e7f4`。

### 9.4 圆角取值分布（全文件）

`2px`×1、`3px`×2、`4px`×8、`5px`×4、`6px`×7、`7px`×6、`8px`×5、`9px`×4、`10px`×5、`11px`×1、`12px`×4、`13px`×1、**`15px`×1（`.dashboard-card`）**、`16px`×1、`18px`×1、`20px`×1、`999px`×2（`.filter`、`.pill`）。

关键映射：输入框/按钮 `6px`、`ghost-button` `7px`、`.dashboard-action` `9px`、`.panel`/`.banner`/`.health-card`/`.provider-card` `12px`（= `var(--radius)`）、`.dashboard-card` `15px`、胶囊类 `999px`。

### 9.5 字号层级

- 基准：`body { font-size: 13px }`（旧层）；`code, .mono { 11.5px }`
- 全文件字号从 `9.8px` 到 `52px` 共 30 档，主力档位：`10.5px`(21 次)、`11px`(17)、`11.5px`(13)、`12px`(30)、`13px`(25)、`14px`(10)、`15px`(10)、`16px`(5)、`17px`(7)、`18px`(4)
- 语义层级（生效值）：
  - 页面标题 `h1`：`24px`/650 → 任务详情 `clamp(21px, 1.58vw, 27px)`/700 → 移动端 `20px`
  - 卡片标题 `.dashboard-card-head h2`：`18px`/680（≤1260px 变 `16px`）
  - 区块标题 `.settings-section-head h2` / `.dialog-head h2`：`18px` / `17px`
  - 指标值 `.dashboard-metric strong`：`19px`（执行进度 `28px`）
  - 健康计数 `.health-card strong`：`27px`（tabular-nums）
  - 列表标题 `.dashboard-list-title`：`18px`/700；任务行标题 `15px`/600
  - 状态胶囊 `.pill`：`10.5px`（任务页 `13px`/高 28px；hero `15px`/高 35px）
  - 辅助文字 `.muted` 系列：`12-13px`；`--faint` 元信息 `10.5px`
  - 图标字符：`.dashboard-icon 25px`、`.dashboard-emblem 47px`、`.dashboard-model-icon 35px`

### 9.6 「旧类名 → 用途」对照表（供重构）

**通用按钮 / 链接**

| 类名 | 用途 | 关键样式 | 当前是否被标记使用 |
|---|---|---|---|
| `.primary-button` | 主按钮（保存/新增/测试全部） | 实心 `--dashboard-blue-fill`、白字、`min-height:34px`、`radius 6px` | 是 |
| `.ghost-button` | 次要按钮（顶栏刷新、重试） | 透明底、边框 `--line`、高 `26px`、`radius 7px`、`11.5px` | 是 |
| `.outline-link` | 描边按钮 / 伪按钮（重新检查、编辑、重新读取、取消、复制命令） | 与 `.primary-button` 同组声明，`radius 6px`、`min-height:34px` | 是 |
| `.text-link` | 纯文字链接（模型设置 →） | `--accent`、`12px` | 是 |
| `.icon-button` | 方形图标按钮（× 关闭/移除） | `min 32×32`、`radius 6px`、`17px` | 是 |
| `.dashboard-theme` | 主题切换圆钮 | `34×34` 圆形、`19px` | 是 |
| `.dashboard-action` | 任务动作主按钮（继续/重试） | `min-height:34px`、`radius 9px`、`--dashboard-selected` 底 | 是 |
| `.dashboard-context-button` | 「任务请求」展开钮 | `min-height:34px`、`radius 7px` | 是 |
| `.dashboard-copy` / `.dashboard-link` | 复制/文字钮（16px / 13px） | 无边框透明 | 是 |
| `.conflict-button` | 409 冲突「读取最新配置」 | `margin-bottom:10px` | 是 |
| `.copy-button` | —— | 无对应定义以外的引用 | **否（死类名）** |

**面板 / 卡片 / 容器**

| 类名 | 用途 | 关键样式 | 使用 |
|---|---|---|---|
| `.panel` | 旧通用面板 | `radius 12px`、半透明 `rgba(16,24,32,.72)`、`margin-bottom:14px` | 是（仅 goal） |
| `.panel-head` / `.panel-body` | 面板头/体 | 头 `12px 15px`、标题 `12px` 大写 + 字距 `.12em` | 是（health 页） |
| `.overview-panel` | 健康页「最近异常」面板 | 覆盖头部 `h2` 为 `14px` | 是 |
| `.dashboard-card` | 任务详情卡（hero/生命周期/JEV/Worker/事件/结果） | `radius 15px`、`linear-gradient(140deg, card, card-dim)` | 是 |
| `.dashboard-card-head` | 卡片头（图标 + 标题 + 徽章） | `min-height:64px`、`padding 11px 20px` | 是 |
| `.dashboard-columns` / `.dashboard-main` / `.dashboard-bottom` | 详情双列网格 | `1.69fr 1fr`；底部 `1.78fr 1fr`；≤1050px 单列 | 是 |
| `.health-card` | 健康计数卡 | `min-height:114px`、`radius var(--radius)`、`--metric` 变量着色 | 是 |
| `.provider-card` | 供应商卡 | `radius var(--radius)`、`--bg-soft` 底 | 是 |
| `.setting-role` | 角色行 | 下边框分隔、`padding 14px 0` | 是 |
| `.settings-section` | 设置页区块 | `margin 0 0 16px`、`padding 18px 20px` | 是 |
| `.environment-section` | 环境页区块 | `padding 20px 0` + 下边框 | 是 |
| `.provider-dialog` | 供应商弹窗 | `width min(680px, 100%-28px)`、`radius var(--radius)`、`padding 18px` | 是 |
| `.panel-body` / `.node-card` / `.jev-grid` / `.route-table` / `.worker-grid` / `.events-table` / `.events-row` / `.title-row` / `.id-row` / `.meta-grid` / `.timeline` / `.secondary-disclosure` / `.unknown-list` / `.note` / `.phase` / `.section-label` / `.score-track` / `.score` / `.scores` | 旧版详情/JEV/Worker/事件区布局 | 仍保留 CSS | **均未在 index.html 与 app.js 中出现（死样式）** |

**状态胶囊 / 徽章 / 标签**

| 类名 | 用途 | 关键样式 |
|---|---|---|
| `.pill`（+ `.is-{status}`） | 状态胶囊，`::before` 小圆点 | `height 20px`、`radius 999px`、`10.5px`；`is-running` 琥珀、`is-blocked`/`is-failed` 红、`is-done` 绿、`is-queued` 蓝、`is-open`/`is-waiting` 灰 |
| `.tag` | 小标签（第 N 次） | `height 20px`、`radius 5px`、`10.5px` |
| `.chip` / `.chips` / `.chip.is-on` | 旧版能力小标签 | `height 22px`、`radius 6px`、`11px` | **未使用** |
| `.role-badge` | 角色徽章 | `height 18px`、`radius 5px`、`9.8px` 等宽；任务页覆盖为胶囊描边 `radius 12px` |
| `.dashboard-badge`（+ `.is-good`） | 卡片右上徽章 | `radius 18px`、`13px` |
| `.event-cat`（+ `.is-verified` 等） | 事件分类标签 | `height 17px`、`6px` 圆角 |
| `.status-dot`（+ `is-*`） | 旧版列表状态点 | 7px 圆点、running 带脉冲动画 | **未使用**（新版是 `.dashboard-task-dot` 12px） |
| `.sync-dot` / `.health-dot` / `.dashboard-event-dot` / `.dashboard-stage-dot` | 连接点 / 健康点 / 事件点 / 阶段圆点 | `dashboard-stage-dot` 32px 带 3px 描边 |

**任务列表 / 详情**

| 类名 | 用途 |
|---|---|
| `.layout` / `.sidebar` / `.sidebar-head` / `.task-list` | 左栏骨架（`--dashboard-rail` + `1fr`） |
| `.filters` / `.filter` / `.filter-count` / `.is-active` | 筛选条（胶囊，`radius 999px`，当前页高 33px） |
| `.search` / `.search input` / `::placeholder` | 搜索框（任务页高 40px、`radius 11px`） |
| `.task-list-row` / `.task` / `.is-selected` / `.is-{status}` | 列表行；选中行 `min-height 132px` + 蓝色渐变 + 左侧竖条（`::after`） |
| `.dashboard-task-dot` / `.dashboard-task-content` / `.dashboard-task-title` / `.dashboard-task-model` | 行内点/内容/标题行/模型行 |
| `.task-title` / `.task-age` / `.task-meta` / `.task-child-count` | 标题 15px/600、相对时间 12.5px、meta 行 13px、子任务数蓝字 |
| `.task-top` / `.task-id` / `.task-route` / `.task-step` / `.task-foot` / `.task-created` / `.task-progress` | 旧版行内结构 | **未使用（死样式）** |
| `.detail` / `.detail-inner` / `.dashboard-detail-inner` | 右侧滚动容器；详情 `gap 21px` |
| `.dashboard-hero` / `.dashboard-hero-title` / `.dashboard-emblem` / `.dashboard-title-text` / `.dashboard-task-id` / `.dashboard-title-actions` | hero 头区 |
| `.dashboard-hero-metrics` / `.dashboard-metric` / `.dashboard-metric-main` / `.dashboard-metric-icon` / `.dashboard-progress` / `.dashboard-phase-icon` / `.dashboard-model-icon` / `.dashboard-clock` | 四指标区（列宽 `1.62fr 1fr 1.07fr .74fr`） |
| `.dashboard-context` / `.dashboard-context-meta` / `.goal` / `.goal-lists` | 折叠的「任务请求」块（`padding 15px 20px 18px`）；goal 两列列表 |
| `.dashboard-task-links` / `.dashboard-retry-time` / `.dashboard-action-feedback` | 关联任务行 / 下次重试 / 动作反馈 |
| `.banner` / `.banner-soft` / `.issue-list` | 诊断横幅（红 / 琥珀）；issue 列表含 `<code>` 字段名 |
| `.dashboard-stages` / `.dashboard-stage` / `.dashboard-stage-row` / `.dashboard-stage-index` / `.dashboard-stage-status` / `.dashboard-stage-detail` / `.dashboard-stage-desc` / `.dashboard-stage-title` / `.dashboard-alert` / `.dashboard-empty` / `.dashboard-muted` / `.dashboard-inline-disclosure` | 生命周期时间轴（行高 77px，当前阶段 87px，左侧连接线 4px） |
| `.dashboard-decision` / `.dashboard-decision-facts` / `.dashboard-routes` / `.dashboard-route-role` / `.dashboard-route-score` / `.dashboard-score-list` / `.dashboard-adjustments` | JEV 决策面板 |
| `.dashboard-worker-grid` | Worker 字段 3 列（`1.03fr 1.44fr .99fr`） |
| `.dashboard-events` / `.dashboard-events-list` / `.dashboard-event-link` / `.dashboard-event-text` / `.dashboard-event-record` | 事件时间线（`13px 76px 1fr`） |
| `.call` / `.call-head` / `.call-role` / `.call-model` / `.call-meta` / `.diag` / `.diag-soft` / `.exec` / `.exit` / `.is-ok` / `.is-bad` / `pre.block` / `.block.small` | 调用卡、诊断块、执行命令行、输出代码块（`max-height` 分别 500px/120px） |
| `.event` / `.event-head` / `.event-cat` / `.event-meta` | 事件卡 |
| `.empty` / `.list-empty` / `.overview-empty` / `.dashboard-empty` / `.skeleton` / `.bar` / `.bar.short` / `.bar.tall` | 空态与骨架屏 |
| `.environment-notice` / `.environment-summary` / `.environment-facts` / `.environment-table` / `.environment-command-head` / `.environment-caption` / `.health-service` / `.health-counts` / `.exception-list` / `.exception-row` / `.exception-copy` / `.exception-time` / `.exception-arrow` | 环境页与健康页结构（≤760px 时环境表格转为块级卡片） |
| `.settings-fields` / `.settings-roles` / `.setting-role-head` / `.setting-role-name` / `.setting-source` / `.setting-controls` / `.field-label` / `.settings-footer` / `.settings-dirty` / `.settings-feedback`（`.is-error` / `.is-success`）/ `.settings-section-head` / `.settings-section-actions` | 设置页表单族 |
| `.provider-list` / `.provider-card-head` / `.provider-meta` / `.provider-address` / `.provider-grid` / `.provider-wide` / `.provider-models` / `.provider-model-row` / `.provider-model-actions` / `.provider-model-catalog` / `.models-head` / `.dialog-head` / `.dialog-actions` | 供应商列表与弹窗表单（`provider-grid`/`provider-model-row` 均两列，宽 540px 以下单列） |

**已定义但无人引用（重构可直接删或必须保留兼容）**：`.logo`、`.brand-text`、`.sidebar-title`、`.count`、`.chevron`、`.copy-button`、`.detail-head`、`.meta`/`.meta-grid`、`.phase`、`.note`、`.timeline`、`.title-row`、`.id-row`、`.events-table`/`.events-row`/`.ev-time`/`.ev-summary`/`.ev-step`、`.jev-grid`、`.route-table`、`.scores`/`.score`/`.score-name`/`.score-track`/`.score-value`、`.worker-grid`/`.worker-item`、`.node-card`/`.node-*`、`.unknown`/`.unknown-list`、`.secondary-disclosure`、`.panel-body`、`.chip`/`.chips`、`.status-dot`、`.task-top`/`.task-id`/`.task-route`/`.task-step`/`.task-foot`/`.task-created`/`.task-progress`、`.hint`、`.sep`、`.dot`、`.section-label`、`.is-spaced`（除 `.diag`/`.call-meta` 外）。

> 注：`index.html` 顶栏使用的是 `.dashboard-logo`，不是 `.logo`；`.brand-text` 也没有出现在 HTML 中（顶栏直接是 `.brand strong`）。

---

## 10. 与「原型可能画错」相关的补充硬事实

1. 主色已从青绿 `#6ee7d2` 改为蓝 `#70aafe` / `#2966ce`（第 600 行 `:root` 生效），旧截图若为青绿即过期。
2. 全站只有一套顶栏，**没有侧边栏导航**；任务是左右两栏。
3. 健康页计数卡是 **4 张**（进行中/已完成/失败/阻塞），**没有「全部」卡**。
4. 设置页 **无 Tab**，三块垂直排列；「模型设置」主导航文字是 **设置**，页面标题是 **模型设置**，环境页标题是 **环境检查**（导航叫「环境」）。
5. 任务详情 **没有**独立的「请求详情 / 报告 / 调用表 / 父子任务」四个面板；对应物是折叠的「任务请求」、单卡「任务结果」、阶段内嵌调用卡、`.dashboard-task-links` 链接行。
6. 任务是**不存在**删除/取消动作的，只有一个动态动作按钮，文案是「继续任务 / 立即重试 / 确认后重试」（不是「授权重试」）。
7. **不存在** Ctrl/⌘K 命令面板或任何快捷键。
8. 供应商卡片**不显示密钥**（连掩码都没有），只有 label、id、协议·模型数、base_url。
9. 模型别名行数上限 **50**，最少保留 **1** 行，因此无「空模型列表」态。
10. 环境页 Worker 只有 **3 个指标**，本机运行环境也是 **3 个字段**，角色表是 **5 列**（角色/供应商 / 模型/状态/最近测试/操作）。
