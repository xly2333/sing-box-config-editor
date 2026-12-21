import { isAdsRouteRule, isCnOrDirectRouteRule } from './analyzer';
import { insertJsoncArrayItem, moveJsoncArrayItem, parseJsonc, patchJsonc, patchJsoncMany, removeJsoncArrayItem } from './jsonc';
import { parseAnyShareLink } from './subConvert';
import type { Box4ConfigInfo } from './types';

function toStrArr(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  return [];
}

function collectFakeIpPrefixes(cfg: any): { v4: string[]; v6: string[] } {
  const v4 = new Set<string>(['198.18.']);
  const v6 = new Set<string>(['fc00:']);
  const addRange = (cidr: unknown) => {
    if (typeof cidr !== 'string' || !cidr.trim()) return;
    const base = cidr.trim().split('/')[0].toLowerCase();
    if (!base) return;
    if (base.includes(':')) {
      const firstGrp = base.split(':')[0];
      if (firstGrp) v6.add(firstGrp + ':');
    } else {
      const parts = base.split('.');
      if (parts.length >= 2) v4.add(`${parts[0]}.${parts[1]}.`);
    }
  };
  if (cfg?.dns?.fakeip) {
    addRange(cfg.dns.fakeip.inet4_range);
    addRange(cfg.dns.fakeip.inet6_range);
  }
  if (Array.isArray(cfg?.dns?.servers)) {
    for (const s of cfg.dns.servers) {
      if (s?.type === 'fakeip') {
        addRange(s.inet4_range);
        addRange(s.inet6_range);
      }
    }
  }
  return { v4: Array.from(v4), v6: Array.from(v6) };
}

export function fixShadowedRouteFinal(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg || !Array.isArray(cfg.route?.rules)) return rawText;
  const rules = cfg.route.rules;
  const idx = rules.findIndex((r: any) => {
    if (!r || typeof r !== 'object') return false;
    const keys = Object.keys(r);
    return keys.length === 1 && keys[0] === 'outbound';
  });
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
    (r) => toStrArr(r?.ip_cidr).some(isFakeCidr) && typeof r?.outbound === 'string'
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
    const rs = toStrArr(r?.rule_set);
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
  const DEFAULT_EXCLUDE = '(?i)官网|剩余|到期|套餐|流量|重置|Expire|Traffic';
  obs.forEach((o, idx) => {
    const hasProv = Boolean(o?.use_all_providers || toStrArr(o?.providers).length > 0 || toStrArr(o?.outbound_providers).length > 0);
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
    if (toStrArr(r?.rule_set).includes('cn') && r?.server === dohPub.tag) {
      next = patchJsonc(next, ['dns', 'rules', idx, 'server'], ali.tag);
    }
  });
  return next;
}

