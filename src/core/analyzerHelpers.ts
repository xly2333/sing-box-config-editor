import { parseJsonc } from './jsonc';
import type { ExpandedRuleSet, ParsedProviderFile, ProviderNode, SubscriptionMeta } from './types';

export function toStringArray(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  return [];
}

export function extractResolverServer(v: unknown): string | null {
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (isRecord(v) && typeof v.server === 'string') return v.server.trim();
  return null;
}

export function hasRef1ndExtensions(cfg: Record<string, any>): boolean {
  return Array.isArray(cfg.providers) || Array.isArray(cfg.outbound_providers) ||
    Boolean(cfg.experimental?.urltest_unified_delay) ||
    (Array.isArray(cfg.inbounds) && cfg.inbounds.some((i: any) => i?.type === 'ebpf'));
}

const CN_DIRECT_RULESET_NAMES = new Set([
  'cn', 'direct', 'cnip', 'private', 'geosite-cn', 'geoip-cn',
  'cn-domain', 'cn-ip', 'private-domain', 'private-ip', 'china', 'domestic'
]);

export function collectNestedRuleArray(r: any, field: string): string[] {
  if (!isRecord(r)) return [];
  const out = [...toStringArray(r[field])];
  if (r.type === 'logical' && Array.isArray(r.rules)) {
    for (const sub of r.rules) out.push(...collectNestedRuleArray(sub, field));
  }
  return out;
}

export function isCnOrDirectRouteRule(r: any): boolean {
  const rs = collectNestedRuleArray(r, 'rule_set').map((s) => s.toLowerCase());
  const sfx = collectNestedRuleArray(r, 'domain_suffix').map((s) => s.toLowerCase());
  return rs.some((s) => CN_DIRECT_RULESET_NAMES.has(s)) || sfx.includes('.cn') || sfx.includes('cn');
}

export function adsTag(r: any): string | undefined {
  if (!isRecord(r) || r.invert) return;
  for (const field of ['rule_set', 'geosite', 'domain_keyword']) {
    const tag = toStringArray(r[field]).find(s =>
      /(?:^|[^a-z])ads(?:$|[^a-z])|adblock|awavenue|adguard/i.test(s) && !/allow[-_ ]?ads/i.test(s));
    if (tag) return tag;
  }
  if (r.type === 'logical' && Array.isArray(r.rules)) {
    for (const child of r.rules) {
      const tag = adsTag(child);
      if (tag) return tag;
    }
  }
}

export function isRejectRoute(r: any): boolean {
  return r?.action === 'reject' || (typeof r?.outbound === 'string' && /reject|block/i.test(r.outbound));
}

export function isAdsRouteRule(r: any): boolean {
  return isRejectRoute(r) && !!adsTag(r);
}

export function detectLocalProxyUrl(cfg: Record<string, any> | null): string | null {
  if (!cfg || !Array.isArray(cfg.inbounds)) return null;
  for (const kind of ['mixed', 'http', 'socks'] as const) {
    const inb = cfg.inbounds.find((i: any) => String(i?.type || '').toLowerCase() === kind && Number(i?.listen_port) > 0);
    if (inb) {
      const scheme = kind === 'socks' ? 'socks5' : 'http';
      return `${scheme}://127.0.0.1:${Number(inb.listen_port)}`;
    }
  }
  return null;
}

export function detectPrimaryProxyTag(cfg: Record<string, any> | null): string | null {
  if (!cfg) return null;
  const outbounds: any[] = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
  const byTag = new Map<string, any>();
  for (const o of outbounds) {
    if (o?.tag) byTag.set(String(o.tag), o);
  }
  const isNonProxySelector = (tag: string) => /国内|直连|direct|block|reject|广告|dns/i.test(tag);

  const routeFinal = typeof cfg.route?.final === 'string' ? cfg.route.final : '';
  if (routeFinal && byTag.has(routeFinal)) {
    const fin = byTag.get(routeFinal);
    if (fin?.type === 'selector') {
      const candTag = fin.default || (Array.isArray(fin.outbounds) ? fin.outbounds[0] : '');
      const cand = candTag ? byTag.get(String(candTag)) : null;
      if (cand && (cand.type === 'selector' || cand.type === 'urltest') && !isNonProxySelector(cand.tag)) {
        return String(cand.tag);
      }
      if (!isNonProxySelector(fin.tag)) return String(fin.tag);
    }
  }
  const firstSel = outbounds.find((o) => o?.type === 'selector' && o?.tag && !isNonProxySelector(String(o.tag)));
  if (firstSel) return String(firstSel.tag);
  const anyGroup = outbounds.find((o) => (o?.type === 'selector' || o?.type === 'urltest') && o?.tag);
  return anyGroup ? String(anyGroup.tag) : null;
}

