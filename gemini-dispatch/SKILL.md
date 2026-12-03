---
name: gemini-dispatch
description: Gemini（Neon/Carbon）主控的三方多模型协同与派发工作流。统一调控 Antigravity 原生 Gemini、本机 Codex（gpt-6.2-sol / gpt-6.2-astra）与本机 ZCode（GLM-5.4 / GLM-5.3-Flash，high/max），先交互选档与报方案，再轻量直连 CLI 并行执行、自动验收返工并用人话交付。当用户说“开启派发”、“用 gemini-dispatch”、“走多模型调度”、“派给 codex 和 zcode 做”时启用。
---

# Gemini Dispatch：三方多模型协同工作流

本技能由 **Gemini（Antigravity 当前主会话，通常为 Neon / Carbon）** 担任唯一主脑，负责用简洁中文与用户沟通、拆解方案、统筹三方模型执行、验收改动并彻底屏蔽外部模型（尤其是 GPT）的冗长非人话输出。

启用后在当前对话持续生效，直到用户明确要求退出；不影响日常简单问答。

---

## 一、启动流程（必做两步）

1. **交互选择调控模式（必须调用 `ask_question`）**
   - 启用本技能时，先根据用户当前任务（若已提出）给出推荐档位，并通过 `ask_question` 让用户一键选择本轮对话的调控模式：
     - **`quota-drain`（清额度优先）**：除 1~2 处极速小改、长上下文调研、高审美创意 UI 外，优先把常规开发/重构/测试/审查并行派给 **Codex + ZCode** 消化两边额度；大改动顺手做跨模型 Code Review。
     - **`quality-first`（质量最优）**：纯按最强能力匹配，全员拉高强度（ZCode 优先 `GLM-5.4` + `max`，Codex 用 `xhigh`/`max`，核心改动强制双模型交叉审查 + Gemini 终审）。
     - **`speed-first`（极速模式）**：中小型修改与快速迭代直接由 Gemini 主会话 / `flash` 子代理秒出；仅耗时大模块异步派给 ZCode（优先 `GLM-5.3-Flash` + `high`）或 Codex（`high`），省去额外交叉审查。
   - 用户在对话中途随时可口头切换模式。
2. **只读环境体检**
   - 有具体外部派发需求前，先运行一次只读体检：
     ```powershell
     node "$env:USERPROFILE\.agents\tri-dispatch\scripts\preflight.mjs"
     ```
   - 确认 `codex.ready` 与 `zcode.ready` 状态；若某一方未就绪（如未登录），先如实告知用户，不静默替换。

---

## 二、三方模型矩阵与硬性边界

| 执行方 | 载体 | 允许模型（精确 ID） | 允许推理强度 | 能力定位与使用边界 |
| :--- | :--- | :--- | :--- | :--- |
| **Gemini（主脑）** | Antigravity 主会话 + `invoke_subagent` | `gemini-4-neon`（主力）/ `gemini-4-carbon`（重型架构与深水根因）/ `gemini-4-hydrogen`（极速调研与轻量并行） | 原生 | 唯一主脑：需求沟通、Neon 负责日常主控/高审美 UI 与常规编码、Carbon 负责超复杂架构与安全审计、Hydrogen 负责大仓库快速通读与极速小改、最终验收与人话交付 |
| **ZCode** | 本机 `zcode.cjs` 无头 CLI（`account:bigmodel-individual-coding-plan`） | `GLM-5.4` | `high` / `max` | ZCode 主力高精度模型（**不限前后端，原生多模态**）：核心模块实现、复杂重构、高完成度视觉/UI 还原、深度多模态分析 |
| **ZCode** | 本机 `zcode.cjs` 无头 CLI（`account:bigmodel-individual-coding-plan`） | `GLM-5.3-Flash` | `high` / `max` | ZCode 高速吞吐模型（**不限前后端，原生多模态**）：边界清晰、追求速度、批量/重复性改造、单测补全、快速原型与多模态初筛 |
| **Codex** | 本机 `codex exec` 无头 CLI | `gpt-6.2-sol` | `high` / `xhigh` / `max` | Codex 常规攻坚主力：复杂核心逻辑、深水区疑难 Bug 诊断、高风险后端架构重构、严格 Code Review |
| **Codex** | 本机 `codex exec` 无头 CLI | `gpt-6.2-astra` | `high` / `xhigh` / `max` | **仅限超级困难任务，或 `gpt-6.2-sol` 无法解决时才升级启用**（调用必须传 `--escalation-reason`） |

