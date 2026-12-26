import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export function acceptKey(key) {
  return createHash('sha1').update(String(key) + WS_GUID).digest('base64');
}

export function encodeFrame(data, opcode = 1) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len <= 0xffff) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | (opcode & 0x0f);
  return Buffer.concat([header, payload]);
}

/**
 * 轻量 RFC 6455 服务端连接对象（仅处理文本/二进制帧、分片、ping/pong、close）。
 * 客户端（浏览器 / Node 原生 WebSocket）负责发送带掩码的帧。
 */
export class WsPeer extends EventEmitter {
  constructor(socket, { maxPayloadBytes = 16 * 1024 * 1024 } = {}) {
    super();
    this.socket = socket;
    this.maxPayloadBytes = maxPayloadBytes;
    this.readyState = 1; // OPEN
    this.buffer = Buffer.alloc(0);
    this.fragments = null;
    this.fragmentBytes = 0;
    this.closeSent = false;
    this.closeCode = null;
    this.closeTimer = null;
    socket.setNoDelay?.(true);
    socket.on('data', chunk => this.#onData(chunk));
    socket.on('error', () => this.terminate());
    socket.on('end', () => this.terminate());
    socket.on('close', () => this.#finish(1006));
  }

  #fail(code, reason) {
    this.close(code, reason);
  }

  #onData(chunk) {
    if (this.readyState === 3) return;
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    let frame;
    try {
      while ((frame = this.#nextFrame()) !== null) {
        this.#handleFrame(frame);
        if (this.readyState === 3) break;
      }
    } catch (error) {
      this.#fail(error?.closeCode || 1002, error?.message || '协议错误');
    }
  }

  #nextFrame() {
    const buf = this.buffer;
    if (buf.length < 2) return null;
    const b0 = buf[0];
    const b1 = buf[1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    if (!masked) {
      const err = new Error('客户端帧必须带掩码');
      err.closeCode = 1002;
      throw err;
    }
    let len = b1 & 0x7f;
    let offset = 2;
    if (len === 126) {
      if (buf.length < 4) return null;
      len = buf.readUInt16BE(2);
      offset = 4;
    } else if (len === 127) {
      if (buf.length < 10) return null;
      const big = buf.readBigUInt64BE(2);
      if (big > BigInt(this.maxPayloadBytes)) {
        const err = new Error('消息过大');
        err.closeCode = 1009;
        throw err;
      }
      len = Number(big);
      offset = 10;
    }
    if (len > this.maxPayloadBytes) {
      const err = new Error('消息过大');
      err.closeCode = 1009;
      throw err;
    }
    if (buf.length < offset + 4 + len) return null;
    const mask = buf.subarray(offset, offset + 4);
    const raw = Buffer.from(buf.subarray(offset + 4, offset + 4 + len));
    for (let i = 0; i < len; i++) raw[i] ^= mask[i & 3];
    this.buffer = buf.subarray(offset + 4 + len);
    return { fin, opcode, payload: raw };
  }

  #handleFrame(frame) {
    const { fin, opcode, payload } = frame;
    if (opcode === 0x8) {
      let code = 1000;
      try { if (payload.length >= 2) code = payload.readUInt16BE(0); } catch {}
      this.closeCode = code;
      if (!this.closeSent) {
        try { this.socket.write(encodeFrame(payload.subarray(0, 123), 0x8)); this.closeSent = true; } catch {}
      }
      const codeCopy = code;
      this.#finish(codeCopy);
      this.socket.end();
      return;
    }
    if (opcode === 0x9) {
      if (this.readyState === 1) this.socket.write(encodeFrame(payload, 0xa));
      return;
    }
    if (opcode === 0xa) {
      this.emit('pong', payload);
      return;
    }
    if (opcode === 0x1 || opcode === 0x2) {
      if (this.fragments) {
        const err = new Error('非法分片序列');
        err.closeCode = 1002;
        throw err;
      }
      if (fin) {
        this.emit('message', opcode === 0x1 ? payload.toString('utf8') : payload);
      } else {
        this.fragments = [payload];
        this.fragmentBytes = payload.length;
        this.fragmentOpcode = opcode;
      }
      return;
    }
    if (opcode === 0x0) {
      if (!this.fragments) {
        const err = new Error('意外的续帧');
        err.closeCode = 1002;
        throw err;
      }
      this.fragments.push(payload);
      this.fragmentBytes += payload.length;
      if (this.fragmentBytes > this.maxPayloadBytes) {
        const err = new Error('消息过大');
        err.closeCode = 1009;
        throw err;
      }
      if (fin) {
        const full = Buffer.concat(this.fragments);
        const textOp = this.fragmentOpcode === 0x1;
        this.fragments = null;
        this.fragmentBytes = 0;
        this.emit('message', textOp ? full.toString('utf8') : full);
      }
      return;
    }
    const err = new Error('不支持的帧类型');
    err.closeCode = 1002;
    throw err;
  }