export function compileSingBoxRegex(pattern: string): { regex: RegExp | null; error?: string } {
  if (!pattern) return { regex: null };
  try {
    let flags = '';
    let src = pattern;
    const inlineFlag = /^\(\?([ims]+)\)/.exec(src);
    if (inlineFlag) {
      for (const ch of inlineFlag[1]) {
        if (!flags.includes(ch)) flags += ch;
      }
      src = src.slice(inlineFlag[0].length);
    }
    if (src.includes('(?i)')) {
      if (!flags.includes('i')) flags += 'i';
      src = src.replace(/\(\?i\)/g, '');
    }
    return { regex: new RegExp(src, flags) };
  } catch (err: any) {
    return { regex: null, error: err?.message || '无效正则' };
  }
}

export function filterNodesByPattern(
  nodes: ProviderNode[],
  include?: string,
  exclude?: string
): { matched: ProviderNode[]; error?: string } {
  let inc: RegExp | null = null;
  let exc: RegExp | null = null;
  if (include) {
    const r = compileSingBoxRegex(include);
    if (r.error) return { matched: [], error: `include 正则错误: ${r.error}` };
    inc = r.regex;
  }
  if (exclude) {
    const r = compileSingBoxRegex(exclude);
    if (r.error) return { matched: [], error: `exclude 正则错误: ${r.error}` };
    exc = r.regex;
  }
  const matched = nodes.filter((n) => {
    if (inc && !inc.test(n.tag)) return false;
    if (exc && exc.test(n.tag)) return false;
    return true;
  });
  return { matched };
}

export function parseProviderFile(rawText: string): ParsedProviderFile {
  if (!rawText || !rawText.trim()) return { meta: null, nodes: [] };
  let meta: SubscriptionMeta | null = null;
  let body = rawText.trimStart();

  if (body.startsWith('#')) {
    const nl = body.indexOf('\n');
    const headerLine = nl === -1 ? body : body.slice(0, nl);
    body = nl === -1 ? '' : body.slice(nl + 1);
    const m: SubscriptionMeta = {};
    for (const key of ['upload', 'download', 'total', 'expire'] as const) {
      const match = new RegExp(`${key}\\s*=\\s*(\\d+)`, 'i').exec(headerLine);
      if (match) m[key] = Number(match[1]);
    }
    if (Object.keys(m).length > 0) meta = m;
  }

  if (!body.trim()) return { meta, nodes: [] };
  const parsed = parseJsonc<any>(body);
  if (parsed.errors.length > 0 || !parsed.data) {
    return { meta, nodes: [], parseError: parsed.errors[0]?.message || '解析节点 JSON 失败' };
  }

  const list = Array.isArray(parsed.data) ? parsed.data : Array.isArray(parsed.data.outbounds) ? parsed.data.outbounds : [];
  const nodes: ProviderNode[] = list
    .filter((o: any) => o && typeof o === 'object' && typeof o.tag === 'string')
    .map((o: any) => ({
      tag: o.tag,
      type: String(o.type || 'unknown'),
      server: typeof o.server === 'string' ? o.server : undefined,
      server_port: typeof o.server_port === 'number' ? o.server_port : undefined,
      raw: o
    }));
  return { meta, nodes };
}

