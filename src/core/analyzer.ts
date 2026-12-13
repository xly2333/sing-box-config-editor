import { parseJsonc } from './jsonc';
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

/**
 * Convert Go/RE2 inline flags such as (?i) into JS RegExp safely.
 */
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
    // Strip remaining (?i) occurrences if embedded mid-pattern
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

  // Parse leading `# upload=...; download=...; total=...; expire=...;` comment header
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
  rawRuleSets.forEach((item: any, idx: number) => { if (!item || typeof item !== 'object') return; const tags = toStringArray(item.tag); const isBatch = Array.isArray(item.tag); for (const tag of tags) { result.push({ tag, type: String(item.type || 'unknown'), format: item.format, url: typeof item.url === 'string' ? item.url.replace(/\{tag\}/g, tag) : undefined, path: typeof item.path === 'string' ? item.path.replace(/\{tag\}/g, tag) : undefined, http_client: item.http_client, update_interval: item.update_interval, sourceIndex: idx, isBatch }); } }); return result;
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
      dnsServerTags: [],
      providerTags: [],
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

  const dnsServers = Array.isArray(cfg.dns?.servers) ? cfg.dns.servers : [];
  const dnsServerTags = dnsServers.map((s: any) => s?.tag).filter((t: any): t is string => typeof t === 'string');
  const dnsServerSet = new Set(dnsServerTags);

  const providers = Array.isArray(cfg.providers) ? cfg.providers : [];
  const providerTags = providers.map((p: any) => p?.tag).filter((t: any): t is string => typeof t === 'string');
  const providerSet = new Set(providerTags);

  const httpClients = Array.isArray(cfg.http_clients) ? cfg.http_clients : [];
  const httpClientTags = httpClients.map((h: any) => h?.tag).filter((t: any): t is string => typeof t === 'string');
  const httpClientSet = new Set(httpClientTags);

  const dnsRules = Array.isArray(cfg.dns?.rules) ? cfg.dns.rules : [];
  const routeRules = Array.isArray(cfg.route?.rules) ? cfg.route.rules : [];
  const allDnsConds = collectRuleConditions(dnsRules);
  const allRouteConds = collectRuleConditions(routeRules);

  // Discover all clash modes (including custom ones like AllowAds)
  const modeSet = new Set<string>(['Rule', 'Global', 'Direct']);
  if (typeof cfg.experimental?.clash_api?.default_mode === 'string') {
    modeSet.add(cfg.experimental.clash_api.default_mode);
  }
  for (const r of [...allDnsConds, ...allRouteConds]) {
    for (const m of toStringArray(r.clash_mode)) modeSet.add(m);
  }

  // Dashboards discovery
  const dashboards: Array<{ label: string; url: string; kind: 'clash' | 'native' }> = [];
  const clashCtrl = cfg.experimental?.clash_api?.external_controller;
  if (typeof clashCtrl === 'string' && clashCtrl.trim()) {
    const host = clashCtrl.startsWith(':') ? `127.0.0.1${clashCtrl}` : clashCtrl.replace(/^0\.0\.0\.0/, '127.0.0.1');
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
    if (typeof r.server === 'string' && !dnsServerSet.has(r.server)) {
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
  }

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
      issues.push({
        id: `ref-route-ob-${r.outbound}`,
        severity: 'error',
        category: 'reference',
        title: `路由规则引用了不存在的 outbound: "${r.outbound}"`,
        detail: '请检查 outbounds 中是否包含该 tag。'
      });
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
    for (const p of toStringArray(ob?.providers)) {
      if (!providerSet.has(p)) {
        issues.push({
          id: `ref-ob-prov-${ob.tag}-${p}`,
          severity: 'error',
          category: 'reference',
          title: `策略组 "${ob.tag}" 引用了不存在的 provider "${p}"`,
          detail: '请检查顶层 providers 配置。'
        });
      }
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
        detail: `第 ${idx + 1} 条规则 { "outbound": "${routeRules[idx].outbound}" } 会拦截所有剩余流量，导致在面板切换 "${cfg.route.final}" 策略组永远不会生效。`,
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
        detail: '如果这是刻意让剩余 A 记录全部落入 FakeIP，可忽略本提示；否则请调整末尾规则顺序。'
      });
    }
  }

  // 3. 1.14 / 1.15 deprecation checks
  const inbounds = Array.isArray(cfg.inbounds) ? cfg.inbounds : [];
  const tunIn = inbounds.find((i: any) => i?.type === 'tun');
  if (tunIn && 'stack' in tunIn) {
    issues.push({
      id: 'dep-tun-stack',
      severity: 'warning',
      category: 'deprecation',
      title: 'TUN 入站包含 1.15 已弃用的 stack 字段',
      detail: 'sing-box 1.15 起已弃用 tun.stack，建议移除并交给 sing-tun 内置栈。'
    });
  }
  if (cfg.dns && 'independent_cache' in cfg.dns) {
    issues.push({
      id: 'dep-dns-indep',
      severity: 'warning',
      category: 'deprecation',
      title: 'dns.independent_cache 在 1.14 已弃用',
      detail: '1.14 改为全局统一 DNS 缓存与 optimistic 乐观缓存。'
    });
  }
  if (cfg.experimental?.cache_file && 'store_rdrc' in cfg.experimental.cache_file) {
    issues.push({
      id: 'dep-store-rdrc',
      severity: 'warning',
      category: 'deprecation',
      title: 'cache_file.store_rdrc 已弃用',
      detail: '1.14+ 建议使用 cache_file.store_dns: true。'
    });
  }

  // 4. Windows Anti-cheat checks
  const hasProcessRule = [...allDnsConds, ...allRouteConds].some(
    (r) => r.process_name || r.process_path || r.process_path_regex
  );
  const antiCheatSafe = Boolean(box4) || !(tunIn?.strict_route === true || cfg.route?.find_process === true || hasProcessRule);
  if (!antiCheatSafe) {
    issues.push({
      id: 'anticheat-warn',
      severity: 'warning',
      category: 'anticheat',
      title: '游戏反作弊保护未完全开启',
      detail:
        '检测到 tun.strict_route=true、route.find_process=true 或 process_name 规则，Windows 玩米哈游/反作弊游戏时可能触发 WFP 冲突或冻结卡顿。',
      fixable: 'enable-anticheat'
    });
  }

  // 5. Box4Magisk cross-file inbound & port checks
  if (box4) {
    const method = (box4.proxyMethod || '').toUpperCase();
    const ebpfIn = inbounds.find((i: any) => i?.type === 'ebpf');
    if (ebpfIn) {
      // eBPF inbound handles interception directly on Android Root
    } else if (method === 'TPROXY' || method === 'MIXED') {
      const tproxyIn = inbounds.find((i: any) => i?.type === 'tproxy');
      if (!tproxyIn) {
        issues.push({
          id: 'box4-missing-tproxy',
          severity: 'error',
          category: 'box4',
          title: `box4magisk 当前模式为 ${method}，但 config.json 缺少 tproxy 入站`,
          detail: `检测到 ${box4.configFile} 配置 tproxy_port=${box4.tproxyPort ?? '未知'}，缺少对应 tproxy 入站会导致手机断网。`,
          fixable: 'sync-box4-inbound'
        });
      } else if (box4.tproxyPort && tproxyIn.listen_port !== box4.tproxyPort) {
        issues.push({
          id: 'box4-port-mismatch',
          severity: 'error',
          category: 'box4',
          title: `tproxy 端口与 box4magisk 不一致 (${tproxyIn.listen_port} ≠ ${box4.tproxyPort})`,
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
          title: `box4magisk 为 REDIRECT 模式，需要匹配端口 ${box4.redirPort ?? 9797} 的 redirect 入站`,
          detail: `当前 config.json 未匹配 ${box4.configFile} 的 redir_port。`,
          fixable: 'sync-box4-inbound'
        });
      }
    } else if (method === 'TUN') {
      if (!tunIn) {
        issues.push({
          id: 'box4-missing-tun',
          severity: 'error',
          category: 'box4',
          title: 'box4magisk 当前模式为 TUN，但 config.json 缺少 tun 入站',
          detail: `建议添加 interface_name="${box4.tunDevice || 'tun0'}" 的 tun 入站。`,
          fixable: 'sync-box4-inbound'
        });
      }
    }
  }

  // 6. Detect IPv6 mode
  const dnsStrat = cfg.dns?.strategy || '';
  const tunAddrs = toStringArray(tunIn?.address);
  const hasTunV6 = tunAddrs.some((a) => a.includes(':'));
  const hasV6RejectRoute = routeRules.some((r: any) => r?.ip_version === 6 && r?.action === 'reject');
  const hasAaaaBlockDns = dnsRules.some(
    (r: any) => toStringArray(r?.query_type).includes('AAAA') && (r?.action === 'predefined' || r?.action === 'reject')
  );

  let ipv6Mode: ConfigAnalysis['ipv6Mode'] = 'custom';
  if (dnsStrat === 'ipv4_only' && !hasTunV6) {
    ipv6Mode = 'disabled';
  } else if (dnsStrat === 'prefer_ipv4' && hasV6RejectRoute && hasAaaaBlockDns) {
    ipv6Mode = 'direct-only';
  } else if ((dnsStrat === 'prefer_ipv4' || dnsStrat === 'prefer_ipv6' || !dnsStrat) && !hasV6RejectRoute && !hasAaaaBlockDns) {
    ipv6Mode = 'dual-stack';
  }

  // Deduplicate issues by id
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
    dnsServerTags,
    providerTags,
    httpClientTags,
    clashModes: Array.from(modeSet),
    ipv6Mode,
    antiCheatSafe,
    dashboards,
    issues: dedupIssues
  };
}

