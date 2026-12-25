import { Fault } from '../store.mjs';
import { AUTO_CLI_SESSION } from '../cli-adapters.mjs';
import { validWorkdir } from './cli-bindings.mjs';

const AUTO_ENABLED_KEY = 'local_agents:auto_onboard_enabled';
const ONBOARDED_PREFIX = 'local_agents:auto_onboarded:';
const SUPPORTED_ADAPTERS = ['codex', 'doubao'];

const agentKey = value => String(value || '').trim().normalize('NFKC').toLowerCase();

function uniqueSessionName(base, usedNames) {
  const clean = String(base || '').trim().slice(0, 70) || '会话';
  if (!usedNames.has(clean)) return clean;
  for (let index = 2; index < 1000; index++) {
    const candidate = (clean + ' ' + index).slice(0, 80);
    if (!usedNames.has(candidate)) return candidate;
  }
  throw new Fault(409, '自动接入会话名称冲突过多，请手动登记');
}

export function createLocalAgents(ctx) {
  const { all, one, write, tx, space, register, snapshot } = ctx;
  const setting = key => one('SELECT value FROM mw_setting WHERE key=?', key)?.value;
  const setSetting = (key, value) => write(
    'INSERT INTO mw_setting(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    key, String(value),
  );
  const autoEnabled = () => setting(AUTO_ENABLED_KEY) !== '0';

  const readOnboarded = spaceId => {
    try {
      const parsed = JSON.parse(setting(ONBOARDED_PREFIX + spaceId) || '[]');
      return Array.isArray(parsed) ? parsed.filter(item => SUPPORTED_ADAPTERS.includes(item)) : [];
    } catch { return []; }
  };

  return {
    getLocalAgentAuto: autoEnabled,
    setLocalAgentAuto(data) {
      if (typeof data?.enabled !== 'boolean') throw new Fault(400, '自动接入开关必须是布尔值');
      setSetting(AUTO_ENABLED_KEY, data.enabled ? '1' : '0');
      return autoEnabled();
    },
    /**
     * 把本机探测到且支持桥接的智能体接入指定项目集：
     * - 每个适配器补 1 个管理会话 + 1 个工作会话，并绑定 auto 独立 CLI 会话（不抢占桌面旧会话写锁）；
     * - 已有同名/同 Agent 分组时不重复创建、不改其手动绑定；
     * - 非手动模式下，曾被自动接入但后续被用户删掉的适配器不会因重启再次复活（记入 mw_setting）；
     * - 只写 Hub 数据库与绑定，不启动/唤醒任何第三方客户端。
     */
    autoOnboardLocalAgents({ id, candidates = [], manual = false, defaultWorkdir = '' } = {}) {
      return tx(() => {
        const item = space(id);
        const enabled = autoEnabled();
        if (!manual && !enabled) {
          return { enabled, added: [], skipped: [], boundCount: 0, workdir: '' };
        }
        const list = Array.isArray(candidates) ? candidates : [];
        const workdir = [item.root, defaultWorkdir].find(candidate => {
          try { validWorkdir(candidate); return true; } catch { return false; }
        }) || '';

        const existingRows = all('SELECT id,name,agent,kind FROM mw_session WHERE space=? ORDER BY rowid', id);
        const usedNames = new Set(existingRows.map(row => row.name));
        const existingAgents = new Set(existingRows.map(row => agentKey(row.agent)));
        const onboarded = new Set(readOnboarded(id));
        const added = [];
        const skipped = [];
        let boundCount = 0;

        for (const candidate of list) {
          if (!candidate?.available || !candidate.autoSupported || !SUPPORTED_ADAPTERS.includes(candidate.adapter)) continue;
          const label = String(candidate.agentLabel || candidate.adapter).trim();
          const key = agentKey(label);
          if (existingAgents.has(key)) {
            onboarded.add(candidate.adapter);
            skipped.push({ adapter: candidate.adapter, agentLabel: label, reason: 'group-exists' });
            continue;
          }
          if (!manual && onboarded.has(candidate.adapter)) {
            skipped.push({ adapter: candidate.adapter, agentLabel: label, reason: 'previously-removed' });
            continue;
          }
          const masterName = uniqueSessionName(candidate.masterName || label + ' 管理会话', usedNames);
          usedNames.add(masterName);
          const workerName = uniqueSessionName(candidate.workerName || label + ' 工作会话', usedNames);
          usedNames.add(workerName);
          const masterId = register(id, 'master', masterName, label);
          const workerId = register(id, 'worker', workerName, label);
          existingAgents.add(key);
          onboarded.add(candidate.adapter);
          if (workdir) {
            const sql = `INSERT INTO mw_cli_binding(session,adapter,cli_session,workdir,updated) VALUES (?,?,?,?,?)`;
            write(sql, masterId, candidate.adapter, AUTO_CLI_SESSION, workdir, Date.now());
            write(sql, workerId, candidate.adapter, AUTO_CLI_SESSION, workdir, Date.now());
            boundCount += 2;
          }
          added.push({
            adapter: candidate.adapter,
            agentLabel: label,
            masterSession: masterId,
            workerSession: workerId,
            masterName,
            workerName,
          });
        }

        setSetting(ONBOARDED_PREFIX + id, JSON.stringify([...onboarded]));
        return {
          enabled: autoEnabled(),
          added,
          skipped,
          boundCount,
          workdir,
          snapshot: snapshot(id),
        };
      });
    },
  };
}