export function expandRuleSets(rawRuleSets: unknown): ExpandedRuleSet[] {
  if (!Array.isArray(rawRuleSets)) return [];
  const result: ExpandedRuleSet[] = [];
  rawRuleSets.forEach((item: any, idx: number) => {
    if (!isRecord(item)) return;
    const tags = toStringArray(item.tag);
    const isBatch = Array.isArray(item.tag);
    for (const tag of tags) {
      result.push({
        tag,
        type: String(item.type || 'unknown'),
        format: item.format,
        url: typeof item.url === 'string' ? item.url.replace(/\{tag\}/g, tag) : undefined,
        path: typeof item.path === 'string' ? item.path.replace(/\{tag\}/g, tag) : undefined,
        http_client: typeof item.http_client === 'string' ? item.http_client : undefined,
        download_detour: typeof item.download_detour === 'string' ? item.download_detour : undefined,
        update_interval: item.update_interval,
        rulesCount: item.type === 'inline' && Array.isArray(item.rules) ? item.rules.length : undefined,
        sourceIndex: idx,
        isBatch
      });
    }
  });
  return result;
}

export function collectRuleConditions(rules: any[]): any[] {
  const all: any[] = [];
  for (const r of rules) {
    if (!isRecord(r)) continue;
    all.push(r);
    if (r.type === 'logical' && Array.isArray(r.rules)) {
      all.push(...collectRuleConditions(r.rules));
    }
  }
  return all;
}

export function isUnconditionalRule(rule: any): boolean {
  if (!isRecord(rule)) return false;
  const actionOrTarget = new Set([
    'action', 'outbound', 'server', 'method', 'rcode', 'no_drop', 'strategy',
    'disable_cache', 'rewrite_ttl', 'client_subnet', 'udp_disable_domain_unmapping',
    'udp_connect', 'timeout', 'sniffer', 'override_address', 'override_port'
  ]);
  const keys = Object.keys(rule);
  return keys.length > 0 && keys.every((k) => actionOrTarget.has(k));
}

export function isPublicListenAddr(addr: unknown): boolean {
  if (typeof addr !== 'string') return false;
  const s = addr.trim().toLowerCase();
  if (!s) return false;
  return (
    s === '::' ||
    s === '0.0.0.0' ||
    s.startsWith('0.0.0.0:') ||
    s.startsWith('[::]:') ||
    s.startsWith(':::') ||
    /^:\d+$/.test(s)
  );
}

export function isRecord(v: unknown): v is Record<string, any> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

const dnsActionKeys = ['type', 'invert', 'action'];
const dnsRejectOptions = new Set([...dnsActionKeys, 'method', 'no_drop']);
const dnsPredefinedOptions = new Set([...dnsActionKeys, 'rcode', 'answer', 'ns', 'extra']);
const dnsRouteOptions = new Set([...dnsActionKeys, 'server', 'strategy', 'disable_cache',
  'disable_optimistic_cache', 'rewrite_ttl', 'client_subnet', 'timeout']);

export function isUnconditionalTerminalDnsRule(rule: unknown): boolean {
  if (!isRecord(rule) || (rule.type !== undefined && rule.type !== 'default') || rule.invert) return false;
  if (rule.action === 'reject') return Object.keys(rule).every(k => dnsRejectOptions.has(k));
  if (rule.action === 'predefined') return Object.keys(rule).every(k => dnsPredefinedOptions.has(k));
  return (rule.action === undefined || rule.action === 'route') && typeof rule.server === 'string'
    && !!rule.server.trim() && Object.keys(rule).every(k => dnsRouteOptions.has(k));
}

export function dnsRuleInsertIndex(rules: any[]): number {
  const index = rules.findIndex(isUnconditionalTerminalDnsRule);
  return index < 0 ? rules.length : index;
}

export function isPureAaaaBlockRule(r: any): boolean {
  return isRecord(r) && (r.query_type === 'AAAA' || (Array.isArray(r.query_type) && r.query_type.length === 1 && r.query_type[0] === 'AAAA'))
    && (r.action === 'reject' || (r.action === 'predefined' && (!r.rcode || r.rcode === 'NOERROR')))
    && Object.keys(r).every(k => ['query_type', 'action', 'rcode'].includes(k));
}

export function isPureV6Reject(r: any): boolean {
  return r?.ip_version === 6 && r.action === 'reject' && Object.keys(r).length === 2;
}

