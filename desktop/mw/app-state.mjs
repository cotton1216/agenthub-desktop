export const app = {
  current: null,
  filter: null,
  selected: null,
  page: 'requests',
  chatThread: null,
  chatDrafts: new Map(),
  busy: false,
};

export const session = id => app.current?.sessions.find(s => s.id === id);

export const managers = () => app.current.sessions.filter(s => s.kind === 'master');

export const agentKey = agent => agent.trim().normalize('NFKC').toLowerCase();

export const sameTeam = (a, b) => agentKey(a.agent) === agentKey(b.agent);

export const choices = sessions => sessions.map(s => [s.id, s.name + ' · ' + s.agent]);

export const pickManager = sessions => sessions.length > 1
  ? [['', '请选择管理会话'], ...choices(sessions)]
  : choices(sessions);