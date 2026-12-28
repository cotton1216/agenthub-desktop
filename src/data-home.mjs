import { cpSync, existsSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join, resolve } from 'node:path';
import { hubEnv } from './env-compat.mjs';

// Compere 品牌数据目录：~/.compere；迁移期兼容旧默认目录 ~/.agenthub 与更早的 AgentHubDev。
export const DEFAULT_HOME_DIR = '.compere';
export const PREVIOUS_HOME_DIR = '.agenthub';
export const LEGACY_HOME_DIR = 'AgentHubDev';

function legacyHome(home, os) {
  if (os === 'darwin') return join(home, 'Library', 'Application Support', LEGACY_HOME_DIR);
  if (os === 'win32') return join(home, 'AppData', 'Roaming', LEGACY_HOME_DIR);
  return join(home, '.config', LEGACY_HOME_DIR);
}

function emptyDirectory(path) {
  try {
    return statSync(path).isDirectory() && readdirSync(path).length === 0;
  } catch {
    return false;
  }
}

function migrate(legacy, target) {
  try {
    renameSync(legacy, target);
    return target;
  } catch (error) {
    if (error?.code === 'EXDEV') {
      try {
        cpSync(legacy, target, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
        rmSync(legacy, { recursive: true, force: true });
        return target;
      } catch {}
    }
    return existsSync(target) ? target : legacy;
  }
}

function adoptIfPossible(source, target) {
  if (!existsSync(source)) return target;
  if (!existsSync(target)) return migrate(source, target);
  if (emptyDirectory(target)) return migrate(source, target);
  return target;
}

export function resolveDataHome({ env = process.env, home = homedir(), os = platform() } = {}) {
  // 新前缀 COMPERE_HOME 优先，未设置时回退旧 AGENTHUB_HOME；显式指定时不做任何迁移。
  const explicit = hubEnv('AGENTHUB_HOME', env);
  if (explicit) return resolve(explicit);
  const target = join(home, DEFAULT_HOME_DIR);
  // 1) 先接管上一次默认目录 ~/.agenthub（各平台一致）
  const previous = join(home, PREVIOUS_HOME_DIR);
  if (existsSync(previous)) return adoptIfPossible(previous, target);
  // 2) 再兼容更早的 AgentHubDev 目录（仅 macOS 走 Application Support，保持原有行为）
  if (os !== 'darwin') return target;
  const legacy = legacyHome(home, os);
  if (!existsSync(legacy)) return target;
  return adoptIfPossible(legacy, target);
}