export function modernizeConfig114(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;
  let next = rawText;
  let needSniffAction = false;

  if (Array.isArray(cfg.inbounds)) {
    cfg.inbounds.forEach((inb: any, idx: number) => {
      if (inb?.type === 'tun' && 'stack' in inb) {
        next = patchJsonc(next, ['inbounds', idx, 'stack'], undefined);
      }
      if (inb && 'sniff' in inb) {
        if (inb.sniff) needSniffAction = true;
        next = patchJsonc(next, ['inbounds', idx, 'sniff'], undefined);
      }
      if (inb && 'sniff_override_destination' in inb) {
        next = patchJsonc(next, ['inbounds', idx, 'sniff_override_destination'], undefined);
      }
      if (inb && 'sniff_timeout' in inb) {
        next = patchJsonc(next, ['inbounds', idx, 'sniff_timeout'], undefined);
      }
    });
  }
  if (cfg.dns && 'independent_cache' in cfg.dns) {
    next = patchJsonc(next, ['dns', 'independent_cache'], undefined);
  }
  if (cfg.experimental?.cache_file && 'store_rdrc' in cfg.experimental.cache_file) {
    const val = Boolean(cfg.experimental.cache_file.store_rdrc);
    next = patchJsonc(next, ['experimental', 'cache_file', 'store_rdrc'], undefined);
    if (val && !cfg.experimental.cache_file.store_dns) {
      next = patchJsonc(next, ['experimental', 'cache_file', 'store_dns'], true);
    }
  }
  // Migrate legacy 1.11 dns.servers (address-based) & top-level dns.fakeip to 1.12-1.15 typed servers
  {
    const { data: cd } = parseJsonc<any>(next);
    const legacyFake = cd?.dns?.fakeip;
    const rcodeTags = new Set<string>();
    if (Array.isArray(cd?.dns?.servers)) {
      for (let i = cd.dns.servers.length - 1; i >= 0; i--) {
        const srv = cd.dns.servers[i];
        if (!srv || typeof srv !== 'object' || srv.type || typeof srv.address !== 'string') continue;
        const addr = srv.address.trim();
        const tag = srv.tag || `dns_${i}`;
        if (addr.startsWith('rcode://')) {
          rcodeTags.add(tag);
          next = patchJsonc(next, ['dns', 'servers', i], undefined);
          continue;
        }
        if (addr === 'fakeip') {
          const fkObj: Record<string, any> = {
            type: 'fakeip',
            tag,
            inet4_range: legacyFake?.inet4_range || '198.18.0.0/15'
          };
          if (legacyFake?.inet6_range) fkObj.inet6_range = legacyFake.inet6_range;
          next = patchJsonc(next, ['dns', 'servers', i], fkObj);
          continue;
        }
        if (addr === 'local' || addr.startsWith('dhcp://')) {
          const locObj: Record<string, any> = { type: 'local', tag };
          if (srv.detour) locObj.detour = srv.detour;
          next = patchJsonc(next, ['dns', 'servers', i], locObj);
          continue;
        }
        let mType = 'udp';
        let host = addr;
        let port: number | undefined;
        let pathStr: string | undefined;
        if (/^[a-z0-9]+:\/\//i.test(addr)) {
          try {
            const u = new URL(addr);
            const sch = u.protocol.replace(':', '').toLowerCase();
            mType = sch === 'doh' ? 'https' : ['https', 'h3', 'tls', 'quic', 'tcp', 'udp'].includes(sch) ? sch : 'udp';
            host = u.hostname;
            if (u.port) port = Number(u.port);
            if ((mType === 'https' || mType === 'h3') && u.pathname && u.pathname !== '/') pathStr = u.pathname;
          } catch { /* keep fallback */ }
        }
        const migrated: Record<string, any> = { type: mType, tag, server: host };
        if (port) migrated.server_port = port;
        if (pathStr) migrated.path = pathStr;
        if (srv.detour) migrated.detour = srv.detour;
        if (srv.address_resolver || srv.domain_resolver) migrated.domain_resolver = srv.domain_resolver || srv.address_resolver;
        next = patchJsonc(next, ['dns', 'servers', i], migrated);
      }
    }
    if (cd?.dns && 'fakeip' in cd.dns) {
      const { data: cd2 } = parseJsonc<any>(next);
      const hasTypedFake = Array.isArray(cd2?.dns?.servers) && cd2.dns.servers.some((s: any) => s?.type === 'fakeip');
      if (!hasTypedFake && legacyFake?.enabled) {
        const sLen = Array.isArray(cd2?.dns?.servers) ? cd2.dns.servers.length : 0;
        const fkObj: Record<string, any> = { type: 'fakeip', tag: 'fakeip', inet4_range: legacyFake.inet4_range || '198.18.0.0/15' };
        if (legacyFake.inet6_range) fkObj.inet6_range = legacyFake.inet6_range;
        next = insertJsoncArrayItem(next, ['dns', 'servers'], sLen, fkObj);
      }
      next = patchJsonc(next, ['dns', 'fakeip'], undefined);
    }
    if (rcodeTags.size > 0) {
      const { data: cd3 } = parseJsonc<any>(next);
      if (Array.isArray(cd3?.dns?.rules)) {
        cd3.dns.rules.forEach((r: any, rIdx: number) => {
          if (typeof r?.server === 'string' && rcodeTags.has(r.server)) {
            const copy = { ...r, action: 'reject' };
            delete copy.server;
            next = patchJsonc(next, ['dns', 'rules', rIdx], copy);
          }
        });
      }
    }
  }

  // Migrate legacy 1.11 special outbounds (type="dns") to route action "hijack-dns"
  {
    const { data: co } = parseJsonc<any>(next);
    if (Array.isArray(co?.outbounds)) {
      const dnsObTags = new Set<string>();
      for (let i = co.outbounds.length - 1; i >= 0; i--) {
        const o = co.outbounds[i];
        if (o?.type === 'dns' && o.tag) {
          dnsObTags.add(String(o.tag));
          next = patchJsonc(next, ['outbounds', i], undefined);
        }
      }
      if (dnsObTags.size > 0) {
        const { data: co2 } = parseJsonc<any>(next);
        if (Array.isArray(co2?.route?.rules)) {
          co2.route.rules.forEach((r: any, idx: number) => {
            if (typeof r?.outbound === 'string' && dnsObTags.has(r.outbound)) {
              const copy = { ...r, action: 'hijack-dns' };
              delete copy.outbound;
              next = patchJsonc(next, ['route', 'rules', idx], copy);
            }
          });
        }
      }
    }
  }

  if (needSniffAction) {
    const { data: c2 } = parseJsonc<any>(next);
    const rules: any[] = Array.isArray(c2?.route?.rules) ? c2.route.rules : [];
    if (!rules.some((r) => r?.action === 'sniff')) {
      next = insertJsoncArrayItem(next, ['route', 'rules'], 0, { action: 'sniff', timeout: '300ms' });
    }
  }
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

export function applyIpv6Mode(rawText: string, mode: 'disabled' | 'direct-only' | 'dual-stack'): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;

  let next = rawText;
  const tunIdx = Array.isArray(cfg.inbounds) ? cfg.inbounds.findIndex((i: any) => i?.type === 'tun') : -1;
  const fakePrefixes = collectFakeIpPrefixes(cfg);

  const isPureAaaaBlockRule = (r: any) => {
    const qts = toStrArr(r?.query_type);
    return !r?.clash_mode && !r?.domain_suffix && !r?.domain && !r?.rule_set && qts.length === 1 && qts[0] === 'AAAA' && (r.action === 'predefined' || r.action === 'reject');
  };

  const findDnsAaaaInsertIndex = (rules: any[]): number => {
    const uncondIdx = rules.findIndex((r) => r && typeof r === 'object' && Object.keys(r).length === 1 && typeof r.server === 'string');
    return uncondIdx !== -1 ? uncondIdx : rules.length;
  };

  if (mode === 'disabled') {
    next = patchJsonc(next, ['dns', 'strategy'], 'ipv4_only');
    if (tunIdx !== -1) {
      const addrs = toStrArr(cfg.inbounds[tunIdx].address);
      const v4Only = addrs.filter((a) => !a.includes(':'));
      next = patchJsonc(next, ['inbounds', tunIdx, 'address'], v4Only.length ? v4Only : ['10.8.0.1/24']);
    }
    // Remove inet6_range from fakeip servers if present
    if (cfg.dns?.fakeip?.inet6_range) {
      next = patchJsonc(next, ['dns', 'fakeip', 'inet6_range'], undefined);
    }
    if (Array.isArray(cfg.dns?.servers)) {
      cfg.dns.servers.forEach((s: any, sIdx: number) => {
        if (s?.type === 'fakeip' && s.inet6_range) {
          next = patchJsonc(next, ['dns', 'servers', sIdx, 'inet6_range'], undefined);
        }
      });
    }
    // Downgrade object domain_resolver strategies from prefer_ipv6 / ipv6_only to ipv4_only
    if (cfg.route?.default_domain_resolver && typeof cfg.route.default_domain_resolver === 'object') {
      const st = cfg.route.default_domain_resolver.strategy;
      if (st === 'prefer_ipv6' || st === 'ipv6_only') {
        next = patchJsonc(next, ['route', 'default_domain_resolver', 'strategy'], 'ipv4_only');
      }
    }
    if (Array.isArray(cfg.outbounds)) {
      cfg.outbounds.forEach((ob: any, oIdx: number) => {
        if (ob?.domain_resolver && typeof ob.domain_resolver === 'object') {
          const st = ob.domain_resolver.strategy;
          if (st === 'prefer_ipv6' || st === 'ipv6_only') {
            next = patchJsonc(next, ['outbounds', oIdx, 'domain_resolver', 'strategy'], 'ipv4_only');
          }
        }
      });
    }
    // Clean orphaned FakeIP IPv6 CIDRs (e.g. fc00::/18) from route.rules while preserving 198.18.0.0/15
    const { data: cRoute } = parseJsonc<any>(next);
    if (Array.isArray(cRoute?.route?.rules)) {
      for (let i = cRoute.route.rules.length - 1; i >= 0; i--) {
        const r = cRoute.route.rules[i];
        const cidrs = toStrArr(r?.ip_cidr);
        if (cidrs.length > 0 && cidrs.some((c) => c.includes(':') && fakePrefixes.v6.some((p) => c.toLowerCase().startsWith(p)))) {
          const remain = cidrs.filter((c) => !(c.includes(':') && fakePrefixes.v6.some((p) => c.toLowerCase().startsWith(p))));
          if (remain.length > 0) {
            next = patchJsonc(next, ['route', 'rules', i, 'ip_cidr'], Array.isArray(r.ip_cidr) ? remain : remain[0]);
          } else if (Object.keys(r).filter((k) => k !== 'ip_cidr' && k !== 'outbound' && k !== 'action').length === 0) {
            next = patchJsonc(next, ['route', 'rules', i], undefined);
          }
        }
      }
    }
    const { data: c2 } = parseJsonc<any>(next);
    if (Array.isArray(c2?.dns?.rules) && !c2.dns.rules.some(isPureAaaaBlockRule)) {
      next = insertJsoncArrayItem(next, ['dns', 'rules'], findDnsAaaaInsertIndex(c2.dns.rules), { query_type: ['AAAA'], action: 'predefined', rcode: 'NOERROR' });
    }
  } else if (mode === 'direct-only') {
    next = patchJsonc(next, ['dns', 'strategy'], 'prefer_ipv4');
    if (tunIdx !== -1) {
      const addrs = toStrArr(cfg.inbounds[tunIdx].address);
      const merged = addrs.length ? [...addrs] : ['10.8.0.1/24'];
      if (!merged.some((a) => a.includes(':'))) merged.push('fdfe:dcba:9876::1/126');
      next = patchJsonc(next, ['inbounds', tunIdx, 'address'], merged);
    }
    const { data: c2 } = parseJsonc<any>(next);
    if (Array.isArray(c2?.dns?.rules) && !c2.dns.rules.some(isPureAaaaBlockRule)) {
      next = insertJsoncArrayItem(next, ['dns', 'rules'], findDnsAaaaInsertIndex(c2.dns.rules), { query_type: ['AAAA'], action: 'predefined', rcode: 'NOERROR' });
    }
    const { data: c3 } = parseJsonc<any>(next);
    if (Array.isArray(c3?.route?.rules)) {
      for (let i = c3.route.rules.length - 1; i >= 0; i--) {
        if (c3.route.rules[i]?.ip_version === 6 && c3.route.rules[i]?.action === 'reject') {
          next = patchJsonc(next, ['route', 'rules', i], undefined);
        }
      }
    }
  } else if (mode === 'dual-stack') {
    next = patchJsonc(next, ['dns', 'strategy'], 'prefer_ipv4');
    if (tunIdx !== -1) {
      const addrs = toStrArr(cfg.inbounds[tunIdx].address);
      const merged = addrs.length ? [...addrs] : ['10.8.0.1/24'];
      if (!merged.some((a) => a.includes(':'))) merged.push('fdfe:dcba:9876::1/126');
      next = patchJsonc(next, ['inbounds', tunIdx, 'address'], merged);
    }
    if (cfg.route?.default_domain_resolver && typeof cfg.route.default_domain_resolver === 'object' && cfg.route.default_domain_resolver.strategy === 'ipv4_only') {
      next = patchJsonc(next, ['route', 'default_domain_resolver', 'strategy'], 'prefer_ipv4');
    }
    if (Array.isArray(cfg.outbounds)) {
      cfg.outbounds.forEach((ob: any, oIdx: number) => {
        if (ob?.tag !== 'direct-v4' && ob?.domain_resolver && typeof ob.domain_resolver === 'object' && ob.domain_resolver.strategy === 'ipv4_only') {
          next = patchJsonc(next, ['outbounds', oIdx, 'domain_resolver', 'strategy'], 'prefer_ipv4');
        }
      });
    }
    const { data: c2 } = parseJsonc<any>(next);
    if (Array.isArray(c2?.dns?.rules)) {
      for (let i = c2.dns.rules.length - 1; i >= 0; i--) {
        if (isPureAaaaBlockRule(c2.dns.rules[i])) {
          next = patchJsonc(next, ['dns', 'rules', i], undefined);
        }
      }
    }
    const { data: c3 } = parseJsonc<any>(next);
    if (Array.isArray(c3?.route?.rules)) {
      for (let i = c3.route.rules.length - 1; i >= 0; i--) {
        const r = c3.route.rules[i];
        if (r?.ip_version === 6 && r?.action === 'reject') {
          next = patchJsonc(next, ['route', 'rules', i], undefined);
        }
      }
    }
  }
  return next;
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
    if (idx !== -1) {
      return patchJsonc(rawText, ['inbounds', idx, 'listen_port'], port);
    }
    return insertJsoncArrayItem(rawText, ['inbounds'], inbounds.length, {
      type: 'tproxy',
      tag: 'tproxy-in',
      listen: '::',
      listen_port: port
    });
  }

  if (method === 'REDIRECT') {
    const port = box4.redirPort || 9797;
    const idx = inbounds.findIndex((i) => i?.type === 'redirect');
    if (idx !== -1) {
      return patchJsonc(rawText, ['inbounds', idx, 'listen_port'], port);
    }
    return insertJsoncArrayItem(rawText, ['inbounds'], inbounds.length, {
      type: 'redirect',
      tag: 'redirect-in',
      listen: '::',
      listen_port: port
    });
  }

  const tunIdx = inbounds.findIndex((i) => i?.type === 'tun');
  const dev = box4.tunDevice || 'tun0';
  if (tunIdx !== -1) {
    return patchJsonc(rawText, ['inbounds', tunIdx, 'interface_name'], dev);
  }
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
            next = patchJsonc(next, ['route', 'rules', idx, 'rules', sIdx], { port: 53 });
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
    (Array.isArray(cfg.route?.rule_set) ? cfg.route.rule_set : []).forEach((rs: any) => toStrArr(rs?.tag).forEach((t) => rsTags.add(t)));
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
    const raw = /^(?:https:\/\/gh-proxy\.com\/)?https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/.exec(u);
    if (jsd) [, owner, repo, ref, filePath] = jsd;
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

