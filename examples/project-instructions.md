# 示例项目的 Codex 会话约定

多步排查、跨模块开发、委派模型或跨会话接续时，先用 `create_task` 建档并告知用户任务号。简单问题直接处理。重试写操作沿用首次的幂等键。

把本机已验证的事实和证据用 `record_progress` 记录，推测或缺失的验证条件记为 `open_question`。需要第二模型时，创建 `model` 步骤，用 `delegate_model` 发送脱敏摘要。代码和日志片段只能放在 `evidence`，先检查项目和服务商的外发约定。

委派返回 `unknown` 时展示调用号和潜在重复计费风险。只在用户对具体调用明确同意重发后填写 `retry_of_call_id` 和 `user_authorization`。模型意见单独保留，采纳或驳回的理由写为 `decision`。换对话时先 `resume_task`，检查工作树变化和待办。
