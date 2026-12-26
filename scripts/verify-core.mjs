import assert from 'node:assert/strict';
import * as esbuild from 'esbuild';
import { FIXTURE_CONFIG, ROOT } from './verify-fixtures.mjs';
import { checkNodesAndPolicies } from './verify-policies.mjs';

export async function runCoreSuite() {
  const build = await esbuild.build({
    stdin: {
      contents: [
        "export * from './src/core/analyzer.ts';",
        "export * from './src/core/presets.ts';",
        "export * from './src/core/jsonc.ts';",
        "export * from './src/core/diff.ts';",
        "export * from './src/core/configOps.ts';",
        "export * from './src/core/tailscaleOps.ts';",
        "export * from './src/core/subConvert.ts';",
        "export * from './src/core/nodeOps.ts';",
        "export * from './src/core/ruleImport.ts';"
      ].join(' '), resolveDir: ROOT, loader: 'ts'
    }, bundle: true, write: false, format: 'esm', platform: 'browser'
  });
  const mod = await import('data:text/javascript,' + encodeURIComponent(build.outputFiles[0].text));
  console.log('[0] Core verification: built-in fixtures');
  // [1] Detect existing lint, apply fixes and preserve JSONC comments.
  const ana0 = mod.analyzeConfig(FIXTURE_CONFIG, null);
  assert.equal(ana0.syntaxErrors.length, 0);
  for (const id of ['shadow-route-final', 'fakeip-before-cn', 'ads-rule-too-late', 'urltest-missing-exclude',
    'public-api-no-secret', 'doh-pub-rate-limit', 'dns-cn-proxy-mismatch']) {
    assert.ok(ana0.issues.some(i => i.id === id), 'Missing initial lint: ' + id);
  }
  let patched = mod.fixShadowedRouteFinal(FIXTURE_CONFIG);
  patched = mod.fixFakeipRouteOrder(patched);
  patched = mod.hoistAdsRejectRule(patched);
  patched = mod.hoistDirectBeforeAds(patched);
  patched = mod.addUrltestExclude(patched);
  patched = mod.lockApiToLoopback(patched);
  patched = mod.preferAlidnsForCn(patched);
  const cnRules = mod.parseJsonc(patched).data.dns.rules.filter(r => r.rule_set?.includes('cn'));
  assert.deepEqual(cnRules.map(r => r.server), ['alidns-quic'], 'Expected CN DNS to switch to AliDNS');
  patched = mod.fixDnsProxyFrontOrder(patched);
  // Route options may still affect route.final. The legacy fix must leave them intact.
  const preserve = '{"route":{"rules":[{"action":"route-options","udp_disable_domain_unmapping":true}],"final":"direct"}}';
  assert.equal(mod.removeDeadRouteOptions(preserve), preserve, 'Lost final route options');
  patched = mod.switchRuleSetDownloadChannel(patched, 'proxy');
  const sets = mod.parseJsonc(patched).data.route.rule_set;
  const remote = sets.filter(rs => rs.type === 'remote');
  assert.ok(remote.length && remote.every(rs => rs.http_client === 'proxy') &&
    sets.filter(rs => rs.type === 'local').every(rs => !rs.http_client), 'Rule set channel did not switch');
  patched = mod.applyIpv6Mode(patched, 'disabled');
  for (const marker of ['【1.15 新特性】', '【开启 IPv6】', '【保留DNS内行注释】', '【保留路由内行注释】', '【修正】']) {
    if (!patched.includes(marker)) throw new Error(`Lost JSONC comment: ${marker}`);
  }
  const anaPatched = mod.analyzeConfig(patched, null);
  const nonInfoIssues = anaPatched.issues.filter((i) => i.severity !== 'info');
  if (nonInfoIssues.length !== 0) {
    throw new Error(`Expected 0 error/warning lint issues after v1.3.0 quick fixes, remaining: ${nonInfoIssues.map((i) => i.id).join(', ')}`);
  }
  const parsedDisabled = mod.parseJsonc(patched).data;
  if (parsedDisabled.dns.servers.find((s) => s.type === 'fakeip')?.inet6_range) {
    throw new Error('applyIpv6Mode(disabled) failed to clean fakeip.inet6_range');
  }
  console.log('[1] Deep analyzer, lossless JSONC quick-fixes & IPv6 FakeIP cleanup: PASS');

  // [1b] v1.4.0 Raw-slice comment-preserving moveJsoncArrayItem & removeJsoncArrayItem
  const commentDoc = `{
  "route": {
    "rules": [
      { "action": "sniff" }, // 【注释A-跟随sniff移动】
      { "protocol": "dns", "action": "hijack-dns" }, // 【注释B-保持在dns】
      { "protocol": "quic", "action": "reject" } // 【注释C-随删除一并清理】
    ]
  }
}`;
  const movedDown = mod.moveRouteRuleInConfig(commentDoc, 0, 2);
  const movedOrder = mod.parseJsonc(movedDown).data.route.rules.map((r) => r.action);
  if (JSON.stringify(movedOrder) !== JSON.stringify(['hijack-dns', 'reject', 'sniff'])) {
    throw new Error('moveJsoncArrayItem changed the wrong route positions: ' + JSON.stringify(movedOrder));
  }
  const movedLines = movedDown.split('\n');
  const sniffLineAfterMove = movedLines.find((l) => l.includes('"sniff"')) || '';
  if (!sniffLineAfterMove.includes('【注释A-跟随sniff移动】')) {
    throw new Error('moveJsoncArrayItem lost or misaligned same-line trailing comment: ' + movedDown);
  }
  const movedBack = mod.moveRouteRuleInConfig(movedDown, 2, 0);
  if (mod.parseJsonc(movedBack).errors.length > 0 || movedBack.trim() !== commentDoc.trim()) {
    throw new Error('moveJsoncArrayItem round-trip mismatch:\n' + movedBack);
  }
  const afterDelComment = mod.removeRouteRuleFromConfig(commentDoc, 2);
  if (afterDelComment.includes('【注释C-随删除一并清理】') || !afterDelComment.includes('【注释B-保持在dns】') || mod.parseJsonc(afterDelComment).errors.length > 0) {
    throw new Error('removeJsoncArrayItem failed clean comment deletion:\n' + afterDelComment);
  }
  console.log('[1b] v1.4.0 Raw-slice comment-preserving move & delete round-trip: PASS');

  // [1c] v1.4.0 Group type-switch (urltest <-> selector), global rename propagation, reference-safe group delete & DNS rules CRUD
  let grpCfg = mod.convertRegionalGroupsToManualInConfig(patched);
  const hkAfterManual = mod.parseJsonc(grpCfg).data.outbounds.find((o) => o.tag === 'HongKong');
  if (!hkAfterManual || hkAfterManual.type !== 'selector' || hkAfterManual.interval !== undefined) {
    throw new Error('convertRegionalGroupsToManualInConfig failed');
  }
  const hkIdx = mod.parseJsonc(grpCfg).data.outbounds.findIndex((o) => o.tag === 'HongKong');
  grpCfg = mod.renameOutboundGroupInConfig(grpCfg, hkIdx, 'HK-Manual');
  if (!mod.parseJsonc(grpCfg).data.outbounds.find((o) => o.tag === '📦 sing-box').outbounds.includes('HK-Manual')) {
    throw new Error('renameOutboundGroupInConfig failed to update parent selector outbounds');
  }
  grpCfg = mod.removeOutboundGroupFromConfig(grpCfg, hkIdx);
  const removedGroups = mod.parseJsonc(grpCfg).data.outbounds;
  const parent = removedGroups.find(o => o.tag === '📦 sing-box');
  if (!parent || removedGroups.length !== mod.parseJsonc(patched).data.outbounds.length - 1 ||
      removedGroups.some(o => o.tag === 'HK-Manual' || o.outbounds?.includes('HK-Manual'))) {
    throw new Error('removeOutboundGroupFromConfig left the deleted group referenced');
  }
  if (mod.analyzeConfig(grpCfg, null).issues.some((i) => i.severity === 'error')) {
    throw new Error('removeOutboundGroupFromConfig left dangling reference error');
  }
  const before = mod.parseJsonc(grpCfg).data.dns.rules;
  const rule = { domain_suffix: ['googleapis.cn'], server: 'fakeip' };
  const checkDns = (step, expected) => {
    const parsed = mod.parseJsonc(grpCfg);
    assert.equal(parsed.errors.length, 0, 'DNS syntax after ' + step);
    assert.deepEqual(parsed.data.dns.rules, expected, 'DNS order after ' + step);
  };
  grpCfg = mod.addDnsRuleToConfig(grpCfg, rule, 1);
  checkDns('add', [before[0], rule, ...before.slice(1)]);
  grpCfg = mod.moveDnsRuleInConfig(grpCfg, 1, 2);
  checkDns('move', [before[0], before[1], rule, ...before.slice(2)]);
  grpCfg = mod.removeDnsRuleFromConfig(grpCfg, 2);
  checkDns('remove', before);
  console.log('[1c] v1.4.0 Strategy group type-switch/rename/safe-delete & DNS rules CRUD: PASS');

  // [1d] v1.5.0 Bidirectional provider-group binding & automatic use_all_providers splitting
  const splitSeed = JSON.stringify({
    outbounds: [
      { type: 'selector', tag: 'Main', outbounds: ['direct'], use_all_providers: true },
      { type: 'selector', tag: 'AI-Group', outbounds: ['direct'], use_all_providers: true },
      { type: 'direct', tag: 'direct' }
    ],
    providers: [
      { type: 'remote', tag: 'SubA', url: 'https://a.example.com', path: './source/SubA.json' }
    ]
  }, null, 2);
  // Adding SubB while ONLY selecting 'Main' must automatically split AI-Group's use_all_providers into ['SubA']!
  let afterAddSubB = mod.addProviderToConfig(
    splitSeed,
    { type: 'remote', tag: 'SubB', url: 'https://b.example.com', path: './source/SubB.json' },
    ['Main'],
    true
  );
  const parsedSplit = mod.parseJsonc(afterAddSubB).data;
  const aiAfterAdd = parsedSplit.outbounds.find((o) => o.tag === 'AI-Group');
  const mainAfterAdd = parsedSplit.outbounds.find((o) => o.tag === 'Main');
  if (aiAfterAdd.use_all_providers || JSON.stringify(aiAfterAdd.providers) !== '["SubA"]') {
    throw new Error('Expected AI-Group use_all_providers auto-split to ["SubA"], got: ' + JSON.stringify(aiAfterAdd));
  }
  if (!mod.isGroupUsingProvider(mainAfterAdd, 'SubB') || mod.isGroupUsingProvider(aiAfterAdd, 'SubB')) {
    throw new Error('isGroupUsingProvider mismatch after addProviderToConfig');
  }
  // Toggle SubB ON for AI-Group, and SubA OFF for Main (splitting Main's use_all_providers to ['SubB'])
  afterAddSubB = mod.setProviderGroupBinding(afterAddSubB, 'SubB', 'AI-Group', true);
  afterAddSubB = mod.setProviderGroupBinding(afterAddSubB, 'SubA', 'Main', false);
  const parsedToggled = mod.parseJsonc(afterAddSubB).data;
  if (
    JSON.stringify(parsedToggled.outbounds.find((o) => o.tag === 'AI-Group').providers) !== '["SubA","SubB"]' ||
    JSON.stringify(parsedToggled.outbounds.find((o) => o.tag === 'Main').providers) !== '["SubB"]'
  ) {
    throw new Error('setProviderGroupBinding bidirectional toggle failed: ' + JSON.stringify(parsedToggled.outbounds));
  }
  console.log('[1d] v1.5.0 Bidirectional provider-group binding & use_all_providers auto-split: PASS');

  // [2] box4 PROXY_MODE=0 vs ebpf-in conflict & PROXY_MODE=3 Core mode
  const ebpfCfg = mod.switchPlatformInbounds(patched, 'android-ebpf');
  assert.equal(mod.parseJsonc(ebpfCfg).data.inbounds[0].type, 'ebpf', 'Expected Android eBPF inbound');
  const conflictBox4 = {
    variant: 'box4magisk', configFile: '/data/adb/box/scripts/tproxy.conf', binName: 'sing-box',
    proxyMode: 'blacklist', proxyMethod: 'TPROXY', rawProxyModeNum: 0, tproxyPort: 1536, redirPort: null, tunDevice: 'tun0', ipv6: true, raw: { PROXY_MODE: '0' }
  };
  const coreBox4 = { ...conflictBox4, proxyMethod: 'CORE', rawProxyModeNum: 3, raw: { PROXY_MODE: '3' } };
  if (!mod.analyzeConfig(ebpfCfg, conflictBox4).issues.some((i) => i.fixable === 'set-box4-core-mode')) {
    throw new Error('Expected set-box4-core-mode issue when ebpf-in runs under PROXY_MODE=0');
  }
  if (mod.analyzeConfig(ebpfCfg, coreBox4).issues.some((i) => i.category === 'box4')) {
    throw new Error('Unexpected box4 issue under PROXY_MODE=3 Core mode');
  }
  console.log('[2] box4 ebpf-in vs PROXY_MODE=0 conflict detection & PROXY_MODE=3 Core pass: PASS');

  // [2a] v1.7.1 ebpf-in cnip bypass_rule_set & direct-before-ads whitelist hoisting
  const ebpfNoBypass = mod.patchJsonc(ebpfCfg, ['inbounds', 0, 'local', 'bypass_rule_set'], undefined);
  if (!mod.analyzeConfig(ebpfNoBypass, coreBox4).issues.some((i) => i.fixable === 'add-ebpf-cnip-bypass')) {
    throw new Error('Expected add-ebpf-cnip-bypass lint issue when ebpf-in lacks local.bypass_rule_set');
  }
  const ebpfWithBypass = mod.addEbpfCnipBypass(ebpfNoBypass);
  if (JSON.stringify(mod.parseJsonc(ebpfWithBypass).data.inbounds[0].local.bypass_rule_set) !== '["cnip"]') {
    throw new Error('addEbpfCnipBypass failed to set ["cnip"]');
  }
  const adsBeforeDirectSeed = JSON.stringify({
    dns: {
      servers: [{ type: 'quic', tag: 'ali', server: '223.5.5.5' }],
      rules: [
        { rule_set: ['geosite-category-ads-all'], action: 'reject' },
        { rule_set: ['direct'], server: 'ali' }
      ]
    },
    outbounds: [{ type: 'direct', tag: 'direct' }],
    route: {
      rules: [
        { action: 'sniff' },
        { rule_set: ['geosite-category-ads-all'], action: 'reject' },
        { rule_set: ['direct'], outbound: 'direct' }
      ],
      rule_set: [
        { type: 'remote', tag: 'geosite-category-ads-all', url: 'https://example.com/ads.srs' },
        { type: 'local', tag: 'direct', format: 'source', path: './source/direct.json' }
      ]
    }
  }, null, 2);
  if (!mod.analyzeConfig(adsBeforeDirectSeed, null).issues.some((i) => i.fixable === 'hoist-direct-before-ads')) {
    throw new Error('Expected hoist-direct-before-ads warning when ads precedes direct whitelist');
  }
  const afterHoistDirect = mod.hoistDirectBeforeAds(adsBeforeDirectSeed);
  const parsedHoist = mod.parseJsonc(afterHoistDirect).data;
  if (
    parsedHoist.dns.rules[0].rule_set[0] !== 'direct' ||
    parsedHoist.route.rules[1].rule_set[0] !== 'direct'
  ) {
    throw new Error('hoistDirectBeforeAds failed to hoist direct before ads');
  }
  console.log('[2a] v1.7.1 ebpf-in cnip bypass_rule_set & direct-before-ads whitelist hoisting: PASS');


  // [2b] Legacy 1.11 config modernization (address-based DNS + dns.fakeip + type="dns" outbound)
  const legacy111 = JSON.stringify({
    dns: {
      servers: [
        { tag: 'ali', address: 'https://223.5.5.5/dns-query', detour: 'direct' },
        { tag: 'block-dns', address: 'rcode://success' },
        { tag: 'fakeip', address: 'fakeip' }
      ],
      rules: [{ domain_suffix: ['ads.example.com'], server: 'block-dns' }, { server: 'fakeip' }],
      fakeip: { enabled: true, inet4_range: '198.18.0.0/15' },
      independent_cache: true
    },
    inbounds: [{ type: 'tun', tag: 'tun-in', address: ['172.19.0.1/30'], stack: 'system', sniff: true }],
    outbounds: [{ type: 'direct', tag: 'direct' }, { type: 'dns', tag: 'dns-out' }],
    route: { rules: [{ protocol: 'dns', outbound: 'dns-out' }], final: 'direct' }
  }, null, 2);
  const mod114 = mod.modernizeConfig114(legacy111);
  const upgraded = mod.parseJsonc(mod114).data;
  assert.ok(!upgraded.dns.fakeip && upgraded.dns.servers.every(s => s.type && !s.address) &&
    upgraded.outbounds.every(o => o.type !== 'dns') && upgraded.route.rules.some(r => r.action === 'hijack-dns'),
    'Legacy modernization did not replace obsolete fields');
  const ana114 = mod.analyzeConfig(mod114, null);
  if (ana114.issues.some((i) => i.severity === 'error' || i.id === 'dep-legacy-fields')) {
    throw new Error('Legacy 1.11 -> 1.14 modernization left errors/deprecations: ' + JSON.stringify(ana114.issues));
  }
  console.log('[2b] Legacy 1.11 config (address DNS + dns.fakeip + dns-out + sniff) one-click modernization: PASS');

  checkNodesAndPolicies(mod);
  return mod;
}
