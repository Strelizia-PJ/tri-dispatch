# tri-dispatch（三方多模型互调技能套组）

面向 **Antigravity（Gemini）**、**Codex** 与 **ZCode** 的完全对称三方多模型协同与派发技能套组，并行提供三个主控入口并共享同一套轻量无头三端执行引擎：

- **`gemini-dispatch/`**：Gemini 主控，统筹 Antigravity 原生 + Codex + ZCode。
- **`codex-dispatch/`**：Codex 主控，统筹当前 Codex + ZCode + 本机 Gemini CLI。
- **`zcode-dispatch/`**：ZCode 主控，统筹当前 ZCode + Codex + 本机 Gemini CLI。
- **`codex-bridge/`**：专供 **Gemini 与 ZCode** 使用的 **Codex（GPT）沟通桥梁**——由当前端担任人话翻译官与验收员，把核心架构决策与主力编码交给本机 Codex（全程同会话持续 `--resume`）。

## 三方模型策略

- **Gemini 4**：`gemini-4-neon`（日常主力：多文件重构、高审美 UI、常规编码与 Review）、`gemini-4-carbon`（重型旗舰：复杂架构、深水根因与安全审计）、`gemini-4-hydrogen`（高速轻量：`speed-first`、大仓库快速调研与批量轻改）。
- **Codex CLI**：主力 `gpt-6.2-sol`（`high` / `xhigh` / `max`），超级难题或 `sol` 无法解决时才升级 `gpt-6.2-astra`。
- **ZCode CLI**：`GLM-5.4` 与 `GLM-5.3-Flash`（仅 `high` / `max`，两者均原生支持多模态 `--attach`，按复杂度/精度 vs 速度/批量分工）。

## 核心特性

- **交互式三档调控**：启用时推荐并交互选择 `quota-drain`（清额度优先）/ `quality-first`（质量最优）/ `speed-first`（极速模式）。
- **先报方案再动工**：主脑先拆解任务并给出三方分配表，确认后再启动外部 CLI。
- **轻量直连 + 防套娃**：零 Docker 依赖，直接封装 `codex exec`、`zcode.cjs --prompt` 与 `gemini` CLI，支持多任务并发、Git worktree 防冲突隔离、原会话 `--resume` 自动返工（最多 2 轮）与防递归派发约束。
- **日志落盘 + 人话交付**：完整流日志落盘至 `.gemini-dispatch/`，过滤冗长原始输出；限流或认证失败时绝不静默换人。

## 目录结构

```text
tri-dispatch/
├── gemini-dispatch/
│   └── SKILL.md               # 入口 1：Gemini 主控规程
├── codex-dispatch/
│   └── SKILL.md               # 入口 2：Codex 主控规程
├── zcode-dispatch/
│   └── SKILL.md               # 入口 3：ZCode 主控规程
├── codex-bridge/
│   └── SKILL.md               # 入口 4：Gemini / ZCode -> Codex(GPT) 决策沟通桥梁
├── scripts/
│   ├── config.mjs             # 三端路径解析与模型/强度白名单校验
│   ├── preflight.mjs          # 三端只读环境体检脚本
│   └── dispatch.mjs           # 三端统一无头执行器（run / batch / resume / worktree）
├── local.config.example.json  # 本机路径配置模板
└── README.md
```

## 快速安装与配置

1. **挂载 3 个技能入口与共享脚本入口**（推荐 Windows 目录联接，单源同步）：
   ```powershell
   $repo = "<本仓库路径>"
   New-Item -ItemType Directory -Path "$env:USERPROFILE\.agents\tri-dispatch" -Force | Out-Null
   New-Item -ItemType Junction -Path "$env:USERPROFILE\.agents\tri-dispatch\scripts"      -Target "$repo\scripts"
   New-Item -ItemType Junction -Path "$env:USERPROFILE\.agents\skills\gemini-dispatch"    -Target "$repo\gemini-dispatch"
   New-Item -ItemType Junction -Path "$env:USERPROFILE\.agents\skills\codex-dispatch"     -Target "$repo\codex-dispatch"
   New-Item -ItemType Junction -Path "$env:USERPROFILE\.agents\skills\zcode-dispatch"     -Target "$repo\zcode-dispatch"
   New-Item -ItemType Junction -Path "$env:USERPROFILE\.agents\skills\codex-bridge"       -Target "$repo\codex-bridge"
   ```
2. **可选本机路径配置**：
   如 ZCode / Codex / Gemini CLI 不在默认路径，复制 `local.config.example.json` 为 `local.config.json`（已被 `.gitignore` 忽略）并填入本机路径，或通过环境变量 `ZCODE_ENTRY` / `ZCODE_BUILTIN_CONFIG` / `CODEX_BIN` / `GEMINI_BIN` 指定。
3. **运行三端体检**：
   ```powershell
   node "$env:USERPROFILE\.agents\tri-dispatch\scripts\preflight.mjs"
   ```
