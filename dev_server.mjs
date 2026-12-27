// dev_server.mjs —— 本地静态开发预览服务器（托管 docs/，不依赖第三方包，不影响线上部署）
// 用法：npm run dev（默认端口 8080，可用环境变量 HEX_DEV_PORT 覆盖）
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DOCS_DIR = path.join(HERE, 'docs');
const PORT = Number(process.env.HEX_DEV_PORT || 8080);
const HOST = process.env.HEX_DEV_HOST || '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const server = http.createServer((req, res) => {
  const rawPath = decodeURIComponent((req.url || '/').split('?')[0]);
  const rel = rawPath === '/' ? 'index.html' : rawPath.replace(/^\/+/, '');
  const full = path.resolve(DOCS_DIR, rel);
  if (!full.startsWith(DOCS_DIR + path.sep) && full !== DOCS_DIR) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  let target = full;
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    target = path.join(target, 'index.html');
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }
  const ext = path.extname(target).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(target).pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`[HexArena Local Preview] 正在托管 docs/ 目录（已禁用缓存，改代码刷新即生效）`);
  console.log(`  本机访问：http://127.0.0.1:${PORT}/`);
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const info of list || []) {
      if (info.family === 'IPv4' && !info.internal) {
        console.log(`  手机局域网访问：http://${info.address}:${PORT}/`);
      }
    }
  }
  console.log(`  提示：如需同时在本地测联机房间，另开终端执行 npm start（默认同步启动 5 个玩家 Bot），网页内服务器地址填 ws://127.0.0.1:8787`);
});
