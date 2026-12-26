import { propagateOutboundTagRename } from './inlineNodeOps';
import { outboundTags, tagAllocator } from './outboundTypes';
import { toStringArray } from './analyzerHelpers';
import { insertJsoncArrayItem, parseJsonc, patchJsonc } from './jsonc';

export interface TailscaleForm {
  tag: string;
  hostname: string;
  stateDirectory: string;
  taildropDirectory: string;
  authKey: string;
  systemInterface: boolean;
  acceptRoutes: boolean;
  tailnetDomain: string;
}

export function upsertTailscaleInConfig(raw: string, opts: TailscaleForm): string {
  const { data: cfg } = parseJsonc<any>(raw);
  if (!cfg) return raw;
  const tag = opts.tag.trim() || 'ts-ep';
  const eps: any[] = Array.isArray(cfg.endpoints) ? cfg.endpoints : [];
  const idx = eps.findIndex((e) => e?.type === 'tailscale');
  const oldTag = idx >= 0 && typeof eps[idx]?.tag === 'string' ? String(eps[idx].tag) : '';
  if (tag !== oldTag && outboundTags(cfg).has(tag)) return raw;
  const epObj: Record<string, any> = {
    ...(idx >= 0 ? eps[idx] : {}),
    type: 'tailscale',
    tag,
    state_directory: opts.stateDirectory.trim() || '/data/adb/box/sing-box/tailscale',
    hostname: opts.hostname.trim() || 'android-singbox',
    ephemeral: eps[idx]?.ephemeral ?? false,
    accept_routes: opts.acceptRoutes,
    system_interface: opts.systemInterface
  };
  if (opts.authKey.trim()) epObj.auth_key = opts.authKey.trim();
  else delete epObj.auth_key;
  if (opts.taildropDirectory.trim()) epObj.taildrop_directory = opts.taildropDirectory.trim();
  else delete epObj.taildrop_directory;
  if (opts.systemInterface) epObj.system_interface_name = epObj.system_interface_name || 'tailscale0';
  else delete epObj.system_interface_name;

  let next = idx >= 0
    ? patchJsonc(raw, ['endpoints', idx], epObj)
    : Array.isArray(cfg.endpoints)
      ? insertJsoncArrayItem(raw, ['endpoints'], eps.length, epObj)
      : patchJsonc(raw, ['endpoints'], [epObj]);

  next = propagateOutboundTagRename(next, oldTag, tag);
  const { data: c2 } = parseJsonc<any>(next);
  const dnsServers: any[] = Array.isArray(c2?.dns?.servers) ? c2.dns.servers : [];
  const tsDnsIdx = dnsServers.findIndex(s => s?.type === 'tailscale' && (!s.endpoint || s.endpoint === tag));
  let tsDnsTag = tagAllocator(new Set(dnsServers.map(s => s?.tag)))('ts-dns');
  if (tsDnsIdx === -1) {
    next = insertJsoncArrayItem(next, ['dns', 'servers'], dnsServers.length, {
      type: 'tailscale', tag: tsDnsTag, endpoint: tag,
      accept_default_resolvers: false, accept_search_domain: false
    });
  } else {
    if (dnsServers[tsDnsIdx].tag) tsDnsTag = dnsServers[tsDnsIdx].tag;
    else next = patchJsonc(next, ['dns', 'servers', tsDnsIdx, 'tag'], tsDnsTag);
    if (dnsServers[tsDnsIdx]?.endpoint !== tag) {
      next = patchJsonc(next, ['dns', 'servers', tsDnsIdx, 'endpoint'], tag);
    }
  }

  const domain = opts.tailnetDomain.trim();
  const { data: c3 } = parseJsonc<any>(next);
  const dnsRules: any[] = Array.isArray(c3?.dns?.rules) ? c3.dns.rules : [];
  if (domain) {
    const desiredSuffix = domain === 'ts.net' ? ['ts.net'] : [domain, 'ts.net'];
    const existingDnsRuleIdx = dnsRules.findIndex((r) => r?.server === tsDnsTag && r.domain_suffix && !r.invert);
    if (existingDnsRuleIdx !== -1) {
      next = patchJsonc(next, ['dns', 'rules', existingDnsRuleIdx, 'domain_suffix'],
        [...new Set([...toStringArray(dnsRules[existingDnsRuleIdx].domain_suffix), ...desiredSuffix])]);
    } else {
      next = insertJsoncArrayItem(next, ['dns', 'rules'], 0, { domain_suffix: desiredSuffix, server: tsDnsTag });
    }
  }

  const { data: c5 } = parseJsonc<any>(next);
  const r5: any[] = Array.isArray(c5?.route?.rules) ? c5.route.rules : [];
  const di = r5.findIndex((r) => r?.clash_mode === 'Direct');
  let pos = di >= 0 ? di : Math.min(1, r5.length);
  if (domain) {
    const existingDomRouteIdx = r5.findIndex((r) => r?.outbound === tag && r.domain_suffix && !r.invert);
    if (existingDomRouteIdx !== -1) {
      next = patchJsonc(next, ['route', 'rules', existingDomRouteIdx, 'domain_suffix'],
        [...new Set([...toStringArray(r5[existingDomRouteIdx].domain_suffix), domain])]);
    } else {
      next = insertJsoncArrayItem(next, ['route', 'rules'], pos, { domain_suffix: [domain], outbound: tag });
      pos++;
    }
  }
  const hasCgnatRoute = r5.some((r) => r?.outbound === tag && toStringArray(r.ip_cidr).includes('100.64.0.0/10'));
  if (!hasCgnatRoute) {
    next = insertJsoncArrayItem(next, ['route', 'rules'], pos, { ip_cidr: ['100.64.0.0/10', 'fd7a:115c:a1e0::/48'], outbound: tag });
  }
  return next;
}

export function updateEbpfBypassExclude(raw: string, cidrs: string[]): string {
  const { data: cfg } = parseJsonc<any>(raw);
  const inbounds: any[] = Array.isArray(cfg?.inbounds) ? cfg.inbounds : [];
  const idx = inbounds.findIndex((i) => i?.type === 'ebpf');
  if (idx === -1) return raw;
  let next = patchJsonc(raw, ['inbounds', idx, 'local', 'enabled'], true);
  next = patchJsonc(next, ['inbounds', idx, 'local', 'bypass_exclude'], cidrs);
  return next;
}
