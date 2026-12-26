import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import tls from 'node:tls';
import { execFileSync } from 'node:child_process';
import { fetchSubWithFallback as pull } from '../sub-fetch.mjs';
import { detectLocalInboundProxy } from '../fs-utils.mjs';
import { workspace, listen } from './fixtures.mjs';

function opensslTool() {
  if (process.env.OPENSSL || process.env.OPENSSL_BIN) return process.env.OPENSSL || process.env.OPENSSL_BIN;
  if (process.platform === 'win32') {
    try {
      const execPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim();
      for (const rel of ['../../../usr/bin/openssl.exe', '../../bin/openssl.exe']) {
        const file = path.resolve(execPath, rel);
        if (fs.existsSync(file)) return file;
      }
    } catch { /* Fall back to PATH without requiring Git. */ }
  }
  return 'openssl';
}

test('A-22 D-P1-01 TLS data traverses CONNECT instead of a second connection', async t => {
  const { dir } = workspace(t);
  // 每次在内存生成独立的测试证书，客户端仅在本用例信任它。
  const pem = execFileSync(opensslTool(), [
    'req', '-new', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=IP:127.0.0.1,IP:::1', '-days', '1', '-keyout', '-', '-out', '-'
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const cert = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/)[0];
  const key = pem.match(/-----BEGIN (?:RSA )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA )?PRIVATE KEY-----/)[0];
  const original = tls.connect;
  tls.connect = (opts, ...args) => original({ ...opts, ca: cert }, ...args);
  t.after(() => { tls.connect = original; });
  const target = https.createServer({ key, cert }, (_, res) => res.end('tunnel'));
  const direct = https.createServer({ key, cert }, (_, res) => res.end('wrong connection'));
  await listen(t, target);
  await listen(t, direct);
  const seen = [];
  const proxy = http.createServer();
  proxy.on('connect', (req, down) => {
    seen.push(req.url);
    const up = net.connect(target.address().port, '127.0.0.1', () => {
      down.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      down.pipe(up);
      up.pipe(down);
    });
    up.on('error', () => down.destroy());
    down.on('close', () => up.destroy());
  });
  const url = await listen(t, proxy);
  const host = '127.0.0.1:' + direct.address().port;
  for (const authority of [host, '[::1]']) {
    const res = await pull('https://' + authority + '/', url, dir, () => false);
    assert.equal(res.text, 'tunnel');
  }
  assert.deepEqual(seen, [host, '[::1]:443']);
});

test('A-23 D-P1-02 HTTP 503 triggers local HTTP fallback', async t => {
  const { dir, put } = workspace(t);
  const target = await listen(t, http.createServer((_, res) => { res.writeHead(503); res.end(); }));
  const proxy = http.createServer((_, res) => res.end('retry'));
  await listen(t, proxy);
  put('sing-box/config.json', JSON.stringify({ inbounds: [{ type: 'mixed', listen_port: proxy.address().port }] }));
  assert.equal((await pull(target, '', dir, () => true)).text, 'retry');
});

test('AS2-P2-07 explicit direct never uses an inbound, including on failure', async t => {
  const { dir, put } = workspace(t);
  let probes = 0, hits = 0;
  const target = await listen(t, http.createServer((req, res) => {
    res.writeHead(req.url === '/' ? 200 : 503);
    res.end('origin');
  }));
  const proxy = http.createServer((_, res) => { hits++; res.end('proxy'); });
  await listen(t, proxy);
  put('sing-box/config.json', JSON.stringify({ inbounds: [{ type: 'mixed', listen_port: proxy.address().port }] }));
  const running = () => { probes++; return true; };
  assert.equal((await pull(target, 'direct', dir, running)).text, 'origin');
  assert.equal((await pull(target + '/fail', ' DiReCt ', dir, running)).status, 503);
  assert.deepEqual([hits, probes], [0, 0]);
});

test('A-24 no SOCKS as HTTP, forced auto must not silently connect directly', async t => {
  const { dir, put } = workspace(t);
  put('sing-box/config.json', '{"inbounds":[{"type":"socks","listen_port":1080}]}');
  assert.equal(detectLocalInboundProxy(dir), '');
  let hits = 0;
  const url = await listen(t, http.createServer((_, res) => { hits++; res.end(); }));
  await assert.rejects(pull(url, 'auto', dir, () => true), { statusCode: 400 });
  assert.equal(hits, 0);
});

test('A-39 IPv6 proxy normalization and default port', async t => {
  const { dir } = workspace(t);
  const request = http.request;
  let options;
  try {
    http.request = opts => { options = opts; throw new Error('injected'); };
    await assert.rejects(pull('https://example.invalid/', 'http://[::1]:80', dir, () => false));
  } finally { http.request = request; }
  assert.equal(options.hostname || options.host, '::1');
  assert.equal(options.port, 80);
  assert.equal(options.path, 'example.invalid:443');
});

test('A-39 one deadline across redirects', async t => {
  const { dir } = workspace(t);
  const url = await listen(t, http.createServer((_, res) => setTimeout(() => {
    res.writeHead(302, { Location: '/redirect' });
    res.end();
  }, 50)));
  await assert.rejects(pull('http://example.invalid/', url, dir, () => false, { timeoutMs: 100 }), { statusCode: 504 });
});
