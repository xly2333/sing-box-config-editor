import { isAdsRouteRule, isCnOrDirectRouteRule, isUnconditionalRule } from './analyzer';
import { collectNestedRuleArray, collectRuleConditions, toStringArray } from './analyzerHelpers';
import { insertJsoncArrayItem, moveJsoncArrayItem, parseJsonc, patchJsonc, patchJsoncMany, removeJsoncArrayItem } from './jsonc';
import { DEFAULT_EXCLUDE, collectFakeIpPrefixes } from './presetsModernize';
import type { Box4ConfigInfo } from './types';

export { DEFAULT_EXCLUDE, modernizeConfig114, applyIpv6Mode } from './presetsModernize';

export function fixShadowedRouteFinal(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg || !Array.isArray(cfg.route?.rules)) return rawText;
  const rules = cfg.route.rules;
  const idx = rules.findIndex((r: any) => isUnconditionalRule(r) && typeof r.outbound === 'string');
  if (idx === -1) return rawText;
  return removeJsoncArrayItem(rawText, ['route', 'rules'], idx);
}

export function fixFakeipRouteOrder(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  const rules: any[] = Array.isArray(cfg?.route?.rules) ? cfg.route.rules : [];
  if (!rules.length) return rawText;
  const prefixes = collectFakeIpPrefixes(cfg);
  const isFakeCidr = (c: string) => {
    const low = c.toLowerCase();
    return prefixes.v4.some((p) => low.startsWith(p)) || prefixes.v6.some((p) => low.startsWith(p));
  };
  const fakeIdx = rules.findIndex(
    (r) => toStringArray(r?.ip_cidr).some(isFakeCidr) && typeof r?.outbound === 'string'
  );
  if (fakeIdx === -1) return rawText;
  let lastCnIdx = -1;
  rules.forEach((r, idx) => {
    if (isCnOrDirectRouteRule(r)) lastCnIdx = idx;
  });
  if (lastCnIdx <= fakeIdx) return rawText;
  return moveJsoncArrayItem(rawText, ['route', 'rules'], fakeIdx, lastCnIdx);
}

export function hoistAdsRejectRule(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  const rules: any[] = Array.isArray(cfg?.route?.rules) ? cfg.route.rules : [];
  if (!rules.length) return rawText;
  const adsIdx = rules.findIndex((r) => isAdsRouteRule(r));
  if (adsIdx <= 0) return rawText;
  let targetIdx = 0;
  rules.forEach((r, idx) => {
    const rs = collectNestedRuleArray(r, 'rule_set');
    const isStandaloneDirect = rs.includes('direct') && !rs.some((x) => /^(cn|cnip|geosite-cn|geoip-cn)$/i.test(x));
    if (idx < adsIdx && (r?.action === 'sniff' || r?.action === 'hijack-dns' || isStandaloneDirect || (r?.action === 'reject' && idx <= 6))) {
      targetIdx = idx + 1;
    }
  });
  if (targetIdx >= adsIdx) return rawText;
  return moveJsoncArrayItem(rawText, ['route', 'rules'], adsIdx, targetIdx);
}

export function addUrltestExclude(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  const obs: any[] = Array.isArray(cfg?.outbounds) ? cfg.outbounds : [];
  let next = rawText;
  obs.forEach((o, idx) => {
    const hasProv = Boolean(o?.use_all_providers || toStringArray(o?.providers).length > 0 || toStringArray(o?.outbound_providers).length > 0);
    if (o?.type === 'urltest' && hasProv && !o?.include && !o?.exclude) {
      next = patchJsonc(next, ['outbounds', idx, 'exclude'], DEFAULT_EXCLUDE);
    }
  });
  return next;
}

