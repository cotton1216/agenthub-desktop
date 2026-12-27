import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 持久 fork 映射文件中记录全部历史代跑 forkId 的保留键（双下划线开头，避免与原 threadId 键冲突）。 */
export const KNOWN_FORK_IDS_KEY = '__knownForkIds';
export const MAX_KNOWN_FORK_IDS = 1000;

export function defaultForkMapFile(env = process.env) {
  return env.AGENTHUB_CODEX_FORK_MAP_FILE
    || path.join(env.AGENTHUB_HOME || path.join(os.homedir(), '.agenthub'), 'codex-fork-branches.json');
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

/** 默认开启：代跑回合结束后自动归档 fork 分支线程，避免 Codex 桌面侧边栏越攒越多。 */
export function shouldAutoArchiveFork(env = process.env) {
  const raw = String(env.AGENTHUB_CODEX_FORK_AUTO_ARCHIVE ?? '').trim().toLowerCase();
  return raw !== '0' && raw !== 'false' && raw !== 'off';
}
