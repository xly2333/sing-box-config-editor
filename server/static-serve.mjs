import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { DIST_DIR, MAX_BYTES, readText } from './fs-utils.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon'
};

const GZIP_EXT = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest', '.svg']);
const gzCache = new Map();
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer'
};
const ERROR_HEADERS = { ...SECURITY_HEADERS, 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' };

let cacheBytes = 0;

function acceptsGzip(value) {
  let wildcard = false;
  for (const entry of value.toLowerCase().split(',')) {
    const [coding, ...params] = entry.split(';').map(s => s.trim());
    if (coding !== 'gzip' && coding !== '*') continue;
    const q = params.find(s => /^q\s*=/.test(s));
    const weight = q ? Number(q.split('=')[1]) : 1;
    if (coding === 'gzip') return weight > 0 && weight <= 1;
    wildcard = weight > 0 && weight <= 1;
  }
  return wildcard;
}

function compressed(file, { mtimeMs, size }) {
  const cached = gzCache.get(file);
  if (cached?.mtimeMs === mtimeMs && cached.size === size) return cached.body;
  const body = zlib.gzipSync(readText(file), { level: 9 });
  if (cached) cacheBytes -= cached.body.length;
  gzCache.set(file, { mtimeMs, size, body });
  cacheBytes += body.length;
  while (cacheBytes > MAX_BYTES || gzCache.size > 256) {
    const oldest = gzCache.keys().next().value;
    cacheBytes -= gzCache.get(oldest).body.length;
    gzCache.delete(oldest);
  }
  return body;
}

export async function serveStatic(res, pathname, acceptEncoding = '') {
  let decoded = '/';
  try { decoded = decodeURIComponent(pathname || '/'); } catch {
    res.writeHead(400, ERROR_HEADERS); res.end('Bad Request'); return;
  }
  if (decoded.includes('\0') || /(?:^|[/\\])\.\.(?:[/\\]|$)/.test(decoded)) {
    res.writeHead(403, ERROR_HEADERS); res.end('Forbidden'); return;
  }
  const distRoot = path.resolve(DIST_DIR);
  const rel = (decoded === '/' ? '/index.html' : decoded).replace(/^[/\\]+/, '');
  let filePath = path.resolve(distRoot, rel);
  const distPrefix = distRoot.endsWith(path.sep) ? distRoot : distRoot + path.sep;
  if (filePath !== distRoot && !filePath.startsWith(distPrefix)) {
    res.writeHead(403, ERROR_HEADERS); res.end('Forbidden'); return;
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    if (/^assets(?:[\\/]|$)/.test(rel) || /\.(?:m?js|css|map|svg|png|ico|woff2|webmanifest|json)$/i.test(rel)) {
      res.writeHead(404, ERROR_HEADERS); res.end('Not Found'); return;
    }
    filePath = path.join(distRoot, 'index.html');
  }
  if (!fs.existsSync(filePath)) {
    res.writeHead(404, ERROR_HEADERS); res.end('Web UI not built yet. Run: npm run build'); return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const isAsset = filePath.startsWith(path.join(distRoot, 'assets') + path.sep);
  const st = fs.statSync(filePath);
  if (!st.isFile()) { res.writeHead(404, ERROR_HEADERS); res.end(); return; }
  const gzip = GZIP_EXT.has(ext) && st.size >= 1024 && st.size <= MAX_BYTES && acceptsGzip(acceptEncoding);
  const body = gzip ? compressed(filePath, st) : null;
  const stream = gzip ? null : fs.createReadStream(filePath);
  if (stream) {
    await new Promise((resolve, reject) => {
      stream.once('error', reject);
      stream.once('open', resolve);
    });
  }
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': isAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
    'Vary': 'Accept-Encoding',
    ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
    ...SECURITY_HEADERS
  });
  if (body) res.end(body);
  else await pipeline(stream, res);
}
