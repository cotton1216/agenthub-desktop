#!/usr/bin/env node
/**
 * 零依赖腾讯云 COS XML API v5 PutObject 上传脚本（流式上传大文件）。
 *
 * 用法：
 *   node scripts/upload-cos.mjs --file dist-android/AgentHub-0.1.1-android.apk --key apphub/agenthub-desktop/android/0.1.1/AgentHub-0.1.1-android.apk
 *   node scripts/upload-cos.mjs --file dist-android/AgentHub-0.1.1-android.apk   # 默认键 apphub/agenthub-desktop/android/<version>/<文件名>
 *
 * 所需环境变量（可从 workspace-sdd/config/cos.env source 导入，勿提交真实密钥）：
 *   TENCENTCLOUD_SECRET_ID / TENCENTCLOUD_SECRET_KEY / TENCENTCLOUD_COS_BUCKET / TENCENTCLOUD_COS_REGION
 * 可选：TENCENTCLOUD_COS_PUBLIC_BASE_URL（默认 https://<bucket>.cos.<region>.myqcloud.com）、TENCENTCLOUD_COS_PREFIX（默认 apphub）
 */
import { createHmac, createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import https from 'node:https';

const args = process.argv.slice(2);
const argValue = flag => {
  const i = args.indexOf(flag);
  return i >= 0 ? (args[i + 1] || '') : '';
};
const file = argValue('--file');
if (!file) {
  console.error('用法：node scripts/upload-cos.mjs --file <本地文件> [--key <COS对象键>]');
  process.exit(1);
}

const secretId = process.env.TENCENTCLOUD_SECRET_ID || '';
const secretKey = process.env.TENCENTCLOUD_SECRET_KEY || '';
const bucket = process.env.TENCENTCLOUD_COS_BUCKET || '';
const region = process.env.TENCENTCLOUD_COS_REGION || '';
if (!secretId || !secretKey || !bucket || !region) {
  console.error('缺少 COS 环境变量：TENCENTCLOUD_SECRET_ID / TENCENTCLOUD_SECRET_KEY / TENCENTCLOUD_COS_BUCKET / TENCENTCLOUD_COS_REGION');
  process.exit(2);
}

const pkgVersion = (() => {
  try { return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || '0.1.0'; } catch { return '0.1.0'; }
})();
const prefix = (process.env.TENCENTCLOUD_COS_PREFIX || 'apphub').replace(/\/+$/, '');
const key = argValue('--key') || `${prefix}/agenthub-desktop/android/${pkgVersion}/${basename(file)}`;
const absFile = resolve(file);
const stat = statSync(absFile);
const contentType = absFile.endsWith('.apk') ? 'application/vnd.android.package-archive' : 'application/octet-stream';

const nowSec = Math.floor(Date.now() / 1000);
const keyTime = `${nowSec - 60};${nowSec + 3600}`;
const hmacSha1Hex = (k, s) => createHmac('sha1', k).update(s).digest('hex');
const sha1Hex = s => createHash('sha1').update(s).digest('hex');
const signKey = hmacSha1Hex(secretKey, keyTime);
const pathname = '/' + key.split('/').map(encodeURIComponent).join('/');
const httpString = `put\n${pathname}\n\n\n`;
const stringToSign = `sha1\n${keyTime}\n${sha1Hex(httpString)}\n`;
const signature = hmacSha1Hex(signKey, stringToSign);
const auth = `q-sign-algorithm=sha1&q-ak=${encodeURIComponent(secretId)}&q-sign-time=${keyTime}&q-key-time=${keyTime}&q-header-list=&q-url-param-list=&q-signature=${signature}`;

const host = `${bucket}.cos.${region}.myqcloud.com`;
const req = https.request({
  hostname: host,
  port: 443,
  method: 'PUT',
  path: pathname,
  headers: {
    Host: host,
    Authorization: auth,
    'Content-Length': stat.size,
    'Content-Type': contentType,
  },
  timeout: 180_000,
}, res => {
  let body = '';
  res.setEncoding('utf8');
  res.on('data', chunk => { body += chunk; });
  res.on('end', () => {
    if (res.statusCode !== 200) {
      console.error(`COS 上传失败 HTTP ${res.statusCode}：${body.slice(0, 500)}`);
      process.exitCode = 3;
      return;
    }
    const base = (process.env.TENCENTCLOUD_COS_PUBLIC_BASE_URL || `https://${host}`).replace(/\/+$/, '');
    const url = `${base}${pathname}`;
    console.error(`COS 上传成功（ETag=${res.headers.etag || ''}）`);
    console.log(url); // stdout 最后一行固定为纯 URL，方便 $(...) 捕获
  });
});
req.on('timeout', () => req.destroy(new Error('upload timeout')));
req.on('error', err => {
  console.error(`COS 请求异常：${err.message}`);
  process.exitCode = 4;
});
createReadStream(absFile).pipe(req);
