/**
 * 会话详情快照提交账本（借鉴 Alma threadStateLedger 的凭证式写入思路）。
 *
 * 解决的问题：会话页同时存在「点开/切换会话 openSession」「手动刷新」「refreshLive 实时刷新」
 * 与「4 秒轮询」多条详情拉取路径，旧请求若晚于新请求返回（网络/主进程繁忙乱序），会把屏幕上
 * 更新的消息列表覆盖回旧快照，甚至把上一个会话的内容写进当前已切换的会话。
 *
 * 不变量：只有「属于当前选中会话」且「序号不早于最近一次已提交请求」的快照才允许落屏；
 * 纯读取/手风琴展开等本地补丁不推进账本、不碰消息列表。
 */
export function createDetailSnapshotLedger() {
  let nextSeq = 1;
  let committedSeq = 0;

  function canCommit(token, selectedId) {
    if (!token || !selectedId || token.sessionId !== selectedId) return false;
    return token.seq >= committedSeq;
  }

  return {
    beginRequest(sessionId) {
      return { sessionId, seq: nextSeq++ };
    },
    canCommit,
    commit(token, selectedId) {
      if (!canCommit(token, selectedId)) return false;
      committedSeq = token.seq;
      return true;
    },
    committedSeq() {
      return committedSeq;
    },
  };
}
