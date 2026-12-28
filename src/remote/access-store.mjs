import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { hubEnv } from '../env-compat.mjs';

export const DEFAULT_RELAY_URL = 'wss://ah-relay.kfxh.work/ws/host';
export const DEFAULT_RELAY_PUBLIC_URL = 'https://ah-relay.kfxh.work';

const sha256 = text => createHash('sha256').update(String(text), 'utf8').digest('hex');

function sameHash(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function relayPublicUrlFromWs(relayWsUrl) {
  try {
    const u = new URL(relayWsUrl);
    u.protocol = u.protocol === 'wss:' ? 'https:' : 'http:';
    u.pathname = '';
    u.search = '';
    u.hash = '';
    return u.origin;
  } catch {
    return DEFAULT_RELAY_PUBLIC_URL;
  }
}

/**
 * 移动端远程访问的本地配置与设备令牌存储（写入 <COMPERE_HOME>/remote-access.json，权限 0600）。
 * 只保存令牌 SHA-256 哈希与一次性配对码哈希，绝不落盘明文令牌。
 */
export function createRemoteAccessStore({ filePath, env = process.env, now = () => Date.now() }) {
  let state = {
    version: 1,
    deviceId: randomUUID(),
    deviceSecret: randomBytes(32).toString('base64url'),
    lanEnabled: true,
    relayEnabled: true,
    relayUrl: DEFAULT_RELAY_URL,
    relayKey: '',
    lanPort: 43821,
    pairCodes: {}, // hash -> { expiresAt }
    devices: [],   // { id, name, tokenHash, createdAt, lastSeenAt }
  };
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && typeof parsed.deviceId === 'string' && typeof parsed.deviceSecret === 'string') {
      state = { ...state, ...parsed, pairCodes: parsed.pairCodes || {}, devices: Array.isArray(parsed.devices) ? parsed.devices : [] };
    }
  } catch {}

  // 环境变量覆盖（测试与运维指定，不写回文件）
  const envBool = (val, cur) => (val === '1' || val === 'true' ? true : val === '0' || val === 'false' ? false : cur);
  // 环境变量只作为初始默认值写入运行时 state；用户在「手机接入」面板修改后立即生效
  state.lanEnabled = envBool(hubEnv('AGENTHUB_MOBILE_LAN', env), state.lanEnabled);
  state.relayEnabled = envBool(hubEnv('AGENTHUB_MOBILE_RELAY', env), state.relayEnabled);
  if (hubEnv('AGENTHUB_RELAY_URL', env) !== undefined) state.relayUrl = String(hubEnv('AGENTHUB_RELAY_URL', env) || '');
  if (hubEnv('AGENTHUB_RELAY_KEY', env) !== undefined) state.relayKey = String(hubEnv('AGENTHUB_RELAY_KEY', env) || '');
  if (hubEnv('AGENTHUB_MOBILE_LAN_PORT', env) !== undefined) state.lanPort = Number(hubEnv('AGENTHUB_MOBILE_LAN_PORT', env)) || 0;

  function persist() {
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = filePath + '.tmp-' + process.pid;
    writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, filePath);
  }

  function pruneExpired() {
    const t = now();
    let changed = false;
    for (const [hash, rec] of Object.entries(state.pairCodes)) {
      if (!rec || Number(rec.expiresAt) <= t) { delete state.pairCodes[hash]; changed = true; }
    }
    if (changed) persist();
  }

  persist();

  return {
    get deviceId() { return state.deviceId; },
    get deviceSecret() { return state.deviceSecret; },
    get relayKey() { return String(state.relayKey || ""); },

    publicConfig() {
      const t = now();
      const pairCodesActive = Object.values(state.pairCodes).filter(r => r.expiresAt > t).length;
      const relayUrl = String(state.relayUrl || DEFAULT_RELAY_URL);
      return {
        deviceId: state.deviceId,
        lanEnabled: Boolean(state.lanEnabled),
        relayEnabled: Boolean(state.relayEnabled) && Boolean(relayUrl),
        relayUrl,
        relayPublicUrl: relayPublicUrlFromWs(relayUrl),
        lanPort: Number(state.lanPort ?? 43821) || 0,
        pairedCount: state.devices.length,
        activePairCodes: pairCodesActive,
      };
    },

    updateConfig(patch = {}) {
      if (typeof patch.lanEnabled === 'boolean') state.lanEnabled = patch.lanEnabled;
      if (typeof patch.relayEnabled === 'boolean') state.relayEnabled = patch.relayEnabled;
      if (typeof patch.relayUrl === 'string') {
        const v = patch.relayUrl.trim();
        if (v && !/^wss?:\/\/[a-zA-Z0-9.:\-/_?=&%]+$/.test(v)) throw Object.assign(new Error('中继地址必须是 ws:// 或 wss:// 地址'), { status: 400 });
        state.relayUrl = v || DEFAULT_RELAY_URL;
      }
      if (typeof patch.relayKey === 'string' && patch.relayKey.length <= 200) state.relayKey = patch.relayKey.trim();
      if (patch.lanPort !== undefined) {
        const p = Number(patch.lanPort);
        if (!Number.isInteger(p) || p < 0 || p > 65535) throw Object.assign(new Error('局域网端口无效'), { status: 400 });
        state.lanPort = p;
      }
      persist();
      return this.publicConfig();
    },

    issuePairCode({ ttlMs = 5 * 60_000 } = {}) {
      pruneExpired();
      const code = randomBytes(24).toString('base64url'); // 32 字符，仅 URL 安全字符
      state.pairCodes[sha256(code)] = { expiresAt: now() + ttlMs };
      persist();
      return { code, expiresAt: now() + ttlMs };
    },

    /** 消费一次性配对码并签发长期 mobileToken；明文 token 仅此一次返回给手机 */
    pairWithCode(code, deviceName = '手机设备') {
      pruneExpired();
      const hash = sha256(code || '');
      if (!state.pairCodes[hash] || state.pairCodes[hash].expiresAt <= now()) {
        const err = new Error('配对码无效、已使用或已过期');
        err.status = 401;
        throw err;
      }
      delete state.pairCodes[hash];
      const token = randomBytes(32).toString('base64url');
      const device = {
        id: randomUUID(),
        name: String(deviceName || '手机设备').trim().slice(0, 60) || '手机设备',
        tokenHash: sha256(token),
        createdAt: now(),
        lastSeenAt: now(),
      };
      state.devices.push(device);
      if (state.devices.length > 32) state.devices.splice(0, state.devices.length - 32);
      persist();
      return { device: { id: device.id, name: device.name, createdAt: device.createdAt }, token };
    },

    authenticate(token) {
      if (typeof token !== 'string' || token.length < 32 || token.length > 256) return null;
      const hash = sha256(token);
      const found = state.devices.find(d => sameHash(d.tokenHash, hash));
      if (!found) return null;
      found.lastSeenAt = now();
      return { id: found.id, name: found.name };
    },

    listDevices() {
      return state.devices.map(d => ({ id: d.id, name: d.name, createdAt: d.createdAt, lastSeenAt: d.lastSeenAt }));
    },

    revokeDevice(id) {
      const before = state.devices.length;
      state.devices = state.devices.filter(d => d.id !== id);
      if (state.devices.length !== before) { persist(); return true; }
      return false;
    },
  };
}
