import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({
  stdin: { resolveDir: process.cwd(), loader: 'ts', contents: [
    "export * from './src/core/analyzer';",
    "export * from './src/core/providerLint';",
    "export * from './src/core/quickFixRunner';"
  ].join('\n') },
  bundle: true, write: false, format: 'esm', platform: 'browser'
});
const { analyzeConfig, runConfigQuickFix, bundleProviderMeta, parseProviderFile } =
  await import('data:text/javascript,' + encodeURIComponent(bundle.outputFiles[0].text));
const find = (raw, id, options) => analyzeConfig(raw, null, options).issues.find(i => i.id === id);
const magic = cfg => find(JSON.stringify(cfg), 'magicdns-hijack');
const hijack = { action: 'hijack-dns' };
const outbounds = [{ tag: 'bypass', type: 'direct' }];
const endpoints = [{ type: 'tailscale', tag: 'ts' }];
const route = (...rules) => ({ outbounds, endpoints, route: { rules } });

test('MagicDNS signals and the first modern or legacy hijack determine the warning', () => {
  assert.equal(magic({ outbounds, route: { rules: [hijack] } }), undefined);
  assert.equal(magic(route({ action: 'sniff' })), undefined);
  assert.equal(magic({ ...route(hijack), endpoints: [], outbounds: [...outbounds, ...endpoints] }).severity, 'warning');
  for (const signal of ['100.64.0.0/10', '100.100.100.100', 'fd7a:115c:a1e0::/48', 'fd7a:115c:a1e0::53', '.ts.net', 'lab.ts.net']) {
    const cfg = { ...route({ outbound: 'dns-out' }), endpoints: [], dns: { rules: [{ domain_suffix: [signal] }] } };
    assert.equal(magic(cfg).severity, 'warning', signal);
  }
  const direct = { ip_cidr: '100.64.0.0/10', outbound: 'bypass' };
  for (const r of [direct, { ...direct, port: [443, 53] }, { ...direct, port_range: '50:60' },
    { ...direct, ip_cidr: '100.100.100.100', port: 53 }, { ...direct, ip_cidr: ['100.100.100.0/25'] }]) {
    assert.equal(magic(route(r, hijack)), undefined);
  }
  for (const diff of [{ port: 5353 }, { invert: true }, { outbound: 'proxy' }, { action: 'reject' },
    { clash_mode: 'Direct' }, { protocol: 'http' }, { process_name: 'one.exe' },
    { ip_cidr: '100.100.100.128/25' }, { port_range: ['54:'] }, { ip_version: 6 }]) {
    assert.ok(magic(route({ ...direct, ...diff }, hijack)));
  }
  assert.ok(magic(route(hijack, direct, hijack)));
  assert.equal(magic(route({ ...direct, protocol: 'dns', inbound: ['a', 'b'] }, { ...hijack, inbound: 'a' })), undefined);
  assert.ok(magic(route({ ...direct, inbound: 'a' }, { ...hijack, inbound: ['a', 'b'] })));
});

test('MagicDNS repair is a single lossless insertion and rechecks the current draft', () => {
  const raw = [
    '{ // root', '"outbounds":[{"type":"direct","tag":"LAN ⌂"}],',
    '"route":{"rules":[{"action":"sniff"}, // sniff',
    '/* hijack */ {"protocol":"dns","action":"hijack-dns"},',
    '{"ip_cidr":["100.64.0.0/10"],"outbound":"LAN ⌂"}, // tail', ']}}'
  ].join('\n');
  const issue = find(raw, 'magicdns-hijack', { lang: 'en' });
  assert.match(issue.detail, /directly/);
  const fix = text => runConfigQuickFix(text, issue.fixable, null, 'en');
  const { next, changed, message } = fix(raw);
  assert.equal(changed, true);
  assert.match(message, /MagicDNS/);
  const before = analyzeConfig(raw).parsed, after = analyzeConfig(next);
  before.route.rules.splice(1, 0, { ip_cidr: ['100.100.100.100/32'], port: [53], outbound: 'LAN ⌂' });
  assert.deepEqual(after.parsed, before);
  for (const s of ['// root', '// sniff', '/* hijack */', '// tail']) assert.equal(next.split(s).length, 2);
  assert.equal(find(next, 'magicdns-hijack'), undefined);
  assert.deepEqual([fix(next).changed, fix(next).next], [false, next]);
  for (const targets of [[], [...outbounds, ...outbounds]]) {
    const cfg = { ...route(hijack), outbounds: targets };
    assert.equal(magic(cfg).fixable, undefined);
    assert.equal(fix(JSON.stringify(cfg)).changed, false);
  }
  const legacy = JSON.stringify(route({ outbound: 'dns-out' }));
  assert.equal(find(fix(legacy).next, 'magicdns-hijack'), undefined);
});

const ads = (dns, rules = [], servers = [], lang = 'zh') => find(
  JSON.stringify({ outbounds, dns: { rules: dns, servers }, route: { rules } }), 'ads-allow-consistency', { lang });
const block = { rule_set: 'geosite-category-ads-all', action: 'reject' };
const white = { rule_set: 'direct', server: 'local' };
const guarded = { type: 'logical', mode: 'and', rules: [
  { clash_mode: 'AllowAds', invert: true }, { rule_set: ['awavenue'] }
], action: 'reject' };

