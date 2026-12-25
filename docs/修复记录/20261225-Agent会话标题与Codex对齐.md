# Agent 会话标题与 Codex 列表对齐

## 症状

桌面端「Agent 会话」同步后在 Codex 里看到的会话名称与 Codex 应用列表中的名称不一致：Hub 显示的是会话首条用户消息的截断内容，而 Codex 列表显示的是会话名称（用户重命名或 Codex 自动生成的短标题）。

## 根因

Codex 会话名称并不在 `rollout-*.jsonl` 的对话消息里，而是保存在本机 Codex 状态库 `state_*.sqlite` 的 `threads.name` 列（`threads.rollout_path` 对应会话文件）；没有名称的会话在 `sqlite/codex.db` 的 `local_thread_catalog.display_title` 中有截断后的展示标题。此前 `src/codex-sessions.mjs` 仅从 JSONL 提取首条用户消息作为 `title`，完全没有读取 Codex 状态库，因此只要 Codex 给会话起过名字或用户重命名过，两边就会不同。

## 改动

- `src/codex-sessions.mjs`：新增 `defaultCodexHome` 与 `loadCodexThreadTitles(codexHome)`，只读打开最新 `state_*.sqlite`（按版本号选择）、读取 `threads(name, rollout_path)`；当 `name` 为空时回退只读 `sqlite/codex.db` 的 `local_thread_catalog.display_title`；标题经过 `redactSecrets`、空白折叠和 200 字符截断；数据库缺失、表结构变化或读取失败时安全返回空映射，回退到原有首条消息标题。
- `src/mw/agent-sessions.mjs`：`createAgentSessions` 支持注入 `codexHome`；同步开始时一次性加载标题映射，优先按 `rollout_path` 匹配标题；如果会话文件未变化但 Codex 名称已变化，直接更新已同步会话标题并计入 `sync.renamed`，无需重新解析大文件；文件更新时使用新标题写入。
- `desktop/mw/pages/agent-sessions.mjs`：同步结果提示在存在重命名更新时追加「更新 N 个标题」。
- `checks/smoke/harness.mjs`、`checks/smoke/scenario-project-set.mjs`：桌面冒烟夹具新增临时 `CODEX_HOME/state_5.sqlite`，断言同步后的列表标题优先显示 Codex 名称。
- `test/codex-sessions.test.mjs`、`test/agent-sessions.test.mjs`：覆盖标题优先级、目录展示标题回退、脱敏、文件名不变但 Codex 重命名后同步更新标题。
- `README.md`、`AGENTS.md`：记录标题来源与只读打开 Codex 状态库的约束。

## 验证

- `node --test test/codex-sessions.test.mjs test/agent-sessions.test.mjs`：9 项全部通过。
- `npm test`：全部通过（新增标题对齐测试）。
- `npm run test:desktop`：全部通过，Agent 会话列表显示夹具中 `threads.name` 的「Codex 列表标题样例」，消息正文仍为首条用户消息。

## 风险与回滚

- 读取 Codex 的 `state_*.sqlite` / `sqlite/codex.db` 仅在用户开启同步后发生，且以 `readOnly` 打开；Codex 正在运行时依赖 SQLite 只读并发读取，若数据库被占用或版本结构变化会静默回退到首条用户消息，不影响同步。
- 按 `rollout_path` 匹配；如果 Codex 移动或重命名了会话文件，该会话标题可能暂时回退到首条用户消息，等待状态库路径更新或重新同步。
- 回滚：撤回本次提交即可恢复为首条用户消息标题，不影响已同步的会话与消息数据。