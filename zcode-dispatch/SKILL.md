---
name: zcode-dispatch
description: ZCode（GLM-5.4 / GLM-5.3-Flash）主控的三方多模型协同与轻量派发工作流。统一调控当前 ZCode、本机 Codex（gpt-6.2-sol / gpt-6.2-astra）与本机 Gemini CLI，先交互选档与报方案，再轻量直连 CLI 并行执行、自动验收返工并用简洁中文人话交付。当用户在 ZCode 中说“开启派发”、“用 zcode-dispatch”、“走多模型调度”时启用。
---

# ZCode Dispatch：三方多模型协同工作流（ZCode 主控版）

本技能由 **当前 ZCode 会话（建议运行在 `GLM-5.4` 或 `GLM-5.3-Flash`，`high`/`max`）** 担任唯一主脑，负责用简洁中文与用户沟通、拆解方案、统筹三方模型执行、验收改动并过滤外部模型（尤其是 GPT）的冗长输出。

启用后在当前对话持续生效，直到用户明确要求退出；不影响日常简单问答。

---

## 一、启动流程（必做两步）

1. **交互选择调控模式**
   - 启用本技能时，先根据用户当前任务（若已提出）给出推荐档位，并通过交互选择题（或极简 1/2/3 选项问答）让用户选定本轮调控模式：
     1. **`quota-drain`（清额度优先）**：除需要当前 ZCode 顺手完成的本地快速迭代外，优先把硬核后端/疑难排错/严格审查派给 **Codex**，长上下文调研/高审美前端创意派给 **Gemini CLI**，均衡消耗三方额度。
     2. **`quality-first`（质量最优）**：纯按最强能力匹配，核心复杂逻辑与架构审查交给 Codex（`gpt-6.2-sol` `xhigh`/`max`，极限难题才升 `gpt-6.2-astra`），全局设计与创意交给 Gemini CLI，常规/多模态高质量实现由 ZCode `GLM-5.4` (`max`) 落地，关键改动交叉审查。
     3. **`speed-first`（极速模式）**：常规中小型开发与多模态分析直接由当前 ZCode 快速完成，仅将超难排错或超长上下文大任务异步外派给 Codex / Gemini CLI。
   - 对话中途随时可口头切换模式。
2. **只读三端体检**
   - 外部派发前，运行共享只读体检：
     ```powershell
     node "$env:USERPROFILE\.agents\tri-dispatch\scripts\preflight.mjs"
     ```
   - 核对 `codex.ready` 与 `gemini.ready` 状态；未就绪则如实告知，不静默替换。

---

## 二、三方模型矩阵与硬性边界

| 执行方 | 载体 | 允许模型（精确 ID） | 允许推理强度 | 能力定位与使用边界 |
| :--- | :--- | :--- | :--- | :--- |
| **ZCode（主脑）** | 当前 ZCode 会话 | `GLM-5.4` / `GLM-5.3-Flash` | `high` / `max` | 唯一主脑（**不限前后端，原生多模态**）：需求沟通、方案拆解、`GLM-5.4` 负责高精度核心实现与深度多模态、`GLM-5.3-Flash` 负责高速批量改造与单测、最终验收与人话交付 |
| **Codex** | 本机 `codex exec` 无头 CLI | `gpt-6.2-sol` | `high` / `xhigh` / `max` | 常规硬核攻坚：复杂核心逻辑、深水区疑难 Bug 诊断、高风险重构、严格 Code Review |
| **Codex** | 本机 `codex exec` 无头 CLI | `gpt-6.2-astra` | `high` / `xhigh` / `max` | **仅限超级困难任务，或 `gpt-6.2-sol` 无法解决时才升级启用**（调用必须附带 `--escalation-reason`） |
| **Gemini** | 本机 `gemini` CLI 无头执行 | `gemini-4-neon`（主力） | 默认 | 多文件重构、高审美前端创意与页面落地、跨视角 Code Review 与常规编码 |
| **Gemini** | 本机 `gemini` CLI 无头执行 | `gemini-4-carbon`（重型旗舰） | 默认 | 超复杂多服务架构变更、深层疑难根因排查、安全审计（或 Neon 无法解决时升级） |
| **Gemini** | 本机 `gemini` CLI 无头执行 | `gemini-4-hydrogen`（极速轻量） | 默认 | `speed-first` 模式、大仓库长上下文快速通读调研、批量轻改动与快速原型 |

**硬性禁止**：
- ZCode 自身及外派均严禁使用 `GLM-5.3` 或 `low` 档位；不按前后端机械划分 `GLM-5.4` 与 `GLM-5.3-Flash`。
- 未遇超级难题或 `gpt-6.2-sol` 失败前，禁止默认派发 `gpt-6.2-astra`。
- Gemini 仅从 `gemini-4-neon` / `gemini-4-carbon` / `gemini-4-hydrogen` 中按任务特点选型（不选用已被替代的 `gemini-4-argon`）。
- 被派发的外部执行端严禁反向调用 `*-dispatch`（防递归套娃，脚本已自动注入约束）。

---

## 三、标准派发与验收闭环

1. **先报方案，点头再跑**：用简洁中文给出任务拆解与三方分配表（标明执行方、模型、推理强度、文件范围、是否开启 `--worktree`），**等用户确认后再启动外部 CLI**。
2. **调用共享执行器**：
   - 派给 Codex：
     ```powershell
     node "$env:USERPROFILE\.agents\tri-dispatch\scripts\dispatch.mjs" run `
       --executor codex --model gpt-6.2-sol --effort high `
       --cwd "<项目目录>" --prompt-file "<任务书路径>" [--mode write|readonly] [--worktree]
     ```
   - 派给 Gemini CLI：
     ```powershell
     node "$env:USERPROFILE\.agents\tri-dispatch\scripts\dispatch.mjs" run `
       --executor gemini --cwd "<项目目录>" --prompt-file "<任务书路径>" [--model "<可选模型>"] [--mode write|readonly] [--worktree]
     ```
   - 多任务并发：`dispatch.mjs batch --manifest "<清单路径>"`。
   - 重叠文件并发时必须开启 `--worktree` 隔离，由主脑核对 diff 后合并；严禁外部执行端擅自 `git push` 或发布。
3. **自动验收与原会话返工（最多 2 轮）**：
   - 主脑亲自核对 `git diff` 与测试结果；不通过时使用摘要中的 `session_id` 调用 `--resume <session_id>` 原会话返工（最多 2 轮）。
4. **人话交付 & 故障不静默换人**：
   - 过滤 GPT 原始啰嗦输出（原始流落盘于 `.gemini-dispatch/runs/`），只用简洁中文汇报改动、验证结果与风险点。
   - 遇到 `AUTH_FAILED`、`QUOTA_OR_RATE_LIMIT`、`CONNECTION_FAILED`、`TIMEOUT` 时立刻停下如实汇报，由用户决定是否改派。
