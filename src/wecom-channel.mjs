import { Fault } from './store.mjs';
import { hubEnv } from './env-compat.mjs';

export function validateWecomWebhook(value) {
  let url;
  try { url = new URL(value); } catch { throw new Fault(400, '企微群推送地址格式无效'); }
  if (url.protocol !== 'https:' || url.origin !== 'https://qyapi.weixin.qq.com' || url.pathname !== '/cgi-bin/webhook/send' ||
      url.searchParams.size !== 1 || !url.searchParams.get('key') || url.hash) throw new Fault(400, '企微群推送地址无效');
  return url.href;
}

export async function sendWecomWebhook(url, text, { fetcher = fetch } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetcher(validateWecomWebhook(url), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ msgtype: 'text', text: { content: text } }),
      redirect: 'error', signal: controller.signal,
    });
    if (!response.ok) throw new Fault(502, `企微发送 HTTP ${response.status}`);
    const result = await response.json();
    if (result?.errcode !== 0) throw new Fault(502, `企微发送错误码 ${Number(result?.errcode) || '未知'}`);
  } catch (error) {
    if (error instanceof Fault) throw error;
    throw new Fault(502, '企微发送状态未知，请检查群消息，勿盲目重发');
  } finally { clearTimeout(timer); }
}

export function createWecomChannel({ mw, env = process.env, fetcher = fetch, Client, onReply = () => {} } = {}) {
  let client = null;
  let authenticated = false;
  let lastError = '';
  let connectionState = 'stopped';
  const configured = () => Boolean(hubEnv('AGENTHUB_WECOM_WEBHOOK', env) && hubEnv('AGENTHUB_WECOM_BOT_ID', env) && hubEnv('AGENTHUB_WECOM_BOT_SECRET', env) &&
    hubEnv('AGENTHUB_WECOM_CHAT_ID', env) && hubEnv('AGENTHUB_WECOM_USER_ID', env));

  async function send({ sessionId, body, ttlMs }) {
    if (!hubEnv('AGENTHUB_WECOM_WEBHOOK', env)) throw new Fault(409, '请先配置企微群推送地址');
    validateWecomWebhook(hubEnv('AGENTHUB_WECOM_WEBHOOK', env));
    const draft = mw.wecomDraft({ sessionId, body, ttlMs });
    try {
      await sendWecomWebhook(hubEnv('AGENTHUB_WECOM_WEBHOOK', env), draft.text, { fetcher });
      return mw.wecomMarkSent(draft.id);
    } catch (error) {
      mw.wecomMarkSent(draft.id, 'send_unknown');
      throw new Fault(error.status || 502, `企微发送未确认，编号 #${draft.id}。请检查群消息后再处理，勿盲目重发`);
    }
  }

  async function start() {
    if (client) return { running: true };
    if (!configured()) return { running: false, reason: '企微通道未配置完整' };
    validateWecomWebhook(hubEnv('AGENTHUB_WECOM_WEBHOOK', env));
    const SDK = Client || (await import('@wecom/aibot-node-sdk')).WSClient;
    const next = new SDK({ botId: hubEnv('AGENTHUB_WECOM_BOT_ID', env), secret: hubEnv('AGENTHUB_WECOM_BOT_SECRET', env) });
    next.on('authenticated', () => { authenticated = true; connectionState = 'ready'; lastError = ''; });
    next.on('disconnected', () => { authenticated = false; connectionState = 'disconnected'; });
    next.on('reconnecting', () => { authenticated = false; connectionState = 'reconnecting'; });
    next.on('error', () => { authenticated = false; connectionState = 'error'; lastError = '连接异常'; });
    next.on('message.text', async frame => {
      let delivered;
      try {
        delivered = mw.wecomRoute(frame, { chatId: hubEnv('AGENTHUB_WECOM_CHAT_ID', env), userId: hubEnv('AGENTHUB_WECOM_USER_ID', env) });
      } catch {
        lastError = '企微消息写入失败';
        return;
      }
      if (!delivered) return;
      try { onReply(delivered); } catch {}
      try {
        await next.replyStream(frame, delivered.id + '-' + delivered.seq, `已收到 #${delivered.id}，归属会话已记录。`, true);
      } catch { /* Reply is persisted even if the acknowledgement fails. */ }
    });
    client = next;
    connectionState = 'connecting';
    try {
      next.connect();
      return { running: true };
    } catch {
      client = null;
      connectionState = 'error';
      lastError = '连接失败';
      next.disconnect();
      throw new Fault(502, '企微智能机器人连接失败');
    }
  }
  function stop() {
    const previous = client;
    client = null;
    authenticated = false;
    connectionState = 'stopped';
    previous?.disconnect();
    return { running: false };
  }
  return { send, start, stop, status: () => ({ running: Boolean(client), authenticated, configured: configured(), connectionState, lastError }) };
}
