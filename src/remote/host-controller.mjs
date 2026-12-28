import { join } from 'node:path';
import { createRemoteAccessStore, relayPublicUrlFromWs } from './access-store.mjs';
import { createMobileRpcInvoker } from './rpc-policy.mjs';
import { createRemoteHostBridge } from './host-bridge.mjs';
import { createLanGateway } from './lan-server.mjs';
import { createRelayConnector } from './relay-connector.mjs';
import { createQrSvg } from '../vendor/qrcode-generator.mjs';
import { hubEnv } from '../env-compat.mjs';

function mobileWsUrlFromHost(relayHostWsUrl) {
  try {
    const u = new URL(relayHostWsUrl);
    u.pathname = u.pathname.replace(/\/ws\/host\/?$/, '/ws/mobile');
    return u.toString();
  } catch {
    return '';
  }
}

/**
 * 桌面端远程/移动端接入总控器：统一管理 LAN 网关、公网中继隧道、配对与吊销。
 */
export function createRemoteHostController({
  home,
  staticDir,
  actions,
  env = process.env,
  lanBindHost = '0.0.0.0',
}) {
  const accessStore = createRemoteAccessStore({ filePath: join(home, 'remote-access.json'), env });
  const invokeMobileRpc = createMobileRpcInvoker({ actions, dataDir: home });
  const hostBridge = createRemoteHostBridge({ accessStore, invokeRpc: invokeMobileRpc });

  let lanGateway = null;
  let connector = null;
  const state = { lanError: '' };

  function lanPreferredPort() {
    const raw = hubEnv('AGENTHUB_MOBILE_LAN_PORT', env) !== undefined ? Number(hubEnv('AGENTHUB_MOBILE_LAN_PORT', env)) : Number(accessStore.publicConfig().lanPort);
    return Number.isInteger(raw) && raw >= 0 ? raw : 43821;
  }

  async function syncLan() {
    const cfg = accessStore.publicConfig();
    const shouldRun = cfg.lanEnabled && Boolean(staticDir);
    if (shouldRun && lanGateway?.info().running) return;
    if (!shouldRun && !lanGateway) return;
    if (lanGateway) { await lanGateway.stop(); lanGateway = null; }
    if (!shouldRun) return;
    lanGateway = createLanGateway({
      hostBridge,
      accessStore,
      staticDir,
      bindHost: lanBindHost,
      preferredPort: lanPreferredPort(),
      env,
    });
    try { await lanGateway.start(); state.lanError = ''; }
    catch (err) { state.lanError = err?.message || '局域网服务启动失败'; lanGateway = null; }
  }

  function syncRelay() {
    if (connector) { connector.stop(); connector = null; }
    const cfg = accessStore.publicConfig();
    if (!cfg.relayEnabled || !cfg.relayUrl) return;
    connector = createRelayConnector({
      accessStore,
      hostBridge,
      relayUrl: cfg.relayUrl,
      relayKey: accessStore.relayKey,
      isEnabled: () => accessStore.publicConfig().relayEnabled,
    });
    connector.start();
  }

  const desktopMethods = {
    mwMobileAccessStatus: () => ({
      config: accessStore.publicConfig(),
      lan: lanGateway ? { ...lanGateway.info(), error: state.lanError } : { running: false, port: 0, lanUrls: [], localUrl: '', error: state.lanError },
      relay: connector ? connector.info() : { running: false, connected: false, state: 'disabled', lastError: '', url: accessStore.publicConfig().relayUrl },
      devices: accessStore.listDevices(),
      activeMobileSessions: hostBridge.activeSessionCount(),
      relayKeySet: Boolean(accessStore.relayKey),
    }),
    mwMobileAccessConfig: async patch => {
      accessStore.updateConfig(patch || {});
      await syncLan();
      syncRelay();
      return desktopMethods.mwMobileAccessStatus();
    },
    mwMobileAccessPairCode: () => {
      const cfg = accessStore.publicConfig();
      const { code, expiresAt } = accessStore.issuePairCode();
      const info = desktopMethods.mwMobileAccessStatus();
      const lanBase = info.lan.lanUrls?.[0] || info.lan.localUrl || '';
      const relayPublic = cfg.relayPublicUrl || relayPublicUrlFromWs(cfg.relayUrl);
      const mobileWs = mobileWsUrlFromHost(cfg.relayUrl);
      const lanUrl = lanBase ? `${lanBase}?pair=${encodeURIComponent(code)}` : '';
      const relayUrl = `${relayPublic}/?pair=${encodeURIComponent(code)}&deviceId=${encodeURIComponent(cfg.deviceId)}&hostWs=${encodeURIComponent(mobileWs)}`;
      return {
        code,
        expiresAt,
        lanUrl,
        relayUrl,
        lanSvg: lanUrl ? createQrSvg(lanUrl, { cellSize: 5, margin: 3 }) : '',
        relaySvg: createQrSvg(relayUrl, { cellSize: 5, margin: 3 }),
      };
    },
    mwMobileAccessRevoke: ({ id } = {}) => {
      accessStore.revokeDevice(id);
      hostBridge.kickDevice(id, '该手机设备已被桌面端取消授权');
      return desktopMethods.mwMobileAccessStatus();
    },
    mwMobileAccessTakeOver: () => {
      // 被 4009 顶掉后用户显式手动接管：复用现有 connector 立即重连，或按当前配置重新建立 connector
      if (!connector) syncRelay();
      else connector.takeOver();
      return desktopMethods.mwMobileAccessStatus();
    },
  };

  return {
    accessStore,
    hostBridge,
    desktopMethods,
    async start() {
      await syncLan();
      syncRelay();
      return desktopMethods.mwMobileAccessStatus();
    },
    broadcast(reason = 'update', extra = {}) {
      hostBridge.broadcast(reason, extra);
    },
    async stop() {
      if (connector) { connector.stop(); connector = null; }
      if (lanGateway) { await lanGateway.stop(); lanGateway = null; }
      hostBridge.closeAll();
    },
  };
}
