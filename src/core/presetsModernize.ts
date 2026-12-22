import { insertJsoncArrayItem, parseJsonc, patchJsonc, removeJsoncArrayItem } from './jsonc';
import { toStringArray } from './analyzerHelpers';

export const DEFAULT_EXCLUDE = '(?i)官网|剩余|到期|套餐|流量|重置|Expire|Traffic';

export function collectFakeIpPrefixes(cfg: any): { v4: string[]; v6: string[] } {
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

function splitBareHostPort(addr: string): { host: string; port?: number } {
  const br = /^\[([^\]]+)\](?::(\d+))?$/.exec(addr);
  if (br) return { host: br[1], port: br[2] ? Number(br[2]) : undefined };
  const firstColon = addr.indexOf(':');
  const lastColon = addr.lastIndexOf(':');
  if (firstColon > 0 && firstColon === lastColon) {
    const p = Number(addr.slice(lastColon + 1));
    if (Number.isInteger(p) && p > 0 && p <= 65535) {
      return { host: addr.slice(0, lastColon), port: p };
    }
  }
  return { host: addr };
}

export function modernizeConfig114(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;
  let next = rawText;
  let needSniffAction = false;
  const isRef1nd =
    Array.isArray(cfg.providers) ||
    Array.isArray(cfg.outbound_providers) ||
    Array.isArray(cfg.http_clients) ||
    Boolean(cfg.experimental?.urltest_unified_delay) ||
    (Array.isArray(cfg.inbounds) && cfg.inbounds.some((i: any) => i?.type === 'ebpf'));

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
    if (val && isRef1nd && !cfg.experimental.cache_file.store_dns) {
      next = patchJsonc(next, ['experimental', 'cache_file', 'store_dns'], true);
    }
  }

  // Migrate legacy 1.11 dns.servers (address-based) & top-level dns.fakeip to 1.12-1.15 typed servers
  {
    const { data: cd } = parseJsonc<any>(next);
    const legacyFake = cd?.dns?.fakeip;
    const rcodeMap = new Map<string, string>();
    if (Array.isArray(cd?.dns?.servers)) {
      for (let i = cd.dns.servers.length - 1; i >= 0; i--) {
        const srv = cd.dns.servers[i];
        if (!srv || typeof srv !== 'object' || srv.type || typeof srv.address !== 'string') continue;
        const addr = srv.address.trim();
        const tag = srv.tag || `dns_${i}`;
        if (addr.startsWith('rcode://')) {
          rcodeMap.set(tag, addr.slice('rcode://'.length).toLowerCase());
          next = removeJsoncArrayItem(next, ['dns', 'servers'], i);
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
        if (addr.startsWith('dhcp://')) {
          const iface = addr.slice('dhcp://'.length).trim();
          const dhcpObj: Record<string, any> = { type: 'dhcp', tag };
          if (iface && iface !== 'auto') dhcpObj.interface = iface;
          if (srv.detour) dhcpObj.detour = srv.detour;
          next = patchJsonc(next, ['dns', 'servers', i], dhcpObj);
          continue;
        }
        if (addr === 'local') {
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
            host = u.hostname.replace(/^\[|\]$/g, '');
            if (u.port) port = Number(u.port);
            if ((mType === 'https' || mType === 'h3') && u.pathname && u.pathname !== '/') pathStr = u.pathname;
          } catch { /* keep fallback */ }
        } else {
          const split = splitBareHostPort(addr);
          host = split.host;
          port = split.port;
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
    if (rcodeMap.size > 0) {
      const { data: cd3 } = parseJsonc<any>(next);
      if (Array.isArray(cd3?.dns?.rules)) {
        cd3.dns.rules.forEach((r: any, rIdx: number) => {
          if (typeof r?.server === 'string' && rcodeMap.has(r.server)) {
            const rc = rcodeMap.get(r.server)!;
            const copy = { ...r };
            delete copy.server;
            if (rc === 'success' || rc === 'noerror') {
              copy.action = 'predefined';
              copy.rcode = 'NOERROR';
            } else if (rc === 'name_error' || rc === 'nxdomain') {
              copy.action = 'predefined';
              copy.rcode = 'NXDOMAIN';
            } else {
              copy.action = 'reject';
            }
            next = patchJsonc(next, ['dns', 'rules', rIdx], copy);
          }
        });
      }
      if (typeof cd3?.dns?.final === 'string' && rcodeMap.has(cd3.dns.final)) {
        const fallbackDns = (Array.isArray(cd3?.dns?.servers) ? cd3.dns.servers : []).find((s: any) => s?.tag && s.type !== 'fakeip');
        next = patchJsonc(next, ['dns', 'final'], fallbackDns?.tag || undefined);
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
          next = removeJsoncArrayItem(next, ['outbounds'], i);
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

export function applyIpv6Mode(rawText: string, mode: 'disabled' | 'direct-only' | 'dual-stack'): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;

  let next = rawText;
  const tunIdx = Array.isArray(cfg.inbounds) ? cfg.inbounds.findIndex((i: any) => i?.type === 'tun') : -1;
  const fakePrefixes = collectFakeIpPrefixes(cfg);

  const isPureAaaaBlockRule = (r: any) => {
    const qts = toStringArray(r?.query_type);
    return !r?.clash_mode && !r?.domain_suffix && !r?.domain && !r?.rule_set && qts.length === 1 && qts[0] === 'AAAA' && (r.action === 'predefined' || r.action === 'reject');
  };

  const findDnsAaaaInsertIndex = (rules: any[]): number => {
    const uncondIdx = rules.findIndex((r) => r && typeof r === 'object' && Object.keys(r).length === 1 && typeof r.server === 'string');
    return uncondIdx !== -1 ? uncondIdx : rules.length;
  };

  if (mode === 'disabled') {
    next = patchJsonc(next, ['dns', 'strategy'], 'ipv4_only');
    if (tunIdx !== -1) {
      const addrs = toStringArray(cfg.inbounds[tunIdx].address);
      const v4Only = addrs.filter((a) => !a.includes(':'));
      next = patchJsonc(next, ['inbounds', tunIdx, 'address'], v4Only.length ? v4Only : ['10.8.0.1/24']);
    }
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
    const { data: cRoute } = parseJsonc<any>(next);
    if (Array.isArray(cRoute?.route?.rules)) {
      for (let i = cRoute.route.rules.length - 1; i >= 0; i--) {
        const r = cRoute.route.rules[i];
        const cidrs = toStringArray(r?.ip_cidr);
        if (cidrs.length > 0 && cidrs.some((c) => c.includes(':') && fakePrefixes.v6.some((p) => c.toLowerCase().startsWith(p)))) {
          const remain = cidrs.filter((c) => !(c.includes(':') && fakePrefixes.v6.some((p) => c.toLowerCase().startsWith(p))));
          if (remain.length > 0) {
            next = patchJsonc(next, ['route', 'rules', i, 'ip_cidr'], Array.isArray(r.ip_cidr) ? remain : remain[0]);
          } else if (Object.keys(r).filter((k) => k !== 'ip_cidr' && k !== 'outbound' && k !== 'action').length === 0) {
            next = removeJsoncArrayItem(next, ['route', 'rules'], i);
          }
        }
      }
    }
    const { data: c2 } = parseJsonc<any>(next);
    const dnsRules = Array.isArray(c2?.dns?.rules) ? c2.dns.rules : [];
    if (!dnsRules.some(isPureAaaaBlockRule)) {
      next = insertJsoncArrayItem(next, ['dns', 'rules'], findDnsAaaaInsertIndex(dnsRules), { query_type: ['AAAA'], action: 'predefined', rcode: 'NOERROR' });
    }
  } else if (mode === 'direct-only') {
    next = patchJsonc(next, ['dns', 'strategy'], 'prefer_ipv4');
    if (tunIdx !== -1) {
      const addrs = toStringArray(cfg.inbounds[tunIdx].address);
      const merged = addrs.length ? [...addrs] : ['10.8.0.1/24'];
      if (!merged.some((a) => a.includes(':'))) merged.push('fdfe:dcba:9876::1/126');
      next = patchJsonc(next, ['inbounds', tunIdx, 'address'], merged);
    }
    const { data: c2 } = parseJsonc<any>(next);
    const dnsRules = Array.isArray(c2?.dns?.rules) ? c2.dns.rules : [];
    if (!dnsRules.some(isPureAaaaBlockRule)) {
      next = insertJsoncArrayItem(next, ['dns', 'rules'], findDnsAaaaInsertIndex(dnsRules), { query_type: ['AAAA'], action: 'predefined', rcode: 'NOERROR' });
    }
    const { data: c3 } = parseJsonc<any>(next);
    if (Array.isArray(c3?.route?.rules)) {
      for (let i = c3.route.rules.length - 1; i >= 0; i--) {
        if (c3.route.rules[i]?.ip_version === 6 && c3.route.rules[i]?.action === 'reject') {
          next = removeJsoncArrayItem(next, ['route', 'rules'], i);
        }
      }
    }
  } else if (mode === 'dual-stack') {
    next = patchJsonc(next, ['dns', 'strategy'], 'prefer_ipv4');
    if (tunIdx !== -1) {
      const addrs = toStringArray(cfg.inbounds[tunIdx].address);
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
          next = removeJsoncArrayItem(next, ['dns', 'rules'], i);
        }
      }
    }
    const { data: c3 } = parseJsonc<any>(next);
    if (Array.isArray(c3?.route?.rules)) {
      for (let i = c3.route.rules.length - 1; i >= 0; i--) {
        const r = c3.route.rules[i];
        if (r?.ip_version === 6 && r?.action === 'reject') {
          next = removeJsoncArrayItem(next, ['route', 'rules'], i);
        }
      }
    }
  }
  return next;
}
