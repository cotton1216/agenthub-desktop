import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { findCliBinary, isExecutableBinary } from './cli-adapters.mjs';
import { hubEnv } from './env-compat.mjs';

// 自动接入仅开放已有桥接/直聊适配器的运行时，避免生成无法真实收发的空壳会话。
export const LOCAL_AGENT_PRESETS = [
  {
    key: 'codex',
    adapter: 'codex',
    agentLabel: 'Codex',
    bin: 'codex',
    envKey: 'AGENTHUB_CODEX_CLI',
    kind: 'cli',
    kindLabel: 'Codex CLI',
    autoSupported: true,
  },
  {
    key: 'doubao',
    adapter: 'doubao',
    agentLabel: '豆包',
    bin: 'doubao',
    envKey: 'AGENTHUB_DOUBAO_CLI',
    kind: 'cli',
    kindLabel: '豆包 CLI',
    autoSupported: true,
  },
  {
    key: 'claude',
    adapter: null,
    agentLabel: 'Claude Code',
    bin: 'claude',
    kind: 'cli',
    kindLabel: 'Claude Code CLI',
    autoSupported: false,
  },
  {
    key: 'codebuddy',
    adapter: null,
    agentLabel: 'CodeBuddy',
    bin: 'codebuddy',
    kind: 'cli',
    kindLabel: 'CodeBuddy CLI',
    autoSupported: false,
  },
  {
    key: 'workbuddy',
    adapter: null,
    agentLabel: 'WorkBuddy',
    apps: ['WorkBuddy.app'],
    kind: 'app',
    kindLabel: 'WorkBuddy 桌面应用',
    autoSupported: false,
  },
];

const dirExists = path => {
  try { return statSync(path).isDirectory(); } catch { return false; }
};

export function findAppBundle(appNames, appDirs) {
  for (const dir of appDirs) {
    for (const name of appNames) {
      const candidate = join(dir, name);
      if (dirExists(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * 探测本机已安装的智能体运行时（只检查可执行文件与应用包是否存在，绝不 spawn 第三方进程、不读取历史会话库）。
 * 返回数组字段：key, adapter, agentLabel, kind, kindLabel, path, available, autoSupported。
 */
export function discoverLocalAgents({ env = process.env, home, appDirs } = {}) {
  const resolvedHome = home || env.HOME || homedir();
  const resolvedAppDirs = appDirs || ['/Applications', join(resolvedHome, 'Applications')];
  const results = [];
  let doubaoCliFound = false;
  for (const preset of LOCAL_AGENT_PRESETS) {
    let path = null;
    if (preset.kind === 'cli') {
      const override = preset.envKey ? hubEnv(preset.envKey, env) : '';
      if (override) {
        path = isAbsolute(override) && isExecutableBinary(override) ? override : null;
      } else {
        path = findCliBinary(preset.bin, { ...env, HOME: resolvedHome });
      }
    } else {
      path = findAppBundle(preset.apps || [], resolvedAppDirs);
    }
    const available = Boolean(path);
    if (preset.key === 'doubao' && available) doubaoCliFound = true;
    results.push({
      key: preset.key,
      adapter: preset.adapter,
      agentLabel: preset.agentLabel,
      kind: preset.kind,
      kindLabel: preset.kindLabel,
      path: path || '',
      available,
      autoSupported: preset.autoSupported,
      masterName: preset.autoSupported ? preset.agentLabel + ' 管理会话' : '',
      workerName: preset.autoSupported ? preset.agentLabel + ' 工作会话' : '',
    });
  }
  // 桌面应用已装但 CLI 未装时补充提示，让用户明白豆包为什么没被自动接入。
  if (!doubaoCliFound) {
    const appPath = findAppBundle(['Doubao.app'], resolvedAppDirs);
    if (appPath) {
      results.push({
        key: 'doubao-app',
        adapter: null,
        agentLabel: '豆包',
        kind: 'app',
        kindLabel: '豆包桌面应用（未装 CLI）',
        path: appPath,
        available: true,
        autoSupported: false,
        masterName: '',
        workerName: '',
      });
    }
  }
  return results;
}