export function lockApiToLoopback(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;
  let next = rawText;
  const ctrl = String(cfg.experimental?.clash_api?.external_controller || '').trim();
  if (ctrl && !String(cfg.experimental?.clash_api?.secret || '').trim()) {
    const portMatch = /:(\d+)$/.exec(ctrl);
    const port = portMatch ? portMatch[1] : '9090';
    next = patchJsonc(next, ['experimental', 'clash_api', 'external_controller'], `127.0.0.1:${port}`);
  }
  if (Array.isArray(cfg.services)) {
    cfg.services.forEach((s: any, idx: number) => {
      if (s?.type === 'api' && !String(s?.secret || '').trim() && (!s.listen || s.listen === '::' || s.listen === '0.0.0.0')) {
        next = patchJsonc(next, ['services', idx, 'listen'], '127.0.0.1');
      }
    });
  }
  return next;
}

export function preferAlidnsForCn(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;
  const dnsServers: any[] = Array.isArray(cfg.dns?.servers) ? cfg.dns.servers : [];
  const dohPub = dnsServers.find((s) => s?.server === 'doh.pub' || (typeof s?.address === 'string' && s.address.includes('doh.pub')));
  const ali = dnsServers.find((s) => s?.tag === 'alidns-quic' || s?.server === 'dns.alidns.com');
  if (!dohPub?.tag || !ali?.tag || !Array.isArray(cfg.dns?.rules)) return rawText;
  let next = rawText;
  cfg.dns.rules.forEach((r: any, idx: number) => {
    if (toStringArray(r?.rule_set).includes('cn') && r?.server === dohPub.tag) {
      next = patchJsonc(next, ['dns', 'rules', idx, 'server'], ali.tag);
    }
  });
  return next;
}

export function applyAntiCheatShield(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;
  const patches: Array<{ path: (string | number)[]; value: unknown }> = [
    { path: ['route', 'find_process'], value: false }
  ];
  if (Array.isArray(cfg.inbounds)) {
    const tunIdx = cfg.inbounds.findIndex((i: any) => i?.type === 'tun');
    if (tunIdx !== -1) {
      patches.push({ path: ['inbounds', tunIdx, 'strict_route'], value: false });
      if ('stack' in cfg.inbounds[tunIdx]) {
        patches.push({ path: ['inbounds', tunIdx, 'stack'], value: undefined });
      }
    }
  }
  return patchJsoncMany(rawText, patches);
}

export function extractGameDomains(cfg: any): {
  dnsIdx: number;
  routeIdx: number;
  dnsIndices: number[];
  routeIndices: number[];
  domains: string[];
} {
  const dnsRules: any[] = Array.isArray(cfg?.dns?.rules) ? cfg.dns.rules : [];
  const routeRules: any[] = Array.isArray(cfg?.route?.rules) ? cfg.route.rules : [];
  const isGameRule = (r: any) =>
    Array.isArray(r?.domain_suffix) &&
    r.domain_suffix.some((d: string) => /mihoyo|hoyoverse|yuanshen|bhsr|juequling/i.test(d));

  const dnsIndices: number[] = [];
  dnsRules.forEach((r, idx) => { if (isGameRule(r)) dnsIndices.push(idx); });
  const routeIndices: number[] = [];
  routeRules.forEach((r, idx) => { if (isGameRule(r)) routeIndices.push(idx); });

  const dnsIdx = dnsIndices[0] ?? -1;
  const routeIdx = routeIndices[0] ?? -1;
  const src = routeIdx !== -1 ? routeRules[routeIdx] : dnsIdx !== -1 ? dnsRules[dnsIdx] : null;
  return {
    dnsIdx,
    routeIdx,
    dnsIndices,
    routeIndices,
    domains: Array.isArray(src?.domain_suffix) ? [...src.domain_suffix] : []
  };
}

export function syncGameDomains(rawText: string, domains: string[]): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;
  const clean = Array.from(new Set(domains.map((d) => d.trim()).filter(Boolean)));
  const found = extractGameDomains(cfg);
  const patches: Array<{ path: (string | number)[]; value: unknown }> = [];
  for (const di of found.dnsIndices) patches.push({ path: ['dns', 'rules', di, 'domain_suffix'], value: clean });
  for (const ri of found.routeIndices) patches.push({ path: ['route', 'rules', ri, 'domain_suffix'], value: clean });
  return patchJsoncMany(rawText, patches);
}

