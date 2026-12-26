import test from 'node:test';
import assert from 'node:assert/strict';
import { core, analyze } from './w3Core.mjs';

const { magicDnsPlan, runConfigQuickFix, parseAnyShareLink, parseClashYamlProxies, parseXrayOutbounds } = core;
const route = (...rules) => ({ endpoints: [{ type: 'tailscale', tag: 'ts' }],
  outbounds: [{ type: 'direct', tag: 'lan' }], route: { rules } });
const hijack = { action: 'hijack-dns' };
const logical = (mode, ...rules) => ({ type: 'logical', mode, rules });

test('P2-04 MagicDNS ignores hijacks that cannot match the target IP, port, version or protocol', () => {
  for (const selector of [{ port: [80, 443] }, { port_range: '54:' }, { ip_version: 6 }, { protocol: 'http' },
    { port: 53, invert: true }, { ip_cidr: '100.100.100.128/25' }, { ip_cidr: '::/0' },
    logical('and', { port: 54 }, { inbound: 'tun' }), logical('or', { port: 54 }, { ip_version: 6 })]) {
    assert.equal(magicDnsPlan(route({ ...hijack, ...selector })), undefined);
  }
  for (const selector of [{ port: 54, invert: true }, { port: 53, inbound: 'a' },
    { ip_cidr: '100.100.100.0/25', port_range: '50:55' }, logical('or', { port: 54 }, { port: 53 })]) {
    assert.equal(magicDnsPlan(route({ ...hijack, ...selector })).index, 0);
  }
});

test('P2-04 legacy DNS outbounds use their declared type and a reused dns-out name cannot trigger a false alarm', () => {
  const cfg = route({ outbound: 'dns-out' }, { outbound: 'resolver', action: 'route' });
  cfg.outbounds.push({ tag: 'dns-out', type: 'socks' }, { tag: 'resolver', type: 'dns' });
  assert.equal(magicDnsPlan(cfg).index, 1);
  assert.ok(analyze(cfg).issues.some(i => i.id === 'magicdns-hijack'));
  cfg.route.rules.pop();
  assert.equal(magicDnsPlan(cfg), undefined);
});

test('P2-04 a covered first inbound cannot mask a later exposed inbound, and quick fix is idempotent', () => {
  const direct = inbound => ({ inbound, ip_cidr: '100.64.0.0/10', port: 53, outbound: 'lan' });
  const cfg = route(direct('a'), { ...hijack, inbound: 'a' }, { ...hijack, port: 5353 }, { ...hijack, inbound: 'b' });
  assert.equal(magicDnsPlan(cfg).index, 3);
  const { next, changed } = runConfigQuickFix(JSON.stringify(cfg), 'allow-magicdns', null);
  assert.equal(changed, true);
  assert.equal(core.parseJsonc(next).data.route.rules[3].outbound, 'lan');
  assert.equal(runConfigQuickFix(next, 'allow-magicdns', null).changed, false);
  assert.equal(magicDnsPlan(route(direct('a'), direct('b'), { ...hijack, inbound: ['a', 'b'] })), undefined);
});

const block = { rule_set: 'ads', action: 'reject' };
const allow = { clash_mode: 'AllowAds' };
const guard = mode => ({ ...logical(mode, { ...allow, invert: true }, { rule_set: 'ads' }), action: 'reject' });
const issue = (dnsRules, routeRules = [block]) => analyze({ dns: { rules: dnsRules }, route: { rules: routeRules } })
  .issues.find(i => i.id === 'ads-allow-consistency');

test('P2-05 AND excludes AllowAds, OR does not, and later exceptions cannot undo a previous block', () => {
  assert.ok(issue([guard('and')]));
  assert.equal(issue([guard('or')]), undefined);
  assert.equal(issue([block, guard('and')]), undefined);
  assert.equal(issue([guard('and'), block]), undefined);
  const positive = { ...allow, server: 'local' };
  assert.ok(issue([positive, block]));
  assert.equal(issue([block, positive]), undefined);
  const nested = { ...logical('or', guard('and'), guard('or')), action: 'reject' };
  assert.equal(issue([nested]), undefined);
  assert.ok(issue([block], [guard('and')]));
  assert.equal(issue([block], [guard('or')]), undefined);
});

test('P2-05 conditional exceptions and direct allowlists retain logical tree structure', () => {
  const local = mode => ({ ...logical(mode, allow, { inbound: 'one' }), server: 'local' });
  assert.equal(issue([local('and'), block]), undefined);
  assert.ok(issue([local('or'), block]));
  const white = mode => ({ ...logical(mode, { rule_set: 'direct' }, { rule_set: 'unrelated' }), server: 'local' });
  assert.equal(issue([block, white('and')]), undefined);
  assert.ok(issue([block, white('or')]));
  assert.equal(issue([white('or'), block]), undefined);
});

test('P2-05 successful predefined DNS records are answers, empty and negative replies are blocks', () => {
  const white = { rule_set: 'direct', server: 'local' };
  const base = { rule_set: 'ads', action: 'predefined', rcode: 'NOERROR' };
  for (const field of ['answer', 'answers']) {
    const reply = { ...base, [field]: ['example.test. 60 IN A 192.0.2.1'] };
    assert.equal(issue([reply, white]), undefined);
    assert.equal(issue([{ ...reply, rcode: 0 }, white]), undefined);
  }
  assert.ok(issue([{ ...base, answer: [] }, white]));
  assert.ok(issue([{ ...base, rcode: 'NXDOMAIN' }, white]));
});

const vmess = port => parseAnyShareLink('vmess://' + btoa(JSON.stringify({ add: 'host.test', port }))).outbound;
const clash = port => parseClashYamlProxies('proxies:\n  - {name: demo, type: socks5, server: host.test, port: ' + port + '}');
const xray = port => parseXrayOutbounds({ outbounds: [{ protocol: 'socks', settings: { address: 'host.test', port } }] });

test('P2-10 Clash, Xray and VMess reject malformed ports and accept inclusive integer bounds', () => {
  for (const bad of [-1, 0, 1.5, 65536, '1e2', '0x50', '20.0', 'Infinity', true, null, '']) {
    assert.equal(clash(bad).length, 0);
    assert.equal(xray(bad).length, 0);
    assert.equal(vmess(bad), undefined);
  }
  for (const good of [1, '443', 65535]) {
    for (const item of [clash(good)[0], xray(good)[0], vmess(good)]) assert.equal(item.server_port, Number(good));
  }
});

test('P2-10 URI defaults apply only to omitted ports and hopping ranges stay within bounds', () => {
  for (const bad of ['', '0', '65536', '1.5', '-1', '5\t3', '5\n3']) {
    assert.equal(parseAnyShareLink('socks://host.test:' + bad).outbound, undefined);
    assert.equal(parseAnyShareLink('socks://[::1]:' + bad + '?v=1').outbound, undefined);
  }
  assert.equal(parseAnyShareLink('socks://[::1]').outbound.server_port, 1080);
  assert.equal(parseAnyShareLink('socks://host.test').outbound.server_port, 1080);
  assert.equal(parseAnyShareLink('socks://host.test:65535').outbound.server_port, 65535);
  assert.deepEqual(core.normalizePortSpec('0,1,3-7,2:1,65535,65536,65535-65536,1.5'), ['1', '3:7', '65535']);
});