test('DNS ad rejection precedes an explicit direct allowlist only', () => {
  for (const rule of [block, guarded, { rule_set: 'adguard', server: 'dns_block' },
    { rule_set: 'ads', server: 'rcode' }, { rule_set: 'ads', action: 'predefined', rcode: 'NOERROR' },
    { rule_set: 'ads', server: 'deny' }]) {
    assert.equal(ads([rule, white], [], [{ tag: 'deny', address: 'rcode://success' }]).severity, 'warning');
  }
  assert.match(ads([block, { domain: 'safe.invalid', server: 'local' }], [],
    [{ tag: 'local', detour: 'bypass' }], 'en').detail, /allowlist/);
  assert.equal(ads([white, block]), undefined);
  assert.equal(ads([block, { rule_set: 'cn', server: 'dns_direct' }]), undefined);
  assert.equal(ads([block, { rule_set: 'direct', server: 'dns_block' }]), undefined);
  assert.equal(ads([block, { type: 'logical', mode: 'and', server: 'local',
    rules: [{ rule_set: 'direct', invert: true }] }]), undefined);
  assert.equal(ads([{ rule_set: 'ads', server: 'normal' }, white]), undefined);
  assert.equal(ads([{ rule_set: 'downloads', action: 'reject' }, white]), undefined);
  const raw = JSON.stringify({ dns: { rules: [block, white] } });
  const next = runConfigQuickFix(raw, ads([block, white]).fixable, null).next;
  assert.deepEqual(analyzeConfig(next).parsed.dns.rules, [white, block]);
  assert.equal(find(next, 'ads-allow-consistency'), undefined);
});

test('AllowAds and late general routing require blocking in both layers', () => {
  assert.match(ads([guarded], [block]).detail, /路由层/);
  assert.match(ads([block], [guarded], [], 'en').detail, /to DNS/);
  assert.equal(ads([guarded], [guarded]), undefined);
  assert.equal(ads([block], [block]), undefined);
  assert.equal(ads([guarded], []), undefined);
  assert.ok(ads([{ clash_mode: 'AllowAds', server: 'dns_direct' }, block], [block]));
  assert.equal(ads([{ clash_mode: 'AllowAds', server: 'dns_block' }, block], [block]), undefined);
  assert.equal(ads([block], [{ clash_mode: 'AllowAds', outbound: 'block' }, block]), undefined);
  const raw = JSON.stringify({ dns: { rules: [block] }, route: { rules: [{ rule_set: 'cn', outbound: 'lan' }, block] } });
  const warnings = analyzeConfig(raw).issues.filter(i => i.id.startsWith('ads-'));
  assert.deepEqual(warnings.map(i => i.id), ['ads-allow-consistency']);
  assert.equal(find(runConfigQuickFix(raw, warnings[0].fixable, null).next, 'ads-allow-consistency'), undefined);
  for (const tag of ['cn', 'proxy', 'geosite-cn']) {
    const regular = { rule_set: tag, outbound: 'proxy' };
    assert.ok(ads([block], [regular, block]));
    assert.equal(ads([], [regular, block]), undefined);
    assert.equal(ads([block], [block, regular]), undefined);
  }
});

const provider = (list, options, cfg = {}) => find(JSON.stringify({ outbound_providers: list, ...cfg }),
  'unused-local-provider', options);
test('Provider duplicates normalize aliases but never disclose subscription values', () => {
  assert.equal(provider([{ path: './source/A.json' }, { path: 'source\\a.json' }]).severity, 'info');
  const repeated = provider([{ download_url: 'opaque' }, { download_url: ' opaque ' }]);
  assert.match(repeated.detail, /download_url/);
  assert.doesNotMatch(JSON.stringify(repeated), /opaque/);
  assert.equal(provider([{ download_url: ' ' }, { download_url: '' }, {}, {}]), undefined);
  assert.equal(provider([{ path: 'a' }, { path: 'b' }]), undefined);
});

test('Only parsed, unreferenced proxy sources qualify, including ZIP metadata and batch rule sets', () => {
  const nodes = '[{"tag":"one","type":"socks"}]';
  const companionFiles = bundleProviderMeta({
    'source/direct.json': nodes, 'source/lab.json': nodes, 'source/cache.json': nodes,
    'source/rules.json': nodes, 'source/x.json': '{"rules":[]}', 'other/p.json': nodes,
    'source/lists/a.json': nodes, 'source/invalid.json': '{', 'source/empty.json': '[]',
    'source/selector.json': '[{"tag":"x","type":"selector"}]'
  });
  const cfg = { providers: [{ path: './source/cache.json' }], route: {
    rule_set: [{ type: 'local', tag: ['rules'], format: 'source', path: 'source/{tag}.json' }]
  } };
  assert.equal(provider([], undefined, cfg), undefined);
  const issue = provider([], { companionFiles, lang: 'en' }, cfg);
  assert.equal(issue.severity, 'info');
  assert.deepEqual(issue.detail.match(/source\/\w+\.json/g), ['source/lab.json']);
  assert.equal(provider([{ path: 'source/lab.json' }], { companionFiles }, cfg), undefined);
  const file = { ...parseProviderFile('{"outbounds":' + nodes + '}'), relPath: 'source/orphan.json' };
  assert.match(provider([], { companionFiles: [file] }).detail, /orphan\.json/);
  assert.equal(provider([], { companionFiles: [{ ...file, loadError: 'unavailable' }] }), undefined);
});
