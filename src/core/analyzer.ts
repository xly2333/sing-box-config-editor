import { parseJsonc } from './jsonc';
import { PROXY_OUTBOUND_TYPES } from './subConvert';
import type {
  Box4ConfigInfo,
  ConfigAnalysis,
  ExpandedRuleSet,
  LintIssue,
  ParsedProviderFile,
  ProviderNode,
  SubscriptionMeta,
  TraceStep
} from './types';

function toStringArray(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  return [];
}

function extractResolverServer(v: unknown): string | null {
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (v && typeof v === 'object' && typeof (v as any).server === 'string') return (v as any).server.trim();
  return null;
}

const CN_DIRECT_RULESET_NAMES = new Set([
  'cn', 'direct', 'cnip', 'private', 'geosite-cn', 'geoip-cn',
  'cn-domain', 'cn-ip', 'private-domain', 'private-ip', 'china', 'domestic'
]);

function collectNestedRuleArray(r: any, field: string): string[] {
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

function collectRuleConditions(rules: any[]): any[] {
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

function isUnconditionalRule(rule: any): boolean {
  if (!rule || typeof rule !== 'object') return false;
  const actionOrTarget = new Set([
    'action', 'outbound', 'server', 'method', 'rcode', 'no_drop', 'strategy',
    'disable_cache', 'rewrite_ttl', 'client_subnet', 'udp_disable_domain_unmapping',
    'udp_connect', 'timeout', 'sniffer', 'override_address', 'override_port'
  ]);
  const keys = Object.keys(rule);
  return keys.length > 0 && keys.every((k) => actionOrTarget.has(k));
}

function isPublicListenAddr(addr: unknown): boolean {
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

export function analyzeConfig(rawText: string, box4?: Box4ConfigInfo | null): ConfigAnalysis {
  const { data: cfg, errors: syntaxErrors } = parseJsonc<Record<string, any>>(rawText);
  const issues: LintIssue[] = [];

  if (!cfg || syntaxErrors.length > 0) {
    for (const e of syntaxErrors) {
      issues.push({
        id: `syntax-${e.offset}`,
        severity: 'error',
        category: 'syntax',
        title: `JSONC 语法错误 (第 ${e.line} 行 第 ${e.col} 列)`,
        detail: e.message
      });
    }
    return {
      parsed: null,
      syntaxErrors,
      expandedRuleSets: [],
      outboundTags: [],
      inlineNodes: [],
      primaryProxyTag: null,
      localProxyUrl: null,
      directTags: [],
      dnsServerTags: [],
      providerTags: [],
      providerFieldKey: 'providers',
      schemaFlavor: 'modern-114',
      httpClientTags: [],
      clashModes: ['Rule', 'Global', 'Direct'],
      ipv6Mode: 'custom',
      antiCheatSafe: false,
      dashboards: [],
      issues
    };
  }

  const expandedRuleSets = expandRuleSets(cfg.route?.rule_set);
  const ruleSetSet = new Set(expandedRuleSets.map((r) => r.tag));
  const outbounds = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
  const endpoints = Array.isArray(cfg.endpoints) ? cfg.endpoints : [];
  const endpointTags = endpoints.map((e: any) => e?.tag).filter((t: any): t is string => typeof t === 'string');
  const endpointSet = new Set(endpointTags);
  const outboundTags = [
    ...outbounds.map((o: any) => o?.tag).filter((t: any): t is string => typeof t === 'string'),
    ...endpointTags
  ];
  const outboundSet = new Set(outboundTags);
  const directTags = outbounds.filter((o: any) => o?.type === 'direct' && typeof o?.tag === 'string').map((o: any) => String(o.tag));
  const primaryProxyTag = detectPrimaryProxyTag(cfg);
  const localProxyUrl = detectLocalProxyUrl(cfg);

  const inlineNodes: ProviderNode[] = outbounds
    .filter((o: any) => o && typeof o === 'object' && typeof o.tag === 'string' && PROXY_OUTBOUND_TYPES.has(String(o.type || '').toLowerCase()))
    .map((o: any) => ({
      tag: o.tag,
      type: String(o.type),
      server: typeof o.server === 'string' ? o.server : undefined,
      server_port: typeof o.server_port === 'number' ? o.server_port : undefined,
      raw: o
    }));

  const dnsServers = Array.isArray(cfg.dns?.servers) ? cfg.dns.servers : [];
  const dnsServerTags = dnsServers.map((s: any) => s?.tag).filter((t: any): t is string => typeof t === 'string');
  const dnsServerSet = new Set(dnsServerTags);

  const providerFieldKey: 'providers' | 'outbound_providers' =
    !Array.isArray(cfg.providers) && Array.isArray(cfg.outbound_providers) ? 'outbound_providers' : 'providers';
  const providers = Array.isArray(cfg[providerFieldKey]) ? cfg[providerFieldKey] : [];
  const providerTags = providers.map((p: any) => p?.tag).filter((t: any): t is string => typeof t === 'string');
  const providerSet = new Set(providerTags);

  const httpClients = Array.isArray(cfg.http_clients) ? cfg.http_clients : [];
  const httpClientTags = httpClients.map((h: any) => h?.tag).filter((t: any): t is string => typeof t === 'string');
  const httpClientSet = new Set(httpClientTags);

  const inbounds = Array.isArray(cfg.inbounds) ? cfg.inbounds : [];
  const hasLegacyDns = dnsServers.some((s: any) => typeof s?.address === 'string' && !s?.type) || Boolean(cfg.dns?.fakeip);
  const hasLegacyInboundSniff = inbounds.some((i: any) => 'sniff' in (i || {}));
  const hasRef1ndExt =
    Array.isArray(cfg.providers) ||
    Array.isArray(cfg.outbound_providers) ||
    Array.isArray(cfg.http_clients) ||
    Boolean(cfg.experimental?.urltest_unified_delay) ||
    inbounds.some((i: any) => i?.type === 'ebpf');
  const schemaFlavor: ConfigAnalysis['schemaFlavor'] = hasLegacyDns || hasLegacyInboundSniff
    ? 'legacy-111'
    : hasRef1ndExt
      ? 'ref1nd-xireiki'
      : 'modern-114';

  const dnsRules = Array.isArray(cfg.dns?.rules) ? cfg.dns.rules : [];
  const routeRules = Array.isArray(cfg.route?.rules) ? cfg.route.rules : [];
  const allDnsConds = collectRuleConditions(dnsRules);
  const allRouteConds = collectRuleConditions(routeRules);

  const modeSet = new Set<string>(['Rule', 'Global', 'Direct']);
  if (typeof cfg.experimental?.clash_api?.default_mode === 'string') {
    modeSet.add(cfg.experimental.clash_api.default_mode);
  }
  for (const r of [...allDnsConds, ...allRouteConds]) {
    for (const m of toStringArray(r.clash_mode)) modeSet.add(m);
  }

  const dashboards: Array<{ label: string; url: string; kind: 'clash' | 'native' }> = [];
  const clashCtrl = cfg.experimental?.clash_api?.external_controller;
  if (typeof clashCtrl === 'string' && clashCtrl.trim()) {
    const host = clashCtrl.startsWith(':')
      ? `127.0.0.1${clashCtrl}`
      : clashCtrl.replace(/^(0\.0\.0\.0|\[::\]|::)/, '127.0.0.1');
    dashboards.push({ label: 'Zashboard / Clash API', url: `http://${host}/ui/`, kind: 'clash' });
  }
  if (Array.isArray(cfg.services)) {
    for (const svc of cfg.services) {
      if (svc?.type === 'api' && svc.listen_port) {
        const host = !svc.listen || svc.listen === '0.0.0.0' || svc.listen === '::' ? '127.0.0.1' : svc.listen;
        dashboards.push({ label: 'sing-box 原生 API 面板', url: `http://${host}:${svc.listen_port}/dashboard/`, kind: 'native' });
      }
    }
  }

  // 1. Reference integrity checks
  const checkResolverRef = (val: unknown, where: string) => {
    const srv = extractResolverServer(val);
    if (srv && dnsServerTags.length > 0 && !dnsServerSet.has(srv)) {
      issues.push({
        id: `ref-resolver-${where}-${srv}`,
        severity: 'error',
        category: 'reference',
        title: `${where} 的 domain_resolver 引用了不存在的 DNS 服务器 "${srv}"`,
        detail: '请检查 dns.servers 列表中是否存在该 tag。'
      });
    }
  };

  checkResolverRef(cfg.route?.default_domain_resolver, 'route.default_domain_resolver');

  for (const r of allDnsConds) {
    for (const rs of toStringArray(r.rule_set)) {
      if (!ruleSetSet.has(rs)) {
        issues.push({
          id: `ref-dns-rs-${rs}`,
          severity: 'error',
          category: 'reference',
          title: `DNS 规则引用了不存在的 rule_set: "${rs}"`,
          detail: '请检查 route.rule_set 中是否定义了该 tag（支持数组批量展开）。'
        });
      }
    }
    if (typeof r.server === 'string' && dnsServerTags.length > 0 && !dnsServerSet.has(r.server)) {
      issues.push({
        id: `ref-dns-srv-${r.server}`,
        severity: 'error',
        category: 'reference',
        title: `DNS 规则引用了不存在的 server: "${r.server}"`,
        detail: '请检查 dns.servers 列表。'
      });
    }
  }

  for (const srv of dnsServers) {
    if (typeof srv?.endpoint === 'string' && !endpointSet.has(srv.endpoint)) {
      issues.push({
        id: `ref-dns-ep-${srv.tag || srv.endpoint}`,
        severity: 'error',
        category: 'reference',
        title: `DNS 服务器 "${srv.tag || srv.type}" 引用了不存在的 endpoint: "${srv.endpoint}"`,
        detail: '请检查顶层 endpoints 中是否定义了该 tag。'
      });
    }
    if (typeof srv?.detour === 'string' && !outboundSet.has(srv.detour)) {
      issues.push({
        id: `ref-dns-detour-${srv.tag || srv.detour}`,
        severity: 'error',
        category: 'reference',
        title: `DNS 服务器 "${srv.tag || srv.type}" 的 detour 引用了不存在的出站 "${srv.detour}"`,
        detail: '请检查 outbounds 列表。'
      });
    }
    checkResolverRef(srv?.domain_resolver || srv?.address_resolver, `dns.servers[${srv?.tag || srv?.type}]`);
  }

  const hasClashApi = Boolean(cfg.experimental?.clash_api);
  for (const r of allRouteConds) {
    for (const rs of toStringArray(r.rule_set)) {
      if (!ruleSetSet.has(rs)) {
        issues.push({
          id: `ref-route-rs-${rs}`,
          severity: 'error',
          category: 'reference',
          title: `路由规则引用了不存在的 rule_set: "${rs}"`,
          detail: '请检查 route.rule_set 列表。'
        });
      }
    }
    if (typeof r.outbound === 'string' && !outboundSet.has(r.outbound)) {
      if (r.outbound === 'GLOBAL' && hasClashApi) {
        issues.push({
          id: 'ref-route-clash-global',
          severity: 'info',
          category: 'reference',
          title: '路由规则使用了隐式 "GLOBAL" 出站名',
          detail: `建议显式指向主策略组（如 "${primaryProxyTag || 'Proxy'}"），避免无 Clash API 时报错。`
        });
      } else {
        issues.push({
          id: `ref-route-ob-${r.outbound}`,
          severity: 'error',
          category: 'reference',
          title: `路由规则引用了不存在的 outbound: "${r.outbound}"`,
          detail: '请检查 outbounds 或 endpoints 中是否包含该 tag。'
        });
      }
    }
  }

  for (const ob of outbounds) {
    for (const sub of toStringArray(ob?.outbounds)) {
      if (!outboundSet.has(sub)) {
        issues.push({
          id: `ref-ob-sub-${ob.tag}-${sub}`,
          severity: 'error',
          category: 'reference',
          title: `策略组 "${ob.tag}" 引用了不存在的子出站 "${sub}"`,
          detail: '修改或删除出站 tag 后需同步更新策略组引用。'
        });
      }
    }
    if (typeof ob?.detour === 'string' && !outboundSet.has(ob.detour)) {
      issues.push({
        id: `ref-ob-detour-${ob.tag}-${ob.detour}`,
        severity: 'error',
        category: 'reference',
        title: `出站 "${ob.tag}" 的链式代理 detour 引用了不存在的出站 "${ob.detour}"`,
        detail: '请检查 outbounds 列表。'
      });
    }
    for (const p of [...toStringArray(ob?.providers), ...toStringArray(ob?.outbound_providers)]) {
      if (!providerSet.has(p)) {
        issues.push({
          id: `ref-ob-prov-${ob.tag}-${p}`,
          severity: 'error',
          category: 'reference',
          title: `策略组 "${ob.tag}" 引用了不存在的订阅源 "${p}"`,
          detail: `请检查顶层 ${providerFieldKey} 配置。`
        });
      }
    }
    checkResolverRef(ob?.domain_resolver, `outbounds[${ob?.tag}]`);
  }

  for (const ep of endpoints) {
    if (typeof ep?.detour === 'string' && !outboundSet.has(ep.detour)) {
      issues.push({
        id: `ref-ep-detour-${ep.tag}-${ep.detour}`,
        severity: 'error',
        category: 'reference',
        title: `端点 "${ep.tag}" 的 detour 引用了不存在的出站 "${ep.detour}"`,
        detail: '请检查 outbounds 列表。'
      });
    }
    checkResolverRef(ep?.domain_resolver, `endpoints[${ep?.tag}]`);
  }

  for (const rs of expandedRuleSets) {
    if (rs.download_detour && !outboundSet.has(rs.download_detour)) {
      issues.push({
        id: `ref-rs-detour-${rs.tag}`,
        severity: 'error',
        category: 'reference',
        title: `规则集 "${rs.tag}" 的 download_detour 引用了不存在的出站 "${rs.download_detour}"`,
        detail: '请检查 outbounds 列表。'
      });
    }
  }

  if (httpClientTags.length > 0) {
    const checkHttpClientRef = (ref: unknown, where: string) => {
      if (typeof ref === 'string' && !httpClientSet.has(ref)) {
        issues.push({
          id: `ref-http-${where}-${ref}`,
          severity: 'error',
          category: 'reference',
          title: `${where} 引用了不存在的 http_client: "${ref}"`,
          detail: '请检查顶层 http_clients 定义。'
        });
      }
    };
    checkHttpClientRef(cfg.route?.default_http_client, 'route.default_http_client');
    providers.forEach((p: any) => checkHttpClientRef(p?.http_client, `providers[${p?.tag}]`));
    expandedRuleSets.forEach((rs) => checkHttpClientRef(rs.http_client, `rule_set[${rs.tag}]`));
  }

  for (const hc of httpClients) {
    if (typeof hc?.detour === 'string' && !outboundSet.has(hc.detour)) {
      issues.push({
        id: `ref-hc-detour-${hc.tag}`,
        severity: 'error',
        category: 'reference',
        title: `http_client "${hc.tag}" 的 detour 指向不存在的出站 "${hc.detour}"`,
        detail: '请检查 outbounds 列表。'
      });
    }
    checkResolverRef(hc?.domain_resolver, `http_clients[${hc?.tag}]`);
  }

  for (const inb of inbounds) {
    if (inb?.type === 'ebpf') {
      for (const scope of ['local', 'shared'] as const) {
        for (const rs of toStringArray(inb?.[scope]?.bypass_rule_set)) {
          if (!ruleSetSet.has(rs)) {
            issues.push({
              id: `ref-ebpf-rs-${scope}-${rs}`,
              severity: 'error',
              category: 'reference',
              title: `ebpf 入站 ${scope}.bypass_rule_set 引用了不存在的 rule_set: "${rs}"`,
              detail: '请检查 route.rule_set 中是否定义了该 IP 规则集（如 cnip）。'
            });
          }
        }
      }
    }
  }

  // 2. Shadowed / dead final checks
  if (cfg.route?.final && routeRules.length > 0) {
    const idx = routeRules.findIndex((r: any) => isUnconditionalRule(r) && typeof r.outbound === 'string');
    if (idx !== -1) {
      issues.push({
        id: 'shadow-route-final',
        severity: 'warning',
        category: 'shadow',
        title: `route.final ("${cfg.route.final}") 被第 ${idx + 1} 条无条件路由规则遮蔽`,
        detail: `第 ${idx + 1} 条规则 { "outbound": "${routeRules[idx].outbound}" } 会拦截所有剩余流量，导致切换 "${cfg.route.final}" 策略组不生效。`,
        fixable: 'remove-shadow-route'
      });
    }
  }

  if (cfg.dns?.final && dnsRules.length > 0) {
    const idx = dnsRules.findIndex((r: any) => isUnconditionalRule(r) && typeof r.server === 'string');
    if (idx !== -1) {
      issues.push({
        id: 'shadow-dns-final',
        severity: 'info',
        category: 'shadow',
        title: `dns.final ("${cfg.dns.final}") 被第 ${idx + 1} 条无条件规则 ("${dnsRules[idx].server}") 接管`,
        detail: '若这是刻意让剩余 A/AAAA 记录落入 FakeIP，属于正常设计，可忽略本提示。'
      });
    }
  }

  // 3. Routing & DNS Real-World Pitfalls
  const fakeIpPrefixes = ['198.18.', 'fc00:'];
  for (const s of dnsServers) {
    if (s?.type === 'fakeip') {
      if (typeof s.inet4_range === 'string') fakeIpPrefixes.push(s.inet4_range.split('/')[0].split('.').slice(0, 2).join('.') + '.');
      if (typeof s.inet6_range === 'string') fakeIpPrefixes.push(s.inet6_range.split('/')[0]);
    }
  }
  const fakeIpRuleIdx = routeRules.findIndex((r: any) => {
    const cidrs = toStringArray(r?.ip_cidr).map((c) => c.toLowerCase());
    return cidrs.some((c) => fakeIpPrefixes.some((p) => p && c.startsWith(p.toLowerCase()))) && typeof r?.outbound === 'string';
  });
  let lastCnRouteIdx = -1;
  routeRules.forEach((r: any, idx: number) => {
    if (isCnOrDirectRouteRule(r)) lastCnRouteIdx = idx;
  });
  if (fakeIpRuleIdx !== -1 && lastCnRouteIdx > fakeIpRuleIdx) {
    issues.push({
      id: 'fakeip-before-cn',
      severity: 'warning',
      category: 'routing',
      title: `FakeIP 路由规则 (#${fakeIpRuleIdx + 1}) 位于国内/直连规则 (#${lastCnRouteIdx + 1}) 之前`,
      detail: 'sniff 嗅探还原出国内域名后，目标 IP 仍为 198.18.x.x / fc00::，会提前命中 FakeIP 规则被强行送入代理；应移至 cn/direct 规则之后、ip_is_private 之前。',
      fixable: 'fix-fakeip-order'
    });
  }

  const isStandaloneDirectRule = (r: any) => {
    const rs = collectNestedRuleArray(r, 'rule_set');
    return rs.includes('direct') && !rs.some((x) => /^(cn|cnip|geosite-cn|geoip-cn)$/i.test(x));
  };
  const routeDirectSetIdx = routeRules.findIndex((r: any) => isStandaloneDirectRule(r));
  const dnsAdsIdx = dnsRules.findIndex((r: any) => collectNestedRuleArray(r, 'rule_set').some((x) => /ads|adblock|awavenue/i.test(x)));
  const dnsDirectSetIdx = dnsRules.findIndex((r: any) => isStandaloneDirectRule(r));
  const adsRejectIdx = routeRules.findIndex((r: any) => isAdsRouteRule(r));
  if (
    (adsRejectIdx !== -1 && routeDirectSetIdx !== -1 && adsRejectIdx < routeDirectSetIdx) ||
    (dnsAdsIdx !== -1 && dnsDirectSetIdx !== -1 && dnsAdsIdx < dnsDirectSetIdx)
  ) {
    issues.push({
      id: 'ads-before-direct-whitelist',
      severity: 'warning',
      category: 'routing',
      title: '远程广告拦截规则 (geosite-category-ads-all) 排在本地强制直连白名单 (direct) 之前',
      detail: 'geosite-category-ads-all 内含微信 HTTPDNS (dns.weixin.qq.com.cn) 与 QQ 核心长连接 (configsvr/openmsf.3g.qq.com) 等误杀项；将 direct 白名单前置到广告规则之前即可免误杀且随时支持热放行。',
      fixable: 'hoist-direct-before-ads'
    });
  }
  if (adsRejectIdx !== -1 && ((lastCnRouteIdx !== -1 && adsRejectIdx > lastCnRouteIdx) || (fakeIpRuleIdx !== -1 && adsRejectIdx > fakeIpRuleIdx))) {
    issues.push({
      id: 'ads-rule-too-late',
      severity: 'warning',
      category: 'routing',
      title: `广告拦截路由规则 (#${adsRejectIdx + 1}) 位于国内/FakeIP 规则之后`,
      detail: '使用 HTTPDNS 或嗅探的国内 App 广告会先命中 cn/cnip/198.18.0.0/15 放行，导致路由层去广告失效；建议上移至分流规则前部。',
      fixable: 'hoist-ads-reject'
    });
  }

  const urltestMissingExclude = outbounds.filter(
    (o: any) =>
      o?.type === 'urltest' &&
      (o?.use_all_providers || toStringArray(o?.providers).length > 0 || toStringArray(o?.outbound_providers).length > 0) &&
      !o?.include &&
      !o?.exclude
  );
  if (urltestMissingExclude.length > 0) {
    issues.push({
      id: 'urltest-missing-exclude',
      severity: 'warning',
      category: 'routing',
      title: `${urltestMissingExclude.length} 个全局自动测速组未过滤「官网/剩余流量」提示节点`,
      detail: `策略组（${urltestMissingExclude.map((o: any) => o.tag).join('、')}）未配置 exclude 正则，若机场首节点为「1 官网 xxx」假节点可能被选为最低延迟导致断流。`,
      fixable: 'add-urltest-exclude'
    });
  }

  const clashSecret = String(cfg.experimental?.clash_api?.secret || '').trim();
  const clashPublic = isPublicListenAddr(clashCtrl) && !clashSecret;
  const nativeApiPublic = Array.isArray(cfg.services) && cfg.services.some(
    (s: any) => s?.type === 'api' && (!s.listen || isPublicListenAddr(s.listen)) && !String(s.secret || '').trim()
  );
  if (clashPublic || nativeApiPublic) {
    issues.push({
      id: 'public-api-no-secret',
      severity: 'warning',
      category: 'security',
      title: '控制面板 API 监听全网卡 (0.0.0.0 / ::) 且未设置密钥 (secret="")',
      detail: '在校园网/公共 Wi-Fi 或蜂窝公网 IPv6 下，同网段设备可直接免密访问 :9090/:9999 查看连接记录或切换节点；建议收敛绑定到 127.0.0.1 或设置 secret。',
      fixable: 'lock-api-loopback'
    });
  }

  const dohPubSrv = dnsServers.find((s: any) => s?.server === 'doh.pub' || (typeof s?.address === 'string' && s.address.includes('doh.pub')));
  const aliQuicSrv = dnsServers.find((s: any) => s?.tag === 'alidns-quic' || s?.server === 'dns.alidns.com');
  if (dohPubSrv?.tag && aliQuicSrv?.tag) {
    const usesDohPubForCn = dnsRules.some((r: any) => toStringArray(r?.rule_set).includes('cn') && r?.server === dohPubSrv.tag);
    if (usesDohPubForCn) {
      issues.push({
        id: 'doh-pub-rate-limit',
        severity: 'info',
        category: 'dns',
        title: `国内大规则集 cn 使用免费公网 ${dohPubSrv.tag} (doh.pub)，高并发下易触发 429 限流`,
        detail: `刷短视频/多 CDN 并发 A+AAAA 查询时 doh.pub 易返回 HTTP 429 Too Many Requests；建议切为已配置的 ${aliQuicSrv.tag}。`,
        fixable: 'prefer-alidns-cn'
      });
    }
  }

  // 3b. Cross-layer DNS vs Route boomerang mismatch (e.g. Google Play xn--ngstr-lra8j.com / gvt1.com in both cn.srs & gfw.srs)
  {
    const proxyRuleSetsInRoute = ['proxy', 'gfw', 'domain-ai', 'geosite-geolocation-!cn'].filter((tag) =>
      allRouteConds.some((r: any) => toStringArray(r?.rule_set).includes(tag) && r?.outbound && !directTags.includes(r.outbound))
    );
    if (proxyRuleSetsInRoute.length > 0 && dnsRules.length > 0) {
      const cnDnsIdx = dnsRules.findIndex((r: any) => {
        const rs = collectNestedRuleArray(r, 'rule_set').map((x) => x.toLowerCase());
        const sfx = collectNestedRuleArray(r, 'domain_suffix').map((x) => x.toLowerCase());
        return (rs.includes('cn') || rs.includes('geosite-cn') || sfx.includes('.cn')) && typeof r?.server === 'string';
      });
      if (cnDnsIdx !== -1) {
        const coveredBeforeCn = dnsRules.slice(0, cnDnsIdx).some((r: any) => {
          const rs = collectNestedRuleArray(r, 'rule_set');
          return rs.some((t) => proxyRuleSetsInRoute.includes(t));
        });
        const hasProxyOrFakeDns = dnsServers.some((srv: any) => srv?.type === 'fakeip' || (srv?.detour && !directTags.includes(srv.detour)));
        if (!coveredBeforeCn && hasProxyOrFakeDns) {
          issues.push({
            id: 'dns-cn-proxy-mismatch',
            severity: 'warning',
            category: 'dns',
            title: `DNS 规则中的国内 cn 分流 (#${cnDnsIdx + 1}) 早于代理规则集 (${proxyRuleSetsInRoute.join('/')})，易引发跨国折返死锁`,
            detail: '部分双栖域名（如 Google Play 下载域名 xn--ngstr-lra8j.com、gvt1.com）同时存在于 cn 与 gfw 规则集中，会先拿到失效国内 IP 再被路由送进海外节点回连超时；建议在 cn DNS 规则前前置代理规则集走 FakeIP/远端解析。',
            fixable: 'fix-dns-proxy-front'
          });
        }
      }
    }

    const roIdx = routeRules.findIndex((r: any) => r?.action === 'route-options');
    if (roIdx !== -1 && lastCnRouteIdx !== -1 && roIdx > lastCnRouteIdx && !routeRules.slice(roIdx + 1).some((r: any) => typeof r?.outbound === 'string')) {
      issues.push({
        id: 'dead-trailing-route-options',
        severity: 'warning',
        category: 'routing',
        title: `route-options 规则 (#${roIdx + 1}) 位于主分流规则末尾，处于无效死位置`,
        detail: 'route-options 属于非终结选项动作，排在所有代理/国内出站规则之后无法作用于已匹配连接（且 udp_disable_domain_unmapping 可能干扰 FakeIP UDP 还原），建议一键移除。',
        fixable: 'remove-dead-route-options'
      });
    }
  }

  // 4. 1.11–1.15 Deprecation & Modernization checks
  const tunIn = inbounds.find((i: any) => i?.type === 'tun');
  const hasDepTunStack = Boolean(tunIn && 'stack' in tunIn);
  const hasDepIndepCache = Boolean(cfg.dns && 'independent_cache' in cfg.dns);
  const hasDepStoreRdrc = Boolean(cfg.experimental?.cache_file && 'store_rdrc' in cfg.experimental.cache_file);
  const hasLegacyDnsOutbound = outbounds.some((o: any) => o?.type === 'dns');
  if (hasDepTunStack || hasDepIndepCache || hasDepStoreRdrc || hasLegacyInboundSniff || hasLegacyDns || hasLegacyDnsOutbound) {
    const parts: string[] = [];
    if (hasDepTunStack) parts.push('tun.stack');
    if (hasDepIndepCache) parts.push('dns.independent_cache');
    if (hasDepStoreRdrc) parts.push('cache_file.store_rdrc');
    if (hasLegacyInboundSniff) parts.push('inbounds[].sniff');
    if (hasLegacyDns) parts.push('1.11 dns.servers[].address');
    if (hasLegacyDnsOutbound) parts.push('outbounds[type=dns]');
    issues.push({
      id: 'dep-legacy-fields',
      severity: 'warning',
      category: 'deprecation',
      title: `检测到旧版弃用字段 (${parts.join(' / ')})`,
      detail: 'sing-box 1.14 / 1.15 已将 sniff 迁入 route.rules action、启用全局乐观 DNS 缓存与内置 sing-tun 栈，可一键无损升级。',
      fixable: 'modernize-114'
    });
  }

  // 5. Windows Anti-cheat checks (skip on Android eBPF / box4 configs)
  const ebpfIn = inbounds.find((i: any) => i?.type === 'ebpf');
  const isAndroidConfig = Boolean(box4 || ebpfIn || allRouteConds.some((r) => r.package_name));
  const hasProcessRule = [...allDnsConds, ...allRouteConds].some(
    (r) => r.process_name || r.process_path || r.process_path_regex
  );
  const antiCheatSafe = isAndroidConfig || !(tunIn?.strict_route === true || cfg.route?.find_process === true || hasProcessRule);
  if (!antiCheatSafe) {
    issues.push({
      id: 'anticheat-warn',
      severity: 'warning',
      category: 'anticheat',
      title: 'Windows 游戏反作弊保护未完全开启',
      detail:
        '检测到 tun.strict_route=true、route.find_process=true 或 process_name 规则，Windows 玩米哈游/反作弊游戏时可能触发 WFP 冲突或冻结卡顿。',
      fixable: 'enable-anticheat'
    });
  }

  // 5b. eBPF local interception missing cnip bypass_rule_set (breaks WeChat Happy Eyeballs IPv6->IPv4 fallback on IPv4-only Wi-Fi)
  if (ebpfIn && ebpfIn?.local?.enabled !== false) {
    const curBypassRs = toStringArray(ebpfIn?.local?.bypass_rule_set);
    const cnipCand = ['cnip', 'geoip-cn', 'cn-ip'].find((t) => ruleSetSet.has(t));
    if (curBypassRs.length === 0 && cnipCand) {
      issues.push({
        id: 'ebpf-missing-bypass-ruleset',
        severity: 'warning',
        category: 'routing',
        title: `ebpf-in 未开启 local.bypass_rule_set: ["${cnipCand}"] 内核直通旁路`,
        detail: '在无 IPv6 出口的 Wi-Fi 下，ebpf-in 会先接管微信等国内双栈 IPv6 连接再由 direct 拨号报 network is unreachable，破坏内核 0ms ENETUNREACH 秒回落 IPv4 机制（UDP 443/8000 更会黑洞转圈）；开启内核级 cnip 旁路即可根治（DNS 53 端口仍由 dns_mode=hijack 优先接管）。',
        fixable: 'add-ebpf-cnip-bypass'
      });
    }
  }

  // 6. Box4 cross-file inbound, eBPF dual-hijack & port checks
  if (box4) {
    const method = (box4.proxyMethod || '').toUpperCase();
    const tproxyIn = inbounds.find((i: any) => i?.type === 'tproxy');
    if (ebpfIn) {
      if (method !== 'CORE' && box4.rawProxyModeNum !== 3 && !tproxyIn) {
        issues.push({
          id: 'box4-ebpf-tproxy-conflict',
          severity: 'warning',
          category: 'box4',
          title: `已启用 ebpf-in 内核直连入站，但 box4 仍处于 ${method} 模式 (PROXY_MODE=${box4.rawProxyModeNum ?? 0})`,
          detail: `box.tproxy 仍会挂载 iptables TPROXY 规则将非 cgroup 流量打标转发至空端口 :${box4.tproxyPort ?? 1536} 并引发 net.inotify 重复刷链；建议一键将 tproxy.conf 切为 PROXY_MODE=3（Core 模式）。`,
          fixable: 'set-box4-core-mode'
        });
      }
    } else if (method === 'TPROXY' || method === 'MIXED') {
      if (!tproxyIn) {
        issues.push({
          id: 'box4-missing-tproxy',
          severity: 'error',
          category: 'box4',
          title: `box4 当前模式为 ${method}，但配置缺少 tproxy 入站`,
          detail: `检测到 ${box4.configFile} 配置端口=${box4.tproxyPort ?? 1536}，缺少对应 tproxy（或 ebpf）入站会导致手机断网。`,
          fixable: 'sync-box4-inbound'
        });
      } else if (box4.tproxyPort && tproxyIn.listen_port !== box4.tproxyPort) {
        issues.push({
          id: 'box4-port-mismatch',
          severity: 'error',
          category: 'box4',
          title: `tproxy 端口与 box4 不一致 (${tproxyIn.listen_port} ≠ ${box4.tproxyPort})`,
          detail: `请将 tproxy 入站的 listen_port 修改为 ${box4.tproxyPort} 以匹配 ${box4.configFile}。`,
          fixable: 'sync-box4-inbound'
        });
      }
    } else if (method === 'REDIRECT') {
      const redirIn = inbounds.find((i: any) => i?.type === 'redirect');
      if (!redirIn || (box4.redirPort && redirIn.listen_port !== box4.redirPort)) {
        issues.push({
          id: 'box4-redir-mismatch',
          severity: 'error',
          category: 'box4',
          title: `box4 为 REDIRECT 模式，需要匹配端口 ${box4.redirPort ?? 9797} 的 redirect 入站`,
          detail: `当前配置未匹配 ${box4.configFile} 的端口设置。`,
          fixable: 'sync-box4-inbound'
        });
      }
    } else if (method === 'TUN') {
      if (!tunIn) {
        issues.push({
          id: 'box4-missing-tun',
          severity: 'error',
          category: 'box4',
          title: 'box4 当前模式为 TUN，但配置缺少 tun 入站',
          detail: `建议添加 interface_name="${box4.tunDevice || 'tun0'}" 的 tun 入站。`,
          fixable: 'sync-box4-inbound'
        });
      }
    }
  }

  // 7. Detect IPv6 mode
  const dnsStrat = cfg.dns?.strategy || '';
  const tunAddrs = toStringArray(tunIn?.address);
  const hasTunV6 = tunAddrs.some((a) => a.includes(':'));
  const hasV6RejectRoute = routeRules.some((r: any) => r?.ip_version === 6 && r?.action === 'reject');
  const hasUncondAaaaBlockDns = dnsRules.some(
    (r: any) =>
      !r?.clash_mode &&
      !r?.domain_suffix &&
      !r?.rule_set &&
      toStringArray(r?.query_type).includes('AAAA') &&
      (r?.action === 'predefined' || r?.action === 'reject')
  );

  let ipv6Mode: ConfigAnalysis['ipv6Mode'] = 'custom';
  if (dnsStrat === 'ipv4_only' && (!tunIn || !hasTunV6)) {
    ipv6Mode = 'disabled';
  } else if ((dnsStrat === 'prefer_ipv4' || dnsStrat === 'prefer_ipv6' || !dnsStrat) && hasUncondAaaaBlockDns) {
    ipv6Mode = 'direct-only';
  } else if ((dnsStrat === 'prefer_ipv4' || dnsStrat === 'prefer_ipv6' || !dnsStrat) && !hasV6RejectRoute && !hasUncondAaaaBlockDns && (!tunIn || hasTunV6)) {
    ipv6Mode = 'dual-stack';
  }

  const seen = new Set<string>();
  const dedupIssues = issues.filter((it) => {
    if (seen.has(it.id)) return false;
    seen.add(it.id);
    return true;
  });

  return {
    parsed: cfg,
    syntaxErrors: [],
    expandedRuleSets,
    outboundTags,
    inlineNodes,
    primaryProxyTag,
    localProxyUrl,
    directTags,
    dnsServerTags,
    providerTags,
    providerFieldKey,
    schemaFlavor,
    httpClientTags,
    clashModes: Array.from(modeSet),
    ipv6Mode,
    antiCheatSafe,
    dashboards,
    issues: dedupIssues
  };
}

function ipToBigInt4(ip: string): number | null {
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

function matchIpv4Cidr(ipNum: number, cidr: string): boolean {
  const [netStr, bitsStr] = cidr.split('/');
  const netNum = ipToBigInt4(netStr);
  if (netNum === null) return false;
  const bits = bitsStr !== undefined ? Number(bitsStr) : 32;
  if (bits <= 0) return true;
  if (bits >= 32) return ipNum === netNum;
  const mask = (~((1 << (32 - bits)) - 1)) >>> 0;
  return (ipNum & mask) === (netNum & mask);
}

function parseIpv6Words(rawIp: string): number[] | null {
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

function matchIpv6CidrWords(ipWords: number[], cidr: string): boolean {
  const [netStr, bitsStr] = cidr.split('/');
  const netWords = parseIpv6Words(netStr);
  if (!netWords) return false;
  const bits = bitsStr !== undefined ? Number(bitsStr) : 128;
  if (bits <= 0) return true;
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

function parseSimTarget(raw: string): { host: string; port?: number } {
  const t = raw.trim();
  const br = /^\[([^\]]+)\](?::(\d+))?$/.exec(t);
  if (br) return { host: br[1].toLowerCase(), port: br[2] ? Number(br[2]) : undefined };
  const firstColon = t.indexOf(':');
  const lastColon = t.lastIndexOf(':');
  if (firstColon > 0 && firstColon === lastColon) {
    const p = Number(t.slice(lastColon + 1));
    if (Number.isInteger(p) && p > 0 && p <= 65535) {
      return { host: t.slice(0, lastColon).toLowerCase(), port: p };
    }
  }
  return { host: t.toLowerCase() };
}

/**
 * Simulate DNS & Route rule matching for a given domain, IPv4, IPv6, port, network, or Android package input.
 */
export function simulateDomainMatch(
  cfg: Record<string, any>,
  input: {
    domain: string;
    clashMode: string;
    queryType: 'A' | 'AAAA';
    ipVersion: 4 | 6;
    network?: 'tcp' | 'udp';
    port?: number;
    localRules?: Record<string, any>;
  }
): { dnsTrace: TraceStep[]; routeTrace: TraceStep[] } {
  const parsedTarget = parseSimTarget(input.domain);
  const domain = parsedTarget.host;
  const effPort = input.port || parsedTarget.port;
  const effNet = (input.network || 'tcp').toLowerCase();
  const ip4 = ipToBigInt4(domain);
  const ip6 = ip4 === null ? parseIpv6Words(domain) : null;
  const isIpInput = ip4 !== null || ip6 !== null;
  const localSets = input.localRules || {};

  const matchPortCond = (rule: any): boolean => {
    let hasPortRule = false;
    let portMatched = false;
    if (rule.port !== undefined) {
      hasPortRule = true;
      const ports = (Array.isArray(rule.port) ? rule.port : [rule.port]).map(Number);
      if (effPort && ports.includes(effPort)) portMatched = true;
    }
    if (rule.port_range !== undefined) {
      hasPortRule = true;
      for (const rng of toStringArray(rule.port_range)) {
        const [a, b] = rng.split(':').map((x) => Number(x || 0));
        const lo = a || 1;
        const hi = b || 65535;
        if (effPort && effPort >= lo && effPort <= hi) portMatched = true;
      }
    }
    return !hasPortRule || portMatched;
  };

  const matchSingleHeadlessRule = (rule: any): boolean => {
    if (!rule || typeof rule !== 'object') return false;
    let hasAnyGroup = false;

    const domList = toStringArray(rule.domain);
    const sfxList = toStringArray(rule.domain_suffix);
    const kwList = toStringArray(rule.domain_keyword);
    const rxList = toStringArray(rule.domain_regex);
    if (domList.length || sfxList.length || kwList.length || rxList.length) {
      hasAnyGroup = true;
      if (isIpInput) return false;
      const domHit =
        domList.some((d) => d.toLowerCase() === domain) ||
        sfxList.some((s) => {
          const clean = s.toLowerCase().replace(/^\./, '');
          return domain === clean || domain.endsWith('.' + clean);
        }) ||
        kwList.some((k) => domain.includes(k.toLowerCase())) ||
        rxList.some((p) => compileSingBoxRegex(p).regex?.test(domain));
      if (!domHit) return false;
    }

    const cidrs = toStringArray(rule.ip_cidr);
    if (cidrs.length) {
      hasAnyGroup = true;
      const ipHit =
        (ip4 !== null && cidrs.some((c) => !c.includes(':') && matchIpv4Cidr(ip4, c))) ||
        (ip6 !== null && cidrs.some((c) => c.includes(':') && matchIpv6CidrWords(ip6, c)));
      if (!ipHit) return false;
    }

    if (rule.port !== undefined || rule.port_range !== undefined) {
      hasAnyGroup = true;
      if (!matchPortCond(rule)) return false;
    }

    const pkgs = toStringArray(rule.package_name);
    if (pkgs.length) {
      hasAnyGroup = true;
      if (!pkgs.some((p) => p.toLowerCase() === domain)) return false;
    }

    return hasAnyGroup;
  };

  const matchInRuleSet = (rsName: string): boolean => {
    const data = localSets[rsName];
    if (!data || !Array.isArray(data.rules)) return false;
    return data.rules.some((rule: any) => matchSingleHeadlessRule(rule));
  };

  const evalCond = (r: any, isDns: boolean): boolean => {
    if (!r || typeof r !== 'object') return false;
    if (r.type === 'logical' && Array.isArray(r.rules)) {
      const res = r.mode === 'or'
        ? r.rules.some((sub: any) => evalCond(sub, isDns))
        : r.rules.every((sub: any) => evalCond(sub, isDns));
      return r.invert ? !res : res;
    }

    let ok = true;
    if (r.clash_mode && !toStringArray(r.clash_mode).includes(input.clashMode)) ok = false;
    if (isDns && r.query_type && !toStringArray(r.query_type).includes(input.queryType)) ok = false;
    const effIpVer = ip4 !== null ? 4 : ip6 !== null ? 6 : input.ipVersion;
    if (!isDns && r.ip_version && Number(r.ip_version) !== effIpVer) ok = false;
    if (!isDns && r.network && !toStringArray(r.network).some((n) => n.toLowerCase() === effNet)) ok = false;
    if (r.package_name && !toStringArray(r.package_name).some((p) => p.toLowerCase() === domain)) ok = false;
    if (r.process_name && !toStringArray(r.process_name).some((p) => p.toLowerCase() === domain)) ok = false;
    if (r.domain && (isIpInput || !toStringArray(r.domain).some((d) => d.toLowerCase() === domain))) ok = false;
    if (r.domain_suffix) {
      const matched = !isIpInput && toStringArray(r.domain_suffix).some((s) => {
        const clean = s.toLowerCase().replace(/^\./, '');
        return domain === clean || domain.endsWith('.' + clean);
      });
      if (!matched) ok = false;
    }
    if (r.domain_keyword && (isIpInput || !toStringArray(r.domain_keyword).some((k) => domain.includes(k.toLowerCase())))) ok = false;
    if (r.domain_regex) {
      const matched = !isIpInput && toStringArray(r.domain_regex).some((p) => compileSingBoxRegex(p).regex?.test(domain));
      if (!matched) ok = false;
    }
    if (r.ip_cidr) {
      const cidrs = toStringArray(r.ip_cidr);
      const matched =
        (ip4 !== null && cidrs.some((c) => !c.includes(':') && matchIpv4Cidr(ip4, c))) ||
        (ip6 !== null && cidrs.some((c) => c.includes(':') && matchIpv6CidrWords(ip6, c)));
      if (!matched) ok = false;
    }
    if (r.ip_is_private) {
      const isPriv4 = ip4 !== null && ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '169.254.0.0/16'].some((c) => matchIpv4Cidr(ip4, c));
      const isPriv6 = ip6 !== null && ['fc00::/7', 'fe80::/10', '::1/128'].some((c) => matchIpv6CidrWords(ip6, c));
      if (!isPriv4 && !isPriv6) ok = false;
    }
    if (r.rule_set) {
      const sets = toStringArray(r.rule_set);
      const matched = sets.some((rs) => {
        if (rs in localSets) return matchInRuleSet(rs);
        if (!isIpInput && (rs === 'cn' || rs === 'geosite-cn' || rs === 'cn-domain') && domain.endsWith('.cn')) return true;
        return false;
      });
      if (!matched) ok = false;
    }
    if (r.port !== undefined || r.port_range !== undefined) {
      if (!matchPortCond(r)) ok = false;
    }
    if (r.protocol) {
      const protos = toStringArray(r.protocol).map((p) => p.toLowerCase());
      const protoHit = (effPort === 53 && protos.includes('dns')) || (effNet === 'udp' && effPort === 123 && protos.includes('ntp'));
      if (!protoHit) ok = false;
    }
    if (r.network_type || r.wifi_ssid) {
      ok = false;
    }
    return r.invert ? !ok : ok;
  };

  const summarize = (r: any): string => {
    const parts: string[] = [];
    if (r.type === 'logical') parts.push(`${r.mode?.toUpperCase()}(${(r.rules || []).map(summarize).join(', ')})`);
    if (r.clash_mode) parts.push(`mode=${toStringArray(r.clash_mode).join('|')}`);
    if (r.network) parts.push(`net=${toStringArray(r.network).join('|')}`);
    if (r.query_type) parts.push(`qtype=${toStringArray(r.query_type).join('|')}`);
    if (r.ip_version) parts.push(`ipv${r.ip_version}`);
    if (r.port !== undefined) parts.push(`port=${Array.isArray(r.port) ? r.port.join(',') : r.port}`);
    if (r.package_name) parts.push(`pkg[${toStringArray(r.package_name).slice(0, 2).join(',')}…]`);
    if (r.domain_suffix) parts.push(`suffix[${toStringArray(r.domain_suffix).slice(0, 2).join(',')}${toStringArray(r.domain_suffix).length > 2 ? '…' : ''}]`);
    if (r.domain_regex) parts.push(`regex[${toStringArray(r.domain_regex)[0]}]`);
    if (r.rule_set) parts.push(`rule_set=${toStringArray(r.rule_set).join(',')}`);
    if (r.protocol) parts.push(`proto=${toStringArray(r.protocol).join(',')}`);
    if (r.ip_cidr) parts.push(`cidr=${toStringArray(r.ip_cidr).join(',')}`);
    if (r.ip_is_private) parts.push('ip_is_private');
    if (r.invert) parts.push('(取反)');
    if (parts.length === 0) parts.push('无条件匹配');
    return parts.join(' & ');
  };

  const dnsTrace: TraceStep[] = [];
  const dnsRules = Array.isArray(cfg.dns?.rules) ? cfg.dns.rules : [];
  let dnsHit = false;
  for (let i = 0; i < dnsRules.length; i++) {
    const r = dnsRules[i];
    const matched = !dnsHit && !isIpInput && evalCond(r, true);
    const result = r.action ? `${r.action}${r.rcode ? `(${r.rcode})` : ''}` : `server → ${r.server || '?'}`;
    dnsTrace.push({ index: i + 1, matched, summary: summarize(r), result });
    if (matched) dnsHit = true;
  }
  if (!dnsHit && !isIpInput) {
    dnsTrace.push({ index: dnsRules.length + 1, matched: true, summary: 'dns.final 兜底', result: `server → ${cfg.dns?.final || '默认'}` });
  }

  const routeTrace: TraceStep[] = [];
  const routeRules = Array.isArray(cfg.route?.rules) ? cfg.route.rules : [];
  let routeHit = false;
  for (let i = 0; i < routeRules.length; i++) {
    const r = routeRules[i];
    const isNonTerminal = r.action === 'sniff' || r.action === 'route-options' || r.action === 'resolve';
    const matched = !routeHit && (isNonTerminal ? !r.domain && !r.rule_set && !r.ip_cidr : evalCond(r, false));
    const result = r.action ? `action: ${r.action}${r.method ? `(${r.method})` : ''}` : `outbound → ${r.outbound || '?'}`;
    routeTrace.push({ index: i + 1, matched, summary: summarize(r), result });
    if (matched && !isNonTerminal) routeHit = true;
  }
  if (!routeHit) {
    routeTrace.push({ index: routeRules.length + 1, matched: true, summary: 'route.final 兜底', result: `outbound → ${cfg.route?.final || '默认'}` });
  }

  return { dnsTrace, routeTrace };
}
