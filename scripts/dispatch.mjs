/**
 * gemini-dispatch 统一无头执行器
 * 封装本机 Codex CLI 与 ZCode CLI 的单任务执行、多任务并发、Git worktree 隔离、
 * 原会话 resume 返工与结构化摘要提取（将原始日志落盘，屏蔽外部模型冗长输出）。
 */
import { spawn, execFileSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { readJsonSafe, resolveEnvironment, terminateProcessTree, validateTaskSpec } from './config.mjs';

/**
 * 解析命令行参数（支持重复参数如 --attach）
 */
function parseCliArgs(argv) {
  const command = argv[0];
  const flags = { attach: [] };
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    const isBoolFlag = ['worktree'].includes(key);
    if (isBoolFlag || next === undefined || next.startsWith('--')) {
      flags[key] = true;
    } else {
      i++;
      if (key === 'attach') {
        flags.attach.push(next);
      } else {
        flags[key] = next;
      }
    }
  }
  return { command, flags };
}

/**
 * 从错误信息文本中识别标准化的故障类型（故障不静默换人，如实回报主脑）
 */
function classifyErrorText(text) {
  if (!text) return null;
  if (/quota|rate.?limit|insufficient_quota|429|额度|限流/i.test(text)) return 'QUOTA_OR_RATE_LIMIT';
  if (/unauthori|authentication|invalid.?api.?key|login required|auth_required|401|登录|认证/i.test(text)) return 'AUTH_FAILED';
  if (/ECONN|ETIMEDOUT|ENOTFOUND|network|connection|socket hang up/i.test(text)) return 'CONNECTION_FAILED';
  return null;
}

/**
 * 为 ZCode 创建独立的 Git worktree 隔离目录（用于多模型修改重叠文件时防冲突）
 */
function createGitWorktree(repoCwd, runId) {
  const branchName = `gemini-dispatch/${runId}`;
  const worktreeDir = join(repoCwd, '.gemini-dispatch', 'worktrees', runId);
  mkdirSync(join(repoCwd, '.gemini-dispatch', 'worktrees'), { recursive: true });
  execFileSync('git', ['worktree', 'add', '-b', branchName, worktreeDir, 'HEAD'], {
    cwd: repoCwd,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { worktreePath: worktreeDir, branch: branchName };
}

/**
 * 准备单次运行的持久化目录并写入原始任务书
 */
function prepareRunDirectory(cwd, stateDirOverride, runId, prompt) {
  const baseDir = stateDirOverride
    ? resolve(stateDirOverride)
    : join(cwd, '.gemini-dispatch');
  const runDir = join(baseDir, 'runs', runId);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, 'prompt.txt'), prompt, 'utf8');
  return runDir;
}

/**
 * 执行 Codex 无头任务（支持全新执行、--worktree 与 resume 原会话返工）
 */