  #finish(code) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.closeCode = this.closeCode ?? code;
    this.emit('close', this.closeCode);
  }

  send(data) {
    if (this.readyState !== 1 || !this.socket.writable) return false;
    const text = typeof data === 'string' ? data : JSON.stringify(data);
    if (Buffer.byteLength(text, 'utf8') > this.maxPayloadBytes) {
      throw new Error('发送消息超出大小上限');
    }
    // 防止慢消费导致内存无限增长
    if ((this.socket.writableLength || 0) > this.maxPayloadBytes * 2) {
      this.terminate();
      return false;
    }
    return this.socket.write(encodeFrame(text, 0x1));
  }

  close(code = 1000, reason = '') {
    if (this.readyState === 3) return;
    if (this.closeSent) return;
    this.closeSent = true;
    this.readyState = 2;
    const reasonBuf = Buffer.from(String(reason).slice(0, 60), 'utf8');
    const body = Buffer.alloc(2 + reasonBuf.length);
    body.writeUInt16BE(code, 0);
    reasonBuf.copy(body, 2);
    try { this.socket.write(encodeFrame(body, 0x8)); } catch {}
    this.closeTimer = setTimeout(() => this.terminate(), 3000);
    this.closeTimer.unref?.();
  }

  terminate() {
    this.#finish(1006);
    try { this.socket.destroy(); } catch {}
  }
}

/**
 * 把 WebSocket 升级处理挂到现有 http.Server 的指定路径。
 * options: { path: '/ws' | string[] | (pathname)=>boolean, onConnection(peer, req), verifyUpgrade(req)=>boolean|string }
 */
export function attachWsUpgrade(httpServer, options = {}) {
  const pathOpt = options.path ?? '/ws';
  const matchPath = pathname => {
    if (typeof pathOpt === 'function') return Boolean(pathOpt(pathname));
    if (Array.isArray(pathOpt)) return pathOpt.includes(pathname);
    return pathname === pathOpt;
  };
  const onUpgrade = (req, socket, head) => {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { socket.destroy(); return; }
    if (!matchPath(url.pathname)) return; // 交给其他 upgrade 监听器处理
    const upgradeHeader = String(req.headers.upgrade || '').toLowerCase();
    const key = req.headers['sec-websocket-key'];
    const version = req.headers['sec-websocket-version'];
    if (upgradeHeader !== 'websocket' || version !== '13' || typeof key !== 'string' || !/^[A-Za-z0-9+/=]{22,24}$/.test(key)) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (options.verifyUpgrade) {
      const verdict = options.verifyUpgrade(req);
      if (verdict !== true) {
        const code = typeof verdict === 'number' ? verdict : 403;
        socket.write(`HTTP/1.1 ${code} Forbidden\r\nConnection: close\r\n\r\n`);
        socket.destroy();
        return;
      }
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
    );
    const peer = new WsPeer(socket, { maxPayloadBytes: options.maxPayloadBytes });
    if (head && head.length) socket.emit('data', head); // 交给已监听的 WsPeer 处理
    options.onConnection?.(peer, req);
  };
  httpServer.on('upgrade', onUpgrade);
  return () => httpServer.off('upgrade', onUpgrade);
}
