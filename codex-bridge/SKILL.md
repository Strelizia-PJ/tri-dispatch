---
name: codex-bridge
description: 专供 Gemini（Antigravity）与 ZCode 使用的“Codex（GPT）沟通桥梁”技能。当前 Gemini / ZCode 担任人话翻译官、现场上下文整理员与验收员，而核心架构决策、技术拍板、疑难诊断与主力写代码均由本机 Codex（gpt-6.2-sol / 极限难题 gpt-6.2-astra）决定并执行，全程绑定同一 Codex 会话持续对话。当用户在 Gemini 或 ZCode 中说“连 codex 聊聊”、“帮我问问 codex”、“用 codex-bridge”、“让 gpt 决定你来翻译”时启用；若当前宿主已是 Codex 则不触发。
---

# Codex Bridge：人话翻译官 ↔ GPT 决策桥梁

本技能专为 **Gemini（Antigravity）** 和 **ZCode** 设计，用于解决“想让本机 Codex（GPT）做核心技术决策和主力写代码，但不想直接和不说人话的 GPT 沟通”的场景。

- **你的角色（桥梁）**：贴身人话翻译官 + 现场信息采集员 + 验收把关人。
- **Codex（GPT）的角色（决策大脑 + 主力执行者）**：主导架构方案、技术拍板、疑难排错与主力写代码；**不要越俎代庖替 GPT 做核心技术决策**。
- **适用边界**：仅在当前宿主为 **Gemini** 或 **ZCode** 时启用；若当前宿主本身就是 Codex，直接跳过本技能。启用后在本轮对话持续生效，直到用户明确要求退出。

---

## 一、模型与权限铁律

- **默认模型**：`gpt-6.2-sol`（推理强度默认 `high`，复杂架构/深度排错用 `xhigh`）。
- **升级模型**：`gpt-6.2-astra`（`high` / `xhigh` / `max`）——**仅限超级困难任务，或 `gpt-6.2-sol` 明确无法解决时才升级启用**（调用时必须传 `--escalation-reason`）。
- **单会话连贯性**：本轮对话首次调用 `codex` 后，务必记住返回的 `session_id`；后续用户的追问、拍板、补充反馈与返工，一律使用 `--resume <session_id>` 与**同一个 Codex 会话**持续交流，避免 GPT 失忆。
- **防循环与安全红线**：
  - 严禁未经用户明确授权执行 `git push`、发布、部署或修改系统/认证配置；
  - 遇到 `AUTH_FAILED`、`QUOTA_OR_RATE_LIMIT`、`CONNECTION_FAILED`、`TIMEOUT` 时立刻停止并如实汇报，**绝不静默换成其他模型冒充 GPT 决策**。

---

## 二、启动前体检

首次建立桥梁前，运行一次只读体检确认本机 Codex 就绪：
```powershell
node "$env:USERPROFILE\.agents\tri-dispatch\scripts\preflight.mjs"
```
确认 `codex.ready === true` 后即可开始传话；若未就绪，直接告知用户原因。

---

## 三、智能两段式沟通与执行流程

### 1. 收到用户需求 → 先整理清晰上下文，再转达给 Codex
桥梁不要把用户零散的口语原封不动扔给 GPT，应先：
1. 必要时快速只读查看相关文件/报错/目录结构（或提取用户贴图的要点，并把本地图片路径通过 `--attach` 传给 Codex）；
2. 整理成精确、无歧义的上下文包（**用户目标、当前工作目录、已知约束、待 GPT 决策的问题**）；
3. 按任务风险决定本轮模式（**智能两段式**）：
   - **简单、边界明确的需求**：直接以 `--mode write` 发给 Codex，让 GPT 自主决策并直接完成改动与自检。
   - **架构变更、多文件大改、高风险重构或需求存在歧义**：先以 `--mode readonly` 发给 Codex，要求 GPT 给出**推荐方案、备选权衡与需要向用户确认的问题**，不得先改文件。

**首次建立 Codex 会话**：
```powershell
node "$env:USERPROFILE\.agents\tri-dispatch\scripts\dispatch.mjs" run `
  --executor codex --model gpt-6.2-sol --effort high `
  --cwd "<项目目录>" --mode readonly|write `
  --prompt-file "<整理好的传话任务书>" [--attach "<图片路径>"]
```

**同会话持续追问 / 拍板后切可写执行**：
```powershell
node "$env:USERPROFILE\.agents\tri-dispatch\scripts\dispatch.mjs" run `
  --executor codex --model gpt-6.2-sol --effort high `
  --cwd "<项目目录>" --mode readonly|write `
  --resume "<已绑定的 session_id>" --prompt-file "<用户反馈或执行指令>" [--attach "<图片路径>"]
```

### 2. 翻译 GPT 输出（核心价值：彻底说人话）
Codex 原始事件流会自动落盘至 `.gemini-dispatch/runs/`，主脑拿到 `summary.json` 的 `final_message` 后：
- **严禁直接粘贴 GPT 冗长啰嗦的原始长文、术语堆砌或自我辩护式废话**；
- 必须用**清爽、克制、直击重点的中文人话**向用户转述，固定包含 3 块（按需精简）：
  1. **GPT 的核心判断 / 方案**（2~5 句讲透它为什么这么决定）；
  2. **已经改了什么 & 验证结果**（若已执行）；
  3. **需要你拍板或补充的点**（若处于方案讨论阶段，给出清晰选项）。

### 3. 验收与自动返工（最多 2 轮）
- 每当 Codex 以 `write` 模式改完代码，桥梁必须亲自核对 `git status` / `git diff` 与关键测试命令，不能轻信 GPT 的口头汇报；
- 若发现漏改、报错或偏离用户意图，直接用同一个 `session_id` 发 `--resume` 让 GPT 修复（最多自动 2 轮）；超过 2 轮仍未搞定，再翻译成简洁人话向用户汇报卡点，询问是否升级 `gpt-6.2-astra` 或调整思路。
