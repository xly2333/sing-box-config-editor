import { parseJsonc } from './jsonc';
import type { ExpandedRuleSet, ParsedProviderFile, ProviderNode, SubscriptionMeta } from './types';

export function toStringArray(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  return [];
}

export function extractResolverServer(v: unknown): string | null {
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (v && typeof v === 'object' && typeof (v as any).server === 'string') return (v as any).server.trim();
  return null;
}

const CN_DIRECT_RULESET_NAMES = new Set([
  'cn', 'direct', 'cnip', 'private', 'geosite-cn', 'geoip-cn',
  'cn-domain', 'cn-ip', 'private-domain', 'private-ip', 'china', 'domestic'
]);

export function collectNestedRuleArray(r: any, field: string): string[] {
  if (!r || typeof r !== 'object') return [];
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

export function isAdsRouteRule(r: any): boolean {
  if (r?.action !== 'reject' && !String(r?.outbound || '').toLowerCase().includes('reject') && !String(r?.outbound || '').toLowerCase().includes('block')) {
    return false;
  }
  return collectNestedRuleArray(r, 'rule_set').some((s) => {
    const low = s.toLowerCase();
    return low.includes('ads') || low.includes('adblock') || low.includes('awavenue');
  });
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
    if (!item || typeof item !== 'object') return;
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
    if (!r || typeof r !== 'object') continue;
    all.push(r);
    if (r.type === 'logical' && Array.isArray(r.rules)) {
      all.push(...collectRuleConditions(r.rules));
    }
  }
  return all;
}

export function isUnconditionalRule(rule: any): boolean {
  if (!rule || typeof rule !== 'object') return false;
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
