# 会话详情打开报 result is not defined（2026-12-27）

## 症状
在桌面端「Agent 会话」页点击左侧任意会话（或点击刷新历史），右侧详情区不显示会话消息，而是显示一个灰色警告框：`result is not defined`。

## 根因
1. `desktop/mw/pages/agent-sessions.mjs` 的 `openSession(id)`（第 374 行）和 `refreshHistory(id)`（第 324 行）在 `detail = await fetchDetailWithTools(id)` 之后写了 `detailWarning = result.warning || '';`。
2. 局部作用域中根本没有名为 `result` 的变量，直接抛出 `ReferenceError: result is not defined`。
3. 该 ReferenceError 被 `openSession` 外层的 `catch (error)` 捕获，执行了 `detail = { error: error.message }`，把已经成功取回的 `detail` 会话正文整体覆盖成了错误对象，最终由详情面板把 `result is not defined` 当错误横幅渲染出来。
4. 存量前端页面缺少针对「点击列表行后详情正文渲染」的自动化测试，导致该回归在单元测试全绿的情况下漏到桌面端；本次在 UI 皮肤精修做真实 Electron CDP 截图验收时当场抓获。

## 改动
- 将上述两处 `detailWarning = result.warning || '';` 精准改为 `detailWarning = detail?.warning || '';`（`fetchDetailWithTools` 返回 `{ session, messages, toolBlocksCount, toolBlocks }`，无 `warning` 时赋空串清除旧提示）。

## 验证
- `npm run build:app` 重新打包通过，全量 `npm test` 163/163 通过。
- 真实 Electron CDP 实测：重载后进入 Agent 会话页点击会话，详情检查 `hasResultErr: false`、`hasMsgItem: true`，消息正文、工具块（开(400)）正常渲染，全过程 `pageerror` 为空（修复前后各留有一张实机截图对比）。

## 风险与回滚
- 仅修正变量引用，无逻辑或接口变更，风险极低。
- 回滚方式：`git revert` 对应提交并执行 `npm run build:app`。
