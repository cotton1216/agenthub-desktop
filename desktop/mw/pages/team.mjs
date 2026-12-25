import { $, make, btn } from '../dom.mjs';
import { call, run, notify } from '../api.mjs';
import { app, session, masters, agentKey, sameTeam, pickManager, roleLabel } from '../app-state.mjs';
import { fields } from '../dialog.mjs';
import { invitePrompt, inboxPrompt } from '../invite-prompt.mjs';
import { update, refreshButton } from '../space-actions.mjs';
import { render } from '../router.mjs';
import { openChat } from '../chat.mjs';

let lastLocalAgentReportText = '';

const formatLocalAgentReport = report => {
  if (!report) return '扫描未执行，请重试。';
  const addedNames = report.added?.map(item => item.agentLabel + '（' + item.masterName + '、' + item.workerName + '）') || [];
  if (!addedNames.length) return '本次没有需要新接入的智能体（已存在的分组或未安装可桥接的 CLI 已自动跳过，未改动现有绑定）。';
  return '已接入 ' + addedNames.join('、') + '，绑定 auto 独立新会话 ' + (report.boundCount || 0) + ' 个；点击「启动桥接」后开始收发。';
};

export function graph() {
  const box = make('section', '', 'mw-topology');
  const head = make('div', '', 'bar');

  const register = kind => {
    const [short, fallback] = {
      dispatcher: ['总调度', '项目总调度'],
      master: ['项目管理', '项目管理'],
      worker: ['Worker', '工作'],
    }[kind];
    const operation = { dispatcher: 'mwDispatcher', master: 'mwManager', worker: 'mwWorker' }[kind];
    fields('登记' + short + '会话', [
      ['name', short + '会话名'],
      ['agent', '所在 Agent（与同组会话使用同一名称）'],
    ], data => update(operation, data), { values: { name: fallback } });
  };

  const showInvite = async ({ title, prompt }, copiedMessage) => {
    try {
      await call('mwCopyMessage', prompt);
      notify(copiedMessage);
    } catch (error) {
      notify(error.message);
    }
    fields(title, [
      ['prompt', '给 Codex 的接入指令（含一次性邀请码，直接复制发给 Codex）', 'prompt'],
    ], async () => {
      await call('mwCopyMessage', prompt);
      notify(copiedMessage);
    }, { values: { prompt }, submitLabel: '复制接入指令并关闭' });
  };

  const inviteDispatcher = () => fields('邀请总调度', [
    ['agent', '所属 Agent'],
    ['name', '总调度会话名称'],
  ], async data => {
    const result = await call('mwInviteDispatcher', { id: app.current.id, ...data });
    const sessions = [{ kind: 'dispatcher', name: data.name }];
    return {
      ...result,
      prompt: invitePrompt({ ...result, agent: data.agent, sessions }),
    };
  }, {
    values: { name: '项目总调度' },
    submitLabel: '生成并复制邀请',
    afterSubmit: result => showInvite({
      title: '总调度邀请已生成',
      prompt: result.prompt,
    }, '总调度接入指令（含邀请码）已复制，15 分钟有效，直接粘贴给 Codex 即可。'),
  });

  const inviteAgent = () => fields('邀请 Agent 自注册', [
    ['agent', '所属 Agent'],
    ['master', '管理会话名称'],
    ['workers', '工作会话名称（每行一个）', 'long'],
  ], async data => {
    const workers = data.workers.split(/\r?\n/).map(name => name.trim()).filter(Boolean);
    if (!workers.length) throw new Error('至少填写一个工作会话名称');
    const sessions = [
      { kind: 'master', name: data.master },
      ...workers.map(name => ({ kind: 'worker', name })),
    ];
    const result = await call('mwInviteAgent', {
      id: app.current.id,
      agent: data.agent,
      sessions,
    });
    return {
      ...result,
      prompt: invitePrompt({ ...result, agent: data.agent, sessions }),
    };
  }, {
    values: { master: '项目管理', workers: '工作' },
    submitLabel: '生成并复制邀请',
    afterSubmit: result => showInvite({
      title: 'Agent 接入包邀请已生成',
      prompt: result.prompt,
    }, 'Agent 接入包接入指令（含邀请码）已复制，15 分钟有效，直接粘贴给 Codex 即可。'),
  });

  const copyInboxPrompt = (agent, members) => run(async () => {
    await call('mwCopyMessage', inboxPrompt({ agent, sessions: members }));
    notify('收件箱轮询指令已复制，粘贴给该 Agent 当前会话即可主动收取消息。');
  });

  const controls = make('div', '', 'actions');
  controls.append(
    btn('邀请总调度', inviteDispatcher),
    btn('邀请 Agent 自注册', inviteAgent),
    btn('＋ 登记总调度', () => register('dispatcher')),
    btn('＋ 登记项目管理会话', () => register('master')),
    btn('＋ 登记 Worker', () => register('worker')),
    refreshButton(),
  );
  head.append(make('h2', 'Agent 团队'), controls);
  box.append(head, make('p', '项目总调度 → Agent 管理会话 → 工作会话：拆解需求、派发 WP、跨会话交接，并由 WP 负责人验收。', 'muted'));

  let bridgeState = { running: false, active: [], receipts: [] };
  const receiptHosts = new Map();
  const bindingHosts = new Map();
  const bindingSignatures = new Map();
  const receiptSignatures = new Map();
  let bridgeBadge;
  let bridgeStart;
  let bridgeStop;
  let refreshBridge = async () => {};

  const renderReceipt = (sessionId, host) => {
    const row = bridgeState.receipts?.find(item => item.session === sessionId);
    const failed = Number(row?.failed || 0);
    const running = Number(row?.running || 0);
    const queued = Number(row?.queued || 0);
    const signature = [failed, running, queued, row?.lastError || ''].join('|');
    if (receiptSignatures.get(sessionId) === signature) return;
    receiptSignatures.set(sessionId, signature);
    host.replaceChildren();
    host.hidden = !(failed || running || queued);
    host.classList.toggle('is-failed', failed > 0);
    if (failed) {
      const text = make('span', '桥接失败（' + failed + '）：' + (row.lastError || 'CLI 执行失败'), 'mw-bridge-receipt-text');
      text.title = row.lastError || '';
      const retry = btn('重试', () => run(async () => {
        await call('mwBridgeRetry', { id: app.current.id, session: sessionId });
        notify('已重新排入桥接队列，等待处理');
        await refreshBridge();
      }));
      retry.className = 'mw-bridge-retry';
      host.append(text, retry);
      if (/占用写锁|active writer/i.test(row.lastError || '')) {
        const rebindAuto = btn('改绑 auto 新线程重试', () => run(async () => {
          const rows = await call('mwCliBindings', { id: app.current.id });
          const binding = (rows || []).find(item => item.session === sessionId);
          if (!binding) throw new Error('未找到该会话的 CLI 绑定，请先编辑绑定');
          // 直接覆盖绑定为 auto（bindCli upsert 保留回执），不用 unbindCli 避免删除失败回执导致 seq<=after 的消息漏发
          await call('mwBindCli', { id: app.current.id, session: sessionId, adapter: binding.adapter || 'codex', cliSession: 'auto', workdir: binding.workdir });
          await call('mwBridgeRetry', { id: app.current.id, session: sessionId });
          notify(bridgeState.running
            ? '已改绑为 auto 独立线程并重新排入失败消息，稍后自动新建 AH 独立线程收发'
            : '已改绑 auto 并重新排入失败消息；桥接当前未启动，请点击「启动桥接」');
          await refreshBridge();
        }));
        rebindAuto.type = 'button';
        rebindAuto.className = 'mw-bridge-rebind-auto';
        rebindAuto.title = '不解除绑定、不清空回执：直接将该会话绑定改为 auto 新建独立 Codex 线程，并重发本机所有失败回执';
        host.append(rebindAuto);
      }
    } else if (running) {
      host.append(make('span', 'CLI 正在处理消息…', 'mw-bridge-receipt-text'));
    } else if (queued) {
      host.append(make('span', '等待桥接处理 ' + queued + ' 条消息', 'mw-bridge-receipt-text'));
    }
  };

  const applyBridgeState = next => {
    bridgeState = next ?? { running: false, active: [], receipts: [] };
    const activeCount = bridgeState.active?.length || 0;
    if (bridgeBadge) {
      bridgeBadge.textContent = bridgeState.running
        ? (activeCount ? '运行中 · 处理 ' + activeCount + ' 个会话' : '运行中')
        : '未启动';
      bridgeBadge.classList.toggle('is-on', Boolean(bridgeState.running));
    }
    if (bridgeStart) bridgeStart.disabled = Boolean(bridgeState.running);
    if (bridgeStop) bridgeStop.disabled = !bridgeState.running;
    for (const [sessionId, host] of receiptHosts) renderReceipt(sessionId, host);
  };

  refreshBridge = async () => {
    try {
      const next = await call('mwBridgeStatus', { id: app.current.id });
      if (box.isConnected) applyBridgeState(next);
      const rows = await call('mwCliBindings', { id: app.current.id });
      if (box.isConnected && !$('mwDialog')?.open) {
        app.current.cliBindings = rows;
        for (const [memberId, host] of bindingHosts) {
          const member = app.current.sessions.find(item => item.id === memberId);
          if (member) drawBindingRow(member, host);
        }
      }
    } catch {}
  };

  const attachCliOptions = (adapter, formRoot) => {
    const input = formRoot.querySelector('[name=cliSession]');
    const select = formRoot.querySelector('[name=adapter]');
    if (!input) return;
    let list = formRoot.querySelector('#mwCliSessionOptions');
    if (!list) {
      list = make('datalist');
      list.id = 'mwCliSessionOptions';
      input.after(list);
    }
    input.setAttribute('list', 'mwCliSessionOptions');
    input.placeholder = 'auto 自动新建（推荐），或填未在 Codex 桌面打开的旧会话 ID';
    const fill = async kind => {
      list.replaceChildren();
      list.append(Object.assign(make('option', '自动新建独立会话（首条消息后写入真实 ID）'), { value: 'auto' }));
      try {
        const rows = await call('mwCliSessions', { adapter: kind });
        if (!input.isConnected) return;
        for (const row of rows) {
          const label = (row.title || row.cliSession) + ' · ' + String(row.cliSession).slice(0, 8) + '…';
          const option = make('option', label);
          option.value = row.cliSession;
          option.label = label;
          list.append(option);
        }
      } catch {}
    };
    fill(adapter);
    if (select) select.addEventListener('change', () => fill(select.value));
  };

  const bindDialog = (member, binding) => {
    const defaultAdapter = binding?.adapter ?? (/豆包|doubao/i.test(member.agent || '') ? 'doubao' : 'codex');
    fields('绑定 CLI 会话 · ' + member.name, [
      ['adapter', 'CLI 类型', [['codex', 'Codex'], ['doubao', '豆包']]],
      ['cliSession', 'CLI 会话 ID（下拉可选本机旧会话，或填 auto 自动新建）'],
      ['workdir', 'CLI 工作目录', 'dir'],
    ], async data => {
      await update('mwBindCli', { session: member.id, ...data });
      notify('已绑定 ' + member.name + ' 的 CLI 会话');
    }, {
      values: {
        adapter: defaultAdapter,
        cliSession: binding?.cliSession ?? 'auto',
        workdir: binding?.workdir ?? app.current.root ?? '',
      },
      submitLabel: '保存绑定',
    });
    attachCliOptions(defaultAdapter, $('mwForm'));
  };

  const bridgeInfo = make('div', '', 'mw-bridge-info');
  bridgeInfo.append(
    make('h3', '本机 CLI 桥接'),
    make('p', '启动后轮询本机 Hub，把绑定会话收到的新线程消息和点对点消息交给 Codex / 豆包并回写。Codex 默认通过 app-server 收发：auto 新建的会话以「AH · 会话名」自动出现在 Codex 桌面侧边栏，每轮结束自动释放写锁；若手动绑定的旧会话正被 Codex 桌面打开，仅切走标签页不会释放写锁，需关闭该标签页并稍候几秒再重试，或点失败提示旁的「改绑 auto 新线程重试」直接新建独立线程（请勿用解绑替代，解绑会清空失败回执）。仅处理启动后的新消息；同一会话串行执行，可随时停止。', 'muted'),
  );
  bridgeBadge = make('span', '未启动', 'badge mw-bridge-badge');
  const autoToggleInput = make('input');
  autoToggleInput.type = 'checkbox';
  autoToggleInput.className = 'mw-bridge-auto-toggle-input';
  autoToggleInput.checked = localStorage.getItem('mw.bridgeAutoBindAll') !== '0';
  autoToggleInput.addEventListener('change', () => {
    localStorage.setItem('mw.bridgeAutoBindAll', autoToggleInput.checked ? '1' : '0');
  });
  bridgeStart = btn('启动桥接', () => run(async () => {
    if (autoToggleInput.checked) {
      app.current = await call('mwBindAllCli', { id: app.current.id, adapter: 'auto', mode: 'fill', workdir: app.current.root || undefined, preferNewCodex: true });
    }
    applyBridgeState(await call('mwBridgeStart'));
    notify('CLI 桥接已启动，仅处理启动后的新消息。');
    render();
  }));
  bridgeStop = btn('停止桥接', () => run(async () => {
    applyBridgeState(await call('mwBridgeStop'));
    notify('CLI 桥接已停止。');
    await refreshBridge();
  }));
  bridgeStop.disabled = true;
  const bridgeBindAll = btn('默认绑定全部会话', () => {
    fields('默认绑定全部会话', [
      ['adapter', 'CLI 类型匹配', [['auto', '跟随会话 Agent（豆包用豆包，其余用 Codex）'], ['codex', '全部 Codex'], ['doubao', '全部豆包']]],
      ['mode', '绑定范围', [['fill', '只补齐未绑定会话'], ['overwrite', '覆盖并重新匹配全部会话']]],
      ['preferNewCodex', 'Codex 会话来源', [['1', '优先新建独立线程（推荐，显示在 Codex 桌面侧边栏）'], ['0', '优先匹配本机旧会话（需未在 Codex 桌面打开）']]],
      ['workdir', 'CLI 工作目录', 'dir'],
    ], async data => {
      app.current = await call('mwBindAllCli', { id: app.current.id, ...data, preferNewCodex: data.preferNewCodex === '1' });
      render();
      notify('已更新全部会话的 CLI 绑定；Codex 新线程将在首次收发后以「AH · 会话名」显示在 Codex 桌面。');
    }, {
      values: { adapter: 'auto', mode: 'fill', preferNewCodex: '1', workdir: app.current.root ?? '' },
      submitLabel: '默认绑定全部会话',
    });
  });
  const autoToggle = make('label', '启动时默认绑定全部', 'mw-bridge-auto-toggle');
  autoToggle.title = '启动桥接前自动补齐未绑定会话（Codex 默认新建独立线程，豆包优先匹配旧会话）';
  autoToggle.prepend(autoToggleInput);
  const bridgeActions = make('div', '', 'actions mw-bridge-actions');
  bridgeActions.append(bridgeBadge, bridgeStart, bridgeStop, bridgeBindAll, autoToggle);
  const bridgeBar = make('section', '', 'mw-bridge-bar');
  bridgeBar.setAttribute('aria-label', '本机 CLI 桥接');
  bridgeBar.append(bridgeInfo, bridgeActions);
  const localAgentBadge = make('span', '自动接入：读取中', 'badge mw-local-agent-badge');
  const localAgentDetected = make('p', '正在探测本机智能体…', 'mw-local-agent-detected muted');
  const localAgentReport = make('span', lastLocalAgentReportText, 'mw-local-agent-report');
  const localAutoInput = make('input');
  localAutoInput.type = 'checkbox';
  localAutoInput.className = 'mw-local-agent-auto-input';
  localAutoInput.checked = true;
  const applyLocalAgentScan = state => {
    if (!state) return;
    localAutoInput.checked = Boolean(state.enabled);
    localAgentBadge.textContent = '自动接入：' + (state.enabled ? '开启' : '关闭');
    localAgentBadge.classList.toggle('is-on', Boolean(state.enabled));
    const rows = (state.localAgents || []).filter(item => item.available);
    const found = rows.map(item => item.kindLabel + (item.autoSupported ? '（支持自动接入）' : '（暂不支持桥接自动接入）'));
    localAgentDetected.textContent = found.length
      ? '本机检测到：' + found.join('、') + '。未自动唤醒任何客户端。'
      : '未检测到可桥接的本机智能体 CLI（Codex / 豆包）；如刚安装可点右侧立即扫描。';
  };
  localAutoInput.addEventListener('change', () => run(async () => {
    const state = await call('mwLocalAgentAuto', { enabled: localAutoInput.checked });
    localAgentBadge.textContent = '自动接入：' + (state.enabled ? '开启' : '关闭');
    localAgentBadge.classList.toggle('is-on', Boolean(state.enabled));
    notify(state.enabled ? '已开启本机智能体自动接入：启动或新建项目集时自动查找并接入。' : '已关闭自动接入；已有会话和绑定保持不变，也可随时点「立即扫描并接入」。');
  }));
  const localAgentScanBtn = btn('立即扫描并接入', () => run(async () => {
    const result = await call('mwLocalAgentOnboard', { id: app.current.id });
    lastLocalAgentReportText = formatLocalAgentReport(result.report);
    const scanState = await call('mwLocalAgentScan');
    applyLocalAgentScan(scanState);
    if (result.snapshot) app.current = result.snapshot;
    render();
    notify(lastLocalAgentReportText);
  }));
  localAgentScanBtn.className = 'mw-local-agent-scan-btn';
  const localToggleLabel = make('label', '启动/新建项目集自动接入', 'mw-local-agent-toggle');
  localToggleLabel.prepend(localAutoInput);
  const localActions = make('div', '', 'actions mw-local-agent-actions');
  localActions.append(localAgentBadge, localAgentScanBtn, localToggleLabel, localAgentReport);
  const localAgentBar = make('section', '', 'mw-local-agent-bar');
  localAgentBar.setAttribute('aria-label', '本机智能体自动接入');
  const localInfo = make('div', '', 'mw-local-agent-info');
  localInfo.append(
    make('h3', '本机智能体自动接入'),
    make('p', '默认开启：自动探测本机已安装的 Codex、豆包 CLI，按标准接入包（1 个管理会话 + 1 个工作会话）登记进当前项目集并绑定 auto 独立新会话（不抢占 Codex 桌面写锁）。已有同名分组不重复创建，也不覆盖手动绑定；手动删过的分组不会在重启时自动复活。', 'muted'),
    localAgentDetected,
  );
  localAgentBar.append(localInfo, localActions);
  box.append(localAgentBar);
  queueMicrotask(() => {
    if (box.isConnected) call('mwLocalAgentScan').then(applyLocalAgentScan).catch(() => {});
  });

  box.append(bridgeBar);

  queueMicrotask(() => {
    if (!box.isConnected) return;
    refreshBridge();
    const timer = setInterval(() => {
      if (!box.isConnected) {
        clearInterval(timer);
        return;
      }
      refreshBridge();
    }, 1500);
  });

  if (!app.current.sessions.length) {
    box.append(make('p', '暂未登记会话。可以先邀请或登记项目总调度，再为各 Agent 配置管理会话和工作会话。', 'muted'));
  }

  const card = member => {
    const count = app.current.wp.filter(w => w.owner === member.id && w.state !== 'done').length;
    const pending = app.current.wp.filter(w => w.target === member.id && w.state === 'handoff').length;
    const button = btn(roleLabel(member.kind) + ' · ' + member.name, () => {
      app.filter = member.id;
      app.selected = null;
      app.page = 'board';
      render();
    });
    button.className = 'mw-session';
    button.setAttribute('aria-pressed', String(app.filter === member.id));
    button.append(make('small', member.agent + ' · ' + count + ' 项在手' + (pending ? ' · ' + pending + ' 项待接手' : '')));

    const node = make('div', '', 'mw-node');
    const actions = make('div', '', 'actions mw-node-actions');
    actions.append(
      btn('与我对话', () => openChat(null, member.id)),
      btn('编辑会话', () => fields('编辑会话', [
        ['name', '会话名'],
        ['agent', '所在 Agent（修改后会移动到对应组）'],
      ], data => update('mwEditSession', { session: member.id, ...data }), { values: member, submitLabel: '保存' })),
    );
    actions.append(btn('复制会话 ID', () => run(async () => {
      await call('mwCopyMessage', member.id);
      notify('已复制会话 ID（不是凭据）。');
    })));

    const teamManagers = masters().filter(manager => sameTeam(member, manager));
    if (member.kind === 'worker' && teamManagers.length) {
      actions.append(btn('与本 Agent 管理者对话', () => {
        if (teamManagers.length === 1) openChat(member.id, teamManagers[0].id);
        else fields('选择负责会话', [['manager', '管理会话', pickManager(teamManagers)]], async data => {
          $('mwDialog').close();
          openChat(member.id, data.manager);
        });
      }));
    }
    if (app.current.paired.includes(member.id)) {
      actions.append(btn('断开 Agent 接入', () => fields('撤销 ' + member.name + ' 的自注册凭据', [], () => update('mwRevokePair', { session: member.id }), { submitLabel: '撤销凭据' })));
    }

    const bindingRow = make('div', '', 'mw-cli-binding');
    bindingRow.dataset.session = member.id;
    bindingHosts.set(member.id, bindingRow);
    drawBindingRow(member, bindingRow);
    const receiptHost = make('div', '', 'mw-bridge-receipt');
    receiptHost.hidden = true;
    receiptHosts.set(member.id, receiptHost);
    node.append(button, actions, bindingRow, receiptHost);
    return node;
  };

  function drawBindingRow(member, bindingRow) {
    const binding = (app.current.cliBindings ?? []).find(item => item.session === member.id);
    const signature = binding ? [binding.adapter, binding.cliSession, binding.workdir].join('|') : '';
    if (bindingSignatures.get(member.id) === signature && bindingRow.children.length) return;
    bindingSignatures.set(member.id, signature);
    bindingRow.replaceChildren();
    if (binding) {
      bindingRow.append(make('span', 'CLI：' + (binding.adapter === 'codex' ? 'Codex' : '豆包') + ' · 会话 ' + (binding.cliSession === 'auto' ? '自动新建独立会话' : binding.cliSession) + ' · 目录 ' + binding.workdir, 'mw-cli-binding-text'));
      bindingRow.append(btn('编辑绑定', () => bindDialog(member, binding)));
      bindingRow.append(btn('解除绑定', () => fields('解除 ' + member.name + ' 的 CLI 绑定', [], () => update('mwUnbindCli', { session: member.id }), { submitLabel: '解除绑定' })));
    } else {
      bindingRow.append(make('span', '未绑定 CLI 会话', 'mw-cli-binding-text is-empty'));
      bindingRow.append(btn('绑定 CLI', () => bindDialog(member)));
    }
  }

  const dispatchers = app.current.sessions.filter(member => member.kind === 'dispatcher');
  const staff = app.current.sessions.filter(member => member.kind !== 'dispatcher');

  const command = make('section', '', 'mw-command');
  const commandHead = make('div', '', 'mw-team-head');
  const commandMeta = make('div', '', 'mw-team-meta');
  commandMeta.append(make('span', dispatchers.length ? '1 个会话' : '待登记', 'mw-team-count'));
  if (dispatchers.length) commandMeta.append(btn('复制收件指令', () => copyInboxPrompt(dispatchers[0].agent, dispatchers)));
  commandHead.append(make('h3', '项目总调度'), commandMeta);
  command.append(
    commandHead,
    make('p', '接收需求、拆解方案并协调各 Agent 管理会话；每个项目集仅保留一个总调度会话。', 'muted'),
  );
  const dispatcherLane = make('div', '', 'mw-dispatcher');
  if (dispatchers.length) dispatcherLane.append(...dispatchers.map(card));
  else dispatcherLane.append(make('p', '尚未登记总调度。可点击「邀请总调度」或将总调度接入本机。', 'muted'));
  command.append(dispatcherLane);
  if (dispatchers.length && staff.length) command.append(make('p', '↓  拆解、派发与验收协调', 'mw-flow'));
  box.append(command);

  const teams = new Map();
  for (const member of staff) {
    const key = agentKey(member.agent);
    if (!teams.has(key)) teams.set(key, []);
    teams.get(key).push(member);
  }
  for (const members of teams.values()) {
    const team = make('div', '', 'mw-team');
    const leads = members.filter(member => member.kind === 'master');
    const workers = members.filter(member => member.kind === 'worker');
    const teamHead = make('div', '', 'mw-team-head');
    const teamMeta = make('div', '', 'mw-team-meta');
    teamMeta.append(
      make('span', leads.length + ' 管理会话 · ' + workers.length + ' 工作会话', 'mw-team-count'),
      btn('复制收件指令', () => copyInboxPrompt(members[0].agent, members)),
    );
    teamHead.append(make('h3', members[0].agent), teamMeta);
    team.append(teamHead, make('p', '管理会话', 'muted'));
    const primary = make('div', '', 'mw-master');
    primary.append(...leads.map(card));
    if (!leads.length) primary.append(make('p', '本 Agent 尚未登记项目管理会话。', 'muted'));
    team.append(primary, make('p', '↓  分工、协调与进度反馈', 'mw-flow'), make('p', '工作会话', 'muted'));
    const lane = make('div', '', 'mw-workers');
    lane.append(...workers.map(card));
    if (!workers.length) lane.append(make('p', '暂无工作会话，管理会话也可执行 WP。', 'muted'));
    team.append(lane);
    box.append(team);
  }

  const handoffs = app.current.wp.filter(w => w.state === 'handoff');
  if (handoffs.length) {
    const links = make('div', '', 'actions mw-handoffs');
    links.append(make('span', '待接手'));
    for (const workPackage of handoffs) {
      links.append(btn(
        session(workPackage.owner).name + ' → ' + session(workPackage.target).name + ' · ' + workPackage.title,
        () => {
          app.filter = null;
          app.selected = workPackage.id;
          app.page = 'plan';
          render();
        },
      ));
    }
    box.append(links);
  }
  return box;
}