export function syncBox4Inbound(rawText: string, box4: Box4ConfigInfo): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;
  const inbounds: any[] = Array.isArray(cfg.inbounds) ? cfg.inbounds : [];
  const method = (box4.proxyMethod || 'TPROXY').toUpperCase();

  if (method === 'CORE') {
    if (inbounds.some((i) => i?.type === 'ebpf' || i?.type === 'tun')) return rawText;
    return switchPlatformInbounds(rawText, 'android-ebpf');
  }

  if (method === 'TPROXY' || method === 'MIXED') {
    const port = box4.tproxyPort || 1536;
    const idx = inbounds.findIndex((i) => i?.type === 'tproxy');
    if (idx !== -1) return patchJsonc(rawText, ['inbounds', idx, 'listen_port'], port);
    return insertJsoncArrayItem(rawText, ['inbounds'], inbounds.length, {
      type: 'tproxy', tag: 'tproxy-in', listen: '::', listen_port: port
    });
  }

  if (method === 'REDIRECT') {
    const port = box4.redirPort || 9797;
    const idx = inbounds.findIndex((i) => i?.type === 'redirect');
    if (idx !== -1) return patchJsonc(rawText, ['inbounds', idx, 'listen_port'], port);
    return insertJsoncArrayItem(rawText, ['inbounds'], inbounds.length, {
      type: 'redirect', tag: 'redirect-in', listen: '::', listen_port: port
    });
  }

  const tunIdx = inbounds.findIndex((i) => i?.type === 'tun');
  const dev = box4.tunDevice || 'tun0';
  if (tunIdx !== -1) return patchJsonc(rawText, ['inbounds', tunIdx, 'interface_name'], dev);
  return insertJsoncArrayItem(rawText, ['inbounds'], inbounds.length, {
    type: 'tun',
    tag: 'tun-in',
    interface_name: dev,
    mtu: 1400,
    address: box4.ipv6 === false ? ['172.19.0.1/30'] : ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'],
    auto_route: true,
    strict_route: false
  });
}

const AUX_LOCAL_INBOUND_TYPES = new Set(['mixed', 'socks', 'http', 'direct']);