export function parseShareLink(uri: string): { outbound?: Record<string, any>; error?: string } {
  return parseAnyShareLink(uri);
}

export function fixDnsProxyFrontOrder(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg || !Array.isArray(cfg.dns?.rules)) return rawText;
  const dnsServers: any[] = Array.isArray(cfg.dns?.servers) ? cfg.dns.servers : [];
  const fakeSrv = dnsServers.find((s) => s?.type === 'fakeip');
  const proxyDnsSrv = fakeSrv || dnsServers.find((s) => s?.detour && s.detour !== 'direct');
  if (!proxyDnsSrv?.tag) return rawText;

  const routeRules: any[] = Array.isArray(cfg.route?.rules) ? cfg.route.rules : [];
  const cands = ['proxy', 'gfw', 'domain-ai', 'geosite-geolocation-!cn'];
  const activeProxySets = cands.filter((t) =>
    JSON.stringify(routeRules).includes(`"${t}"`)
  );
  if (activeProxySets.length === 0) return rawText;

  const cnDnsIdx = cfg.dns.rules.findIndex((r: any) => {
    const rs = toStrArr(r?.rule_set).map((x) => x.toLowerCase());
    const sfx = toStrArr(r?.domain_suffix).map((x) => x.toLowerCase());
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
  (Array.isArray(cfg.route?.rule_set) ? cfg.route.rule_set : []).forEach((rs: any) => toStrArr(rs?.tag).forEach((t) => rsTags.add(t)));
  const cnipTag = ['cnip', 'geoip-cn', 'cn-ip'].find((t) => rsTags.has(t));
  if (!cnipTag) return rawText;
  const cur = toStrArr(cfg.inbounds[ebpfIdx]?.local?.bypass_rule_set);
  if (cur.includes(cnipTag)) return rawText;
  let next = patchJsonc(rawText, ['inbounds', ebpfIdx, 'local', 'enabled'], true);
  next = patchJsonc(next, ['inbounds', ebpfIdx, 'local', 'bypass_rule_set'], [...cur, cnipTag]);
  return next;
}

export function hoistDirectBeforeAds(rawText: string): string {
  let next = rawText;
  const isStandalone = (r: any) => {
    const rs = toStrArr(r?.rule_set);
    return rs.includes('direct') && !rs.some((x) => /^(cn|cnip|geosite-cn|geoip-cn)$/i.test(x));
  };
  {
    const { data: cfg } = parseJsonc<any>(next);
    const dnsRules: any[] = Array.isArray(cfg?.dns?.rules) ? cfg.dns.rules : [];
    const adsIdx = dnsRules.findIndex((r) => JSON.stringify(r?.rule_set || r?.rules || '').match(/geosite-category-ads|adblock|awavenue/i));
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
      const bundledIdx = routeRules.findIndex((r) => toStrArr(r?.rule_set).includes('direct'));
      if (bundledIdx > adsIdx) {
        const bundled = routeRules[bundledIdx];
        const restSets = toStrArr(bundled.rule_set).filter((x) => x !== 'direct');
        if (restSets.length > 0 && bundled.outbound) {
          next = patchJsonc(next, ['route', 'rules', bundledIdx, 'rule_set'], restSets);
          next = insertJsoncArrayItem(next, ['route', 'rules'], adsIdx, { rule_set: ['direct'], outbound: bundled.outbound });
        }
      }
    }
  }
  return next;
}
