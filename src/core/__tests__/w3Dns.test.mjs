import test from 'node:test';
import assert from 'node:assert/strict';
import { core, analyze } from './w3Core.mjs';

const { collectDnsReferences, modernizeConfig114, analyzeConfig, applyIpv6Mode, parseJsonc } = core;
const legacy = { tag: 'old', address: 'rcode://success' };
const resolve = { action: 'resolve', server: 'old' };
const modernize = cfg => parseJsonc(modernizeConfig114(JSON.stringify(cfg))).data;

test('B2-1 resolve.server is a DNS reference and a shared legacy server survives modernization', () => {
  const cfg = { dns: { servers: [legacy], final: 'old', rules: [{ server: 'old' }] },
    route: { rules: [resolve] } };
  assert.deepEqual(modernize(cfg), cfg);
  assert.ok(!analyze(cfg).issues.some(i => i.id.startsWith('ref-route-resolve')));
  const missing = analyze({ route: cfg.route }).issues.find(i => i.id === 'ref-route-resolve-old');
  assert.equal(missing.severity, 'error');
  assert.match(missing.title, /route\.rules\[0\]\.server/);
  const nested = { type: 'logical', mode: 'or', rules: [resolve] };
  assert.deepEqual(modernize({ ...cfg, route: { rules: [nested] } }).dns.servers, [legacy]);
  const ordinary = { route: { rules: [{ action: 'sniff', server: 'old' }] },
    outbounds: [{ type: 'socks', tag: 'other', server: 'old' }] };
  assert.equal(collectDnsReferences(ordinary).length, 0);
});

test('B2-1 resolvers in string and object form are tracked independently across dialers', () => {
  const cfg = {
    dns: { servers: [{ type: 'udp', tag: 'up', server: 'host', domain_resolver: 'a', address_resolver: 'b' }], final: 'c',
      rules: [{ type: 'logical', mode: 'and', rules: [{ server: 'd' }] }] },
    route: { default_domain_resolver: { server: 'e' }, rules: [{ action: 'resolve', server: 'f' }] },
    endpoints: [{ domain_resolver: { server: 'g' } }], http_clients: [{ domain_resolver: 'h' }],
    outbounds: [{ domain_resolver: 'i' }], ntp: { domain_resolver: 'j' }
  };
  assert.deepEqual(collectDnsReferences(cfg).map(r => r.tag).sort(), [...'abcdefghij']);
  const refs = analyze(cfg).issues.filter(i => i.category === 'reference' && i.title.includes('DNS 服务器'));
  assert.equal(refs.length, 10);
  for (const owner of ['endpoints', 'http_clients', 'outbounds', 'services']) {
    const result = modernize({ dns: { servers: [legacy] }, [owner]: [{ domain_resolver: { server: 'old' } }] });
    assert.deepEqual(result.dns.servers, [legacy]);
  }
});

test('B2-1 migratable rule and final references still become predefined without dangling tags', () => {
  const cfg = { dns: { servers: [legacy], rules: [{ query_type: 'AAAA', server: 'old' }], final: 'old' } };
  const result = modernize(cfg);
  assert.deepEqual(result.dns, { servers: [], rules: [
    { query_type: 'AAAA', action: 'predefined', rcode: 'NOERROR' },
    { action: 'predefined', rcode: 'NOERROR' }
  ] });
  assert.equal(collectDnsReferences(result).length, 0);
  assert.deepEqual(modernize(result), result);
  const ambiguous = '{"route":{"rules":[{"action":"resolve","server":"old","server":"new"}]},' +
    '"dns":{"servers":[{"tag":"old","address":"rcode://success"}]}}';
  assert.equal(modernizeConfig114(ambiguous), ambiguous);
});

const block = { query_type: 'AAAA', action: 'reject' };
const dns = rules => JSON.stringify({ dns: { rules, strategy: 'prefer_ipv4' } });
const conditional = { server: 'first', domain_suffix: 'local.test' };
const terminals = [{ action: 'reject' }, { action: 'reject', method: 'drop', no_drop: true },
  { action: 'predefined', rcode: 'NOERROR' }, { action: 'predefined', answer: [], ns: [], extra: [] },
  { server: 'up' }, { action: 'route', server: 'up' }, { server: 'up', disable_cache: true },
  { type: 'default', action: 'route', server: 'up', rewrite_ttl: 60, strategy: 'ipv4_only', client_subnet: '192.0.2.0/24' }];

test('B2-3 direct-only inserts before the first unconditional DNS route and preserves conditional order', () => {
  for (const terminal of terminals) {
    const input = dns([conditional, terminal, { server: 'last' }]);
    const next = applyIpv6Mode(input, 'direct-only');
    const { parsed, ipv6Mode } = analyzeConfig(next);
    assert.equal(ipv6Mode, 'direct-only');
    assert.deepEqual(parsed.dns.rules, [conditional,
      { query_type: ['AAAA'], action: 'predefined', rcode: 'NOERROR' }, terminal, { server: 'last' }]);
    assert.equal(applyIpv6Mode(next, 'direct-only'), next);
  }
});

test('B2-3 a shadowed AAAA block is moved with comments and never counted twice', () => {
  for (const terminal of terminals) {
    const input = dns([conditional, terminal, block]).replace('"query_type"', '/*AAAA*/"query_type"');
    assert.notEqual(analyzeConfig(input).ipv6Mode, 'direct-only');
    const next = applyIpv6Mode(input, 'direct-only');
    assert.deepEqual(analyzeConfig(next).parsed.dns.rules, [conditional, block, terminal]);
    assert.equal(analyzeConfig(next).ipv6Mode, 'direct-only');
    assert.equal(next.split('/*AAAA*/').length, 2);
    assert.equal(applyIpv6Mode(next, 'direct-only'), next);
    const dual = analyzeConfig(applyIpv6Mode(next, 'dual-stack'));
    assert.equal(dual.ipv6Mode, 'dual-stack');
    assert.deepEqual(dual.parsed.dns.rules, [conditional, terminal]);
  }
});

test('B2-3 matchers and nonterminal actions do not hide a reachable AAAA block', () => {
  for (const rule of [conditional, { action: 'predefined', domain: 'conditional.test' },
    { action: 'reject', query_type: 'A' }, { action: 'reject', invert: true }, { server: 'up', invert: true }, { outbound: 'proxy', server: 'up' },
    { action: 'route-options', disable_cache: true }, { server: 'up', query_type: 'A' }]) {
    assert.equal(analyzeConfig(dns([rule, block])).ipv6Mode, 'direct-only');
  }
});

test('B2-3/B2-4 duplicate DNS keys prevent partial IPv6 preset changes to unrelated sections', () => {
  const input = '{"dns":{"rules":[],"rules":[]},"inbounds":[{"type":"tun","address":["10.0.0.1"]}]}';
  for (const mode of ['direct-only', 'dual-stack', 'disabled']) assert.equal(applyIpv6Mode(input, mode), input);
});
