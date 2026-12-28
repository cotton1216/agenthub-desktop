import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { loadRuyiDesktopModelConfig } from './ruyi-acp-bus.mjs';
import { createCodexAppServerClient } from './codex-app-server.mjs';
import { resolveCli } from './cli-adapters.mjs';
import { hubEnv } from './env-compat.mjs';

const CACHE_TTL_MS = 5 * 60_000;
const CACHE_FILE = 'model-catalog-cache.json';

export const EFFORT_LABELS = {
  none: '无', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高',
};

const DEFAULT_EFFORTS = ['low', 'medium', 'high', 'xhigh'];
const FALLBACK_MODELS = [
  { id: 'gpt-5.2-codex', slug: 'gpt-5.2-codex', name: 'gpt-5.2-codex', description: '默认代码模型（目录离线兜底）', isDefault: true, defaultEffort: 'medium', efforts: DEFAULT_EFFORTS },
  { id: 'gpt-5.1-codex', slug: 'gpt-5.1-codex', name: 'gpt-5.1-codex', description: 'Codex 代码模型（目录离线兜底）', isDefault: false, defaultEffort: 'medium', efforts: DEFAULT_EFFORTS },
];

function withEffortLabels(efforts, defaultEffort = 'medium') {
  const list = [...new Set([...(Array.isArray(efforts) ? efforts : []), defaultEffort].filter(Boolean))];
  const base = list.length ? list : DEFAULT_EFFORTS;
  return base.map(value => ({ value, label: EFFORT_LABELS[value] || value }));
}

function normalizeModel(raw) {
  const slug = String(raw?.id || '').trim();
  const id = String(raw?.model || raw?.id || '').trim();
  if (!id) return null;
  const defaultEffort = String(raw?.defaultReasoningEffort || 'medium').trim() || 'medium';
  const rawEfforts = Array.isArray(raw?.supportedReasoningEfforts)
    ? raw.supportedReasoningEfforts.map(o => String(o?.reasoningEffort || '').trim()).filter(Boolean)
    : [];
  return {
    id,
    slug: slug || id,
    name: String(raw?.displayName || id).trim(),
    description: String(raw?.description || '').slice(0, 140),
    isDefault: Boolean(raw?.isDefault),
    defaultEffort,
    efforts: rawEfforts.length ? [...new Set(rawEfforts)] : DEFAULT_EFFORTS,
    effortOptions: withEffortLabels(rawEfforts.length ? rawEfforts : DEFAULT_EFFORTS, defaultEffort),
  };
}

/**
 * Codex 可用模型目录：优先通过短生命周期 app-server 调 `model/list` 实时读取，
 * 结果缓存在内存（5 分钟）和 `~/.compere/model-catalog-cache.json`。
 * 失败时不阻断手机模型切换，回退到磁盘缓存或标记 stale 的兜底列表。
 */
