import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const VERSION = 'v' + JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const HOST = '127.0.0.1';

export const SAMPLE_CONFIG = `{
  "log": { "level": "error", "timestamp": true },
  "experimental": {
    "urltest_unified_delay": true, // 【1.15 新特性】统一测速延迟
    "cache_file": { "enabled": true, "path": "cache.db", "store_fakeip": true, "store_dns": true },
    "clash_api": { "default_mode": "Rule", "external_controller": "0.0.0.0:9090", "external_ui": "zashboard" }
  },
  "services": [{ "type": "api", "listen": "::", "listen_port": 9999, "dashboard": true }],
  "dns": {
    "strategy": "prefer_ipv4", // 【开启 IPv6】
    "servers": [
      { "type": "quic", "tag": "alidns-quic", "server": "223.5.5.5" },
      { "type": "https", "tag": "dnspub-doh", "server": "doh.pub" },
      { "type": "https", "tag": "cf-dot", "detour": "📦 sing-box", "server": "1.1.1.1" },
      { "type": "fakeip", "tag": "fakeip", "inet4_range": "198.18.0.0/15", "inet6_range": "fc00::/18" }
    ],
    "rules": [
      { "rule_set": ["geosite-category-ads-all"], "action": "reject" },
      { "rule_set": ["direct"], "server": "alidns-quic" }, // 【保留DNS内行注释】
      { "rule_set": "cn", "server": "dnspub-doh" },
      { "query_type": ["AAAA"], "action": "predefined", "rcode": "NOERROR" },
      { "server": "fakeip" }
    ],
    "final": "cf-dot",
    "optimistic": { "enabled": true, "timeout": "1h0m0s" }
  },
  "http_clients": [
    { "tag": "default", "version": 2, "detour": "direct" },
    { "tag": "proxy", "version": 2, "detour": "📦 sing-box" },
    { "tag": "provider-dl", "version": 2, "detour": "direct" }
  ],
  "inbounds": [
    {
      "type": "ebpf",
      "tag": "ebpf-in",
      "local": {
        "enabled": true,
        "bypass_exclude": ["100.64.0.0/10", "fd7a:115c:a1e0::/48"]
      }
    },
    {
      "type": "mixed",
      "tag": "mixed-in",
      "listen": "127.0.0.1",
      "listen_port": 7080
    }
  ],
  "outbounds": [
    { "type": "selector", "tag": "📦 sing-box", "outbounds": ["Global-Auto", "HongKong-Auto", "🇸🇬 新加坡内联 01"], "providers": ["R", "R2"] },
    { "type": "selector", "tag": "FINAL", "outbounds": ["📦 sing-box", "direct"] },
    { "type": "direct", "tag": "direct" },
    { "type": "urltest", "tag": "Global-Auto", "providers": ["R"], "interval": "10m", "tolerance": 50 },
    { "type": "urltest", "tag": "HongKong-Auto", "providers": ["R"], "include": "(?i)香港|HK|Hong Kong", "interval": "10m", "tolerance": 50 },
    { "type": "vless", "tag": "🇸🇬 新加坡内联 01", "server": "sg.example.com", "server_port": 443, "uuid": "11111111-1111-1111-1111-111111111111" },
    { "type": "hysteria2", "tag": "🇯🇵 日本内联 02", "server": "jp.example.com", "server_port": 8443, "password": "demo" }
  ],
  "providers": [
    { "type": "local", "tag": "R2", "path": "./source/R2.json" },
    { "type": "remote", "tag": "R", "url": "https://example.com/sub", "path": "./source/R.json", "http_client": "provider-dl" }
  ],
  "route": {
    "default_http_client": "default",
    "rules": [
      { "action": "sniff" }, // 【保留路由内行注释】
      { "ip_version": 6, "action": "reject" },
      { "rule_set": ["proxy", "gfw", "domain-ai"], "outbound": "📦 sing-box" },
      { "ip_cidr": ["198.18.0.0/15", "fc00::/18"], "outbound": "📦 sing-box" },
      { "rule_set": ["geosite-category-ads-all"], "action": "reject" },
      { "rule_set": ["direct"], "outbound": "direct" },
      { "rule_set": ["private", "cn", "cnip"], "outbound": "direct" },
      { "outbound": "📦 sing-box" }
    ],
    "rule_set": [
      { "type": "remote", "tag": ["private", "cn", "cnip"], "url": "https://cdn.jsdelivr.net/gh/DustinWin/ruleset_geodata@sing-box-ruleset/{tag}.srs", "http_client": "default" },
      { "type": "remote", "tag": "geosite-category-ads-all", "url": "https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-category-ads-all.srs", "http_client": "default" },
      { "type": "remote", "tag": "gfw", "url": "https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@sing/geo/geosite/gfw.srs", "http_client": "default" },
      { "type": "remote", "tag": "domain-ai", "url": "https://gh-proxy.com/https://raw.githubusercontent.com/Yuu518/sing-box-rules/rule_set/rule_set_site/category-ai-!cn.srs", "http_client": "default" },
      { "type": "local", "tag": ["block", "direct", "proxy"], "format": "source", "path": "./source/{tag}.json" }
    ],
    "final": "FINAL",
    "find_process": false
  }
}
`;

