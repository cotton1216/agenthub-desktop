/**
 * 云端变更事件 SSE 客户端（桌面主进程使用，Node 22 全局 fetch + ReadableStream）。
 *
 * 连接 GET {server}/cloud/v1/events（Authorization: Bearer 令牌，不把令牌放进 URL），
 * 解析 `event: sync` 帧并回调 onEvent；服务端 25s 心跳，本端 45s 收不到任何字节则
 * 主动断开重连。断线采用指数退避（1s→30s，带抖动），stop() 后不再重连。
 * 轮询同步仍然保留，作为 SSE 不可用（代理缓冲/网络受限）时的兜底。
 */
export function createCloudEventsClient({
  baseUrl = '',
  getToken = () => '',
  onEvent = () => {},
  onStateChange = () => {},
  fetchImpl = globalThis.fetch,
  reconnectBaseMs = 1_000,
  reconnectMaxMs = 30_000,
  jitterMs = 300,
  heartbeatTimeoutMs = 45_000,
  log = () => {},
} = {}) {
  let stopped = true;
  let controller = null;
  let reconnectTimer = null;
  let watchdog = null;
  let retry = 0;
  let connected = false;

  function setState(value) {
    if (connected === value) return;
    connected = value;
    try { onStateChange?.(value); } catch {}
  }

  function clearWatchdog() {
    if (watchdog) { clearTimeout(watchdog); watchdog = null; }
  }

  function armWatchdog() {
    clearWatchdog();
    watchdog = setTimeout(() => {
      try { controller?.abort(); } catch {}
    }, heartbeatTimeoutMs);
    watchdog.unref?.();
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer) return;
    const expo = Math.min(reconnectMaxMs, reconnectBaseMs * 2 ** Math.min(retry, 5));
    const delay = expo + Math.floor(Math.random() * Math.max(0, jitterMs));
    retry += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delay);
    reconnectTimer.unref?.();
  }

  /** 解析一个以空行分隔的 SSE 事件块，返回 JSON data 或 null（心跳/注释/坏帧）。 */
  function parseEventChunk(chunk) {
    const dataLines = [];
    for (const rawLine of String(chunk || '').split('\n')) {
      const line = rawLine.replace(/\r$/, '');
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
      // event:/id:/retry: 字段当前无需处理，服务端只发 sync 一种事件
    }
    if (!dataLines.length) return null;
    try {
      return JSON.parse(dataLines.join('\n'));
    } catch {
      return null;
    }
  }

  async function connect() {
    if (stopped) return;
    const token = String(getToken?.() || '').trim();
    if (!token) { scheduleReconnect(); return; }
    const url = String(baseUrl || '').trim().replace(/\/+$/, '') + '/cloud/v1/events';
    controller = new AbortController();
    armWatchdog();
    try {
      const res = await fetchImpl(url, {
        method: 'GET',
        headers: { Authorization: 'Bearer ' + token, Accept: 'text/event-stream' },
        signal: controller.signal,
      });
      if (!res.ok || !res.body) throw new Error('events HTTP ' + res.status);
      retry = 0;
      setState(true);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) break;
        armWatchdog();
        buffer += decoder.decode(value, { stream: true });
        let sep;
        while ((sep = buffer.indexOf('\n\n')) >= 0) {
          const chunk = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          const evt = parseEventChunk(chunk);
          if (evt) {
            try { onEvent?.(evt); } catch (err) { log('事件处理异常', err?.message || err); }
          }
        }
      }
    } catch (err) {
      if (!stopped && err?.name !== 'AbortError') log('云端事件流中断，将自动重连：', err?.message || err);
    } finally {
      clearWatchdog();
      setState(false);
      try { controller?.abort(); } catch {}
      controller = null;
      if (!stopped) scheduleReconnect();
    }
  }

  function start() {
    if (!stopped) return;
    stopped = false;
    retry = 0;
    void connect();
  }

  function stop() {
    stopped = true;
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    clearWatchdog();
    try { controller?.abort(); } catch {}
    controller = null;
    setState(false);
  }

  return { start, stop, get connected() { return connected; } };
}
