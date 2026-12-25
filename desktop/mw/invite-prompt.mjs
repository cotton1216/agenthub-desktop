function sessionSummary(sessions) {
  const dispatcher = sessions.find(item => item.kind === 'dispatcher');
  if (dispatcher) return '- 邀请会话：总调度 · ' + dispatcher.name;
  const masters = sessions.filter(item => item.kind === 'master').map(item => item.name);
  const workers = sessions.filter(item => item.kind === 'worker').map(item => item.name);
  const lines = [];
  if (masters.length) lines.push('- 管理会话：' + masters.join('、'));
  if (workers.length) lines.push('- 工作会话：' + workers.join('、'));
  return lines.join('\n');
}

export function invitePrompt({ code, expires, agent, sessions = [] }) {
  const expiry = expires
    ? new Date(expires).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
    : '';
  const valid = expiry ? '15 分钟内有效（请于 ' + expiry + ' 前完成注册）' : '15 分钟内有效';
  const summary = sessionSummary(sessions);
  return [
    '你已被邀请加入本机 AgentHub Desktop 项目集，请使用下面的一次性邀请码完成注册。邀请码仅可使用一次，' + valid + '。',
    '',
    '所属 Agent：' + agent,
    ...(summary ? [summary] : []),
    '',
    '一次性邀请码：',
    code,
    '',
    '请按以下步骤执行：',
    '',
    '1. 在本机调用注册接口（只调用一次；如果沙箱禁止访问本机网络，请允许访问 127.0.0.1:43819）：',
    '   curl -s -X POST http://127.0.0.1:43819/mw/register \\',
    '     -H "Authorization: Bearer ' + code + '" \\',
    '     -H "Content-Type: application/json" \\',
    "     -d '{}'",
    '',
    '2. 把返回 JSON 中 sessions 的每个会话保存到仓库外的私有文件（例如 ~/.agenthub/agenthub-codex.json，权限设为 600），包含 id、kind、name、token。',
    '   不要把 token 写进 Git 仓库、任务卡、日志、聊天或最终回复；邀请码注册成功后立即失效，不要再次使用。',
    '',
    '3. 对每个会话使用各自的 token 调用：',
    '   curl -s http://127.0.0.1:43819/mw/me \\',
    '     -H "Authorization: Bearer <该会话的 token>"',
    '   不同会话的 token 必须分别使用，不能混用。',
    '',
    '4. 阅读 AgentHub Desktop 仓库根目录 README.md 的「会话通信接口」和「需求驱动与本机项目索引」部分，按 /mw/me 返回的身份与待办处理：',
    '   - dispatcher（总调度）：需求拆解、方案提交、WP 派发',
    '   - master（管理会话）：管理会话职责、协调与验收',
    '   - worker（工作会话）：执行分配到的 WP、上报进展与交付',
    '',
    '5. 完成后只向我汇报注册到的会话（kind、name、id）和当前身份、待办数量，不要输出 token 或邀请码。',
  ].join('\n');
}