export const SAMPLE_R = `# upload=1073741824; download=5368709120; total=107374182400; expire=1893456000;
{"outbounds":[{"type":"vless","tag":"🇭🇰 香港 HK 01","server":"hk.example.com","server_port":443},{"type":"anytls","tag":"🇯🇵 日本 JP 01","server":"jp.example.com","server_port":8443}]}
`;

export const SAMPLE_R2 = `{"outbounds":[{"type":"hysteria2","tag":"🇺🇸 美国 US 01","server":"us.example.com","server_port":443}]}
`;

function seed(workDir, boxDir) {
  fs.mkdirSync(workDir);
  fs.writeFileSync(path.join(workDir, 'config.json'), SAMPLE_CONFIG, 'utf8');
  fs.writeFileSync(path.join(workDir, 'config.alt.json'), SAMPLE_CONFIG.replace('"level": "error"', '"level": "info"'), 'utf8');
  fs.mkdirSync(path.join(workDir, 'source'), { recursive: true });
  fs.writeFileSync(path.join(workDir, 'source', 'direct.json'), JSON.stringify({ version: 2, rules: [{ domain_suffix: ['qq.com', 'weixin.qq.com.cn'] }] }, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(workDir, 'source', 'proxy.json'), JSON.stringify({ version: 2, rules: [{ domain_suffix: ['openai.com', 'claude.ai'] }] }, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(workDir, 'source', 'block.json'), JSON.stringify({ version: 2, rules: [{ domain_suffix: ['doubleclick.net'] }] }, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(workDir, 'source', 'R.json'), SAMPLE_R, 'utf8');
  fs.writeFileSync(path.join(workDir, 'source', 'R2.json'), SAMPLE_R2, 'utf8');
  fs.mkdirSync(path.join(workDir, 'log'), { recursive: true });
  fs.writeFileSync(path.join(workDir, 'log', 'sing_e2e.log'), 'INFO[0000] sing-box started\nWARN[0001] sample log line for filter test\nERROR[0002] mock 429 rate-limit test\n', 'utf8');

  fs.mkdirSync(path.join(boxDir, 'scripts'), { recursive: true });
  fs.writeFileSync(
    path.join(boxDir, 'scripts', 'tproxy.conf'),
    'PROXY_MODE=0\nPROXY_IPV6=1\nBLOCK_QUIC=false\nPERFORMANCE_MODE=false\nAPP_PROXY_ENABLE=false\nAPP_PROXY_MODE="blacklist"\nBYPASS_IPv4_LIST="0.0.0.0/8 100.64.0.0/10"\n',
    'utf8'
  );
}

// Register each resource immediately. A failed disposer must never skip the next one.
async function scoped(run) {
  const cleanups = [];
  const errors = [];
  let result;
  try {
    result = await run(fn => cleanups.push(fn));
  } catch (error) {
    errors.push(error);
  } finally {
    for (const cleanup of cleanups.reverse()) {
      try { await cleanup(); } catch (error) { errors.push(error); }
    }
  }
  if (errors.length > 1) throw new AggregateError(errors, 'Verification and cleanup errors');
  if (errors.length) throw errors[0];
  return result;
}

async function freePort() {
  const probe = net.createServer(socket => socket.destroy());
  try {
    probe.listen(0, HOST);
    await once(probe, 'listening');
    return probe.address().port;
  } finally {
    if (probe.listening) await new Promise(resolve => probe.close(resolve));
  }
}

export function checkIdentity(env, { workDir, backend }) {
  if (typeof workDir !== 'string' || !workDir.trim() || !['node-portable', 'sb-edit-go'].includes(backend) ||
      env?.adapter !== 'http' || env.backend !== backend || env.workDir !== workDir || env.version !== VERSION) {
    throw new Error('Unexpected /api/env identity (adapter, backend, workDir or version mismatch)');
  }
}

export async function waitForServer(target, checkAlive) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    checkAlive();
    let response;
    try {
      response = await fetch(target.baseUrl + '/api/env', {
        redirect: 'error', signal: AbortSignal.timeout(2500)
      });
    } catch (error) {
      if (error.cause?.code !== 'ECONNREFUSED') throw error;
      await delay(80);
      continue;
    }
    if (response.status !== 200) throw new Error('Unexpected /api/env HTTP ' + response.status);
    checkIdentity(await response.json(), target);
    checkAlive();
    return;
  }
  throw new Error('Timed out waiting for ' + target.backend);
}

async function stopChild(child, closed) {
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    if (process.platform === 'win32') {
      try {
        execFileSync('taskkill.exe', ['/F', '/T', '/PID', String(child.pid)],
          { windowsHide: true, stdio: 'ignore', timeout: 5000 });
      } catch {
        child.kill('SIGKILL');
      }
    } else child.kill('SIGKILL');
  }
  await closed;
}

