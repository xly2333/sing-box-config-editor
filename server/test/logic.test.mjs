import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { formatValidatedBox4Value as format, parseShellKV, replaceShellKVLine, rewriteCgnatInBox4Text } from '../box4.mjs';
import { atomicWrite, readTailLines, uniqueBackupStamp } from '../fs-utils.mjs';
import { convertSubBody as convert } from '../sub-convert.mjs';
import { editor, workspace } from './fixtures.mjs';

const encode = input => Buffer.from(JSON.stringify(input)).toString('base64');
const pair = '100.0.0.0/10 100.128.0.0/9';

test('A-01 D-P0-08 replace complete quoted assignment, preserve surrounding text', () => {
  for (const q of ['"', "'"]) {
    const input = '  export BYPASS_APPS_LIST=' + q + 'one\ntwo' + q + ' # note\nZ=1\n';
    const output = replaceShellKVLine(input, 'BYPASS_APPS_LIST', '"new"');
    assert.equal(output, '  export BYPASS_APPS_LIST="new" # note\nZ=1\n');
    assert.throws(() => replaceShellKVLine('X=' + q + 'a\nB=2', 'B', '3'));
  }
});

test('A-02 CGNAT scalar remains one quoted assignment', () => {
  for (const value of ['100.0.0.0/8', '"100.0.0.0/8"', "'100.0.0.0/8'"]) {
    const fixed = rewriteCgnatInBox4Text('BYPASS_IPV4=' + value);
    assert.equal(parseShellKV(fixed).BYPASS_IPV4, pair);
    assert.match(fixed, /^BYPASS_IPV4=(["'])[^"']+\1$/);
  }
});

test('A-13 array, multiline scalar, repeated ranges, comment, idempotence', () => {
  const before = "BYPASS_IPV4='x\n100.0.0.0/8 100.0.0.0/8'\nintranet=(\n'a' # 100.0.0.0/8\n'100.0.0.0/8'\n)";
  const after = rewriteCgnatInBox4Text(before);
  assert.equal(parseShellKV(after).BYPASS_IPV4, 'x ' + pair + ' ' + pair);
  assert.match(after, /# 100\.0\.0\.0\/8\n'100\.0\.0\.0\/10' '100\.128\.0\.0\/9'/);
  assert.equal(rewriteCgnatInBox4Text(after), after);
});

test('A-14 boolean IPv6 roundtrip', async t => {
  const { api, put } = await editor(t);
  put('scripts/tproxy.conf', 'PROXY_IPV6=true\n');
  assert.equal((await api('box4/extra')).proxyIpv6, 1);
});

test('A-15 write to actual origin across config files', async t => {
  const { api, put, read } = await editor(t);
  put('scripts/box.config', "APP_PROXY_MODE='whitelist'\nintranet=(\n'100.0.0.0/8'\n)");
  const info = await api('box4/extra');
  assert.equal(info.appProxyMode, 'whitelist');
  assert.equal(info.hasTailscaleCgnatIssue, true);
  assert.ok((await api('box4/update', { APP_PROXY_MODE: 'blacklist' })).ok);
  assert.ok((await api('box4/fix-cgnat', {})).ok);
  assert.equal(read('scripts/tproxy.conf'), 'PROXY_MODE=1\n');
  assert.match(read('scripts/box.config'), /blacklist/);
  assert.equal((await api('box4/extra')).hasTailscaleCgnatIssue, false);
});

test('A-35 invalid flags and modes are not coerced', () => {
  for (const x of [0.3, 2, [], null, '']) assert.throws(() => format('PROXY_IPV6', x));
  for (const x of [0.3, 4, [], null, '', '0x1']) assert.throws(() => format('PROXY_MODE', x));
});

test('A-10 same-millisecond backups are distinct', () => {
  const DateClass = globalThis.Date;
  try {
    globalThis.Date = class extends DateClass { constructor() { super(1); } };
    assert.notEqual(uniqueBackupStamp(), uniqueBackupStamp());
  } finally { globalThis.Date = DateClass; }
});

test('A-32 failed sync keeps original and removes staging file', t => {
  const { dir, file, read } = workspace(t);
  const sync = fs.fsyncSync;
  try {
    fs.fsyncSync = () => { throw new Error('injected'); };
    assert.throws(() => atomicWrite(file('sing-box/config.json'), 'new'), /injected/);
  } finally { fs.fsyncSync = sync; }
  assert.equal(read('sing-box/config.json'), '{}');
  assert.deepEqual(fs.readdirSync(dir), ['config.json']);
});

test('A-33 short reads and terminal newline', t => {
  const { file, put } = workspace(t);
  put('log', 'a\n\nb\n');
  assert.equal(readTailLines(file('log'), 2), '\nb');
  const original = fs.readSync;
  try {
    fs.readSync = (fd, buf, offset, length, pos) => original(fd, buf, offset, 2, pos);
    assert.equal(readTailLines(file('log'), 1), 'a');
  } finally { fs.readSync = original; }
});

test('A-25 WS headers before path and early data', () => {
  const result = convert(`proxies:
  - name: a
    type: vless
    server: a
    port: 443
    network: ws
    ws-opts:
      headers:
        Host: b
      path: /socket
      max-early-data: 1024`);
  const ws = result.obs[0].transport;
  assert.deepEqual([ws.headers.Host, ws.path, ws.max_early_data], ['b', '/socket', 1024]);
});

test('A-26 D-P1-13 quoted flow keys, indentless ALPN and H2 host', () => {
  const nodes = convert(`proxies: [
    {"type": socks5, "name": 'it''s', server: x, port: 1},
    {type: vmess, name: b, server: y, port: 443, network: h2, h2-opts: {host: ["one","two"]}}]`).obs;
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].tag, "it's");
  assert.deepEqual(nodes[1].transport.host, ['one', 'two']);
  const tr = convert('proxies:\n- name: a\n  type: vmess\n  port: 443\n  server: x\n  tls: true\n  alpn:\n  - h2\n  network: grpc');
  assert.deepEqual(tr.obs[0].tls.alpn, ['h2']);
  assert.equal(tr.obs[0].transport.type, 'grpc');
});

test('A-27 D-P1-11/12 ALPN, wsHost, WS early data and gRPC path fallback', () => {
  for (const p of ['vless', 'trojan', 'anytls']) {
    assert.deepEqual(convert(p + '://a@h?alpn=h2,http/1.1').obs[0].tls.alpn, ['h2', 'http/1.1']);
  }
  const tr = convert('vless://a@h?type=ws&wsHost=b&path=/chat%3Fed%3D2048').obs[0].transport;
  assert.deepEqual([tr.headers.Host, tr.path, tr.max_early_data], ['b', '/chat', 2048]);
  assert.equal(convert('vless://a@h?type=grpc&path=/rpc').obs[0].transport.service_name, 'rpc');
  assert.equal(convert('https://a@h:8443').obs[0].tls.enabled, true);
  assert.equal(convert('hysteria://h?obfsParam=test').obs[0].obfs, 'test');
  const wg = convert('wg://h?reserved=1,2,3&presharedKey=synthetic').obs[0];
  assert.deepEqual(wg.reserved, [1, 2, 3]);
  assert.ok(wg.pre_shared_key);
});

test('A-28 XHTTP and SplitHTTP never silently downgrade', () => {
  for (const net of ['xhttp', 'splithttp']) {
    const got = convert('vless://a@h?type=' + net);
    assert.equal(got.obs.length, 0);
    assert.match(got.errors[0], /XHTTP/);
  }
});

test('A-29 SS legacy whole-URI encoding preserves percent and plus', () => {
  const literal = '%2B%25+:x';
  const body = Buffer.from('test:' + literal + '@h:80').toString('base64');
  assert.ok(convert('ss://' + body).obs[0].password === literal);
});

test('A-36 A-38 D-P1-15 SIP008 and native JSONC reclassification', () => {
  const sip = p => ({ servers: [{ server: 'h', method: 'test', server_port: p }] });
  assert.equal(convert('# info\n' + encode(sip('443'))).obs[0].server_port, 443);
  for (const port of [0, 65536, '1.5', 'x', true]) assert.equal(convert(JSON.stringify(sip(port))).obs.length, 0);
  const result = convert('/* test */[{"type":"socks"},{"type":"socks"},]');
  assert.equal(result.format, 'sing-box-json');
  assert.deepEqual(result.obs.map(n => n.tag), ['socks', 'socks #2']);
});

test('A-37 VMess fragment, H2, HY2 range, missing SOCKS host', () => {
  const vm = convert('vmess://' + encode({ add: 'a', port: '443', tls: 'true', net: 'h2', host: 'b', alpn: 'h2' }) + '#name').obs[0];
  assert.deepEqual([vm.tag, vm.tls.alpn, vm.transport.host], ['name', ['h2'], ['b']]);
  const hy = convert('hy2://a@h:100-200?alpn=test&upmbps=10').obs[0];
  assert.deepEqual([hy.server_ports, hy.tls.alpn, hy.up_mbps], [['100:200'], ['test'], 10]);
  assert.equal(convert('socks://:80').obs.length, 0);
});

test('A-38 D-P1-14 Xray numbering, strict ports, SOCKS and transport', () => {
  const server = port => ({ address: 'h', port });
  const x = { outbounds: [
    { protocol: 'vless', tag: 'V', settings: { vnext: [server('443'), server(80)] },
      streamSettings: { security: 'tls', tlsSettings: { alpn: ['h2'] }, network: 'ws',
        wsSettings: { headers: {}, host: 'b', path: '/q?ed=222' } } },
    { protocol: 'socks', tag: 'S', settings: { servers: [server(1)] } }
  ] };
  const result = convert(encode(x));
  assert.deepEqual(result.obs.map(n => n.tag), ['V-1', 'V-2', 'S']);
  const [v] = result.obs;
  assert.deepEqual([v.transport.headers.Host, v.transport.max_early_data, v.tls.alpn], ['b', 222, ['h2']]);
  for (const p of ['bad', 0, true, 1.5, 65536]) {
    x.outbounds[0].settings.vnext = [server(p)];
    assert.equal(convert(JSON.stringify(x)).failed, 1);
  }
});

test('A-40 linear membership checks for identical tags', () => {
  const values = Array.from({ length: 256 }, () => ({ type: 'socks', tag: 'a' }));
  values[0].tag = 'a #2';
  const has = Set.prototype.has;
  let calls = 0, last;
  try {
    Set.prototype.has = function (k) { calls++; return has.call(this, k); };
    last = convert(JSON.stringify(values)).obs.at(-1).tag;
  } finally { Set.prototype.has = has; }
  assert.equal(last, 'a #256');
  assert.ok(calls < values.length * 6);
});
