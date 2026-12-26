import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './w1dFixture.mjs';

const m = fixture();
const parse = m.convertAnyInputToNodes;
const link = (scheme, data) => scheme + '://' + data;
const vmess = values => link('vmess', m.utf8ToBase64(JSON.stringify({ add: 'host.invalid', port: '443', ...values })));

test('D-P1-11 default VLESS security and string VMess TLS', () => {
  assert(!m.parseAnyShareLink(link('vless', 'id@host.invalid:80')).outbound.tls);
  const v = m.parseAnyShareLink(vmess({ tls: 'true', net: 'h2', alpn: 'h2,http/1.1' })).outbound;
  assert.deepEqual(v.tls.alpn, ['h2', 'http/1.1']);
  assert.equal(v.transport.type, 'http');
});

test('D-P1-12 WebSocket early data preserves sibling query parameters and gRPC path fallback', () => {
  const ws = m.parseAnyShareLink(link('vless', 'id@host.invalid:443?type=ws&wsHost=test&path=%2Fw%3Fx%3D1%26ed%3D2048')).outbound;
  assert.equal(ws.transport.max_early_data, 2048);
  assert.equal(ws.transport.path, '/w?x=1');
  assert.equal(ws.transport.headers.Host, 'test');
  const rpc = m.parseAnyShareLink(vmess({ net: 'grpc', path: '/rpc' })).outbound;
  assert.equal(rpc.transport.service_name, 'rpc');
});

test('B-P1-22 full native document with groups, comments and log is preserved verbatim', () => {
  const raw = '/* user */{"log":{},"outbounds":[{"type":"selector"},{"type":"socks"}],}';
  assert.equal(m.convertExternalConfigToSingBox(raw).content, raw);
});

const mixed = `proxies:
  - {name: direct, type: socks5, server: a.invalid, port: 80}
  - {name: FINAL, type: socks5, server: b.invalid, port: 81}
proxy-providers:
  P:
    type: http
    url: ${link('https', 'source.invalid')}
    interval: 3600
    health-check:
      url: ${link('https', 'probe.invalid')}
      interval: 120`;

test('B-P1-23 D-P1-16 reserved template names are unique and selectors use the new names', () => {
  const doc = m.parseJsonc(m.convertExternalConfigToSingBox(mixed).content).data;
  const tags = doc.outbounds.map(o => o.tag);
  assert.equal(new Set(tags).size, tags.length);
  for (const name of ['direct #2', 'FINAL #2']) {
    assert(tags.includes(name));
    assert(doc.outbounds[0].outbounds.includes(name));
    assert(doc.outbounds[1].outbounds.includes(name));
  }
});

test('B-P1-24 D-P1-16 mixed inline and provider config binds both', () => {
  const doc = m.parseJsonc(m.convertExternalConfigToSingBox(mixed).content).data;
  assert.equal(doc.providers?.length, 1);
  assert.equal(doc.outbounds.filter(o => o.type === 'socks').length, 2);
  assert(doc.outbounds[0].use_all_providers && doc.outbounds[1].use_all_providers);
});

test('B-P1-25 nested health check cannot replace provider URL and refresh interval', () => {
  const [p] = m.parseClashProxyProviders(mixed);
  assert(p.url.endsWith('source.invalid'));
  assert.equal(p.interval, '60m');
});

test('B-P1-26 D-P1-13 WS path after nested headers and indentless ALPN sequence', () => {
  const [a] = m.parseClashYamlProxies(`"proxies":
    - "name": A
      type: vless
      server: host.invalid
      port: 443
      tls: true
      alpn:
      - h2
      - http/1.1
      network: ws
      ws-opts:
        headers:
          "Host": ws.invalid
        path: /w?ed=9`);
  assert(a);
  assert.deepEqual(a.tls.alpn, ['h2', 'http/1.1']);
  assert.equal(a.transport.headers.Host, 'ws.invalid');
  assert.equal(a.transport.path, '/w');
  assert.equal(a.transport.max_early_data, 9);
});