export function switchPlatformInbounds(
  rawText: string,
  target: 'windows-tun' | 'box4-tproxy' | 'box4-redirect' | 'android-ebpf' | 'mixed-only',
  tproxyPort = 1536
): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;

  const existingInbounds: any[] = Array.isArray(cfg.inbounds) ? cfg.inbounds : [];
  const auxInbounds = existingInbounds.filter((i) => AUX_LOCAL_INBOUND_TYPES.has(String(i?.type || '').toLowerCase()));
  const defaultMixed = { type: 'mixed', tag: 'mixed_in', listen: '127.0.0.1', listen_port: 7080 };

  let next = rawText;

  if (target === 'android-ebpf' || target === 'box4-tproxy' || target === 'box4-redirect') {
    const rules: any[] = Array.isArray(cfg.route?.rules) ? cfg.route.rules : [];
    rules.forEach((r, idx) => {
      if (r?.action === 'hijack-dns' && r?.type === 'logical' && Array.isArray(r.rules)) {
        r.rules.forEach((sub: any, sIdx: number) => {
          if (sub?.port === 53 && sub?.ip_cidr) {
            next = patchJsonc(next, ['route', 'rules', idx, 'rules', sIdx, 'ip_cidr'], undefined);
          }
        });
      }
    });
  }

  if (target === 'android-ebpf') {
    const oldEbpf = existingInbounds.find((i) => i?.type === 'ebpf');
    const hasTs = Array.isArray(cfg.endpoints) && cfg.endpoints.some((e: any) => e?.type === 'tailscale');
    const prevLocal = oldEbpf?.local && typeof oldEbpf.local === 'object' ? oldEbpf.local : {};
    const localObj: Record<string, any> = {
      ...prevLocal,
      enabled: prevLocal.enabled !== undefined ? prevLocal.enabled : true
    };
    const rsTags = new Set<string>();
    (Array.isArray(cfg.route?.rule_set) ? cfg.route.rule_set : []).forEach((rs: any) => toStringArray(rs?.tag).forEach((t) => rsTags.add(t)));
    const cnipTag = ['cnip', 'geoip-cn', 'cn-ip'].find((t) => rsTags.has(t));
    if (cnipTag && (!Array.isArray(localObj.bypass_rule_set) || localObj.bypass_rule_set.length === 0)) {
      localObj.bypass_rule_set = [cnipTag];
    }
    if (hasTs && (!Array.isArray(localObj.bypass_exclude) || localObj.bypass_exclude.length === 0)) {
      localObj.bypass_exclude = ['100.64.0.0/10', 'fd7a:115c:a1e0::/48'];
    }
    const ebpfObj: Record<string, any> = {
      ...(oldEbpf || {}),
      type: 'ebpf',
      tag: oldEbpf?.tag || 'ebpf-in',
      local: localObj
    };
    return patchJsonc(next, ['inbounds'], [ebpfObj, ...auxInbounds]);
  }

  if (target === 'box4-tproxy') {
    return patchJsonc(next, ['inbounds'], [
      { type: 'tproxy', tag: 'tproxy-in', listen: '::', listen_port: tproxyPort },
      ...(auxInbounds.length ? auxInbounds : [defaultMixed])
    ]);
  }

  if (target === 'box4-redirect') {
    return patchJsonc(next, ['inbounds'], [
      { type: 'redirect', tag: 'redirect-in', listen: '::', listen_port: tproxyPort },
      ...(auxInbounds.length ? auxInbounds : [defaultMixed])
    ]);
  }

  if (target === 'mixed-only') {
    return patchJsonc(next, ['inbounds'], auxInbounds.length ? auxInbounds : [defaultMixed]);
  }

  const oldTun = existingInbounds.find((i) => i?.type === 'tun');
  const tunObj: Record<string, any> = {
    ...(oldTun || {}),
    type: 'tun',
    tag: oldTun?.tag || 'tun-in',
    mtu: oldTun?.mtu || 1400,
    address: Array.isArray(oldTun?.address) && oldTun.address.length ? oldTun.address : ['10.8.0.1/24', 'fdfe:dcba:9876::1/126'],
    route_exclude_address: Array.isArray(oldTun?.route_exclude_address) && oldTun.route_exclude_address.length
      ? oldTun.route_exclude_address
      : ['192.168.0.0/16', '172.16.0.0/12', '100.64.0.0/10', 'fd7a:115c:a1e0::/48'],
    auto_route: true,
    strict_route: false
  };
  delete tunObj.stack;
  return patchJsonc(next, ['inbounds'], [
    tunObj,
    ...(auxInbounds.length ? auxInbounds : [defaultMixed])
  ]);
}

export function switchRuleSetMirror(rawText: string, target: 'jsdelivr' | 'gh-proxy' | 'raw'): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg || !Array.isArray(cfg.route?.rule_set)) return rawText;
  let next = rawText;
  cfg.route.rule_set.forEach((rs: any, idx: number) => {
    if (rs?.type !== 'remote' || typeof rs.url !== 'string') return;
    const u = rs.url;
    let owner = '', repo = '', ref = '', filePath = '';
    const jsd = /^https:\/\/cdn\.jsdelivr\.net\/gh\/([^/]+)\/([^/@]+)@([^/]+)\/(.+)$/.exec(u);
    const rawRefs = /^(?:https:\/\/gh-proxy\.com\/)?https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/refs\/(?:heads|tags)\/([^/]+)\/(.+)$/.exec(u);
    const raw = /^(?:https:\/\/gh-proxy\.com\/)?https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/.exec(u);
    if (jsd) [, owner, repo, ref, filePath] = jsd;
    else if (rawRefs) [, owner, repo, ref, filePath] = rawRefs;
    else if (raw) [, owner, repo, ref, filePath] = raw;
    else return;

    const newUrl = target === 'jsdelivr'
      ? `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${ref}/${filePath}`
      : target === 'gh-proxy'
        ? `https://gh-proxy.com/https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${filePath}`
        : `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${filePath}`;
    if (newUrl !== u) next = patchJsonc(next, ['route', 'rule_set', idx, 'url'], newUrl);
  });
  return next;
}

