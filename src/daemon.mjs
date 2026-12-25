import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { openMw } from './mw.mjs';
import { openStore, Fault, required } from './store.mjs';

async function json(req,limit=16_384) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new Fault(415,'要求 JSON');
  let text = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    text += chunk;
    if (Buffer.byteLength(text) > limit) throw new Fault(413,'请求过大');
  }
  let result;
  try { result = JSON.parse(text); } catch { throw new Fault(400,'无效 JSON'); }
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Fault(400,'要求 JSON 对象');
  return result;
}

export function createDaemon({ filename, credentials, now, leaseMs }) {
  const { operator, workers, mwSessions={} } = credentials;
  if (!workers || typeof workers !== 'object' || Array.isArray(workers)) throw new Error('缺少 Worker 凭据');
  const entries = Object.entries(workers);
  if(!mwSessions || typeof mwSessions!=='object' || Array.isArray(mwSessions)) throw new Error('M/W 会话配置无效');
  const mwEntries=Object.entries(mwSessions);
  if(mwEntries.some(([id])=>!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))) throw new Error('M/W 会话 ID 无效');
  const secrets = [operator, ...entries.map(([,token]) => token), ...mwEntries.map(([,token])=>token)];
  if (secrets.some(token => typeof token !== 'string' || !/^[a-zA-Z0-9_-]{32,256}$/.test(token)) ||
      new Set(secrets).size !== secrets.length ||
      entries.some(([name]) => !/^[\w-]{1,64}$/.test(name))) throw new Error('凭据配置无效');
  const tokens = new Map(entries.map(([name, token]) => [token,name]));
  const agents = new Set(entries.map(([name]) => name));
  const store = openStore(filename, { now, leaseMs });
  const mwTokens=new Map(mwEntries.map(([id,token])=>[token,id]));
  const mw=openMw(filename);
  const server = createServer({ requestTimeout: 10_000 }, async (req,res) => {
    const reply = (status, body) => {
      res.writeHead(status, {'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
      res.end(JSON.stringify(body));
    };
    try {
      if (req.headers.host !== '127.0.0.1:' + server.address().port || req.headers.origin)
        throw new Fault(403,'仅接受本机非浏览器请求');
      const token = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
      const url = new URL(req.url,'http://127.0.0.1');
      if(url.pathname.startsWith('/mw/')){
        if(url.pathname==='/mw/register' && req.method==='POST'){
          if(!/^[A-Za-z0-9_-]{43}$/.test(token??''))throw new Fault(401,'需要一次性邀请');
          return reply(201,mw.registerAgent(token,await json(req)));
        }
        const id=mwTokens.get(token)??mw.pairedSession(token);
        if(!id) throw new Fault(401,'无效的 M/W 会话凭据');
        const identity=mw.identity(id);
        if(url.pathname==='/mw/me' && req.method==='GET') return reply(200,identity);
        if(url.pathname==='/mw/threads' && req.method==='GET') return reply(200,mw.threads(identity.user.space,identity.user));
        const threadPath=url.pathname.match(/^\/mw\/threads\/([0-9a-f-]+)$/);
        if(threadPath && req.method==='GET'){
          const raw=url.searchParams.get('before');
          const before=raw===null?undefined:Number(raw);
          return reply(200,mw.threadRead({id:identity.user.space,thread:threadPath[1],before},identity.user));
        }
        if(threadPath && req.method==='POST'){
          const data=await json(req);
          return reply(201,mw.threadSend({...data,id:identity.user.space,thread:threadPath[1]},identity.user));
        }
        if(url.pathname==='/mw/inbox/ack' && req.method==='POST'){
          const {seq}=await json(req);
          return reply(200,mw.acknowledgeThread(identity.user,seq));
        }
        if(url.pathname==='/mw/plan' && req.method==='POST') return reply(201,mw.submitPlan(identity.user,await json(req,256_000)));
        if(url.pathname==='/mw/work' && req.method==='POST') return reply(200,mw.executeWp(identity.user,await json(req)));
        if(url.pathname==='/mw/assign' && req.method==='POST') return reply(201,mw.assignFromPlan(identity.user,await json(req)));
        if(url.pathname==='/mw/inbox' && req.method==='GET'){
          const after=url.searchParams.get('after')??'0';
          if(!/^\d+$/.test(after))throw new Fault(400,'无效的消息游标');
          return reply(200,mw.mailbox(identity.user,Number(after)));
        }
        if(url.pathname==='/mw/messages' && req.method==='POST'){
          const data=await json(req);
          return reply(201,mw.sessionMessage(identity,data));
        }
        throw new Fault(404,'接口不存在');
      }
      const admin = token === operator;
      const actor = tokens.get(token);
      if (!admin && !actor) throw new Fault(401,'无效凭据');
      const path = url.pathname;
      const method = req.method;
      if (path === '/tasks' && method === 'POST' && admin) {
        const {title,assignee,participants=[]} = await json(req);
        if (!agents.has(assignee) || !Array.isArray(participants) || participants.some(p => !agents.has(p)))
          throw new Fault(400,'执行者或参与者未注册');
        return reply(201, store.create({title:required(title,'标题',240),assignee,participants}));
      }
      const task = path.match(/^\/tasks\/([a-f0-9-]+)(?:\/(heartbeat|submit|messages))?$/);
      if (task && !task[2] && method === 'GET') return reply(200, store.get(task[1],actor));
      if (actor && path === '/claim' && method === 'POST') return reply(200, store.claim(actor));
      if (actor && task && task[2] && method === 'POST') {
        const data = await json(req);
        const call = {heartbeat:()=>store.heartbeat(task[1], actor, data.attempt),
          submit:()=>store.submit(task[1],actor,data.attempt,data.evidence),
          messages:()=>store.send(task[1],actor,data)};
        return reply(200, call[task[2]]());
      }
      if (actor && path === '/inbox' && method === 'GET') return reply(200, store.inbox(actor));
      if (actor && path === '/inbox/ack' && method === 'POST') {
        const data = await json(req);
        return reply(200,store.ack(actor,required(data.id,'消息编号')));
      }
      throw new Fault(404,'接口不存在');
    } catch(error) {
      if (!(error instanceof Fault)) console.error(error);
      reply(error.status || 500,{error:error.status ? error.message : '内部错误'});
    }
  });
  server.once('close', () => {mw?.close();store.close();});
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const home = resolve(process.env.AGENTHUB_HOME || resolve(homedir(), 'Library/Application Support/AgentHubDev'));
  process.umask(0o077);
  mkdirSync(home, {recursive:true,mode:0o700});
  const filename = resolve(home,'agenthub.sqlite');
  const credentials = JSON.parse(readFileSync(resolve(home,'credentials.json'),'utf8'));
  const server = createDaemon({ filename, credentials });
  server.listen(Number(process.env.AGENTHUB_PORT || '43819'),'127.0.0.1', () => {
    console.log('AgentHub Dev · http://127.0.0.1:' + server.address().port);
  });
}
