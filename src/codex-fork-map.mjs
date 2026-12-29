import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hubEnv } from './env-compat.mjs';

/** 持久 fork 映射文件中记录全部历史代跑 forkId 的保留键（双下划线开头，避免与原 threadId 键冲突）。 */
export const KNOWN_FORK_IDS_KEY = '__knownForkIds';
export const MAX_KNOWN_FORK_IDS = 1000;

export function defaultForkMapFile(env = process.env) {
  return hubEnv('AGENTHUB_CODEX_FORK_MAP_FILE', env)
    || path.join(hubEnv('AGENTHUB_HOME', env) || path.join(os.homedir(), '.compere'), 'codex-fork-branches.json');
}

export function readForkMapData(mapFile = defaultForkMapFile()) {
  try {
    const parsed = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function writeForkMapData(mapFile, map) {
  fs.mkdirSync(path.dirname(mapFile), { recursive: true });
  fs.writeFileSync(mapFile, JSON.stringify(map, null, 2), 'utf8');
}

export function normalizeKnownForkIds(list) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const id = String(raw || '').trim();
    if (!id || seen.has(id.toLowerCase())) continue;
    seen.add(id.toLowerCase());
    out.push(id);
  }
  return out.slice(-MAX_KNOWN_FORK_IDS);
}

/**
 * 记录一次性 ephemeral 临时分支：只加入 __knownForkIds 黑名单（同步器据此跳过），
 * 不建立「原线程 → forkId」的持久复用映射（临时分支跑完即弃，下轮重新创建）。
 */
export function rememberKnownForkId(mapFile = defaultForkMapFile(), forkId) {
  const id = String(forkId || '').trim();
  if (!id) return;
  try {
    const map = readForkMapData(mapFile);
    const known = Array.isArray(map[KNOWN_FORK_IDS_KEY]) ? map[KNOWN_FORK_IDS_KEY] : [];
    map[KNOWN_FORK_IDS_KEY] = normalizeKnownForkIds([...known, id]);
    writeForkMapData(mapFile, map);
  } catch {}
}

/**
 * 收集所有产生过的代跑 forkId（含当前活跃映射、已归档历史映射与 __knownForkIds 兜底记录）。
 * 同步器据此跳过影子线程，不再把代跑副本作为独立会话入库到 Hub / 手机端列表。
 */
export function loadKnownCodexForkIds(mapFile = defaultForkMapFile()) {
  const data = readForkMapData(mapFile);
  const ids = new Set(normalizeKnownForkIds(data[KNOWN_FORK_IDS_KEY]).map(id => id.toLowerCase()));
  for (const [key, entry] of Object.entries(data)) {
    if (key.startsWith('__')) continue;
    if (entry && typeof entry === 'object' && typeof entry.forkId === 'string' && entry.forkId.trim()) {
      ids.add(entry.forkId.trim().toLowerCase());
    }
  }
  return ids;
}

/**
 * 每次代跑结束后是否立即归档 fork 分支：默认关闭（跨轮复用同一个未归档分支）。
 * 原因：新版 ChatGPT/Codex 桌面侧边栏读 local_thread_catalog 目录缓存，已归档分支在目录中清理滞后数十分钟；
 * 「跑完立即归档 + 下轮重新 fork」会让新旧已归档分支并排堆出一串同名「· 手机分支」。固定复用 1 个未归档分支则侧边栏最多 1 条。
 * 如需旧行为可显式设 COMPERE_CODEX_FORK_AUTO_ARCHIVE=1。
 */
export function shouldAutoArchiveFork(env = process.env) {
  const raw = String(hubEnv('AGENTHUB_CODEX_FORK_AUTO_ARCHIVE', env) ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'on';
}

/** 原会话写锁释放、恢复直连原会话时，自动归档闲置 fork 分支（默认开启）。 */
export function shouldArchiveForkOnReturn(env = process.env) {
  const raw = String(hubEnv('AGENTHUB_CODEX_FORK_RETURN_ARCHIVE', env) ?? '').trim().toLowerCase();
  return raw !== '0' && raw !== 'false' && raw !== 'off';
}
