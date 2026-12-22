import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { detectLocalInboundProxy } from './fs-utils.mjs';

const MAX_SUB_BYTES = 12 * 1024 * 1024;

function safeDecode(s) {
  if (!s) return '';
  try { return decodeURIComponent(s); } catch { return s; }
}

function collectBounded(resp, resolve, reject) {
  const chunks = [];
  let total = 0;
  let done = false;
  const fail = (err) => { if (!done) { done = true; resp.destroy(); reject(err); } };
  resp.on('data', (c) => {
    total += c.length;
    if (total > MAX_SUB_BYTES) return fail(new Error('订阅响应体积超过 12 MB 上限'));
    chunks.push(c);
  });
  resp.on('error', fail);
  resp.on('end', () => {
    if (!done) {
      done = true;
      resolve({ status: resp.statusCode || 502, headers: resp.headers, text: Buffer.concat(chunks).toString('utf8') });
    }
  });
}

function fetchViaHttpProxyOnce(targetUrl, proxyUrl, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    const tu = new URL(targetUrl);
    const pu = new URL(proxyUrl);
    const proxyPort = Number(pu.port) || 8080;
    const proxyHost = pu.hostname || '127.0.0.1';
    const proxyAuth = pu.username ? `Basic ${Buffer.from(`${safeDecode(pu.username)}:${safeDecode(pu.password)}`).toString('base64')}` : '';

    if (tu.protocol === 'http:') {
      const headers = { Host: tu.host, 'User-Agent': 'sing-box/1.15.0 (sb-edit)' };
      if (proxyAuth) headers['Proxy-Authorization'] = proxyAuth;
      const req = http.request({ host: proxyHost, port: proxyPort, method: 'GET', path: targetUrl, headers, timeout: timeoutMs }, (resp) => {
        collectBounded(resp, resolve, reject);
      });
      req.on('timeout', () => req.destroy(new Error('Proxy request timeout')));
      req.on('error', reject);
      req.end();
      return;
    }

    const connectHeaders = { Host: `${tu.hostname}:${tu.port || 443}` };
    if (proxyAuth) connectHeaders['Proxy-Authorization'] = proxyAuth;
    const connectReq = http.request({
      host: proxyHost, port: proxyPort, method: 'CONNECT',
      path: `${tu.hostname}:${tu.port || 443}`, headers: connectHeaders, timeout: timeoutMs
    });
    connectReq.on('response', (res) => {
      res.resume();
      reject(new Error(`Proxy CONNECT rejected with HTTP ${res.statusCode}`));
    });
    connectReq.on('connect', (res, socket, head) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`Proxy CONNECT HTTP ${res.statusCode}`));
        return;
      }
      if (head && head.length > 0) socket.unshift(head);
      const tlsOpts = { socket };
      if (!net.isIP(tu.hostname)) tlsOpts.servername = tu.hostname;
      const tlsSock = tls.connect(tlsOpts);
      tlsSock.on('error', (err) => { socket.destroy(); reject(err); });
      const req = https.request({
        hostname: tu.hostname, port: tu.port || 443, path: tu.pathname + tu.search, method: 'GET',
        agent: false, headers: { Host: tu.host, 'User-Agent': 'sing-box/1.15.0 (sb-edit)' },
        createConnection: () => tlsSock, timeout: timeoutMs
      }, (resp) => collectBounded(resp, resolve, reject));
      req.on('timeout', () => req.destroy(new Error('HTTPS proxy timeout')));
      req.on('error', reject);
      req.end();
    });
    connectReq.on('timeout', () => connectReq.destroy(new Error('Proxy CONNECT timeout')));
    connectReq.on('error', reject);
    connectReq.end();
  });
}

async function fetchViaHttpProxy(targetUrl, proxyUrl, timeoutMs = 25000, maxRedirects = 5) {
  let cur = targetUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await fetchViaHttpProxyOnce(cur, proxyUrl, timeoutMs);
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location && hop < maxRedirects) {
      cur = new URL(res.headers.location, cur).toString();
      continue;
    }
    return res;
  }
  throw new Error('Too many proxy redirects');
}

export async function fetchSubWithFallback(targetUrl, rawProxyUrl, workDir, isRunningFn) {
  let ps = String(rawProxyUrl || '').trim();
  const autoProxy = detectLocalInboundProxy(workDir);
  if (ps.toLowerCase() === 'auto') ps = autoProxy;

  if (ps) {
    if (!/^http:\/\//i.test(ps)) {
      throw Object.assign(new Error(`Node 便携后端仅支持 http:// 代理通道（收到: ${ps}）`), { statusCode: 400 });
    }
    return fetchViaHttpProxy(targetUrl, ps, 25000);
  }
  try {
    const resp = await fetch(targetUrl, { headers: { 'User-Agent': 'sing-box/1.15.0 (sb-edit)' }, signal: AbortSignal.timeout(25000) });
    const reader = resp.body?.getReader();
    let text = '';
    if (reader) {
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_SUB_BYTES) {
          await reader.cancel().catch(() => {});
          throw new Error('订阅响应体积超过 12 MB 上限');
        }
        chunks.push(Buffer.from(value));
      }
      text = Buffer.concat(chunks).toString('utf8');
    } else {
      text = await resp.text();
    }
    return { status: resp.status, headers: { 'subscription-userinfo': resp.headers.get('subscription-userinfo') || '' }, text };
  } catch (err) {
    if (autoProxy && /^http:\/\//i.test(autoProxy) && (await isRunningFn())) {
      return fetchViaHttpProxy(targetUrl, autoProxy, 25000);
    }
    throw err;
  }
}
