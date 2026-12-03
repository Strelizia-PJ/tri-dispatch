/**
 * gemini-dispatch 共享配置与参数校验模块
 * 负责解析本机 Codex / ZCode 可执行路径、强制校验允许的模型与推理强度、以及进程树清理。
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

// 允许的模型与推理强度硬性白名单（严禁 ZCode 使用 GLM-5.3 或 low 档位；Gemini 默认不硬锁模型代号）
export const ALLOWED_MODELS = {
  zcode: {
    providerId: 'account:bigmodel-individual-coding-plan',
    models: ['GLM-5.4', 'GLM-5.3-Flash'],
    efforts: ['high', 'max'],
    defaultModel: 'GLM-5.4',
    defaultEffort: 'high',
  },
  codex: {
    models: ['gpt-6.2-sol', 'gpt-6.2-astra'],
    efforts: ['high', 'xhigh', 'max'],
    defaultModel: 'gpt-6.2-sol',
    defaultEffort: 'high',
  },
  gemini: {
    // Gemini 4 精确模型白名单：Neon 主力、Carbon 重型攻坚、Hydrogen 极速调研（不选用已被替代的 Argon）
    models: ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen'],
    efforts: null,
    defaultModel: 'gemini-4-neon',
    defaultEffort: 'default',
  },
};

/**
 * 读取带可选 UTF-8 BOM 的 JSON 文件
 * @param {string} filePath 文件绝对路径
 */
export function readJsonSafe(filePath) {
  const raw = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}

/**
 * 读取仓库根目录的可选本机配置文件 local.config.json（该文件不提交到 Git）
 */
function loadLocalConfig() {
  // 通过 realpathSync 解析真实路径，确保经由目录联接（Junction）调用时也能准确定位仓库根目录配置
  const scriptDir = dirname(realpathSync(fileURLToPath(import.meta.url)));
  const localConfigPath = resolve(scriptDir, '..', 'local.config.json');
  if (!existsSync(localConfigPath)) return {};
  try {
    return readJsonSafe(localConfigPath);
  } catch {
    return {};
  }
}

/**
 * 解析本机 Codex 与 ZCode 的真实运行环境路径
 * 优先级：环境变量 > local.config.json > 自动探测常见安装路径
 */
export function resolveEnvironment() {
  const home = homedir();
  const localCfg = loadLocalConfig();
  const codexHome = process.env.CODEX_HOME || localCfg.codexHome || join(home, '.codex');
  const codexConfigPath = join(codexHome, 'config.toml');
  const codexModelsCachePath = join(codexHome, 'models_cache.json');

  // 优先解析真实的 codex.exe（避免 Windows 下 Node spawn 直接调用 .ps1 失败）
  let codexBin = process.env.CODEX_BIN || localCfg.codexBin || null;
  if (!codexBin && existsSync(codexConfigPath)) {
    try {
      const toml = readFileSync(codexConfigPath, 'utf8');
      const match = toml.match(/CODEX_CLI_PATH\s*=\s*['"]([^'"]+)['"]/);
      if (match && existsSync(match[1])) {
        codexBin = match[1];
      }
    } catch {
      // 忽略解析异常，继续走 PATH 回退查找
    }
  }
  if (!codexBin) {
    codexBin = findExecutableOnPath(process.platform === 'win32' ? ['codex.exe', 'codex.cmd'] : ['codex']);
  }

  // 解析 ZCode 无头入口与内建配置（支持环境变量、local.config.json 与常见路径自动探测）
  const localAppData = process.env.LOCALAPPDATA || join(home, 'AppData', 'Local');
  const zcodeEntryCandidates = [
    process.env.ZCODE_ENTRY,
    localCfg.zcodeEntry,
    join(localAppData, 'Programs', 'ZCode', 'resources', 'glm', 'zcode.cjs'),
    'C:\\Program Files\\ZCode\\resources\\glm\\zcode.cjs',
  ].filter(Boolean);
  const zcodeEntry = zcodeEntryCandidates.find(p => existsSync(p)) || zcodeEntryCandidates[0] || '';

  const zcodeBuiltinCandidates = [
    process.env.ZCODE_BUILTIN_CONFIG,
    localCfg.zcodeBuiltin,
    join(localAppData, 'Programs', 'ZCode', 'resources', 'config', 'provider', 'zcode-builtin.json'),
    'C:\\Program Files\\ZCode\\resources\\config\\provider\\zcode-builtin.json',
  ].filter(Boolean);
  const zcodeBuiltin = zcodeBuiltinCandidates.find(p => existsSync(p)) || zcodeBuiltinCandidates[0] || '';

  const zcodeNodeCandidates = [
    process.env.ZCODE_NODE,
    localCfg.zcodeNode,
    join(home, '.cache', 'codex-runtimes', 'codex-primary-runtime', 'dependencies', 'node', 'bin', 'node.exe'),
    process.execPath,
  ].filter(Boolean);
  const zcodeNode = zcodeNodeCandidates.find(p => existsSync(p)) || process.execPath;

  // 解析本机 Gemini CLI 路径与认证目录
  const geminiHome = process.env.GEMINI_HOME || localCfg.geminiHome || join(home, '.gemini');
  let geminiBin = process.env.GEMINI_BIN || localCfg.geminiBin || null;
  if (!geminiBin) {
    geminiBin = findExecutableOnPath(process.platform === 'win32' ? ['gemini.cmd', 'gemini.exe'] : ['gemini']);
  }

  return {
    home,
    codexHome,
    codexConfigPath,
    codexModelsCachePath,
    codexBin,
    zcodeEntry,
    zcodeBuiltin,
    zcodeNode,
    zcodeProviderId: localCfg.zcodeProviderId || ALLOWED_MODELS.zcode.providerId,
    geminiHome,
    geminiBin,
  };
}

