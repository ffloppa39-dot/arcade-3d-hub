import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8080);

const MOUNTS = [
  { prefix: '/autobahn/', dir: path.join(ROOT, 'dist') },
  { prefix: '/kaiko9/', dir: path.join(ROOT, 'kaiko-9-hadal-descent', 'dist') },
  { prefix: '/orbital89/', dir: path.join(ROOT, 'orbital-signal-1989', 'dist') },
  { prefix: '/', dir: path.join(ROOT, 'arcade-hub') },
];

const REDIRECTS = new Set(['/autobahn', '/kaiko9', '/orbital89']);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.glb': 'model/gltf-binary',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

function getLanIps() {
  const ips = [];
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const info of ifaces || []) {
      if (info.family === 'IPv4' && !info.internal) ips.push(info.address);
    }
  }
  return ips;
}

const server = http.createServer((req, res) => {
  const rawUrl = (req.url || '/').split('?')[0];
  let pathname;
  try {
    pathname = decodeURIComponent(rawUrl);
  } catch {
    res.writeHead(400);
    res.end('Bad request');
    return;
  }

  if (REDIRECTS.has(pathname)) {
    res.writeHead(301, { Location: pathname + '/' });
    res.end();
    return;
  }

  const mount = MOUNTS.find((m) => pathname.startsWith(m.prefix));
  if (!mount) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  let rel = pathname.slice(mount.prefix.length);
  if (!rel || rel.endsWith('/')) rel += 'index.html';
  const filePath = path.resolve(mount.dir, rel);
  if (!filePath.startsWith(mount.dir)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    fs.createReadStream(filePath).pipe(res);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n3D Arcade Collection Hub listening:`);
  console.log(`  Local:   http://127.0.0.1:${PORT}/`);
  for (const ip of getLanIps()) {
    console.log(`  Phone:   http://${ip}:${PORT}/`);
  }
  console.log(`  Games:   /autobahn/  |  /kaiko9/  |  /orbital89/\n`);
});
