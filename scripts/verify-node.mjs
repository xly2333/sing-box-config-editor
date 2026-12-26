import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { FIXTURE_CONFIG } from './verify-fixtures.mjs';

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(Number(process.env.SBEDIT_TEST_PORT_BASE || 0), '127.0.0.1', resolve);
  });
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

function request(url, init) {
  return fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(3000) });
}

async function waitForServer(child, url, workDir, version) {
  let failure;
  child.once('error', error => { failure = error; });
  child.once('exit', (code, signal) => { if (code !== null || signal) failure = new Error(`server exited before ready (${code ?? signal})`); });
  for (let i = 0; i < 50; i++) {
    if (failure) throw failure;
    try {
      const response = await request(`${url}/api/env?probe=identity`);
      const env = await response.json();
      if (!response.ok || env.adapter !== 'http' || env.backend !== 'node-portable' || env.version !== version ||
          typeof env.workDir !== 'string' || !path.isAbsolute(env.workDir) || path.resolve(env.workDir) !== path.resolve(workDir)) {
        throw new Error('Unexpected portable server identity');
      }
      if (!failure) return;
    } catch (error) {
      if (error.cause?.code !== 'ECONNREFUSED') throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw failure || new Error('portable server did not become ready with the expected work directory');
}

async function stop(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode) return;
  const closed = new Promise(resolve => child.once('close', resolve));
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
  try {
    child.kill();
    await closed;
  } finally {
    clearTimeout(timer);
  }
}

export async function runNodeSuite(version) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sbedit-verify-node-'));
  let child;
  try {
    const tmpDir = path.join(root, 'work');
    const tmpBox = path.join(root, 'box4');
    fs.mkdirSync(tmpDir);
    fs.writeFileSync(path.join(tmpDir, 'config.json'), FIXTURE_CONFIG, 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'config.json23'), FIXTURE_CONFIG, 'utf8');
    fs.mkdirSync(path.join(tmpBox, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(tmpBox, 'scripts', 'box.tproxy'), 'echo "$1" > action.txt\n');
    fs.writeFileSync(path.join(tmpBox, 'scripts', 'tproxy.conf'), 'PROXY_MODE=0\nPROXY_IPV6=1\nBYPASS_IPv4_LIST="0.0.0.0/8 100.0.0.0/8"\n', 'utf8');
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ['server/server.mjs', '--dir', tmpDir, '--box-root', tmpBox, '--port', String(port)], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.resume();
    child.stderr.resume();
    await waitForServer(child, url, tmpDir, version);
    const cfgs = await (await request(`${url}/api/fs/configs`)).json();
    if (!Array.isArray(cfgs.files) || !cfgs.files.includes('config.json23')) throw new Error('server.mjs /api/fs/configs failed');
    const upd = await (await request(`${url}/api/box4/update`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ PROXY_MODE: 3, BLOCK_QUIC: true }) })).json();
    const envAfter = await (await request(`${url}/api/env`)).json();
    if (!upd.ok || envAfter.box4?.proxyMethod !== 'CORE') throw new Error(`server.mjs /api/box4/update CORE mode failed: ${JSON.stringify(envAfter.box4)}`);
    if (process.platform !== 'win32' && fs.readFileSync(path.join(tmpBox, 'scripts', 'action.txt'), 'utf8').trim() !== 'stop') {
      throw new Error('Core mode failed to stop the fixture proxy');
    }
    const wRes = await (await request(`${url}/api/fs/write`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rel: 'source/block.json', content: '\uFEFF{\r\n  "version": 1,\r\n  "rules": []\r\n}\r\n', backup: false }) })).json();
    const diskBytes = fs.readFileSync(path.join(tmpDir, 'source', 'block.json'));
    if (!wRes.ok || diskBytes.includes(0x0d) || (diskBytes[0] === 0xef && diskBytes[1] === 0xbb)) throw new Error('server.mjs /api/fs/write did not strip BOM/CRLF');
    const travRes = await request(`${url}/..%2fpackage.json`);
    if (travRes.status !== 403) throw new Error(`Expected 403 on encoded static path traversal, got ${travRes.status}`);
    console.log('[5] Node portable API, dynamic port, workdir identity, BOM/CRLF and traversal guards: PASS');
  } finally {
    try {
      await stop(child);
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  await runNodeSuite('v' + pkg.version);
}
