import assert from 'node:assert/strict';

export function checkNodesAndPolicies(mod) {
  // [3] Inline node CRUD and parent selector references
  const clashYaml = `
proxies:
  - name: "JP-Reality"
    type: vless
    server: jp.example.com
    port: 443
    uuid: 11111111-2222-3333-4444-555555555555
    network: grpc
    client-fingerprint: chrome
    reality-opts:
      public-key: pub123
      short-id: 01ab
    grpc-opts:
      grpc-service-name: gunSvc
  - { name: "HK-HY2", type: hysteria2, server: hk.example.com, port: 443, password: pw, mport: "20000-30000", obfs: salamander, obfs-password: opw }
`;
  const convClash = mod.convertExternalConfigToSingBox(clashYaml, 'clash.yaml');
  if (convClash.kind !== 'converted' || convClash.nodeCount !== 2) throw new Error('Clash YAML conversion failed');
  const mainGrp = mod.analyzeConfig(convClash.content, null).primaryProxyTag;
  let inlineCfg = mod.addInlineNodesToConfig(convClash.content, [{ type: 'anytls', tag: 'SG-AnyTLS', server: 'sg.example.com', server_port: 443, password: 'pw' }], mainGrp ? [mainGrp] : []);
  inlineCfg = mod.updateInlineNodeInConfig(inlineCfg, 'SG-AnyTLS', { type: 'anytls', tag: 'SG-AnyTLS-Renamed', server: 'sg2.example.com', server_port: 8443, password: 'pw' });
  const anaInline = mod.analyzeConfig(inlineCfg, null);
  if (anaInline.inlineNodes.length !== 3 || !mainGrp || !anaInline.parsed.outbounds.find((o) => o.tag === mainGrp)?.outbounds?.includes('SG-AnyTLS-Renamed')) {
    throw new Error('Inline outbounds add/rename propagation failed');
  }
  inlineCfg = mod.removeInlineNodeFromConfig(inlineCfg, 'SG-AnyTLS-Renamed');
  if (mod.analyzeConfig(inlineCfg, null).issues.some((i) => i.severity === 'error')) {
    throw new Error('Inline outbound removal left dangling reference');
  }
  const after = mod.analyzeConfig(inlineCfg, null);
  const selected = after.parsed.outbounds.find(o => o.tag === mainGrp);
  assert.ok(selected && after.inlineNodes.length === 2 &&
    !after.parsed.outbounds.some(o => o.tag === 'SG-AnyTLS-Renamed' || o.outbounds?.includes('SG-AnyTLS-Renamed')),
    'Inline removal did not delete the node and all parent references');
  console.log('[3] Clash converter & inline outbounds lossless CRUD: PASS');

  // [3b] v1.6.0 Borrowed ecosystem features: Sub-Store node operators, reverse URI export, SIP008, Classical rule parser & Policy Matrix
  const sip008 = JSON.stringify({
    version: 1,
    servers: [{ server: 'hk.ss.example.com', server_port: 8388, password: 'pw', method: '2022-blake3-aes-128-gcm', remarks: '香港 SS01' }]
  });
  const sipConv = mod.convertAnyInputToNodes(sip008);
  if (sipConv.format !== 'sip008-json' || sipConv.outbounds.length !== 1) {
    throw new Error('SIP008 parser failed: ' + JSON.stringify(sipConv));
  }
  let opNodes = [
    { ...sipConv.outbounds[0], tls: { enabled: true, ech: { enabled: true } } },
    mod.NODE_PROTOCOL_TEMPLATES[0].create()
  ];
  const flagged = mod.applyBatchNodeOperator(opNodes, { kind: 'add-flag' });
  if (!flagged.nodes[0].tag.startsWith('🇭🇰 ')) throw new Error('Sub-Store flag operator failed: ' + flagged.nodes[0].tag);
  const noEch = mod.applyBatchNodeOperator(flagged.nodes, { kind: 'strip-ech' });
  if (noEch.nodes[0].tls?.ech) throw new Error('strip-ech operator failed');
  const expLinks = mod.exportNodesToSubscription(noEch.nodes, false);
  if (expLinks.count !== 2 || !expLinks.text.includes('ss://') || !expLinks.text.includes('vless://')) {
    throw new Error('Reverse share-URI exporter failed: ' + expLinks.text);
  }
  const classical = [
    'payload:',
    '  - DOMAIN-SUFFIX,openai.com,Proxy',
    '  - DOMAIN-KEYWORD,anthropic',
    '  - IP-CIDR,91.108.4.0/22,Telegram,no-resolve',
    '  - DST-PORT,41641,DIRECT',
    '  - PROCESS-NAME,com.miHoYo.Yuanshen,DIRECT',
    '  - ||doubleclick.net^',
    '  - +.claude.ai'
  ].join('\n');
  const clsParsed = mod.parseClassicalRulesText(classical, 'domain_suffix');
  if (
    clsParsed.count !== 7 ||
    !clsParsed.buckets.domain_suffix.includes('openai.com') ||
    !clsParsed.buckets.domain_suffix.includes('claude.ai') ||
    !clsParsed.buckets.domain_suffix.includes('doubleclick.net') ||
    !clsParsed.buckets.ip_cidr.includes('91.108.4.0/22') ||
    !clsParsed.buckets.port.includes('41641') ||
    !clsParsed.buckets.package_name.includes('com.miHoYo.Yuanshen')
  ) {
    throw new Error('Classical Surge/Clash/AdGuard rule parser failed: ' + JSON.stringify(clsParsed));
  }
  const matrix = mod.evaluatePolicyMatrix({
    dns: { rules: [
      { query_type: 'AAAA', action: 'reject' },
      { domain_suffix: ['.cn'], server: 'local' }
    ], final: 'remote' },
    route: { rules: [
      { clash_mode: 'Global', outbound: 'proxy' },
      { clash_mode: 'Direct', outbound: 'direct' },
      { ip_is_private: true, outbound: 'lan' },
      { ip_cidr: ['100.64.0.0/10'], outbound: 'ts' },
      { domain_suffix: ['.cn'], outbound: 'direct' }
    ], final: 'proxy' }
  }, {});
  assert.deepEqual(matrix.map(r => [r.sampleTarget, r.ruleDnsA, r.ruleDnsAAAA, r.ruleRoute, r.globalRoute, r.directRoute]), [
    ['www.bilibili.com.cn', 'local', 'reject', 'direct', 'proxy', 'direct'],
    ['api.openai.com', 'remote', 'reject', 'proxy', 'proxy', 'direct'],
    ['rr1---sn-j5o76n7e.xn--ngstr-lra8j.com', 'remote', 'reject', 'proxy', 'proxy', 'direct'],
    ['192.168.1.1', '-', '-', 'lan', 'proxy', 'direct'],
    ['100.105.104.16', '-', '-', 'ts', 'proxy', 'direct']
  ], 'Policy matrix DNS and route decisions');
  console.log('[3b] Node operators, SIP008, URI export, classical rules and policy matrix: PASS');

  const route = { rules: [
    { package_name: ['com.miHoYo.Yuanshen'], outbound: 'game' },
    { ip_cidr: ['2001:db8::/32'], outbound: 'v6' },
    { network: ['udp'], port: [41641], outbound: 'ts-ep' },
    { network: ['tcp'], port: [443], outbound: 'web' }
  ], final: 'other' };
  for (const [domain, network, expected] of [
    ['100.105.104.16:41641', 'udp', 'ts-ep'], ['100.105.104.16:41641', 'tcp', 'other'],
    ['host.example:443', 'tcp', 'web'], ['host.example:443', 'udp', 'other'],
    ['2001:db8::7', 'tcp', 'v6'], ['2001:db9::7', 'tcp', 'other'],
    ['com.miHoYo.Yuanshen', 'tcp', 'game'], ['com.other', 'tcp', 'other']
  ]) {
    const { routeTrace } = mod.simulateDomainMatch({ route }, {
      domain, network, clashMode: 'Rule', queryType: 'A', ipVersion: domain.startsWith('2001:') ? 6 : 4
    });
    assert.deepEqual(routeTrace.filter(s => s.matched).map(s => s.result),
      ['outbound → ' + expected], 'Simulator: ' + network + ' ' + domain);
  }
  console.log('[4] TCP/UDP, port, IPv6 CIDR and package simulator: PASS (8/8)');
}
