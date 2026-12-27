import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function safeJoin(rel) {
  const resolved = path.resolve(publicDir, '.' + rel);
  return resolved.startsWith(publicDir + path.sep) || resolved === publicDir ? resolved : null;
}

export function createPortalServer() {
  return http.createServer((req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      let pathname = decodeURIComponent(url.pathname);
      // 支持以 /portal/ 前缀本地模拟线上挂载，也支持直接根路径挂载
      const isPortalPrefix = pathname === '/portal' || pathname.startsWith('/portal/');
      const base = isPortalPrefix ? '/portal/' : '/';
      if (isPortalPrefix) pathname = pathname.slice('/portal'.length) || '/';

      let filePath = safeJoin(pathname);
      if (filePath && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
          'content-type': MIME[ext] || 'application/octet-stream',
          'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=60',
        });
        fs.createReadStream(filePath).pipe(res);
        return;
      }

      if (path.extname(pathname)) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('404 Not Found');
        return;
      }

      // History API SPA fallback：非静态资源路径统一回退入口 HTML（前端自动识别挂载前缀）
      const htmlFile = path.join(publicDir, 'index.html');
      const html = fs.readFileSync(htmlFile, 'utf8');
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache' });
      res.end(html);
    } catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Internal Server Error');
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const idx = args.indexOf('--port');
  const port = Number(process.env.PORT || (idx >= 0 ? args[idx + 1] : 5173));
  const host = process.env.HOST || '127.0.0.1';
  const server = createPortalServer();
  server.on('error', err => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[portal] 端口 ${port} 已被占用。按本地预览规范默认使用 5173，请先释放 5173 或用 PORT 指定其他端口。`);
    } else {
      console.error(err);
    }
    process.exit(1);
  });
  server.listen(port, host, () => {
    console.log(`[portal] 门户已启动: http://${host}:${port}/`);
    console.log(`[portal] 线上前缀模拟: http://${host}:${port}/portal/agenthub`);
  });
}