/**
 * Simulate DNS & Route rule matching for a given domain/IP input.
 */
export function simulateDomainMatch(
  cfg: Record<string, any>,
  input: { domain: string; clashMode: string; queryType: 'A' | 'AAAA'; ipVersion: 4 | 6; localRules?: Record<string, any> }
): { dnsTrace: TraceStep[]; routeTrace: TraceStep[] } {
  const domain = input.domain.trim().toLowerCase();
  const localSets = input.localRules || {};

  const matchDomainInRuleSet = (rsName: string): boolean => {
    const data = localSets[rsName];
    if (!data || !Array.isArray(data.rules)) return false;
    for (const rule of data.rules) {
      if (toStringArray(rule.domain).some((d) => d.toLowerCase() === domain)) return true;
      if (toStringArray(rule.domain_suffix).some((s) => {
        const clean = s.toLowerCase().replace(/^\./, '');
        return domain === clean || domain.endsWith('.' + clean);
      })) return true;
      if (toStringArray(rule.domain_keyword).some((k) => domain.includes(k.toLowerCase()))) return true;
    }
    return false;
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
    if (r.clash_mode) {
      const modes = toStringArray(r.clash_mode);
      if (!modes.includes(input.clashMode)) ok = false;
    }
    if (isDns && r.query_type) {
      const qts = toStringArray(r.query_type);
      if (!qts.includes(input.queryType)) ok = false;
    }
    if (!isDns && r.ip_version) {
      if (Number(r.ip_version) !== input.ipVersion) ok = false;
    }
    if (r.domain) {
      if (!toStringArray(r.domain).some((d) => d.toLowerCase() === domain)) ok = false;
    }
    if (r.domain_suffix) {
      const matched = toStringArray(r.domain_suffix).some((s) => {
        const clean = s.toLowerCase().replace(/^\./, '');
        return domain === clean || domain.endsWith('.' + clean);
      });
      if (!matched) ok = false;
    }
    if (r.domain_keyword) {
      if (!toStringArray(r.domain_keyword).some((k) => domain.includes(k.toLowerCase()))) ok = false;
    }
    if (r.domain_regex) {
      const matched = toStringArray(r.domain_regex).some((p) => {
        const { regex } = compileSingBoxRegex(p);
        return regex ? regex.test(domain) : false;
      });
      if (!matched) ok = false;
    }
    if (r.rule_set) {
      const sets = toStringArray(r.rule_set);
      const matched = sets.some((rs) => {
        if (rs in localSets) return matchDomainInRuleSet(rs);
        if (rs === 'cn' && domain.endsWith('.cn')) return true;
        return false;
      });
      if (!matched) ok = false;
    }
    if (r.port || r.protocol || r.ip_cidr || r.ip_is_private) {
      ok = false;
    }
    return r.invert ? !ok : ok;
  };

  const summarize = (r: any): string => {
    const parts: string[] = [];
    if (r.type === 'logical') parts.push(`${r.mode?.toUpperCase()}(${(r.rules || []).map(summarize).join(', ')})`);
    if (r.clash_mode) parts.push(`mode=${toStringArray(r.clash_mode).join('|')}`);
    if (r.query_type) parts.push(`qtype=${toStringArray(r.query_type).join('|')}`);
    if (r.ip_version) parts.push(`ipv${r.ip_version}`);
    if (r.domain_suffix) parts.push(`suffix[${toStringArray(r.domain_suffix).slice(0, 2).join(',')}${toStringArray(r.domain_suffix).length > 2 ? '…' : ''}]`);
    if (r.domain_regex) parts.push(`regex[${toStringArray(r.domain_regex)[0]}]`);
    if (r.rule_set) parts.push(`rule_set=${toStringArray(r.rule_set).join(',')}`);
    if (r.protocol) parts.push(`proto=${toStringArray(r.protocol).join(',')}`);
    if (r.ip_cidr) parts.push(`cidr=${toStringArray(r.ip_cidr).join(',')}`);
    if (r.invert) parts.push('(取反)');
    if (parts.length === 0) parts.push('无条件匹配');
    return parts.join(' & ');
  };

  const dnsTrace: TraceStep[] = [];
  const dnsRules = Array.isArray(cfg.dns?.rules) ? cfg.dns.rules : [];
  let dnsHit = false;
  for (let i = 0; i < dnsRules.length; i++) {
    const r = dnsRules[i];
    const matched = !dnsHit && evalCond(r, true);
    const result = r.action ? `${r.action}${r.rcode ? `(${r.rcode})` : ''}` : `server → ${r.server || '?'}`;
    dnsTrace.push({ index: i + 1, matched, summary: summarize(r), result });
    if (matched) dnsHit = true;
  }
  if (!dnsHit) {
    dnsTrace.push({ index: dnsRules.length + 1, matched: true, summary: 'dns.final 兜底', result: `server → ${cfg.dns?.final || '默认'}` });
  }

  const routeTrace: TraceStep[] = [];
  const routeRules = Array.isArray(cfg.route?.rules) ? cfg.route.rules : [];
  let routeHit = false;
  for (let i = 0; i < routeRules.length; i++) {
    const r = routeRules[i];
    const isNonTerminal = r.action === 'sniff' || r.action === 'route-options' || r.action === 'resolve';
    const matched = !routeHit && (isNonTerminal || evalCond(r, false));
    const result = r.action ? `action: ${r.action}${r.method ? `(${r.method})` : ''}` : `outbound → ${r.outbound || '?'}`;
    routeTrace.push({ index: i + 1, matched, summary: summarize(r), result });
    if (matched && !isNonTerminal) routeHit = true;
  }
  if (!routeHit) {
    routeTrace.push({ index: routeRules.length + 1, matched: true, summary: 'route.final 兜底', result: `outbound → ${cfg.route?.final || '默认'}` });
  }

  return { dnsTrace, routeTrace };
}
