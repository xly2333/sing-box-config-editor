import test from 'node:test';
import assert from 'node:assert/strict';
import { core, analyze } from './w3Core.mjs';

const { listProviderEntries, allProviderTags, addProviderToConfig, removeProviderFromConfig,
  updateProviderFieldInConfig, setProviderHealthCheckInConfig, setProviderGroupBinding,
  setGroupUseAllProviders, convertRegionalGroupsToManualInConfig, parseJsonc } = core;
const health_check = { enabled: true, interval: '2h' };
const p = tag => ({ type: 'local', tag, path: tag + '.json', health_check });
const group = { type: 'selector', tag: 'g', use_all_providers: true };
const data = raw => parseJsonc(raw).data;
const config = {
  providers: [p('a')], outbound_providers: [p('b'), p('c')],
  outbounds: [group, { type: 'urltest', tag: 'h', outbound_providers: ['a', 'b', 'c'] }]
};
const raw = JSON.stringify(config).replace('"providers"', '/* original */"providers"');

test('B2-2 entries retain source keys, actual array indices and values, tags are ordered and unique', () => {
  const cfg = { providers: [null, p('a')], outbound_providers: [p('b'), {}, p('a')] };
  const entries = listProviderEntries(cfg);
  assert.deepEqual(entries.map(({ key, index, tag }) => [key, index, tag]),
    [['providers', 1, 'a'], ['outbound_providers', 0, 'b'], ['outbound_providers', 2, 'a']]);
  assert.equal(entries[1].value, cfg.outbound_providers[0]);
  assert.deepEqual(allProviderTags(cfg), ['a', 'b']);
  assert.deepEqual(listProviderEntries(null), []);
});

test('B2-2 updating and toggling a second-field provider never changes the first field', () => {
  const edited = updateProviderFieldInConfig(raw, 'b', 'path', 'new.json');
  assert.equal(edited, raw.replace('b.json', 'new.json'));
  const target = { key: 'outbound_providers', index: 0, tag: 'b' };
  const toggled = setProviderHealthCheckInConfig(edited, target, false);
  const cfg = data(toggled);
  assert.deepEqual(cfg.providers, config.providers);
  assert.deepEqual(cfg.outbound_providers[0].health_check, { ...health_check, enabled: false });
  assert.equal(setProviderHealthCheckInConfig(toggled, 'b', true), edited);
  assert.equal(updateProviderFieldInConfig(raw, { ...target, index: 1 }, 'path', 'bad'), raw);
  const minimal = '{"outbound_providers":[{"tag":"b"}]}';
  assert.equal(data(setProviderHealthCheckInConfig(minimal, 'b', true)).outbound_providers[0].health_check.enabled, true);
  const converted = data(convertRegionalGroupsToManualInConfig(raw));
  assert.ok(listProviderEntries(converted).every(e => e.value.health_check.enabled === false));
});