export function createCodexModelCatalog({ env = process.env, cacheDir = '', clientFactory = null, now = () => Date.now() } = {}) {
  const dir = cacheDir || hubEnv('AGENTHUB_HOME', env) || '';
  const cacheFile = dir ? join(dir, CACHE_FILE) : '';
  let mem = null; // { models, cachedAt }

  function readDisk() {
    try {
      if (cacheFile && existsSync(cacheFile)) {
        const parsed = JSON.parse(readFileSync(cacheFile, 'utf8'));
        if (Array.isArray(parsed?.models) && parsed.models.length) {
          return { models: parsed.models, cachedAt: Number(parsed.cachedAt) || 0 };
        }
      }
    } catch {}
    return null;
  }

  function writeDisk(entry) {
    try {
      if (!cacheFile) return;
      mkdirSync(dir, { recursive: true });
      writeFileSync(cacheFile, JSON.stringify(entry), 'utf8');
    } catch {}
  }

  async function fetchRemote() {
    // 测试或上层注入 clientFactory 时，CLI 路径由工厂自行负责；不要在无 Codex CLI 的 CI 环境提前解析失败。
    const bin = clientFactory ? '' : resolveCli('codex', env);
    const client = clientFactory ? clientFactory() : createCodexAppServerClient({ bin, env });
    try {
      const res = await client.call('model/list', { limit: 100, includeHidden: false }, { timeoutMs: 20_000 });
      const rawList = Array.isArray(res?.data) ? res.data : [];
      const seen = new Set();
      const models = [];
      for (const item of rawList) {
        const norm = normalizeModel(item);
        if (norm && !seen.has(norm.id)) { seen.add(norm.id); models.push(norm); }
      }
      if (!models.length) throw new Error('Codex model/list 返回空列表');
      return models;
    } finally {
      try { await client.close(); } catch {}
    }
  }

  async function list({ refresh = false, agentType = 'codex', ruyiHome = '' } = {}) {
    if (agentType === 'ruyi') {
      try {
        const rh = ruyiHome || hubEnv('AGENTHUB_RUYI_HOME', env) || join(homedir(), '.xianxingtong');
        const { models, defaultModelLabel } = buildRuyiModelCatalog({ ruyiHome: rh });
        return { models, defaultModelLabel, cachedAt: now(), stale: false, source: 'ruyi-profile', agentType: 'ruyi' };
      } catch (error) {
        return { models: [], defaultModelLabel: '', cachedAt: 0, stale: true, source: 'ruyi-profile-error', agentType: 'ruyi', message: String(error?.message || error || '').slice(0, 120) };
      }
    }
    const t = now();
    if (!refresh && mem && t - mem.cachedAt < CACHE_TTL_MS) {
      return { models: mem.models, cachedAt: mem.cachedAt, stale: false, source: 'memory' };
    }
    const cached = mem || readDisk();
    try {
      const models = await fetchRemote();
      mem = { models, cachedAt: t };
      writeDisk(mem);
      return { models, cachedAt: t, stale: false, source: 'app-server' };
    } catch (error) {
      if (cached?.models?.length) {
        mem = cached;
        return { models: cached.models, cachedAt: cached.cachedAt, stale: true, source: 'cache', message: String(error?.message || error || '').slice(0, 120) };
      }
      return { models: FALLBACK_MODELS.map(m => ({ ...m, effortOptions: withEffortLabels(m.efforts, m.defaultEffort) })), cachedAt: 0, stale: true, source: 'fallback', message: String(error?.message || error || '').slice(0, 120) };
    }
  }

  return { list };
}

const VALID_RUYI_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

function extractRuyiEfforts(raw) {
  const r = raw?.reasoningEfforts;
  let keys = [];
  if (Array.isArray(r)) keys = r.map(x => String(typeof x === 'string' ? x : x?.value || '').trim().toLowerCase());
  else if (r && typeof r === 'object') keys = Object.keys(r).map(k => String(k).trim().toLowerCase());
  const filtered = [...new Set(keys.filter(k => VALID_RUYI_EFFORTS.has(k)))];
  return filtered.length ? filtered : ['low', 'medium', 'high'];
}

/** 从如意桌面 profile 的 llm-pi-ai 配置提取聊天模型目录（纯元数据，不含任何密钥），供 mwAgentSessionModels(agentType='ruyi') 使用。 */
export function buildRuyiModelCatalog({ ruyiHome = '', modelConfig = null, yamlParse } = {}) {
  const cfg = modelConfig || loadRuyiDesktopModelConfig(yamlParse ? { ruyiHome, yamlParse } : { ruyiHome });
  const providers = cfg?.llmPiAiItem?.config?.providers || {};
  const def = cfg?.defaultModel || null;
  const keys = Object.keys(providers);
  keys.sort((a, b) => (a === def?.provider ? -1 : b === def?.provider ? 1 : 0));
  const models = [];
  const seen = new Set();
  for (const pk of keys) {
    const prov = providers[pk] || {};
    const arr = Array.isArray(prov.models) ? prov.models : [];
    for (const item of arr) {
      const rawId = String(typeof item === 'string' ? item : item?.id || item?.name || '').trim();
      if (!rawId || /embedding/i.test(rawId)) continue; // 嵌入模型不支持对话，过滤掉
      const id = `${pk}/${rawId}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const efforts = extractRuyiEfforts(item);
      const defEff = String(item?.defaultReasoningEffort || '').trim().toLowerCase();
      const defaultEffort = efforts.includes(defEff) ? defEff : (efforts.includes('medium') ? 'medium' : efforts[0]);
      const isDefault = Boolean(def && def.provider === pk && def.model === rawId);
      models.push({
        id,
        slug: rawId,
        name: rawId,
        description: String(prov.displayName || pk).slice(0, 40),
        isDefault,
        defaultEffort,
        efforts,
        effortOptions: withEffortLabels(efforts, defaultEffort),
      });
    }
  }
  return { models, defaultModelLabel: def?.model ? String(def.model) : '' };
}