export function ipToBigInt4(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let res = 0;
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    res = (res << 8) | n;
  }
  return res >>> 0;
}

export function matchIpv4Cidr(ipNum: number, cidr: string): boolean {
  const parts = cidr.split('/');
  if (parts.length > 2) return false;
  const netNum = ipToBigInt4(parts[0]);
  if (netNum === null) return false;
  let bits = 32;
  if (parts.length === 2) {
    if (!/^\d+$/.test(parts[1])) return false;
    bits = Number(parts[1]);
    if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  }
  if (bits === 0) return true;
  if (bits === 32) return ipNum === netNum;
  const mask = (~((1 << (32 - bits)) - 1)) >>> 0;
  return (ipNum & mask) === (netNum & mask);
}

export function parseIpv6Words(rawIp: string): number[] | null {
  const ip = rawIp.split('%')[0].trim();
  if (!ip.includes(':')) return null;
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && left.length + right.length > 7) return null;
  const zeros = Array(8 - left.length - right.length).fill('0');
  const full = [...left, ...zeros, ...right];
  if (full.length !== 8) return null;
  const words: number[] = [];
  for (const g of full) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    words.push(parseInt(g, 16));
  }
  return words;
}

export function matchIpv6CidrWords(ipWords: number[], cidr: string): boolean {
  const parts = cidr.split('/');
  if (parts.length > 2) return false;
  const netWords = parseIpv6Words(parts[0]);
  if (!netWords) return false;
  let bits = 128;
  if (parts.length === 2) {
    if (!/^\d+$/.test(parts[1])) return false;
    bits = Number(parts[1]);
    if (!Number.isInteger(bits) || bits < 0 || bits > 128) return false;
  }
  if (bits === 0) return true;
  const fullWords = Math.min(8, Math.floor(bits / 16));
  for (let i = 0; i < fullWords; i++) {
    if (ipWords[i] !== netWords[i]) return false;
  }
  const rem = bits % 16;
  if (rem > 0 && fullWords < 8) {
    const mask = (0xffff << (16 - rem)) & 0xffff;
    if ((ipWords[fullWords] & mask) !== (netWords[fullWords] & mask)) return false;
  }
  return true;
}

// A matching network must contain the entire candidate, not only its first address.
export function cidrWithin(candidate: string, network: string): boolean {
  const [ip, bits, extra] = candidate.split('/');
  const width = ip.includes(':') ? 128 : 32;
  if (extra !== undefined || (bits !== undefined && !/^\d+$/.test(bits))) return false;
  const prefix = Number(bits ?? width);
  if (prefix > width || prefix < Number(network.split('/')[1] ?? width)) return false;
  if (width === 32) {
    const n = ipToBigInt4(ip);
    return n !== null && matchIpv4Cidr(n, network);
  }
  const words = parseIpv6Words(ip);
  return !!words && matchIpv6CidrWords(words, network);
}

export function collectFakeIpPrefixes(cfg: any): { v4: string[]; v6: string[] } {
  const v4 = new Set<string>(), v6 = new Set<string>();
  const sources = Array.isArray(cfg?.dns?.servers) ? cfg.dns.servers.filter((s: any) => s?.type === 'fakeip') : [];
  const legacy = cfg?.dns?.fakeip;
  if (isRecord(legacy) && legacy.enabled !== false) sources.push(legacy);
  for (const s of sources) {
    if (s.enabled === false) continue;
    if (typeof s.inet4_range === 'string') v4.add(s.inet4_range);
    if (typeof s.inet6_range === 'string') v6.add(s.inet6_range);
    if (!s.inet4_range && !s.inet6_range) v4.add('198.18.0.0/15');
  }
  return { v4: [...v4], v6: [...v6] };
}

export function fakeRouteMatcher(cfg: any) {
  const { v4, v6 } = collectFakeIpPrefixes(cfg);
  const ranges = [...v4, ...v6];
  return (r: any) => {
    const list = toStringArray(r?.ip_cidr);
    return !!list.length && typeof r?.outbound === 'string' && !r.invert && !isCnOrDirectRouteRule(r)
      && list.every(c => ranges.some(net => cidrWithin(c, net)));
  };
}

