import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import zlib from 'node:zlib';
import { detectLocalInboundProxy, httpError } from './fs-utils.mjs';

const MAX_SUB_BYTES = 12 * 1024 * 1024;
const hostname = url => url.hostname.replace(/^\[|\]$/g, '');
const client = url => url.protocol === 'https:' ? https : http;
const port = url => Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
const ok = response => response.status >= 200 && response.status < 300;

function parseUrl(input, proxy = false) {
  try {
    const url = new URL(input);
    if (url.hostname && ['http:', 'https:'].includes(url.protocol)) {
      url.hash = '';
      return url;
    }
  } catch { /* 不回显订阅或代理凭据 */ }
  throw httpError(400, proxy ? '仅支持 HTTP/HTTPS 代理，不能使用 SOCKS 入站' : '无效的 HTTP/HTTPS 订阅地址');
}

function request(options, transport, signal) {
  return new Promise((resolve, reject) => {
    const req = transport.request({ ...options, signal }, resolve);
    req.on('error', reject);
    req.end();
  });
}

function tunnel(target, proxy, headers, signal) {
  return new Promise((resolve, reject) => {
    const authority = `${target.hostname}:${port(target)}`;
    const req = client(proxy).request({
      hostname: hostname(proxy), port: port(proxy), agent: false,
      method: 'CONNECT', path: authority, headers: { ...headers, Host: authority }, signal
    });
    req.on('error', reject);
    req.once('connect', (response, socket, head) => {
      if (response.statusCode !== 200 || signal.aborted) {
        socket.destroy();
        reject(new Error('CONNECT failed'));
        return;
      }
      socket.on('error', reject);
      if (head.length) socket.unshift(head);
      resolve(socket);
    });
    req.end();
  });
}

async function collect(response) {
  const result = { status: response.statusCode, headers: response.headers, text: '' };
  if (!ok(result)) { response.destroy(); return result; }
  const chunks = [];
  let total = 0;
  for await (const chunk of response) {
    total += chunk.length;
    if (total > MAX_SUB_BYTES) throw httpError(413, '订阅响应体积超过 12 MiB');
    chunks.push(chunk);
  }
  let bytes = Buffer.concat(chunks);
  const encoding = response.headers['content-encoding'];
  const inflate = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync };
  if (Object.hasOwn(inflate, encoding)) bytes = inflate[encoding](bytes, { maxOutputLength: MAX_SUB_BYTES });
  result.text = bytes.toString('utf8');
  return result;
}

async function fetchOnce(target, proxy, signal) {
  const options = {
    hostname: hostname(target), port: port(target), path: target.pathname + target.search, agent: false,
    headers: { Host: target.host, 'User-Agent': 'sing-box/1.15.0 (sb-edit)' }
  };
  if (!proxy) return collect(await request(options, client(target), signal));

  const headers = {};
  if (proxy.username) {
    const auth = decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password);
    headers['Proxy-Authorization'] = 'Basic ' + Buffer.from(auth).toString('base64');
  }
  if (target.protocol === 'http:') {
    return collect(await request({
      hostname: hostname(proxy), port: port(proxy), agent: false, path: target.href,
      headers: { ...options.headers, ...headers }
    }, client(proxy), signal));
  }

  const socket = await tunnel(target, proxy, headers, signal);
  const agent = new https.Agent({ keepAlive: false });
  // agent:false 会另建连接。专用 Agent 只可使用这一次 CONNECT 成功的 socket。
  agent.createConnection = () => {
    const host = hostname(target);
    return tls.connect({ socket, host, servername: net.isIP(host) ? undefined : host, signal });
  };
  try {
    signal.throwIfAborted();
    return await collect(await request({ ...options, agent }, https, signal));
  } finally {
    agent.destroy();
    socket.destroy();
  }
}

async function follow(url, proxy, signal) {
  for (let hop = 0; hop <= 5; hop++) {
    signal.throwIfAborted();
    const resp = await fetchOnce(url, proxy, signal);
    if (![301, 302, 303, 307, 308].includes(resp.status) || !resp.headers.location) return resp;
    url = parseUrl(new URL(resp.headers.location, url).href);
  }
  throw new Error('Too many redirects');
}

export async function fetchSubWithFallback(input, rawProxy, workDir, isRunning, opts = {}) {
  const spec = String(rawProxy || '').trim();
  const target = parseUrl(input);
  const auto = spec.toLowerCase() === 'auto';
  const local = !spec || auto ? detectLocalInboundProxy(workDir, opts.configFile) : '';
  if (auto && !local) throw httpError(400, '未发现可用的 mixed/HTTP 入站，便携版不支持 SOCKS 代理');
  const proxy = auto ? local : spec.toLowerCase() === 'direct' ? '' : spec;
  const controller = new AbortController();
  const { signal } = controller;
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(httpError(504, '订阅请求超时'));
      controller.abort();
    }, opts.timeoutMs ?? 25000);
  });
  async function run() {
    if (proxy) return follow(target, parseUrl(proxy, true), signal);
    let direct, failure;
    try {
      direct = await follow(target, null, signal);
      if (ok(direct)) return direct;
    } catch (err) {
      if (err.statusCode === 413) throw err;
      failure = err;
    }
    if (!signal.aborted && local && await isRunning()) {
      try {
        const retry = await follow(target, parseUrl(local, true), signal);
        if (ok(retry)) return retry;
      } catch { /* 与 Go 一致，回退也失败时保留首次失败 */ }
    }
    if (failure) throw failure;
    return direct;
  }
  try { return await Promise.race([run(), deadline]); }
  catch (error) { throw error.statusCode ? error : httpError(502, '拉取失败，请检查网络、上游或代理'); }
  finally { clearTimeout(timer); }
}
