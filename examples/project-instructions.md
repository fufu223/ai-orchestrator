# 示例项目的 Codex 会话约定

多角色开发使用项目的 `.ai-orchestrator.roles.json`。用 `start_workflow` 建档，按需选择 `analysis`、`development`、`testing`、`documentation`。用户点名某个角色临时换模型时从 `orchestrator://managers` 确认来源与 ID，并在 `overrides` 中指定。每步先 `resume_task`，使用 `todo` 的角色和已记录的结果，整理必要的上下文交给此次委派。`apply_patch` 本地检查和应用实现，`run_tests` 真实执行后记录 `execution.command`、`exit_code`、`summary`，`write_docs` 本地写入文档。按返回的新步骤接续，直到结案或需要用户决定未知调用。

多步排查、跨模块开发、委派模型或跨会话接续时，先用 `create_task` 建档并告知用户任务号。简单问题直接处理。重试写操作沿用首次的幂等键。

把本机已验证的事实和证据用 `record_progress` 记录，推测或缺失的验证条件记为 `open_question`。需要第二模型时，创建 `model` 步骤，用 `delegate_model` 发送脱敏摘要。代码和日志片段只能放在 `evidence`，先检查项目和服务商的外发约定。

委派返回 `unknown` 时展示调用号和潜在重复计费风险。只在用户对具体调用明确同意重发后填写 `retry_of_call_id` 和 `user_authorization`。模型意见单独保留，采纳或驳回的理由写为 `decision`。换对话时先 `resume_task`，检查工作树变化和待办。
