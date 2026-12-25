import { cpSync, existsSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join, resolve } from 'node:path';

export const DEFAULT_HOME_DIR = '.agenthub';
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

export function resolveDataHome({ env = process.env, home = homedir(), os = platform() } = {}) {
  if (env.AGENTHUB_HOME) return resolve(env.AGENTHUB_HOME);
  const target = join(home, DEFAULT_HOME_DIR);
  if (os !== 'darwin') return target;
  const legacy = legacyHome(home, os);
  if (!existsSync(legacy)) return target;
  if (existsSync(target)) return emptyDirectory(target) ? migrate(legacy, target) : target;
  return migrate(legacy, target);
}
