# gemini-dispatch

面向 Antigravity 的 **Gemini 主控三方多模型协同与派发技能**。  
由 Gemini（如 Neon / Carbon）担任唯一主脑，负责中文沟通、方案拆解、验收与人话交付，统一调度：

- **Gemini（Antigravity 原生主会话 + 子代理）**：主控沟通、全局长上下文调研、高审美 UI 创意、1~2 处极速小改、最终验收。
- **Codex CLI**：主力 `gpt-6.2-sol`（`high` / `xhigh` / `max`），超级难题或 `sol` 无法解决时才升级 `gpt-6.2-astra`。
- **ZCode CLI**：`GLM-5.4` 与 `GLM-5.3-Flash`（仅 `high` / `max`，两者均原生支持多模态 `--attach`，按复杂度/精度 vs 速度/批量分工）。

## 核心特性

- **交互式三档调控**：启用时通过交互问答选择 `quota-drain`（清额度优先）/ `quality-first`（质量最优）/ `speed-first`（极速模式）。
- **先报方案再动工**：Gemini 先拆解任务并给出三方分配表，确认后再启动外部 CLI。
- **轻量直连无头执行**：零 Docker 依赖，直接封装 `codex exec` 与 `zcode.cjs --prompt`，支持多任务并发、Git worktree 防冲突隔离与原会话 `--resume` 自动返工（最多 2 轮）。
- **日志落盘 + 人话交付**：完整流日志落盘至 `.gemini-dispatch/`，屏蔽 GPT 原始啰嗦输出；限流或认证失败时绝不静默换人。

## 目录结构

```text
gemini-dispatch/
├── SKILL.md                   # Antigravity 主脑操作规程
├── local.config.example.json  # 本机路径配置模板
├── scripts/
│   ├── config.mjs             # 路径解析与模型/强度白名单校验
│   ├── preflight.mjs          # 只读环境体检脚本
│   └── dispatch.mjs           # 统一无头执行器（run / batch / resume / worktree）
```

## 快速配置与安装

1. **挂载到 Antigravity 全局技能目录**（推荐使用 Windows 目录联接，单源同步）：
   ```powershell
   New-Item -ItemType Junction -Path "$env:USERPROFILE\.agents\skills\gemini-dispatch" -Target "<本仓库路径>"
   ```
2. **配置本机路径**（如 ZCode 不在默认安装目录）：
   复制 `local.config.example.json` 为 `local.config.json`（已被 `.gitignore` 忽略），填入本机 `zcodeEntry`、`zcodeBuiltin` 等路径，或通过环境变量 `ZCODE_ENTRY` / `ZCODE_BUILTIN_CONFIG` / `CODEX_BIN` 指定。
3. **运行体检验证**：
   ```powershell
   node scripts/preflight.mjs
   ```
4. **对话启用**：在 Antigravity 中说“开启派发”或“用 gemini-dispatch”即可激活。