test('B2-2 upsert and delete use the unique original field and stale indices cannot delete a different provider', () => {
  const edited = addProviderToConfig(raw, { tag: 'b', type: 'local', path: 'new.json' }, [], false);
  assert.match(edited, /\/\* original \*\//);
  assert.deepEqual(data(edited), { ...config, outbound_providers: [{ ...p('b'), path: 'new.json' }, p('c')] });
  assert.equal(removeProviderFromConfig(raw, 1, 'b'), raw);
  for (const args of [[0, 'b'], ['b'], [{ key: 'outbound_providers', index: 0 }]]) {
    const result = data(removeProviderFromConfig(raw, ...args));
    assert.deepEqual(result.providers, [p('a')]);
    assert.deepEqual(result.outbound_providers, [p('c')]);
    assert.deepEqual(result.outbounds[0], group);
    assert.deepEqual(result.outbounds[1].outbound_providers, ['a', 'c']);
  }
});

test('B2-2 unchecking use_all_providers expands both fields exactly once and respects group spelling', () => {
  const unbound = data(setProviderGroupBinding(raw, 'a', 'g', false));
  assert.deepEqual(unbound.outbounds[0].providers, ['b', 'c']);
  const unchecked = setGroupUseAllProviders(raw, 'g', false);
  assert.deepEqual(data(unchecked).outbounds[0], { tag: 'g', type: 'selector', providers: ['a', 'b', 'c'] });
  assert.deepEqual(data(setGroupUseAllProviders(unchecked, 'g', true)), config);
  const mixed = JSON.stringify({ ...config, outbound_providers: [p('a'), p('b')],
    outbounds: [{ ...group, outbound_providers: ['b'] }] });
  assert.deepEqual(data(setGroupUseAllProviders(mixed, 'g', false)).outbounds[0].outbound_providers, ['a', 'b']);
  const added = data(addProviderToConfig(raw, p('d'), []));
  assert.deepEqual(added.outbounds[0].providers, ['a', 'b', 'c']);
});

test('B2-2 ambiguous tags refuse destructive and targeted mutations in both fields', () => {
  const dup = JSON.stringify({ ...config, outbound_providers: [p('a')] });
  assert.equal(addProviderToConfig(dup, p('a'), []), dup);
  assert.equal(removeProviderFromConfig(dup, 0, 'a'), dup);
  assert.equal(removeProviderFromConfig(dup, { key: 'providers', index: 0 }), dup);
  assert.equal(updateProviderFieldInConfig(dup, 'a', 'path', 'bad'), dup);
  assert.equal(setProviderHealthCheckInConfig(dup, 'a', false), dup);
  assert.equal(setProviderGroupBinding(dup, 'a', 'g', false), dup);
  assert.equal(convertRegionalGroupsToManualInConfig(dup), dup);
});

test('B2-2/B2-4 provider and group edits are atomic when a referenced section has duplicate keys', () => {
  const dup = '{"providers":[{"tag":"p"}],"outbounds":[{"type":"selector","tag":"g","providers":["p"],' +
    '"providers":["p"],"outbounds":["lan"]}]}';
  assert.equal(removeProviderFromConfig(dup, 'p'), dup);
  const mixed = '{"providers":[{"tag":"p","tag":"q"}],"outbounds":[{"type":"selector","tag":"g","outbounds":["lan"]}]}';
  assert.equal(addProviderToConfig(mixed, { tag: 'q' }, ['g']), mixed);
  assert.equal(setProviderHealthCheckInConfig(mixed, 'q', true), mixed);
  assert.equal(updateProviderFieldInConfig(mixed, 'q', 'path', 'new.json'), mixed);
  assert.equal(setProviderGroupBinding(raw, 'unknown', 'h', true), raw);
  const two = JSON.stringify({ ...config, outbounds: [group, group] });
  assert.equal(setGroupUseAllProviders(two, 'g', false), two);
  assert.equal(setProviderGroupBinding(two, 'a', 'g', false), two);
});

test('B2-2 same-type upserts preserve untouched fields and comments inside the second source', () => {
  const input = raw.replace('"b.json"', '/* path */"b.json"');
  const next = addProviderToConfig(input, { tag: 'b', path: 'replacement.json' }, [], false);
  assert.equal(next, input.replace('"b.json"', '"replacement.json"'));
  const malformed = '{"providers":"invalid"}';
  assert.equal(addProviderToConfig(malformed, p('a'), []), malformed);
});

test('P2-06 duplicate subscription diagnostics cover either URL field and reveal no values', () => {
  const issue = (a, b) => analyze({ providers: [a], outbound_providers: [b] }).issues
    .find(i => i.id === 'unused-local-provider');
  const sample = 'opaque-marker';
  for (const a of ['url', 'download_url']) for (const b of ['url', 'download_url']) {
    const warning = issue({ [a]: sample }, { [b]: ' ' + sample });
    assert.equal(warning.severity, 'info');
    assert.ok(!JSON.stringify(warning).includes(sample));
  }
  assert.ok(issue({ url: 'one', download_url: sample }, { url: sample, download_url: 'two' }));
  assert.equal(issue({ url: sample, download_url: sample }, { url: ' ' }), undefined);
});

test('P2-14/P2-07 HTTP clients are official, duplicate tags and provider download_detour are validated', () => {
  const http_clients = [{ tag: 'client' }, { tag: 'client' }];
  const cfg = { http_clients, experimental: { cache_file: { store_rdrc: true } } };
  assert.equal(analyze(cfg).schemaFlavor, 'modern-114');
  assert.ok(analyze(cfg).issues.some(i => i.id === 'dup-http-client-client' && i.severity === 'error'));
  const modernized = obj => data(core.modernizeConfig114(JSON.stringify(obj))).experimental.cache_file;
  assert.equal(modernized(cfg).store_dns, undefined);
  assert.equal(modernized({ ...cfg, providers: [] }).store_dns, true);
  const refs = { providers: [{ tag: 'a', download_detour: 'bad' }],
    outbound_providers: [{ tag: 'b', download_detour: 'good' }, { tag: 'c', download_detour: 'bad' }],
    endpoints: [{ type: 'tailscale', tag: 'good' }] };
  assert.deepEqual(analyze(refs).issues.map(i => i.id).filter(id => id.startsWith('ref-provider-detour-')),
    ['ref-provider-detour-a', 'ref-provider-detour-c']);
});