export function switchRuleSetDownloadChannel(rawText: string, channel: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg || !Array.isArray(cfg.route?.rule_set)) return rawText;
  const usesHttpClients = Array.isArray(cfg.http_clients) && cfg.http_clients.length > 0;
  const field = usesHttpClients ? 'http_client' : 'download_detour';
  const val = channel.trim() || undefined;
  let next = rawText;
  cfg.route.rule_set.forEach((rs: any, idx: number) => {
    if (rs?.type === 'remote') {
      next = patchJsonc(next, ['route', 'rule_set', idx, field], val);
    }
  });
  return next;
}

export function fixDnsProxyFrontOrder(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg || !Array.isArray(cfg.dns?.rules)) return rawText;
  const dnsServers: any[] = Array.isArray(cfg.dns?.servers) ? cfg.dns.servers : [];
  const outbounds: any[] = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
  const directTags = outbounds.filter((o: any) => o?.type === 'direct' && typeof o?.tag === 'string').map((o: any) => String(o.tag));
  const fakeSrv = dnsServers.find((s) => s?.type === 'fakeip');
  const proxyDnsSrv = fakeSrv || dnsServers.find((s) => s?.detour && !directTags.includes(s.detour));
  if (!proxyDnsSrv?.tag) return rawText;

  const routeRules: any[] = Array.isArray(cfg.route?.rules) ? cfg.route.rules : [];
  const allRouteConds = collectRuleConditions(routeRules);
  const cands = ['proxy', 'gfw', 'domain-ai', 'geosite-geolocation-!cn'];
  const activeProxySets = cands.filter((tag) =>
    allRouteConds.some((r: any) => toStringArray(r?.rule_set).includes(tag) && r?.outbound && !directTags.includes(r.outbound))
  );
  if (activeProxySets.length === 0) return rawText;

  const cnDnsIdx = cfg.dns.rules.findIndex((r: any) => {
    const rs = collectNestedRuleArray(r, 'rule_set').map((x) => x.toLowerCase());
    const sfx = collectNestedRuleArray(r, 'domain_suffix').map((x) => x.toLowerCase());
    return (rs.includes('cn') || rs.includes('geosite-cn') || sfx.includes('.cn')) && typeof r?.server === 'string';
  });
  if (cnDnsIdx === -1) return rawText;

  if (fakeSrv?.tag) {
    const hasV6Range = Boolean(fakeSrv.inet6_range || cfg.dns?.fakeip?.inet6_range);
    if (hasV6Range) {
      return insertJsoncArrayItem(rawText, ['dns', 'rules'], cnDnsIdx, {
        rule_set: activeProxySets,
        query_type: ['A', 'AAAA'],
        server: fakeSrv.tag
      });
    }
    let next = insertJsoncArrayItem(rawText, ['dns', 'rules'], cnDnsIdx, {
      rule_set: activeProxySets,
      query_type: ['A'],
      server: fakeSrv.tag
    });
    next = insertJsoncArrayItem(next, ['dns', 'rules'], cnDnsIdx, {
      rule_set: activeProxySets,
      query_type: ['AAAA'],
      action: 'predefined',
      rcode: 'NOERROR'
    });
    return next;
  }

  return insertJsoncArrayItem(rawText, ['dns', 'rules'], cnDnsIdx, {
    rule_set: activeProxySets,
    server: proxyDnsSrv.tag
  });
}