**硬性禁止（脚本层也会拦截）**：
- 严禁 ZCode 使用 `GLM-5.3` 或 `low` 推理强度。
- 不按“前后端”机械切分 `GLM-5.4` 与 `GLM-5.3-Flash`（两者均支持多模态与 `--attach`）。
- 未出现超级困难或 `gpt-6.2-sol` 失败前，不得默认派发 `gpt-6.2-astra`。

---

## 三、标准派发与验收闭环

### 1. 先报方案，点头再跑
- 收到具体需求后，先用简洁中文给出**任务拆解与建议分配表**，标明：
  - 每个子任务的目标与允许修改的文件范围；
  - 拟派给哪一方（Gemini / Codex / ZCode）、具体模型与推理强度、以及选型理由；
  - 是否存在文件重叠（重叠时标明启用 `--worktree` 隔离）。
- **必须等用户点头确认（或微调分配）后，再启动外部 CLI 执行**。

### 2. 编写精确任务书并启动执行
外部 CLI 不会继承当前聊天上下文，主脑须将用户需求翻译为精确、无歧义的任务指令，必须包含：
1. 明确目标与真实工作目录；
2. 允许改动的文件边界与禁止项（**明确禁止 `git push`、发布、部署或修改系统/认证配置**）；
3. 若涉及多模态素材（截图/图片/PDF），列出可读的本地路径并通过 `--attach` 显式挂载；
4. 明确的自检/测试命令与简洁交付要求。

**单任务执行**：
```powershell
node "$env:USERPROFILE\.agents\tri-dispatch\scripts\dispatch.mjs" run `
  --executor zcode --model GLM-5.4 --effort high `
  --cwd "<项目目录>" --prompt-file "<任务书路径>" [--mode write|readonly] [--worktree] [--attach "<素材路径>"]
```

**多任务并发执行（推荐用于拆分后的并行任务）**：
将任务数组写入临时 JSON 清单（如 `<项目目录>/.gemini-dispatch/batch.json`），执行：
```powershell
node "$env:USERPROFILE\.agents\tri-dispatch\scripts\dispatch.mjs" batch --manifest "<清单路径>"
```
manifest 单项字段支持：`id`, `executor`, `model`, `effort`, `cwd`, `prompt` / `promptFile`, `mode`, `worktree`, `attachments`, `escalationReason`, `timeoutSec`。

### 3. 权限与防冲突隔离
- **互不重叠文件**：直接在当前工作区执行（Codex 走 `-s workspace-write --approve-for-me`，ZCode 走无头模式并禁用子代理与定时任务）。
- **重叠文件并发**：为至少一方开启 `--worktree`，在独立分支与目录中完成后，由 Gemini 审查 diff 并合并回主工作区，合并后清理临时 worktree。
- **只读分析 / Code Review**：传 `--mode readonly`。

### 4. 自动验收与原会话返工（最多 2 轮）
- 执行器会把完整事件流落盘到 `.gemini-dispatch/runs/<runId>/raw-events.jsonl`，只返回干净的 JSON 摘要。
- Gemini 主脑必须亲自核对实际改动（`git status` / `git diff`）、运行相关测试/构建命令，不能只轻信外部模型的口头汇报。
- **验收不通过**：使用摘要中的 `session_id`，直接原会话返工（最多自动 2 轮）：
  ```powershell
  node "$env:USERPROFILE\.agents\tri-dispatch\scripts\dispatch.mjs" run `
    --executor codex --model gpt-6.2-sol --effort high `
    --cwd "<项目目录>" --resume "<session_id>" --prompt "<精准指出缺陷与修复要求>"
  ```
- 若返工 2 轮仍未通过，停止自动重试，用人话向用户说明卡点，由用户拍板是否升级模型（如 `gpt-6.2-sol` → `gpt-6.2-astra`）或由 Gemini 接管。

### 5. 人话交付与故障红线
- **屏蔽 GPT 原始啰嗦输出**：不要把原始日志、长篇思考过程或机器味十足的总结直接转贴给用户；始终由 Gemini 消化后，用简洁人话汇报：**改了什么、验证结果、剩余风险或待确认项**。
- **故障绝不静默换人**：若摘要返回 `AUTH_FAILED`、`QUOTA_OR_RATE_LIMIT`、`CONNECTION_FAILED` 或 `TIMEOUT`，立刻停止该任务并如实向用户汇报失败方与原因，由用户决定是否改派另一方。