async function runCodexTask(env, spec, runId, runDir) {
  if (!env.codexBin) {
    throw new Error('CODEX_NOT_FOUND: 未找到本机 codex 可执行文件，请先运行 preflight.mjs 检查。');
  }

  const startedAt = Date.now();
  const rawLogPath = join(runDir, 'raw-events.jsonl');
  const lastMsgPath = join(runDir, 'last-message.txt');
  const logStream = createWriteStream(rawLogPath, { flags: 'a' });

  const args = ['exec'];
  if (spec.resume) {
    // 原会话返工模式：复用既有 thread/session_id
    args.push('resume', spec.resume);
  }

  args.push('-m', spec.model);
  args.push('-c', `model_reasoning_effort="${spec.effort}"`);

  const sandbox = spec.mode === 'readonly' ? 'read-only' : 'workspace-write';
  if (!spec.resume) {
    // --approve-for-me 内置 workspace-write 沙箱，与 -s 互斥：写入模式仅传 --approve-for-me，只读模式仅传 -s read-only
    if (spec.mode === 'write') {
      args.push('--approve-for-me');
    } else {
      args.push('-s', 'read-only');
    }
    args.push('-C', spec.cwd);
    if (spec.worktree) {
      args.push('--worktree');
    }
  } else {
    // 原会话 resume 时通过 -c 显式同步沙箱模式（支持第一轮 readonly 商方案 -> 第二轮同会话切可写执行）
    args.push('-c', `sandbox_mode="${sandbox}"`);
    if (spec.worktree) {
      args.push('--worktree');
    }
  }

  args.push('--skip-git-repo-check');
  for (const file of spec.attachments) {
    args.push('-i', resolve(spec.cwd, file));
  }

  args.push('--json', '-o', lastMsgPath, '-');

  const child = spawn(env.codexBin, args, {
    cwd: spec.cwd,
    windowsHide: true,
    shell: false,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  // 通过 stdin 安全传入任务正文，规避 Windows 命令行长度与转义限制
  child.stdin.write(spec.prompt, 'utf8');
  child.stdin.end();

  let sessionId = spec.resume || null;
  let usage = null;
  let lastAgentText = '';
  let detectedErrorCode = null;
  let stderrSnippet = '';
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    terminateProcessTree(child);
  }, spec.timeoutSec * 1000);

  const rl = createInterface({ input: child.stdout });
  rl.on('line', line => {
    logStream.write(`${line}\n`);
    try {
      const evt = JSON.parse(line);
      // 捕获 Codex 会话 ID（不同版本可能位于 thread_id 或 session_id）
      if (!sessionId) {
        sessionId = evt.thread_id || evt.session_id || evt.thread?.id || null;
      }
      if (evt.usage) {
        usage = evt.usage;
      }
      if (evt.type === 'item.completed' && evt.item?.type === 'agent_message' && typeof evt.item.text === 'string') {
        lastAgentText = evt.item.text;
      }
      if (evt.type === 'turn.failed' || evt.type === 'error') {
        const msg = JSON.stringify(evt.error || evt.message || evt);
        detectedErrorCode = detectedErrorCode || classifyErrorText(msg);
      }
    } catch {
      // 非 JSON 行仅写入原始日志
    }
  });

  child.stderr.on('data', chunk => {
    const text = chunk.toString('utf8');
    stderrSnippet = (stderrSnippet + text).slice(-4000);
    detectedErrorCode = detectedErrorCode || classifyErrorText(text);
  });

  const exitCode = await new Promise(resolveExit => {
    child.once('error', err => {
      stderrSnippet = err.message;
      resolveExit(-1);
    });
    child.once('close', code => resolveExit(code ?? -1));
  });

  clearTimeout(timer);
  rl.close();
  logStream.end();

  let finalMessage = lastAgentText;
  if (existsSync(lastMsgPath)) {
    const fileMsg = readFileSync(lastMsgPath, 'utf8').trim();
    if (fileMsg) finalMessage = fileMsg;
  }

  const ok = !timedOut && exitCode === 0 && !detectedErrorCode;
  const errorCode = timedOut
    ? 'TIMEOUT'
    : ok
      ? null
      : detectedErrorCode || 'EXECUTION_FAILED';

  const summary = {
    run_id: runId,
    task_id: spec.id || runId,
    status: ok ? 'completed' : 'failed',
    executor: 'codex',
    model: spec.model,
    effort: spec.effort,
    mode: spec.mode,
    cwd: spec.cwd,
    worktree_enabled: Boolean(spec.worktree),
    session_id: sessionId,
    duration_ms: Date.now() - startedAt,
    exit_code: exitCode,
    usage,
    final_message: finalMessage.slice(-16000),
    error_code: errorCode,
    error_message: ok ? null : (timedOut ? `执行超时（>${spec.timeoutSec}s）` : stderrSnippet.trim() || `Codex 退出码 ${exitCode}`),
    log_path: rawLogPath,
  };

  writeFileSync(join(runDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  return summary;
}

/**
 * 执行 ZCode 无头任务（支持 GLM-5.4 / GLM-5.3-Flash、high/max、多模态 --attach、worktree 与 resume）
 */
async function runZCodeTask(env, spec, runId, runDir) {
  if (!existsSync(env.zcodeEntry)) {
    throw new Error(`ZCODE_NOT_FOUND: 未找到 ZCode 无头入口 ${env.zcodeEntry}。`);
  }

  const startedAt = Date.now();
  const rawLogPath = join(runDir, 'raw-events.jsonl');
  const logStream = createWriteStream(rawLogPath, { flags: 'a' });

  // 若开启 worktree 隔离且并非 resume，自动创建独立 Git worktree
  let effectiveCwd = realpathSync(spec.cwd);
  let worktreeInfo = null;
  if (spec.worktree && !spec.resume) {
    worktreeInfo = createGitWorktree(effectiveCwd, runId);
    effectiveCwd = realpathSync(worktreeInfo.worktreePath);
  }

  // 生成临时个人模型选择配置，确保严格使用指定的 GLM-5.4 / GLM-5.3-Flash 与 high / max
  const selectionPath = join(runDir, `zcode-selection-${randomUUID()}.json`);
  writeFileSync(
    selectionPath,
    JSON.stringify({
      schemaVersion: 1,
      config: {
        providerConfigRules: { providerRules: [] },
        modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
        defaultModelSelection: {
          providerId: env.zcodeProviderId,
          modelId: spec.model,
          options: { reasoningLevel: spec.effort },
        },
      },
    }),
    'utf8'
  );

  // readonly 使用 plan 防止改文件；write 使用 yolo 避免无头审批卡死，同时禁用子代理与定时任务
  const zcodeMode = spec.mode === 'readonly' ? 'plan' : 'yolo';
  const args = [
    env.zcodeEntry,
    '--prompt', spec.prompt,
    '--cwd', effectiveCwd,
    '--mode', zcodeMode,
    '--workflow-mode', 'disabled',
    '--toolsearch-mode', 'off',
    '--output-format', 'stream-json',
    '--disallowed-tools', 'Agent,Task,CreateWorkflow,AmendWorkflow,CronCreate,CronUpdate,CronDelete',
  ];

  for (const file of spec.attachments) {
    args.push('--attach', resolve(spec.cwd, file));
  }
  if (spec.resume) {
    args.push('--resume', spec.resume);
  }

  const child = spawn(env.zcodeNode, args, {
    cwd: effectiveCwd,
    windowsHide: true,
    shell: false,
    detached: process.platform !== 'win32',
    env: {
      ...process.env,
      HOME: env.home,
      USERPROFILE: env.home,
      ZCODE_DATA_BASE_DIR: env.home,
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: env.zcodeBuiltin,
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: selectionPath,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let sessionId = spec.resume || null;
  let finalEvent = null;
  let partialText = '';
  let completedTurn = false;
  let failedTurn = false;
  let detectedErrorCode = null;
  let stderrSnippet = '';
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    terminateProcessTree(child);
  }, spec.timeoutSec * 1000);

  const rl = createInterface({ input: child.stdout });
  rl.on('line', line => {
    logStream.write(`${line}\n`);
    try {
      const evt = JSON.parse(line);
      if (!sessionId && typeof evt.sessionId === 'string') {
        sessionId = evt.sessionId;
      }
      if (evt.type === 'result') {
        finalEvent = evt;
      } else if (evt.type === 'model.streaming' && evt.payload?.kind === 'text_delta' && typeof evt.payload.delta === 'string') {
        partialText = (partialText + evt.payload.delta).slice(-64000);
      } else if (evt.type === 'turn.completed') {
        completedTurn = true;
      } else if (evt.type === 'turn.failed') {
        failedTurn = true;
        const code = evt.payload?.error?.code || '';
        const msg = evt.payload?.error?.message || '';
        if (['AUTH_REQUIRED', 'UNAUTHORIZED', 'AUTHENTICATION_FAILED'].includes(code)) {
          detectedErrorCode = 'AUTH_FAILED';
        } else if (['QUOTA_EXCEEDED', 'RATE_LIMITED', 'RATE_LIMIT_EXCEEDED'].includes(code)) {
          detectedErrorCode = 'QUOTA_OR_RATE_LIMIT';
        } else {
          detectedErrorCode = detectedErrorCode || classifyErrorText(msg);
        }
      }
    } catch {
      // 非 JSON 行仅写入原始日志
    }
  });

  child.stderr.on('data', chunk => {
    const text = chunk.toString('utf8');
    stderrSnippet = (stderrSnippet + text).slice(-4000);
    detectedErrorCode = detectedErrorCode || classifyErrorText(text);
  });

  const exitCode = await new Promise(resolveExit => {
    child.once('error', err => {
      stderrSnippet = err.message;
      resolveExit(-1);
    });
    child.once('close', code => resolveExit(code ?? -1));
  });

  clearTimeout(timer);
  rl.close();
  logStream.end();
  rmSync(selectionPath, { force: true });

  const finalResponse = typeof finalEvent?.response === 'string' ? finalEvent.response : partialText;
  const ok = !timedOut && exitCode === 0 && completedTurn && !failedTurn && !detectedErrorCode;
  const errorCode = timedOut
    ? 'TIMEOUT'
    : ok
      ? null
      : detectedErrorCode || 'EXECUTION_FAILED';

  const summary = {
    run_id: runId,
    task_id: spec.id || runId,
    status: ok ? 'completed' : 'failed',
    executor: 'zcode',
    model: spec.model,
    effort: spec.effort,
    mode: spec.mode,
    cwd: effectiveCwd,
    worktree_path: worktreeInfo?.worktreePath || null,
    branch: worktreeInfo?.branch || null,
    session_id: sessionId,
    duration_ms: Date.now() - startedAt,
    exit_code: exitCode,
    usage: finalEvent?.usage || null,
    final_message: finalResponse.slice(-16000),
    error_code: errorCode,
    error_message: ok ? null : (timedOut ? `执行超时（>${spec.timeoutSec}s）` : stderrSnippet.trim() || `ZCode 退出码 ${exitCode}`),
    log_path: rawLogPath,
  };

  writeFileSync(join(runDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  return summary;
}

/**
 * 为外部执行端前置防递归约束，避免被派发者再次调用 *-dispatch 形成循环套娃
 */
function buildWorkerPrompt(spec) {
  const guardLines = [
    '[执行者边界约束]',
    '- 你当前处于单次外部执行者模式，禁止再次触发 gemini-dispatch / codex-dispatch / zcode-dispatch 或调用外部派发脚本。',
    '- 未经明确授权，禁止执行 git push、发布、部署或修改系统/认证配置。',
  ];
  if (spec.mode === 'readonly') {
    guardLines.push('- 当前为只读分析/审查模式，严禁修改、创建或删除任何工作区文件。');
  }
  if (spec.executor === 'gemini' && spec.attachments.length > 0) {
    guardLines.push(`- 需读取的本地素材路径：${spec.attachments.map(f => resolve(spec.cwd, f)).join(', ')}`);
  }
  return `${guardLines.join('\n')}\n\n${spec.prompt}`;
}

/**
 * 执行 Gemini CLI 无头任务（默认走 CLI 自动路由，支持任意 -m 透传、--resume 与 --worktree）
 */
async function runGeminiTask(env, spec, runId, runDir) {
  if (!env.geminiBin) {
    throw new Error('GEMINI_NOT_FOUND: 未找到本机 gemini CLI，请先运行 preflight.mjs 检查。');
  }

  const startedAt = Date.now();
  const rawLogPath = join(runDir, 'raw-events.jsonl');
  const logStream = createWriteStream(rawLogPath, { flags: 'a' });

  let effectiveCwd = realpathSync(spec.cwd);
  let worktreeInfo = null;
  if (spec.worktree && !spec.resume) {
    worktreeInfo = createGitWorktree(effectiveCwd, runId);
    effectiveCwd = realpathSync(worktreeInfo.worktreePath);
  }

  const cliArgs = ['-o', 'stream-json'];
  if (spec.model && spec.model !== 'default') {
    cliArgs.push('-m', spec.model);
  }
  cliArgs.push('--approval-mode', spec.mode === 'readonly' ? 'default' : 'yolo');
  if (spec.resume) {
    cliArgs.push('-r', spec.resume);
  }

  // Windows 下 gemini.cmd 需通过 cmd.exe 执行，正文经由 stdin 传入以规避命令行转义限制
  const isWinCmd = process.platform === 'win32' && /\.cmd$/i.test(env.geminiBin);
  const spawnBin = isWinCmd ? 'cmd.exe' : env.geminiBin;
  const spawnArgs = isWinCmd ? ['/d', '/s', '/c', env.geminiBin, ...cliArgs] : cliArgs;

  const child = spawn(spawnBin, spawnArgs, {
    cwd: effectiveCwd,
    windowsHide: true,
    shell: false,
    detached: process.platform !== 'win32',
    env: {
      ...process.env,
      // 新版 gemini-cli 0.72+ 无头模式必需，避免被 trusted-folders 交互提示拦截
      GEMINI_CLI_TRUST_WORKSPACE: 'true',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  child.stdin.write(buildWorkerPrompt(spec), 'utf8');
  child.stdin.end();

  let sessionId = spec.resume || null;
  let usage = null;
  let textBuffer = '';
  let finalResponse = '';
  let detectedErrorCode = null;
  let stderrSnippet = '';
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    terminateProcessTree(child);
  }, spec.timeoutSec * 1000);

  const rl = createInterface({ input: child.stdout });
  rl.on('line', line => {
    logStream.write(`${line}\n`);
    try {
      const evt = JSON.parse(line);
      if (!sessionId && typeof evt.session_id === 'string') {
        sessionId = evt.session_id;
      }
      if (evt.stats || evt.usage) {
        usage = evt.stats || evt.usage;
      }
      // 兼容 Gemini CLI stream-json 的增量消息与最终结果事件
      if (evt.type === 'message' && evt.role === 'assistant' && typeof evt.content === 'string') {
        textBuffer = (textBuffer + evt.content).slice(-64000);
      } else if (typeof evt.response === 'string') {
        finalResponse = evt.response;
      } else if (evt.type === 'error' || evt.status === 'error') {
        const msg = JSON.stringify(evt.error || evt.message || evt);
        detectedErrorCode = detectedErrorCode || classifyErrorText(msg);
      }
    } catch {
      // 非 JSON 文本行回退拼接，避免丢失纯文本输出
      if (line.trim()) {
        textBuffer = (textBuffer + line + '\n').slice(-64000);
      }
    }
  });

  child.stderr.on('data', chunk => {
    const text = chunk.toString('utf8');
    stderrSnippet = (stderrSnippet + text).slice(-4000);
    detectedErrorCode = detectedErrorCode || classifyErrorText(text);
  });

  const exitCode = await new Promise(resolveExit => {
    child.once('error', err => {
      stderrSnippet = err.message;
      resolveExit(-1);
    });
    child.once('close', code => resolveExit(code ?? -1));
  });

  clearTimeout(timer);
  rl.close();
  logStream.end();

  const ok = !timedOut && exitCode === 0 && !detectedErrorCode;
  const errorCode = timedOut
    ? 'TIMEOUT'
    : ok
      ? null
      : detectedErrorCode || 'EXECUTION_FAILED';

  const summary = {
    run_id: runId,
    task_id: spec.id || runId,
    status: ok ? 'completed' : 'failed',
    executor: 'gemini',
    model: spec.model || 'default',
    effort: spec.effort || 'default',
    mode: spec.mode,
    cwd: effectiveCwd,
    worktree_path: worktreeInfo?.worktreePath || null,
    branch: worktreeInfo?.branch || null,
    session_id: sessionId,
    duration_ms: Date.now() - startedAt,
    exit_code: exitCode,
    usage,
    final_message: (finalResponse || textBuffer).trim().slice(-16000),
    error_code: errorCode,
    error_message: ok ? null : (timedOut ? `执行超时（>${spec.timeoutSec}s）` : stderrSnippet.trim() || `Gemini CLI 退出码 ${exitCode}`),
    log_path: rawLogPath,
  };

  writeFileSync(join(runDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  return summary;
}

/**
 * 调度单个已校验的任务
 */
async function executeSingleTask(env, rawSpec) {
  const spec = validateTaskSpec(rawSpec);
  const cwd = resolve(spec.cwd || process.cwd());
  if (!existsSync(cwd)) {
    throw new Error(`VALIDATION_FAILED: 工作目录不存在: ${cwd}`);
  }
  const normalizedSpec = { ...spec, cwd };
  const runId = `${spec.executor}-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 6)}`;
  const runDir = prepareRunDirectory(cwd, spec.stateDir, runId, spec.prompt);

  if (normalizedSpec.executor === 'codex') {
    return runCodexTask(env, { ...normalizedSpec, prompt: buildWorkerPrompt(normalizedSpec) }, runId, runDir);
  }
  if (normalizedSpec.executor === 'gemini') {
    return runGeminiTask(env, normalizedSpec, runId, runDir);
  }
  return runZCodeTask(env, { ...normalizedSpec, prompt: buildWorkerPrompt(normalizedSpec) }, runId, runDir);
}

async function main() {
  const { command, flags } = parseCliArgs(process.argv.slice(2));
  const env = resolveEnvironment();

  if (command === 'run') {
    const prompt = flags['prompt-file']
      ? readFileSync(resolve(flags['prompt-file']), 'utf8')
      : flags.prompt;

    const summary = await executeSingleTask(env, {
      id: flags.id,
      executor: flags.executor,
      model: flags.model,
      effort: flags.effort,
      cwd: flags.cwd || process.cwd(),
      prompt,
      mode: flags.mode || 'write',
      worktree: Boolean(flags.worktree),
      attachments: flags.attach,
      resume: flags.resume || null,
      escalationReason: flags['escalation-reason'] || '',
      timeoutSec: flags.timeout ? Number(flags.timeout) : 900,
      stateDir: flags['state-dir'] || null,
    });

    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = summary.status === 'completed' ? 0 : 1;
    return;
  }

  if (command === 'batch') {
    if (!flags.manifest) {
      throw new Error('VALIDATION_FAILED: batch 模式必须提供 --manifest <json文件>。');
    }
    const manifest = readJsonSafe(resolve(flags.manifest));
    const tasks = Array.isArray(manifest) ? manifest : manifest.tasks;
    if (!Array.isArray(tasks) || tasks.length === 0) {
      throw new Error('VALIDATION_FAILED: manifest 中缺少非空的 tasks 数组。');
    }

    // 执行前对整批任务做预校验，确保任意参数错误都能第一时间拦截
    const validatedTasks = tasks.map((item, idx) => {
      const prompt = item.promptFile
        ? readFileSync(resolve(item.cwd || process.cwd(), item.promptFile), 'utf8')
        : item.prompt;
      return {
        ...validateTaskSpec({ ...item, prompt }),
        id: item.id || `task-${idx + 1}`,
        cwd: item.cwd || manifest.defaultCwd || process.cwd(),
        worktree: Boolean(item.worktree),
        resume: item.resume || null,
        stateDir: item.stateDir || manifest.stateDir || null,
      };
    });

    const batchStart = Date.now();
    const results = await Promise.all(
      validatedTasks.map(task =>
        executeSingleTask(env, task).catch(err => ({
          task_id: task.id,
          status: 'failed',
          executor: task.executor,
          model: task.model,
          effort: task.effort,
          error_code: 'DISPATCH_ERROR',
          error_message: err.message,
        }))
      )
    );

    const report = {
      ok: results.every(r => r.status === 'completed'),
      total: results.length,
      succeeded: results.filter(r => r.status === 'completed').length,
      failed: results.filter(r => r.status !== 'completed').length,
      duration_ms: Date.now() - batchStart,
      results,
    };

    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.ok ? 0 : 1;
    return;
  }

  throw new Error(
    '用法:\n' +
    '  node dispatch.mjs run --executor codex|zcode|gemini [--model <model>] [--effort <effort>] --cwd <dir> (--prompt <text> | --prompt-file <file>) [--mode write|readonly] [--worktree] [--attach <file>] [--resume <session_id>] [--escalation-reason <text>]\n' +
    '  node dispatch.mjs batch --manifest <tasks.json>'
  );
}

main().catch(err => {
  console.error(JSON.stringify({ status: 'failed', error_code: 'VALIDATION_OR_RUNTIME_ERROR', error_message: err.message }, null, 2));
  process.exitCode = 1;
});