export function removeDeadRouteOptions(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  const rules: any[] = Array.isArray(cfg?.route?.rules) ? cfg.route.rules : [];
  let next = rawText;
  for (let i = rules.length - 1; i >= 0; i--) {
    if (rules[i]?.action === 'route-options' && !rules.slice(i + 1).some((r: any) => typeof r?.outbound === 'string')) {
      next = removeJsoncArrayItem(next, ['route', 'rules'], i);
    }
  }
  return next;
}

export function addEbpfCnipBypass(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg || !Array.isArray(cfg.inbounds)) return rawText;
  const ebpfIdx = cfg.inbounds.findIndex((i: any) => i?.type === 'ebpf');
  if (ebpfIdx === -1) return rawText;
  const rsTags = new Set<string>();
  (Array.isArray(cfg.route?.rule_set) ? cfg.route.rule_set : []).forEach((rs: any) => toStringArray(rs?.tag).forEach((t) => rsTags.add(t)));
  const cnipTag = ['cnip', 'geoip-cn', 'cn-ip'].find((t) => rsTags.has(t));
  if (!cnipTag) return rawText;
  const cur = toStringArray(cfg.inbounds[ebpfIdx]?.local?.bypass_rule_set);
  if (cur.includes(cnipTag)) return rawText;
  let next = patchJsonc(rawText, ['inbounds', ebpfIdx, 'local', 'enabled'], true);
  next = patchJsonc(next, ['inbounds', ebpfIdx, 'local', 'bypass_rule_set'], [...cur, cnipTag]);
  return next;
}

export function hoistDirectBeforeAds(rawText: string): string {
  let next = rawText;
  const isStandalone = (r: any) => {
    const rs = collectNestedRuleArray(r, 'rule_set');
    return rs.includes('direct') && !rs.some((x) => /^(cn|cnip|geosite-cn|geoip-cn)$/i.test(x));
  };
  {
    const { data: cfg } = parseJsonc<any>(next);
    const dnsRules: any[] = Array.isArray(cfg?.dns?.rules) ? cfg.dns.rules : [];
    const adsIdx = dnsRules.findIndex((r) => collectNestedRuleArray(r, 'rule_set').some((x) => /ads|adblock|awavenue/i.test(x)));
    const dirIdx = dnsRules.findIndex((r) => isStandalone(r));
    if (adsIdx !== -1 && dirIdx !== -1 && dirIdx > adsIdx) {
      next = moveJsoncArrayItem(next, ['dns', 'rules'], dirIdx, adsIdx);
    }
  }
  {
    const { data: cfg } = parseJsonc<any>(next);
    const routeRules: any[] = Array.isArray(cfg?.route?.rules) ? cfg.route.rules : [];
    const adsIdx = routeRules.findIndex((r) => isAdsRouteRule(r));
    const dirIdx = routeRules.findIndex((r) => isStandalone(r));
    if (adsIdx !== -1 && dirIdx !== -1 && dirIdx > adsIdx) {
      next = moveJsoncArrayItem(next, ['route', 'rules'], dirIdx, adsIdx);
    } else if (adsIdx !== -1 && dirIdx === -1) {
      const bundledIdx = routeRules.findIndex((r) => toStringArray(r?.rule_set).includes('direct'));
      if (bundledIdx > adsIdx) {
        const bundled = routeRules[bundledIdx];
        const restSets = toStringArray(bundled.rule_set).filter((x) => x !== 'direct');
        if (restSets.length > 0 && bundled.outbound) {
          next = patchJsonc(next, ['route', 'rules', bundledIdx, 'rule_set'], restSets);
          next = insertJsoncArrayItem(next, ['route', 'rules'], adsIdx, { rule_set: ['direct'], outbound: bundled.outbound });
        }
      }
    }
  }
  return next;
}
