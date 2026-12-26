import { insertJsoncArrayItem, parseJsonc, patchJsonc, removeJsoncArrayItem } from './jsonc';
import { isRecord, toStringArray, extractResolverServer } from './analyzerHelpers';
import { blockedDnsOutbounds } from './analyzerRefs';

export { collectFakeIpPrefixes } from './analyzerHelpers';
export { applyIpv6Mode } from './presetsIpv6';

export const DEFAULT_EXCLUDE = '(?i)官网|剩余|到期|套餐|流量|重置|Expire|Traffic';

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
  if (!isRecord(cfg)) return rawText;
  let next = rawText;
  const rules: any[] = Array.isArray(cfg.route?.rules) ? cfg.route.rules : [];
  const sniff: Record<string, any>[] = [];
  const isRef1nd =
    Array.isArray(cfg.providers) ||
    Array.isArray(cfg.outbound_providers) ||
    Array.isArray(cfg.http_clients) ||
    Boolean(cfg.experimental?.urltest_unified_delay) ||
    (Array.isArray(cfg.inbounds) && cfg.inbounds.some((i: any) => i?.type === 'ebpf'));

  if (Array.isArray(cfg.inbounds)) {
    cfg.inbounds.forEach((inb: any, idx: number) => {
      if (!isRecord(inb) || typeof inb.sniff !== 'boolean') return;
      if (inb.sniff) {
        // Do not widen an untagged inbound or silently discard an unsupported override.
        if (typeof inb.tag !== 'string' || !inb.tag || inb.sniff_override_destination || (cfg.route !== undefined && !isRecord(cfg.route))
          || (cfg.route?.rules !== undefined && !Array.isArray(cfg.route.rules))) return;
        const timeout = inb.sniff_timeout;
        const covered = rules.some(r => r?.action === 'sniff' && !r.invert &&
          Object.keys(r).every(k => ['action', 'timeout', 'inbound'].includes(k)) &&
          (!r.inbound || toStringArray(r.inbound).includes(inb.tag)) && r.timeout === timeout);
        if (!covered) sniff.push({ inbound: [inb.tag], action: 'sniff', ...(timeout ? { timeout } : {}) });
      }
      for (const key of ['sniff', 'sniff_override_destination', 'sniff_timeout']) {
        if (key in inb) next = patchJsonc(next, ['inbounds', idx, key], undefined);
      }
    });
  }
  if (isRecord(cfg.dns) && 'independent_cache' in cfg.dns) {
    next = patchJsonc(next, ['dns', 'independent_cache'], undefined);
  }
  if (isRecord(cfg.experimental?.cache_file) && 'store_rdrc' in cfg.experimental.cache_file) {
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
    const codes = new Map([
      ['success', 'NOERROR'], ['noerror', 'NOERROR'], ['name_error', 'NXDOMAIN'], ['nxdomain', 'NXDOMAIN'],
      ['format_error', 'FORMERR'], ['server_failure', 'SERVFAIL'], ['not_implemented', 'NOTIMP'], ['refused', 'REFUSED']
    ]);
    const resolvers = new Set([extractResolverServer(cd?.route?.default_domain_resolver)]);
    for (const list of [cd?.dns?.servers, cd?.outbounds, cd?.endpoints, cd?.http_clients]) {
      if (Array.isArray(list)) for (const v of list) {
        resolvers.add(extractResolverServer(v?.domain_resolver ?? v?.address_resolver));
      }
    }
    const finalTag = cd?.dns?.final || cd?.dns?.servers?.[0]?.tag;
    if (Array.isArray(cd?.dns?.servers)) {
      for (let i = cd.dns.servers.length - 1; i >= 0; i--) {
        const srv = cd.dns.servers[i];
        if (!isRecord(srv) || srv.type || typeof srv.address !== 'string') continue;
        const addr = srv.address.trim();
        const tag = srv.tag || `dns_${i}`;
        if (addr.startsWith('rcode://')) {
          const code = codes.get(addr.slice('rcode://'.length).toLowerCase());
          if (!code || !srv.tag || resolvers.has(tag) || (cd.dns.rules !== undefined && !Array.isArray(cd.dns.rules))) continue;
          rcodeMap.set(tag, code);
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
    if (isRecord(cd?.dns) && 'fakeip' in cd.dns) {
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
      const dnsRules: any[] = Array.isArray(cd.dns.rules) ? cd.dns.rules : [];
      dnsRules.forEach((r, idx) => {
        if (!rcodeMap.has(r?.server)) return;
        const path = ['dns', 'rules', idx];
        next = patchJsonc(next, [...path, 'server'], undefined);
        next = patchJsonc(next, [...path, 'action'], 'predefined');
        next = patchJsonc(next, [...path, 'rcode'], rcodeMap.get(r.server));
      });
      if (rcodeMap.has(finalTag)) {
        next = insertJsoncArrayItem(next, ['dns', 'rules'], dnsRules.length,
          { action: 'predefined', rcode: rcodeMap.get(finalTag) });
        next = patchJsonc(next, ['dns', 'final'], undefined);
      }
    }
  }

  const blocked = blockedDnsOutbounds(cfg);
  const migrated = new Set<string>();
  if (Array.isArray(cfg.outbounds)) {
    for (let i = cfg.outbounds.length - 1; i >= 0; i--) {
      const o = cfg.outbounds[i];
      if (o?.type !== 'dns' || typeof o.tag !== 'string' || blocked.has(o.tag)) continue;
      migrated.add(o.tag);
      next = removeJsoncArrayItem(next, ['outbounds'], i);
    }
  }
  rules.forEach((r, i) => {
    if (!migrated.has(r?.outbound)) return;
    next = patchJsonc(next, ['route', 'rules', i, 'outbound'], undefined);
    next = patchJsonc(next, ['route', 'rules', i, 'action'], 'hijack-dns');
  });
  for (let i = sniff.length - 1; i >= 0; i--) {
    next = insertJsoncArrayItem(next, ['route', 'rules'], 0, sniff[i]);
  }
  return next;
}
