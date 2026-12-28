import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hubEnv } from './env-compat.mjs';

/** 记录全部历史如意代跑 forkId 的保留键（双下划线开头，避免与原会话 id 键冲突）。 */
export const RUYI_KNOWN_FORK_IDS_KEY = '__knownForkIds';
export const MAX_RUYI_KNOWN_FORK_IDS = 2000;

export function defaultRuyiForkMapFile(env = process.env) {
  return hubEnv('AGENTHUB_RUYI_FORK_MAP_FILE', env)
    || path.join(hubEnv('AGENTHUB_HOME', env) || path.join(os.homedir(), '.compere'), 'ruyi-fork-branches.json');
}

export function readRuyiForkMap(mapFile = defaultRuyiForkMapFile()) {
  try {
    const parsed = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function writeRuyiForkMap(mapFile, map) {
  fs.mkdirSync(path.dirname(mapFile), { recursive: true });
  const tmp = `${mapFile}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(map, null, 2), 'utf8');
  fs.renameSync(tmp, mapFile);
}

export function normalizeRuyiForkIds(list) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const id = String(raw || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out.slice(-MAX_RUYI_KNOWN_FORK_IDS);
}

/**
 * 收集所有产生过的如意代跑 forkId（当前活跃映射 + __knownForkIds 历史黑名单）。
 * 如意本地历史同步器据此跳过影子会话，避免手机/Hub 列表刷出重复分身。
 */
export function loadKnownRuyiForkIds(mapFile = defaultRuyiForkMapFile()) {
  const data = readRuyiForkMap(mapFile);
  const ids = new Set(normalizeRuyiForkIds(data[RUYI_KNOWN_FORK_IDS_KEY]));
  for (const [key, entry] of Object.entries(data)) {
    if (key.startsWith('__')) continue;
    if (entry && typeof entry === 'object' && typeof entry.forkId === 'string' && entry.forkId.trim()) {
      ids.add(entry.forkId.trim());
    }
  }
  return ids;
}

export function shouldUseRuyiFork(env = process.env) {
  const raw = String(hubEnv('AGENTHUB_RUYI_FORK_ENABLED', env) ?? '').trim().toLowerCase();
  return raw !== '0' && raw !== 'false' && raw !== 'off';
}
