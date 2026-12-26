import { randomBytes } from 'node:crypto';
import { Fault } from '../store.mjs';

const REF = /#([A-F0-9]{12})\b/g;
const MAX_BODY = 1200;
const MAX_REPLY = 4000;
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

function ids(text) {
  return [...String(text || '').matchAll(REF)].map(match => match[1]);
}

export function createWecomStore(ctx, { now = Date.now } = {}) {
  const { one, all, write, tx } = ctx;
  function session(id) {
    const row = one('SELECT id,provider,external_id,title FROM mw_agent_session WHERE id=?', id);
    if (!row || row.provider !== 'codex') throw new Fault(404, '来源 Codex 会话不存在，请先在 Agent Hub 收录该会话');
    return row;
  }
  return {
    wecomDraft({ sessionId, body, ttlMs = 24 * 60 * 60 * 1000 }) {
      session(sessionId);
      const content = String(body ?? '').trim();
      if (!content || Buffer.byteLength(content) > MAX_BODY) throw new Fault(400, `消息内容不得为空或超过 ${MAX_BODY} 字节`);
      if (!Number.isSafeInteger(ttlMs) || ttlMs < 1000 || ttlMs > TTL_MS) throw new Fault(400, '回复有效期必须为 1 秒至 7 天');
      return tx(() => {
        let id;
        do { id = randomBytes(6).toString('hex').toUpperCase(); }
        while (one('SELECT 1 AS ok FROM mw_wecom_outbound WHERE id=?', id));
        const text = `[消息 #${id}] ${content}\n回复请在群里 @智能机器人 并带上 #${id}；也可引用本消息并 @机器人。`;
        if (Buffer.byteLength(text) > 2048) throw new Fault(400, '企微消息超过文本长度限制');
        write('INSERT INTO mw_wecom_outbound(id,session,body,status,created_at,expires_at) VALUES (?,?,?,?,?,?)',
          id, sessionId, content, 'sending', now(), now() + ttlMs);
        return { id, sessionId, text, status: 'sending' };
      });
    },
    wecomMarkSent(id, status = 'sent') {
      if (!['sent', 'send_unknown'].includes(status)) throw new Fault(400, '无效的发送状态');
      write("UPDATE mw_wecom_outbound SET status=? WHERE id=? AND status='sending'", status, id);
      return one('SELECT id,session AS sessionId,status FROM mw_wecom_outbound WHERE id=?', id);
    },
    wecomRoute(frame, { chatId, userId }) {
      const body = frame?.body;
      if (!body || body.chattype !== 'group' || body.chatid !== chatId ||
          body.from?.userid !== userId || body.msgtype !== 'text' || body.compat_info) return null;
      const messageId = body.msgid;
      const text = body.text?.content;
      if (typeof messageId !== 'string' || !messageId || typeof text !== 'string' || Buffer.byteLength(text) > MAX_REPLY + 256) return null;
      const inline = ids(text);
      const quoted = body.quote?.msgtype === 'text' ? ids(body.quote.text?.content) : [];
      if (inline.length > 1 || quoted.length > 1 || (inline.length && quoted.length && inline[0] !== quoted[0])) return null;
      const id = inline[0] || quoted[0];
      if (!id) return null;
      const reply = text.replace(REF, '').trim().replace(/^@\S+\s*/, '').trim();
      if (!reply || Buffer.byteLength(reply) > MAX_REPLY) return null;
      return tx(() => {
        if (one('SELECT 1 AS ok FROM mw_wecom_reply WHERE message_id=?', messageId)) return null;
        const item = one('SELECT session,status,expires_at FROM mw_wecom_outbound WHERE id=?', id);
        if (!item || !['sending', 'sent', 'send_unknown'].includes(item.status) || item.expires_at < now()) return null;
        const result = write('INSERT INTO mw_wecom_reply(id,message_id,body,sender,chat_id,received_at) VALUES (?,?,?,?,?,?)',
          id, messageId, reply, userId, chatId, now());
        return { id, sessionId: item.session, seq: Number(result.lastInsertRowid) };
      });
    },
    wecomInbox({ sessionId, after = 0 }) {
      session(sessionId);
      if (!Number.isSafeInteger(after) || after < 0) throw new Fault(400, '无效的回复游标');
      const replies = all(`SELECT r.seq,r.id,r.body,r.received_at AS receivedAt,r.delivery_status AS deliveryStatus,r.delivery_error AS deliveryError,o.body AS originalMessage
        FROM mw_wecom_reply r JOIN mw_wecom_outbound o ON o.id=r.id
        WHERE o.session=? AND r.seq>? ORDER BY r.seq LIMIT 100`, sessionId, after);
      return { sessionId, replies, nextAfter: replies.at(-1)?.seq ?? after };
    },
    wecomPendingDelivery() {
      return all(`SELECT r.seq,r.id,r.body,r.sender,o.session AS sessionId,o.body AS originalMessage
        FROM mw_wecom_reply r JOIN mw_wecom_outbound o ON o.id=r.id
        WHERE r.delivery_status='queued' ORDER BY r.seq LIMIT 100`);
    },
    wecomClaimDelivery(seq) {
      return write("UPDATE mw_wecom_reply SET delivery_status='running',delivery_at=? WHERE seq=? AND delivery_status='queued'",
        now(), seq).changes === 1;
    },
    wecomDeliveryStatus(seq, status, error = null) {
      if (!['queued', 'delivered', 'failed'].includes(status)) throw new Fault(400, '无效的投递状态');
      write("UPDATE mw_wecom_reply SET delivery_status=?,delivery_error=?,delivery_at=? WHERE seq=? AND delivery_status='running'",
        status, error ? String(error).slice(0, 300) : null, now(), seq);
      return true;
    },
    wecomRecoverDelivery() {
      return write("UPDATE mw_wecom_reply SET delivery_status='failed',delivery_error='上次投递时进程中断，需核对 Codex 会话后处理' WHERE delivery_status='running'").changes;
    },
    wecomMessage(id) {
      const item = one('SELECT id,session AS sessionId,body,status,created_at AS createdAt,expires_at AS expiresAt FROM mw_wecom_outbound WHERE id=?', id);
      if (!item) throw new Fault(404, '消息编号不存在');
      return { ...item, replyCount: Number(one('SELECT COUNT(*) AS n FROM mw_wecom_reply WHERE id=?', id).n) };
    },
  };
}
