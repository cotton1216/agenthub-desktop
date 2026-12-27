import { openDatabase } from './mw/database.mjs';
import { createContext } from './mw/context.mjs';
import { createSpaces } from './mw/spaces.mjs';
import { createSessions } from './mw/sessions.mjs';
import { createRequirements } from './mw/requirements.mjs';
import { createWork } from './mw/work.mjs';
import { createThreads } from './mw/threads.mjs';
import { createMessages } from './mw/messages.mjs';
import { createAgentSessions } from './mw/agent-sessions.mjs';
import { createNotices } from './mw/notices.mjs';
import { createHandoffs } from './mw/handoffs.mjs';
import { createSendQueue } from './mw/send-queue.mjs';
import { createA2aStore } from './mw/a2a.mjs';
import { createCliBindings } from './mw/cli-bindings.mjs';
import { createLocalAgents } from './mw/local-agents.mjs';
import { createBridgeStore } from './mw/bridge.mjs';
import { createWecomStore } from './mw/wecom.mjs';
import { createScheduledTasks } from './mw/scheduled-tasks.mjs';
import { createCloudSyncMw } from './mw/cloud-sync.mjs';

export function openMw(filename, options = {}) {
  const db = openDatabase(filename);
  const ctx = createContext(db, { filename });
  const parts = {
    ...createSpaces(ctx),
    ...createSessions(ctx),
    ...createRequirements(ctx),
    ...createWork(ctx),
    ...createThreads(ctx),
    ...createMessages(ctx),
    ...createBridgeStore(ctx),
    ...createWecomStore(ctx),
    ...createScheduledTasks(ctx),
    ...createCloudSyncMw(ctx),
    ...createCliBindings(ctx),
    ...createLocalAgents(ctx),
    ...createAgentSessions(ctx, options.agentSessions),
    ...createNotices(ctx),
    ...createHandoffs(ctx),
    ...createSendQueue(ctx),
    ...createA2aStore(ctx),
  };
  return {
    ...parts,
    close: () => { try { parts.closeBodySearchIndex?.(); } catch {} db.close(); },
  };
}
