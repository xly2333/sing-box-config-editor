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
  const ensured = ensureTailscaleDnsServer(next, tag);
  next = ensured.raw;

  const domain = opts.tailnetDomain.trim();
  const { data: c5 } = parseJsonc<any>(next);
  const r5: any[] = Array.isArray(c5?.route?.rules) ? c5.route.rules : [];
  const di = r5.findIndex((r) => r?.clash_mode === 'Direct');
  let pos = di >= 0 ? di : Math.min(1, r5.length);
  if (domain) {
    next = addTailscaleDomains(next, tag, [domain], { routeInsertPos: pos });
    const afterLen = Array.isArray(parseJsonc<any>(next).data?.route?.rules) ? parseJsonc<any>(next).data.route.rules.length : r5.length;
    pos += Math.max(0, afterLen - r5.length);
  }
  const { data: c6 } = parseJsonc<any>(next);
  const r6: any[] = Array.isArray(c6?.route?.rules) ? c6.route.rules : [];
  const hasCgnatRoute = r6.some((r) => r?.outbound === tag && toStringArray(r.ip_cidr).includes('100.64.0.0/10'));
  if (!hasCgnatRoute) {
    next = insertJsoncArrayItem(next, ['route', 'rules'], pos, { ip_cidr: ['100.64.0.0/10', 'fd7a:115c:a1e0::/48'], outbound: tag });
  }
  return next;
}

function ensureTailscaleDnsServer(raw: string, tag: string): { raw: string; dnsTag: string } {
  const { data: cfg } = parseJsonc<any>(raw);
  const servers: any[] = Array.isArray(cfg?.dns?.servers) ? cfg.dns.servers : [];
  const dns = servers.find(s => s?.type === 'tailscale' && s.endpoint === tag)
    ?? servers.find(s => s?.type === 'tailscale' && !s.endpoint);
  const name = dns?.tag || tagAllocator(new Set(servers.map(s => s?.tag)))('ts-dns');
  let next = raw;
  if (!dns) {
    next = insertJsoncArrayItem(next, ['dns', 'servers'], servers.length, {
      type: 'tailscale', tag: name, endpoint: tag, accept_default_resolvers: false, accept_search_domain: false
    });
  } else {
    const idx = servers.indexOf(dns);
    if (!dns.tag) next = patchJsonc(next, ['dns', 'servers', idx, 'tag'], name);
    if (dns.endpoint !== tag) next = patchJsonc(next, ['dns', 'servers', idx, 'endpoint'], tag);
  }
  return { raw: next, dnsTag: name };
}

export function addTailscaleDomains(
  raw: string,
  tag: string,
  domains: string[],
  opts?: { defaultTsNet?: boolean; routeInsertPos?: number }
): string {
  const ensured = ensureTailscaleDnsServer(raw, tag);
  let next = ensured.raw;
  const dnsTag = ensured.dnsTag;
  const { data: cfg } = parseJsonc<any>(next);
  if (!cfg || typeof cfg !== 'object') return next;
  const listOf = (v: unknown): any[] => (Array.isArray(v) ? v : []);
  const defaultTsNet = opts?.defaultTsNet !== false;
  // Never broaden a user's conditional or inverted rule. Add only missing suffixes.
  for (const section of ['dns', 'route'] as const) {
    const key = section === 'dns' ? 'server' : 'outbound';
    const target = section === 'dns' ? dnsTag : tag;
    const rules = listOf(cfg[section]?.rules);
    const existing = new Set(rules.filter(r => r?.[key] === target && !r.invert)
      .flatMap(r => toStringArray(r.domain_suffix)));
    const wanted = new Set(domains.map(d => d.trim()).filter(Boolean));
    if (section === 'dns' && defaultTsNet && !existing.size) wanted.add('ts.net');
    const missing = [...wanted].filter(s => !existing.has(s));
    if (!missing.length) continue;
    const idx = rules.findIndex(r => r?.[key] === target && Array.isArray(r.domain_suffix)
      && Object.keys(r).every(k => k === key || k === 'domain_suffix'));
    if (idx < 0) {
      const insertAt = section === 'route' && opts?.routeInsertPos !== undefined ? opts.routeInsertPos : 0;
      next = insertJsoncArrayItem(next, [section, 'rules'], insertAt, { domain_suffix: missing, [key]: target });
    } else {
      missing.forEach((suffix, i) => {
        next = insertJsoncArrayItem(next, [section, 'rules', idx, 'domain_suffix'], rules[idx].domain_suffix.length + i, suffix);
      });
    }
  }
  return next;
}