test('D-P1-13 inline quoted keys and quoted H2 array values', () => {
  const [o] = m.parseClashYamlProxies(`proxies:
  - {"name": A, "type": vmess, server: h.invalid, port: 80, network: h2, h2-opts: {host: ["a", 'b']}}`);
  assert.deepEqual(o.transport.host, ['a', 'b']);
});

const xray = streamSettings => ({ outbounds: [
  { protocol: 'vless', tag: 'V', streamSettings, settings: { vnext: [
    { address: 'a.invalid', port: 443, users: [{ id: 'a' }, { id: 'b' }] },
    { address: 'b.invalid', port: 443, users: [{ id: 'c' }] }
  ] } },
  { protocol: 'socks', tag: 'S', settings: { servers: [{ address: 's.invalid', port: 1080 }] } }
] });

test('B-P1-27 unsupported transports explicitly rejected by URI and Xray imports', () => {
  for (const network of ['xhttp', 'splithttp']) {
    const result = parse(JSON.stringify(xray({ network })));
    assert.equal(result.outbounds.length, 0);
    assert(result.error?.includes(network));
    assert(m.parseAnyShareLink(link('vless', 'id@host.invalid:443?type=' + network)).error?.includes(network));
  }
});

test('D-P1-14 Xray multi-user, multi-server, SOCKS, ALPN and gRPC', () => {
  const st = { network: 'grpc', grpcSettings: { path: '/rpc' },
    security: 'tls', tlsSettings: { alpn: 'h2,http/1.1', allowInsecure: 'false' } };
  const out = m.parseXrayOutbounds(xray(st));
  assert.deepEqual(out.map(o => o.tag), ['V', 'V #2', 'V #3', 'S']);
  assert.deepEqual(out[0].tls.alpn, ['h2', 'http/1.1']);
  assert(!out[0].tls.insecure);
  assert.equal(out[0].transport.service_name, 'rpc');
  const [ws] = m.parseXrayOutbounds(xray({ network: 'ws', wsSettings: {
    headers: {}, host: 'test.invalid', path: '/ws?ed=9&v=2'
  } }));
  assert.equal(ws.transport.headers.Host, 'test.invalid');
  assert.equal(ws.transport.path, '/ws?v=2');
});

test('D-P1-15 JSONC native array names and SIP008 port coercion', () => {
  const a = parse('/* test */[{"type":"socks"},{"type":"socks"},]');
  assert.equal(a.format, 'sing-box-array');
  assert.deepEqual(a.outbounds.map(o => o.tag), ['node', 'node #2']);
  const ss = { server: 'ss.invalid', server_port: '80', method: 'test', password: '' };
  for (const value of [[ss], { servers: [ss] }]) {
    const result = parse(JSON.stringify(value));
    assert.equal(result.format, 'sip008-json');
    assert.equal(result.outbounds[0].server_port, 80);
  }
});

const tls = { enabled: true, server_name: 'host.invalid', alpn: ['h2', 'http/1.1'] };
const transport = { type: 'ws', headers: { Host: 'front.invalid' }, path: '/x', max_early_data: 99, early_data_header_name: 'Test' };
for (const node of [
  { type: 'vless', uuid: 'test', packet_encoding: 'packetaddr', tls, transport },
  { type: 'hysteria2', up_mbps: 100, down_mbps: 250, tls },
  { type: 'shadowsocks', method: 'test', plugin: 'obfs-local', plugin_opts: 'obfs=tls;test=z' },
  { type: 'trojan', tls: { ...tls, reality: { enabled: true, public_key: 'test', short_id: 'test' } } },
  { type: 'tuic', uuid: 'test', tls },
  { type: 'vmess', uuid: 'test', tls, transport }
]) {
  test('B-P1-28 D-P1-17 share round trip ' + node.type, () => {
    const write = m.exportShareUri ?? m.legacyExport;
    const text = write({ ...node, server: '::1', server_port: 443, tag: 'test', password: 'fixture' });
    const { outbound } = m.parseAnyShareLink(text);
    assert(outbound);
    for (const [key, value] of Object.entries(node)) {
      if (key === 'tls') {
        assert.deepEqual(outbound.tls.alpn, value.alpn);
        if (value.reality) assert.deepEqual(outbound.tls.reality, value.reality);
      } else assert.deepEqual(outbound[key], value);
    }
  });
}