/**
 * 在系统 PATH 中按候选名称查找可执行文件绝对路径
 * @param {string[]} names 候选命令名列表
 */
function findExecutableOnPath(names) {
  const locator = process.platform === 'win32' ? 'where.exe' : 'which';
  for (const name of names) {
    try {
      const out = execFileSync(locator, [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const firstLine = out.split(/\r?\n/).map(s => s.trim()).find(Boolean);
      if (firstLine && existsSync(firstLine)) {
        return firstLine;
      }
    } catch {
      // 当前候选未找到，继续尝试下一个
    }
  }
  return null;
}

/**
 * 强校验任务派发参数（拦截禁用模型、禁用强度与未经说明的 astra 升级）
 * @param {object} spec 规范化后的任务对象
 */
export function validateTaskSpec(spec) {
  const executor = String(spec.executor || '').toLowerCase();
  if (!['codex', 'zcode', 'gemini'].includes(executor)) {
    throw new Error(`VALIDATION_FAILED: 不支持的执行端 "${spec.executor}"，仅支持 codex、zcode 或 gemini。`);
  }

  const rules = ALLOWED_MODELS[executor];
  const model = spec.model || rules.defaultModel;
  const effort = spec.effort || rules.defaultEffort;

  if (Array.isArray(rules.models) && !rules.models.includes(model)) {
    throw new Error(
      `VALIDATION_FAILED: ${executor} 不允许使用模型 "${model}"，仅允许: ${rules.models.join(', ')}。`
    );
  }

  if (Array.isArray(rules.efforts) && !rules.efforts.includes(effort)) {
    throw new Error(
      `VALIDATION_FAILED: ${executor} 不允许使用推理强度 "${effort}"，仅允许: ${rules.efforts.join(', ')}。`
    );
  }

  // gpt-6.2-astra 仅限超级困难任务或 sol 无法解决时启用，要求必须附带升级理由
  if (executor === 'codex' && model === 'gpt-6.2-astra' && !String(spec.escalationReason || '').trim()) {
    throw new Error(
      'VALIDATION_FAILED: 启用 gpt-6.2-astra 必须通过 --escalation-reason / escalationReason 说明超级困难或 sol 无法解决的理由。'
    );
  }

  if (!String(spec.prompt || '').trim()) {
    throw new Error('VALIDATION_FAILED: 任务指令（prompt）不能为空。');
  }

  // Windows 下命令行参数过长会触发系统限制，提前给出友好拆分提示
  if (executor === 'zcode' && Buffer.byteLength(spec.prompt, 'utf16le') > 42000) {
    throw new Error('VALIDATION_FAILED: ZCode 任务正文超过 Windows 命令行安全长度，请拆分任务或将长文档写入项目文件后引用路径。');
  }

  const mode = spec.mode || 'write';
  if (!['write', 'readonly'].includes(mode)) {
    throw new Error(`VALIDATION_FAILED: 不支持的权限模式 "${mode}"，仅支持 write 或 readonly。`);
  }

  return {
    ...spec,
    executor,
    model,
    effort,
    mode,
    attachments: Array.isArray(spec.attachments) ? spec.attachments : [],
    timeoutSec: Number(spec.timeoutSec) > 0 ? Number(spec.timeoutSec) : 900,
  };
}

/**
 * 安全终止子进程树（兼容 Windows taskkill 与类 Unix 进程组）
 * @param {import('node:child_process').ChildProcess} child 子进程对象
 */
export function terminateProcessTree(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // 进程可能已自然退出
    }
  }
}
