import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-edit-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = rel => path.join(root, rel);
  const read = rel => fs.readFileSync(file(rel), 'utf8');
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(file(rel)), { recursive: true });
    fs.writeFileSync(file(rel), text);
  };
  put('sing-box/config.json', '{}');
  put('scripts/tproxy.conf', 'PROXY_MODE=1\n');
  return { root, file, put, read, dir: file('sing-box') };
}

export async function listen(t, server) {
  const sockets = new Set();
  server.on('connection', s => {
    sockets.add(s);
    s.on('error', () => {});
    s.on('close', () => sockets.delete(s));
  });
  const base = Number(process.env.SBEDIT_TEST_PORT_BASE || 0);
  // A small port pool can immediately reuse an address from the previous test.
  if (base) server.maxRequestsPerSocket = 1;
  for (let i = 0; ; i++) {
    try {
      server.listen(base ? base + i % 5 : 0, '127.0.0.1');
      await once(server, 'listening');
      break;
    } catch (err) {
      if (!base || err.code !== 'EADDRINUSE' || i >= 500) throw err;
      if (i % 5 === 4) await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  t.after(() => new Promise(resolve => {
    for (const s of sockets) s.destroy();
    server.close(resolve);
  }));
  return 'http://127.0.0.1:' + server.address().port;
}

// 用独立的便携包副本提供静态资源，避免触碰开发机上的 dist 或真实配置。
export async function editor(t) {
  const w = workspace(t);
  const src = fileURLToPath(new URL('../', import.meta.url));
  fs.copyFileSync(path.join(src, '..', 'package.json'), w.file('package.json'));
  fs.mkdirSync(w.file('server'));
  for (const name of fs.readdirSync(src)) {
    if (name.endsWith('.mjs') || name.endsWith('.ps1')) fs.copyFileSync(path.join(src, name), w.file('server/' + name));
  }
  const argv = process.argv;
  const original = http.Server.prototype.listen;
  let server;
  try {
    process.argv = [...argv.slice(0, 2), '--dir', w.dir, '--box-root', w.root];
    http.Server.prototype.listen = function () { server = this; return this; };
    await import(pathToFileURL(w.file('server/server.mjs')));
  } finally {
    process.argv = argv;
    http.Server.prototype.listen = original;
  }
  const base = await listen(t, server);
  async function api(route, body, headers = {}) {
    const response = await fetch(base + '/api/' + route, body === undefined ? { headers } : {
      method: 'POST', headers, body: JSON.stringify(body)
    });
    return { ...(await response.json()), status: response.status };
  }
  return { ...w, server, api, base };
}
