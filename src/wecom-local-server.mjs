import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { Fault } from './store.mjs';

const MAX_BODY = 4096;

function authorized(req, token) {
  const supplied = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{32,256})$/)?.[1];
  if (!supplied) return false;
  const a = Buffer.from(supplied);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function requestBody(req) {
  let bytes = 0;
  const parts = [];
  for await (const part of req) {
    bytes += part.length;
    if (bytes > MAX_BODY) throw new Fault(413, '请求过大');
    parts.push(part);
  }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')); }
  catch { throw new Fault(400, '无效的 JSON 请求'); }
}

export function createWecomLocalServer({ mw, channel, port = 43821, token } = {}) {
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(token || '')) throw new Fault(400, '本机消息服务需要独立访问令牌');
  let server;
  return {
    async start() {
      if (server) return server.address().port;
      server = createServer(async (req, res) => {
        const reply = (status, value) => {
          res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
          res.end(JSON.stringify(value));
        };
        try {
          if (req.headers.host !== `127.0.0.1:${server.address().port}` || req.headers.origin) throw new Fault(403, '仅接受本机非浏览器请求');
          if (!authorized(req, token)) throw new Fault(401, '凭据无效');
          const url = new URL(req.url, 'http://127.0.0.1');
          if (url.pathname === '/wecom/status' && req.method === 'GET') return reply(200, channel.status());
          if (url.pathname === '/wecom/send' && req.method === 'POST') {
            const data = await requestBody(req);
            const item = await channel.send({ sessionId: data.sessionId, body: data.body, ttlMs: data.ttlMs });
            return reply(201, item);
          }
          if (url.pathname === '/wecom/inbox' && req.method === 'GET') {
            const after = url.searchParams.get('after');
            return reply(200, mw.wecomInbox({ sessionId: url.searchParams.get('sessionId'), after: after === null ? 0 : Number(after) }));
          }
          const match = url.pathname.match(/^\/wecom\/messages\/([A-F0-9]{12})$/);
          if (match && req.method === 'GET') return reply(200, mw.wecomMessage(match[1]));
          throw new Fault(404, '接口不存在');
        } catch (error) {
          reply(error instanceof Fault ? error.status : 500, { error: error instanceof Fault ? error.message : '服务异常' });
        }
      });
      try {
        await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(port, '127.0.0.1', () => {
            server.removeListener('error', reject);
            resolve();
          });
        });
        return server.address().port;
      } catch (error) {
        server = null;
        throw error;
      }
    },
    async stop() {
      if (!server) return;
      const target = server;
      server = null;
      await new Promise(resolve => target.close(resolve));
    },
  };
}