export function canHoistDirect(r: any): boolean {
  return isRecord(r) && !r.invert && (!r.type || r.type === 'default') && !r.rules
    && (!r.action || r.action === 'route') && !!(r.server || r.outbound) && toStringArray(r.rule_set).includes('direct');
}

const proxySets = new Set(['proxy', 'gfw', 'domain-ai', 'geosite-geolocation-!cn']);
const sharedConditions = ['clash_mode', 'inbound', 'ip_version', 'package_name', 'process_name',
  'process_path', 'process_path_regex', 'user', 'user_id', 'network_type', 'wifi_ssid', 'wifi_bssid'];
const projectable = new Set(['type', 'action', 'outbound', 'rule_set', 'invert', ...sharedConditions]);

// Compute exactly the DNS conditions the fixer can safely project. Both lint and
// repair consume this plan, including partial A/AAAA and multi-set coverage.
export function dnsProxyPlan(cfg: any) {
  const rules: any[] = Array.isArray(cfg?.dns?.rules) ? cfg.dns.rules : [];
  const index = rules.findIndex(r => typeof r?.server === 'string' &&
    (collectNestedRuleArray(r, 'rule_set').some(t => /^(cn|geosite-cn)$/i.test(t)) ||
     collectNestedRuleArray(r, 'domain_suffix').some(t => /^\.?cn$/i.test(t))));
  const missing: Record<string, any>[] = [];
  const direct = new Set((Array.isArray(cfg?.outbounds) ? cfg.outbounds : [])
    .filter((o: any) => o?.type === 'direct').map((o: any) => o.tag));
  const servers: any[] = Array.isArray(cfg?.dns?.servers) ? cfg.dns.servers : [];
  const fake = servers.find(s => s?.type === 'fakeip' && s.tag && s.enabled !== false);
  const target = fake ?? servers.find(s => s?.tag && s.detour && !direct.has(s.detour));
  if (index < 0 || !target || !Array.isArray(cfg.route?.rules)) return { index, missing };
  const prior = rules.slice(0, index);
  const priorByTag = new Map<string, any[]>();
  for (const rule of prior) {
    for (const tag of toStringArray(rule?.rule_set)) {
      if (!proxySets.has(tag)) continue;
      if (!priorByTag.has(tag)) priorByTag.set(tag, []);
      priorByTag.get(tag)!.push(rule);
    }
  }
  const v6 = fake?.inet6_range || cfg.dns.fakeip?.inet6_range;
  for (const r of cfg.route.rules) {
    if (!isRecord(r) || r.invert || (r.type && r.type !== 'default') || (r.action && r.action !== 'route')
      || !r.outbound || direct.has(r.outbound) || !Object.keys(r).every(k => projectable.has(k))) continue;
    const conditions = Object.fromEntries(sharedConditions.filter(k => k in r).map(k => [k, r[k]]));
    for (const tag of toStringArray(r.rule_set).filter(t => proxySets.has(t))) {
      const types = fake ? ['A', 'AAAA'] : [''];
      for (const q of types) {
        if (q && r.ip_version && r.ip_version !== (q === 'A' ? 4 : 6)) continue;
        if (q === 'AAAA' && cfg.dns.strategy === 'ipv4_only') continue;
        const block = q === 'AAAA' && !v6;
        const covered = (d: any) => isRecord(d) && toStringArray(d.rule_set).includes(tag)
          && (!d.query_type || (!!q && toStringArray(d.query_type).includes(q)))
          && (block ? d.action === 'predefined' && d.rcode === 'NOERROR'
            : d.server === target.tag && (!d.action || d.action === 'route'))
          && sharedConditions.every(k => JSON.stringify(d[k]) === JSON.stringify(conditions[k]))
          && Object.keys(d).every(k => ['rule_set','query_type','action','server','rcode'].includes(k) || k in conditions);
        if (priorByTag.get(tag)?.some(covered) || missing.some(covered)) continue;
        missing.push({ ...conditions, rule_set: [tag], ...(q ? { query_type: [q] } : {}),
          ...(block ? { action: 'predefined', rcode: 'NOERROR' } : { server: target.tag }) });
      }
    }
  }
  return { index, missing };
}
