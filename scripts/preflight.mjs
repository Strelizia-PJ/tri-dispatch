/**
 * gemini-dispatch 只读环境体检脚本
 * 在派发任务前核验本机 Codex CLI、ZCode 无头入口、Git 与白名单模型是否全部就绪。
 */
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { ALLOWED_MODELS, readJsonSafe, resolveEnvironment } from './config.mjs';

/**
 * 执行只读命令并返回首行输出
 */
function probeCommand(bin, args) {
  if (!bin) return { ok: false, error: '未找到可执行文件' };
  try {
    // Windows 下 .cmd 包装脚本需要经由 cmd.exe 执行
    const isWinCmd = process.platform === 'win32' && /\.cmd$/i.test(bin);
    const execBin = isWinCmd ? 'cmd.exe' : bin;
    const execArgs = isWinCmd ? ['/d', '/s', '/c', bin, ...args] : args;
    const out = execFileSync(execBin, execArgs, {
      encoding: 'utf8',
      timeout: 20000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, output: out.trim().split(/\r?\n/)[0] || '' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * 核验 Codex 模型缓存中是否包含允许的模型与推理强度
 */
function checkCodexModels(cachePath) {
  if (!existsSync(cachePath)) {
    return { checked: false, note: '未找到 models_cache.json，跳过缓存核对（将依赖 Codex 运行时）。' };
  }
  try {
    const raw = readJsonSafe(cachePath);
    const list = Array.isArray(raw) ? raw : raw.models || raw.data || Object.values(raw);
    const found = {};
    for (const model of ALLOWED_MODELS.codex.models) {
      const entry = list.find(item => (item.slug || item.id || item.name) === model);
      found[model] = entry
        ? {
            available: true,
            supported_efforts: (entry.supported_reasoning_levels || []).map(x => x.effort || x),
          }
        : { available: false };
    }
    return { checked: true, models: found };
  } catch (err) {
    return { checked: false, error: err.message };
  }
}

/**
 * 核验 ZCode builtin 配置是否包含指定 Provider 下的 GLM-5.4 / GLM-5.3-Flash 与 high/max
 */
function checkZCodeModels(builtinPath, providerId) {
  if (!existsSync(builtinPath)) {
    return { ok: false, error: `未找到 ZCode 内置配置文件: ${builtinPath}` };
  }
  try {
    const builtin = readJsonSafe(builtinPath);
    const providerRule = builtin.config?.providerConfigRules?.providerRules?.find(
      p => p.providerId === providerId
    );
    if (!providerRule) {
      return { ok: false, error: `内置配置中未找到 Provider: ${providerId}` };
    }
    const builtinModels = providerRule.config?.builtinModelIds || [];
    const modelRules = builtin.config?.modelConfigRules?.modelRules || [];
    const details = {};

    for (const model of ALLOWED_MODELS.zcode.models) {
      const inProvider = builtinModels.includes(model);
      let levels = [];
      for (const rule of modelRules) {
        if (new RegExp(`^(?:${rule.modelMatch})$`, 'i').test(model) && rule.config?.optionSpecs?.reasoningLevel?.values) {
          levels = rule.config.optionSpecs.reasoningLevel.values;
        }
      }
      const effortsOk = ALLOWED_MODELS.zcode.efforts.every(e => levels.includes(e));
      details[model] = { available: inProvider, supported_efforts: levels, efforts_ok: effortsOk };
    }

    const allReady = Object.values(details).every(d => d.available && d.efforts_ok);
    return { ok: allReady, provider: providerId, models: details };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function main() {
  const env = resolveEnvironment();

  const codexVersion = probeCommand(env.codexBin, ['--version']);
  const codexModels = checkCodexModels(env.codexModelsCachePath);
  const codexAuthExists = existsSync(`${env.codexHome}\\auth.json`);

  const zcodeEntryExists = existsSync(env.zcodeEntry);
  const zcodeVersion = zcodeEntryExists
    ? probeCommand(env.zcodeNode, [env.zcodeEntry, '--version'])
    : { ok: false, error: `入口不存在: ${env.zcodeEntry}` };
  const zcodeModels = checkZCodeModels(env.zcodeBuiltin, env.zcodeProviderId);

  const geminiVersion = probeCommand(env.geminiBin, ['--version']);
  const geminiAuthExists =
    existsSync(`${env.geminiHome}\\oauth_creds.json`) ||
    Boolean(process.env.GEMINI_API_KEY);

  const gitCheck = probeCommand('git', ['--version']);

  const codexReady = codexVersion.ok && codexAuthExists;
  const zcodeReady = zcodeEntryExists && zcodeVersion.ok && zcodeModels.ok;
  const geminiReady = geminiVersion.ok && geminiAuthExists;

  const report = {
    ok: codexReady && zcodeReady && geminiReady,
    codex: {
      ready: codexReady,
      bin: env.codexBin,
      version: codexVersion.output || null,
      auth_file_present: codexAuthExists,
      allowed_models: ALLOWED_MODELS.codex.models,
      allowed_efforts: ALLOWED_MODELS.codex.efforts,
      cache_check: codexModels,
      error: codexVersion.ok ? (codexAuthExists ? null : '未检测到 ~/.codex/auth.json，请先登录 Codex') : codexVersion.error,
    },
    zcode: {
      ready: zcodeReady,
      node: env.zcodeNode,
      entry: env.zcodeEntry,
      version: zcodeVersion.output || null,
      allowed_models: ALLOWED_MODELS.zcode.models,
      allowed_efforts: ALLOWED_MODELS.zcode.efforts,
      model_check: zcodeModels,
      error: zcodeVersion.ok ? (zcodeModels.ok ? null : zcodeModels.error || 'ZCode 模型能力校验未通过') : zcodeVersion.error,
    },
    gemini: {
      ready: geminiReady,
      bin: env.geminiBin,
      version: geminiVersion.output || null,
      auth_present: geminiAuthExists,
      allowed_models: ALLOWED_MODELS.gemini.models,
      default_model: ALLOWED_MODELS.gemini.defaultModel,
      error: geminiVersion.ok ? (geminiAuthExists ? null : '未检测到 ~/.gemini/oauth_creds.json 或 GEMINI_API_KEY') : geminiVersion.error,
    },
    git: {
      ready: gitCheck.ok,
      version: gitCheck.output || null,
    },
  };

  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.ok ? 0 : 1;
}

main();