export function withServer(sandbox, backend, run) {
  return scoped(async defer => {
    const { workDir, boxDir, signal } = sandbox;
    const go = backend === 'sb-edit-go';
    const port = await freePort();
    const target = { ...sandbox, backend, baseUrl: 'http://' + HOST + ':' + port };
    signal.throwIfAborted();
    const exe = go ? path.join(ROOT, 'dist-go', 'sing-box-edit.exe') : process.execPath;
    const args = go ? ['--no-open'] : ['server/server.mjs'];
    args.push('--dir', workDir, '--box-root', boxDir, '--port', String(port));
    const child = spawn(exe, args, { cwd: ROOT, stdio: 'ignore', windowsHide: true });
    let failure;
    child.on('error', error => { failure = error; });
    child.once('exit', (code, reason) => {
      failure ??= new Error(backend + ' exited unexpectedly (' + (code ?? reason) + ')');
    });
    const closed = new Promise(resolve => child.once('close', resolve));
    defer(() => stopChild(child, closed));
    function checkAlive() {
      signal.throwIfAborted();
      if (failure) throw failure;
    }
    await waitForServer(target, checkAlive);
    const result = await run(target);
    checkAlive();
    return result;
  });
}

export function withPage(browser, viewport, run) {
  return scoped(async defer => {
    const context = await browser.newContext({ viewport });
    defer(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    return run(page, context);
  });
}

export function withVerification(run) {
  return scoped(async defer => {
    const controller = new AbortController();
    const { signal } = controller;
    const abort = () => controller.abort(new Error('Verification interrupted'));
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      process.on(name, abort);
      defer(() => process.off(name, abort));
    }
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sbedit-e2e-'));
    defer(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }));
    const sandbox = { workDir: path.join(root, 'work'), boxDir: path.join(root, 'box'), signal };
    seed(sandbox.workDir, sandbox.boxDir);

    // Own the Edge process separately so a rejected browser.close() cannot strand it.
    const server = await chromium.launchServer({
      channel: 'msedge', headless: true, host: HOST,
      handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false
    });
    let stopping;
    const stop = () => stopping ??= server.close().catch(async error => {
      await server.kill();
      throw error;
    });
    defer(stop);
    const interrupt = () => { void stop().catch(() => {}); };
    signal.addEventListener('abort', interrupt);
    defer(() => signal.removeEventListener('abort', interrupt));
    signal.throwIfAborted();
    const browser = await chromium.connect(server.wsEndpoint(), { timeout: 10000 });
    defer(() => browser.close());
    const result = await run(browser, sandbox);
    signal.throwIfAborted();
    return result;
  });
}
