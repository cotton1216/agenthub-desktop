import { createHarness } from './smoke/harness.mjs';
import { runProjectSetScenario } from './smoke/scenario-project-set.mjs';
import { runRequirementsScenario } from './smoke/scenario-requirements.mjs';
import { runConversationsScenario } from './smoke/scenario-conversations.mjs';
import { runScrollBottomScenario } from './smoke/scenario-scroll-bottom.mjs';
import { runDrillScenario } from './smoke/scenario-drill.mjs';
import { runLiveDoubaoScenario } from './smoke/scenario-live-doubao.mjs';
import { runThemeScenario } from './smoke/scenario-theme.mjs';
import { runMobileScenario } from './smoke/scenario-mobile.mjs';
import { runLocalAgentAutoScenario } from './smoke/scenario-local-agent-auto.mjs';
import { runUnreadBadgeScenario } from './smoke/scenario-unread-badge.mjs';

const harness = await createHarness();
try {
  const ctx = await harness.boot();
  await runProjectSetScenario(ctx);
  await runRequirementsScenario(ctx);
  await runConversationsScenario(ctx);
  await runScrollBottomScenario(ctx);
  await runDrillScenario(ctx);
  await runUnreadBadgeScenario(ctx);
  await runLocalAgentAutoScenario(ctx);
  if (process.argv.includes('--live-doubao')) await runLiveDoubaoScenario(ctx);
  await runThemeScenario(ctx);
  await runMobileScenario(ctx);
} finally {
  await harness.close();
}
