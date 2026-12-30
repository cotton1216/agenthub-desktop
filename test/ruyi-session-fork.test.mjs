import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { forkRuyiSession, createKernelContext } from '../src/ruyi-session-fork.mjs';
import { Fault } from '../src/store.mjs';

// 用临时桩 scope 模拟如意内置 dsh 内核，保证测试不依赖本机是否安装如意AI。
function makeStubScope({ persistenceSource, sessionSource, cordisSource }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruyi-fork-kernel-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
  const files = [
    ['cordis', 'lib/index.js', cordisSource],
    ['dsh-session-persistence-jsonl', 'lib/index.js', persistenceSource],
    ['dsh-session', 'lib/index.js', sessionSource],
  ];
  for (const [pkg, file, src] of files) {
    const p = path.join(dir, pkg, file);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, src);
  }
  const sessionsRoot = path.join(dir, 'sessions');
  fs.mkdirSync(sessionsRoot, { recursive: true });
  return {
    dir,
    scope: dir,
    sessionsRoot,
    env: {
      COMPERE_RUYI_DSH_SCOPE_DIR: dir,
      AGENTHUB_RUYI_DSH_SCOPE_DIR: dir,
      COMPERE_RUYI_SESSIONS_DIR: sessionsRoot,
      AGENTHUB_RUYI_SESSIONS_DIR: sessionsRoot,
    },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

const cordisStub = `
export class Context {
  constructor() { this.effects = []; }
  effect(disposer, label) { this.effects.push({ disposer, label }); return () => {}; }
  async dispose() { for (const e of this.effects) { try { e.disposer?.(); } catch {} } }
}
`;

const sessionStub = `
export function buildForkSeed(events, boundary) {
  const endSeq = boundary + 1;
  globalThis.__forkStubSeed = { count: events.length, boundary, endSeq };
  const prefix = events.slice(0, endSeq);
  return [
    ...prefix,
    { type: 'session/end-seed', seq: endSeq },
    { type: 'turn-closer', seq: endSeq + 1 },
  ];
}
`;

test('dsh 0.4.0-rc.1 构造抛 ctx.effect 缺失时，forkRuyiSession 包装为 Fault 而非裸 TypeError', async () => {
  const persistenceStub = `
export class JsonlSessionPersistence {
  constructor() { throw new TypeError('ctx.effect is not a function'); }
}
`;
  const h = makeStubScope({ persistenceSource: persistenceStub, sessionSource: sessionStub, cordisSource: cordisStub });
  try {
    await assert.rejects(
      () => forkRuyiSession({ originId: 'session-orig-1', cwd: '/tmp/work', env: h.env }),
      (err) => {
        assert.ok(err instanceof Fault, '必须是 Fault，避免上层兜底成笼统通信异常');
        assert.equal(err.status, 502);
        assert.match(err.message, /代跑副本创建失败/);
        assert.match(err.message, /ctx\.effect is not a function/);
        return true;
      },
    );
  } finally {
    h.cleanup();
  }
});

test('内核正常时 forkRuyiSession 只读原会话并调用 create 写入带种子的副本', async () => {
  const persistenceStub = `
const calls = [];
globalThis.__forkStubCalls = calls;
export class JsonlSessionPersistence {
  constructor(ctx, opts) { this.ctx = ctx; this.root = opts.root; calls.push({ kind: 'ctor', hasEffect: typeof ctx.effect === 'function' }); }
  async open(id, access) {
    calls.push({ kind: 'open', id, access });
    if (access !== 'read') throw new Error('must open read-only');
    return {
      header: { id, cwd: '/tmp/work', title: 't' },
      async read() { return { events: [{ type: 'a' }, { type: 'b' }] }; },
      async close() { calls.push({ kind: 'handle-close' }); },
    };
  }
  async create(header, opts) {
    calls.push({ kind: 'create', header: { ...header }, opts });
    return {
      async flush() { calls.push({ kind: 'flush' }); },
      async close() { calls.push({ kind: 'writer-close' }); },
    };
  }
}
`;
  const h = makeStubScope({ persistenceSource: persistenceStub, sessionSource: sessionStub, cordisSource: cordisStub });
  try {
    globalThis.__forkStubSeed = null;
    const res = await forkRuyiSession({ originId: 'session-orig-1', cwd: '/tmp/work', env: h.env });
    assert.match(res.forkId, /^session-/);
    assert.equal(res.parentId, 'session-orig-1');
    assert.equal(res.cwd, '/tmp/work');

    const calls = globalThis.__forkStubCalls;
    assert.ok(calls.some(c => c.kind === 'ctor' && c.hasEffect === true), '构造上下文必须带 effect');
    assert.ok(calls.some(c => c.kind === 'open' && c.id === 'session-orig-1' && c.access === 'read'));
    const create = calls.find(c => c.kind === 'create');
    assert.ok(create, '应调用内核 create');
    assert.equal(create.header.isSeeded, true);
    assert.equal(create.header.parentSession, 'session-orig-1');
    assert.equal(create.header.id, res.forkId);
    assert.equal(create.opts.inheritedEventCount, 2);
    assert.deepEqual(create.opts.parentSource, {
      sessionId: 'session-orig-1',
      endSeq: 2,
      continuation: [
        { type: 'session/end-seed', seq: 2 },
        { type: 'turn-closer', seq: 3 },
      ],
    });
    assert.deepEqual(globalThis.__forkStubSeed, { count: 2, boundary: 1, endSeq: 2 });
    assert.ok(calls.some(c => c.kind === 'flush'));
    assert.ok(calls.some(c => c.kind === 'writer-close'));
  } finally {
    delete globalThis.__forkStubCalls;
    delete globalThis.__forkStubSeed;
    h.cleanup();
  }
});

test('createKernelContext 优先使用同目录真实 cordis Context 并暴露 effect', async () => {
  const h = makeStubScope({
    persistenceSource: 'export class JsonlSessionPersistence {}',
    sessionSource: 'export function buildForkSeed() { return []; }',
    cordisSource: cordisStub,
  });
  try {
    const kernel = await createKernelContext(h.scope);
    assert.equal(typeof kernel.ctx.effect, 'function');
    await assert.doesNotReject(() => kernel.dispose());
  } finally {
    h.cleanup();
  }
});
