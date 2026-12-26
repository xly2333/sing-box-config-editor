import { insertJsoncArrayItem, parseJsonc, patchJsonc, removeJsoncArrayItem } from './jsonc';
import { toStringArray, isPureAaaaBlockRule, isPureV6Reject, collectFakeIpPrefixes, cidrWithin } from './analyzerHelpers';

export function applyIpv6Mode(rawText: string, mode: 'disabled' | 'direct-only' | 'dual-stack'): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;

  let next = rawText;
  const tunIdx = Array.isArray(cfg.inbounds) ? cfg.inbounds.findIndex((i: any) => i?.type === 'tun') : -1;
  const fakePrefixes = collectFakeIpPrefixes(cfg);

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
        if (cidrs.length > 0 && cidrs.some((c) => c.includes(':') && fakePrefixes.v6.some(net => cidrWithin(c, net)))) {
          const remain = cidrs.filter((c) => !(c.includes(':') && fakePrefixes.v6.some(net => cidrWithin(c, net))));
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
        if (isPureV6Reject(c3.route.rules[i])) {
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
        if (isPureV6Reject(r)) {
          next = removeJsoncArrayItem(next, ['route', 'rules'], i);
        }
      }
    }
  }
  return next;
}
