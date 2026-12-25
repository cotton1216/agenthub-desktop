import { make, btn } from '../dom.mjs';
import { app } from '../app-state.mjs';
import { render } from '../router.mjs';
import { conversations } from './conversations.mjs';
import { graph } from './team.mjs';
import { agentSessionsPage } from './agent-sessions.mjs';

export const AGENT_TABS = [
  ['conversations', '会话', () => conversations()],
  ['team', 'Agent 团队', () => graph({ embedded: true })],
  ['agentSessions', 'Agent 会话', () => agentSessionsPage({ title: 'Codex 本地会话' })],
];

export function normalizeAgentTab(tab) {
  return AGENT_TABS.some(([key]) => key === tab) ? tab : 'conversations';
}

export function agentWorkspace() {
  const active = normalizeAgentTab(app.agentTab);
  app.agentTab = active;

  const page = make('section', '', 'mw-agent-workspace');
  const tabs = make('div', '', 'mw-agent-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Agent 协作视图');
  const body = make('div', '', 'mw-agent-workspace-body');
  body.id = 'mwAgentWorkspaceBody';
  body.setAttribute('role', 'tabpanel');
  body.setAttribute('aria-labelledby', `mwAgentTab-${active}`);

  const select = key => {
    const next = normalizeAgentTab(key);
    if (app.agentTab === next) return;
    app.agentTab = next;
    app.page = 'agent';
    render();
  };

  const items = AGENT_TABS.map(([key, label]) => {
    const button = btn(label, () => select(key));
    button.id = `mwAgentTab-${key}`;
    button.className = 'mw-agent-tab';
    button.dataset.agentTab = key;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(key === active));
    button.setAttribute('aria-controls', body.id);
    button.tabIndex = key === active ? 0 : -1;
    return { key, button };
  });
  tabs.append(...items.map(item => item.button));

  tabs.addEventListener('keydown', event => {
    const index = items.findIndex(item => item.button === event.target);
    if (index < 0) return;
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % items.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else return;
    event.preventDefault();
    const key = items[next].key;
    select(key);
    document.getElementById(`mwAgentTab-${key}`)?.focus();
  });

  const activeTab = AGENT_TABS.find(([key]) => key === active);
  body.replaceChildren(activeTab[2]());
  page.append(tabs, body);
  return page;
}