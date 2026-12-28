#!/usr/bin/env node
/**
 * 云端会话同步账号令牌管理 CLI（在部署了云同步服务的服务器本机执行，避免明文 token 经网络传输）。
 *
 * 用法：
 *   node scripts/cloud-token.mjs issue --account u_xbb --label "xbb的Mac" --dir /var/lib/agenthub-cloud
 *   node scripts/cloud-token.mjs list --dir /var/lib/agenthub-cloud
 *   node scripts/cloud-token.mjs revoke --hash <tokenHash> --dir /var/lib/agenthub-cloud
 */
import { randomBytes } from 'node:crypto';
import { createCloudServerStore, CLOUD_TOKEN_PREFIX } from '../src/cloud/cloud-server-store.mjs';
import { hubEnv } from '../src/env-compat.mjs';

function arg(name, def = '') {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 ? (process.argv[i + 1] || def) : def;
}

const cmd = process.argv[2] || '';
const dir = arg('dir', hubEnv('AGENTHUB_CLOUD_DIR') || '');
if (!dir) {
  console.error('请用 --dir 指定云端数据目录（例如 /var/lib/agenthub-cloud）');
  process.exit(1);
}
const filePath = `${dir.replace(/\/+$/, '')}/cloud-sync.sqlite`;
const store = createCloudServerStore({ filePath, blobDir: `${dir.replace(/\/+$/, '')}/blobs` });
try {
  if (cmd === 'issue') {
    const accountId = arg('account');
    if (!accountId) { console.error('issue 需要 --account <账号ID>'); process.exit(2); }
    const token = CLOUD_TOKEN_PREFIX + randomBytes(24).toString('base64url');
    store.issueToken({ accountId, label: arg('label'), token });
    console.log('已签发令牌（明文仅此一次输出，请妥善保存到密码管理器或本地客户端，切勿提交进 git）：');
    console.log(token);
  } else if (cmd === 'list') {
    console.log(JSON.stringify(store.listTokens(), null, 2));
  } else if (cmd === 'revoke') {
    const hash = arg('hash');
    if (!hash) { console.error('revoke 需要 --hash <tokenHash>'); process.exit(2); }
    store.revokeToken(hash);
    console.log('已吊销令牌', hash.slice(0, 16));
  } else {
    console.log('用法: issue --account <id> [--label <备注>] --dir <数据目录> | list --dir <目录> | revoke --hash <tokenHash> --dir <目录>');
    process.exit(1);
  }
} finally {
  store.close();
}
