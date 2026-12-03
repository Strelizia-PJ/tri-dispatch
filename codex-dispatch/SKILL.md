---
name: codex-dispatch
description: Codex（gpt-6.2-sol / gpt-6.2-astra）主控的三方多模型协同与轻量派发工作流。统一调控当前 Codex、本机 ZCode（GLM-5.4 / GLM-5.3-Flash，high/max）与本机 Gemini CLI，先交互选档与报方案，再轻量直连 CLI 并行执行、自动验收返工并用简洁中文人话交付。当用户在 Codex 中说“开启派发”、“用 codex-dispatch”、“走多模型调度”时启用（与 Multica 版 dispatch-other-agents 互不干扰）。
---

# Codex Dispatch：三方多模型协同工作流（Codex 主控版）

本技能由 **当前 Codex 会话** 担任唯一主脑，负责用**简洁、直白的中文人话**与用户沟通（避免冗长机器腔和堆砌术语）、拆解方案、统筹三方模型执行与最终验收。

启用后在当前对话持续生效，直到用户明确要求退出；不影响日常简单问答。与本机旧版 Multica `dispatch-other-agents` 并存互不干扰。

---

## 一、启动流程（必做两步）

1. **交互选择调控模式**
   - 启用本技能时，先根据用户当前任务（若已提出）给出推荐档位，并通过交互选择题（或极简 1/2/3 选项问答）让用户选定本轮调控模式：
     1. **`quota-drain`（清额度优先）**：除核心算法/疑难排错/严格审查外，优先把常规模块、批量改造、长上下文调研与视觉/多模态任务并行派给 **ZCode + Gemini CLI** 消化多方额度。
     2. **`quality-first`（质量最优）**：纯按最强能力匹配，全员拉高强度（ZCode 优先 `GLM-5.4` + `max`，核心改动强制双模型交叉审查 + Codex 终审）。
     3. **`speed-first`（极速模式）**：中小型改动直接由 Codex 主会话快速完成；耗时大模块并行派给 ZCode（优先 `GLM-5.3-Flash` + `high`）或 Gemini CLI，省去额外交叉审查。
   - 对话中途随时可口头切换模式。
2. **只读三端体检**
   - 外部派发前，运行共享只读体检：
     ```powershell
     node "$env:USERPROFILE\.agents\tri-dispatch\scripts\preflight.mjs"
     ```
   - 核对 `zcode.ready` 与 `gemini.ready` 状态；未就绪则如实告知，不静默替换。

---

## 二、三方模型矩阵与硬性边界

| 执行方 | 载体 | 允许模型（精确 ID） | 允许推理强度 | 能力定位与使用边界 |
| :--- | :--- | :--- | :--- | :--- |
| **Codex（主脑）** | 当前 Codex 会话 | `gpt-6.2-sol`（极限难题/sol 解不了才升 `gpt-6.2-astra`） | `high` / `xhigh` / `max` | 唯一主脑：方案拍板、核心复杂算法、深水区疑难 Bug 诊断、严格 Code Review、最终验收与中文人话汇报 |
| **ZCode** | 本机 `zcode.cjs` 无头 CLI（`account:bigmodel-individual-coding-plan`） | `GLM-5.4` | `high` / `max` | ZCode 主力高精度模型（**不限前后端，原生多模态**）：核心模块实现、复杂重构、高完成度 UI/视觉还原、深度多模态分析 |
| **ZCode** | 本机 `zcode.cjs` 无头 CLI（`account:bigmodel-individual-coding-plan`） | `GLM-5.3-Flash` | `high` / `max` | ZCode 高速吞吐模型（**不限前后端，原生多模态**）：边界清晰、追求速度、批量/重复性改造、单测补全、快速原型与多模态初筛 |
| **Gemini** | 本机 `gemini` CLI 无头执行 | `gemini-4-neon`（主力） | 默认 | 多文件重构、高审美前端创意与页面落地、跨视角 Code Review 与常规编码 |
| **Gemini** | 本机 `gemini` CLI 无头执行 | `gemini-4-carbon`（重型旗舰） | 默认 | 超复杂多服务架构变更、深层疑难根因排查、安全审计（或 Neon 无法解决时升级） |
| **Gemini** | 本机 `gemini` CLI 无头执行 | `gemini-4-hydrogen`（极速轻量） | 默认 | `speed-first` 模式、大仓库长上下文快速通读调研、批量轻改动与快速原型 |

**硬性禁止**：
- 严禁 ZCode 使用 `GLM-5.3` 或 `low` 推理强度；不按前后端机械切分 `GLM-5.4` 与 `GLM-5.3-Flash`（两者均支持 `--attach` 多模态）。
- Gemini 仅从 `gemini-4-neon` / `gemini-4-carbon` / `gemini-4-hydrogen` 中按任务特点选型（不选用已被替代的 `gemini-4-argon`）。
- 被派发的外部执行端严禁反向调用 `*-dispatch`（防递归套娃，脚本已自动注入约束）。

---

## 三、标准派发与验收闭环

1. **先报方案，点头再跑**：用简洁中文给出任务拆解与三方分配表（标明执行方、模型、推理强度、文件范围、是否开启 `--worktree`），**等用户确认后再启动外部 CLI**。
2. **调用共享执行器**：
   - 单任务：
     ```powershell
     node "$env:USERPROFILE\.agents\tri-dispatch\scripts\dispatch.mjs" run `
       --executor zcode --model GLM-5.4 --effort high `
       --cwd "<项目目录>" --prompt-file "<任务书路径>" [--mode write|readonly] [--worktree] [--attach "<素材路径>"]
     ```
     或派给 Gemini CLI：
     ```powershell
     node "$env:USERPROFILE\.agents\tri-dispatch\scripts\dispatch.mjs" run `
       --executor gemini --cwd "<项目目录>" --prompt-file "<任务书路径>" [--model "<可选模型>"] [--mode write|readonly] [--worktree]
     ```
   - 多任务并发：`dispatch.mjs batch --manifest "<清单路径>"`。
   - 重叠文件并发时必须开启 `--worktree` 隔离，由主脑核对 diff 后合并；严禁外部执行端擅自 `git push` 或发布。
3. **自动验收与原会话返工（最多 2 轮）**：
   - 主脑亲自核对 `git diff` 与测试结果；不通过时使用摘要中的 `session_id` 调用 `--resume <session_id>` 原会话返工（最多 2 轮）。
4. **人话交付 & 故障不静默换人**：
   - 完整日志落盘于 `.gemini-dispatch/runs/`；汇报只说人话（改了什么、验证结果、风险点）。
   - 遇到 `AUTH_FAILED`、`QUOTA_OR_RATE_LIMIT`、`CONNECTION_FAILED`、`TIMEOUT` 时立刻停下如实汇报，由用户决定是否改派。
