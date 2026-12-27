import { Fault } from './store.mjs';

export function faultWithCode(status, code, message) {
  const e = new Fault(status, message);
  e.code = code;
  return e;
}

/** Antumi 风格统一发送契约错误码：会话正忙（未带 queue 或外部锁占用） */
export const chatBusy = message => faultWithCode(409, 'chat-busy', message);

/** 会话停着或未绑定上游 CLI 线程 ID，需先 continue / 新建会话 */
export const chatNotRunning = message => faultWithCode(409, 'chat-not-running', message);
