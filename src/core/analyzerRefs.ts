import { isRecord, extractResolverServer, toStringArray } from './analyzerHelpers';
import type { ExpandedRuleSet, LintIssue } from './types';

export interface RefCheckContext {
  cfg: Record<string, any>;
  inbounds: any[];
  outbounds: any[];
  endpoints: any[];
  dnsServers: any[];
  providers: any[];
  httpClients: any[];
  expandedRuleSets: ExpandedRuleSet[];
  allDnsConds: any[];
  allRouteConds: any[];
  outboundSet: Set<string>;
  endpointSet: Set<string>;
  dnsServerTags: string[];
  dnsServerSet: Set<string>;
  ruleSetSet: Set<string>;
  providerSet: Set<string>;
  providerFieldKey: 'providers' | 'outbound_providers';
  httpClientTags: string[];
  httpClientSet: Set<string>;
  primaryProxyTag: string | null;
}

export function checkConfigReferences(ctx: RefCheckContext, issues: LintIssue[]): void {
  const {
    cfg, inbounds, outbounds, endpoints, dnsServers, providers, httpClients,
    expandedRuleSets, allDnsConds, allRouteConds, outboundSet, endpointSet,
    dnsServerTags, dnsServerSet, ruleSetSet, providerSet, providerFieldKey,
    httpClientTags, httpClientSet, primaryProxyTag
  } = ctx;

  // Duplicate tag checks
  const checkDupTags = (items: any[], kind: string, label: string) => {
    const seen = new Set<string>();
    for (const it of items) {
      const t = typeof it?.tag === 'string' ? it.tag : '';
      if (!t) continue;
      if (seen.has(t)) {
        issues.push({
          id: `dup-${kind}-${t}`,
          severity: 'error',
          category: 'reference',
          title: `${label}存在重复 tag: "${t}"`,
          detail: 'sing-box 要求同类 tag 唯一，重复定义会导致内核加载失败。'
        });
      }
      seen.add(t);
    }
  };
  checkDupTags([...outbounds, ...endpoints], 'ob', '出站/端点');
  checkDupTags(dnsServers, 'dns', 'DNS 服务器');
  checkDupTags(providers, 'provider', '订阅源');
  checkDupTags(expandedRuleSets, 'rs', '规则集');

  const checkResolverRef = (val: unknown, where: string) => {
    const srv = extractResolverServer(val);
    if (srv && !dnsServerSet.has(srv)) {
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

  // route.final & dns.final checks
  if (typeof cfg.route?.final === 'string' && cfg.route.final.trim() && !outboundSet.has(cfg.route.final)) {
    issues.push({
      id: `ref-route-final-${cfg.route.final}`,
      severity: 'error',
      category: 'reference',
      title: `route.final 引用了不存在的出站 "${cfg.route.final}"`,
      detail: '请检查 outbounds 或 endpoints 列表中是否存在该 tag。'
    });
  }
  if (typeof cfg.dns?.final === 'string' && cfg.dns.final.trim() && !dnsServerSet.has(cfg.dns.final)) {
    issues.push({
      id: `ref-dns-final-${cfg.dns.final}`,
      severity: 'error',
      category: 'reference',
      title: `dns.final 引用了不存在的 DNS 服务器 "${cfg.dns.final}"`,
      detail: '请检查 dns.servers 列表中是否存在该 tag。'
    });
  }

  for (const r of allDnsConds) {
    for (const tag of toStringArray(r.outbound)) {
      if (tag && tag !== 'any' && !outboundSet.has(tag)) issues.push({
        id: 'ref-dns-ob-' + tag, severity: 'error', category: 'reference',
        title: 'DNS 规则引用不存在的出站', detail: '未定义出站 ' + tag
      });
    }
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
    if (typeof r.server === 'string' && r.server.trim() && !dnsServerSet.has(r.server)) {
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

  // Topologically remove all nodes with no dependencies. A non-empty
  // remainder proves a cycle, including selector → detour → selector.
  const pending = new Map<string, number>();
  const parents = new Map<string, string[]>();
  for (const ob of [...outbounds, ...endpoints]) {
    if (typeof ob?.tag !== 'string' || pending.has(ob.tag)) continue;
    const deps = [...toStringArray(ob.outbounds), ...toStringArray(ob.detour)].filter(t => outboundSet.has(t));
    pending.set(ob.tag, deps.length);
    for (const tag of deps) {
      if (!parents.has(tag)) parents.set(tag, []);
      parents.get(tag)!.push(ob.tag);
    }
  }
  const leaves = [...pending.keys()].filter(tag => !pending.get(tag));
  while (leaves.length) {
    const tag = leaves.pop()!;
    pending.delete(tag);
    for (const parent of parents.get(tag) ?? []) {
      const left = pending.get(parent)! - 1;
      pending.set(parent, left);
      if (!left) leaves.push(parent);
    }
  }
  if (pending.size) issues.push({
    id: 'ref-ob-cycle', severity: 'error', category: 'reference', title: '出站引用成环',
    detail: '请检查策略组成员与 detour，受影响的标签有 ' + [...pending.keys()].join('、')
  });

  for (const ob of outbounds) {
    const subObs = toStringArray(ob?.outbounds);
    const provRefs = [...toStringArray(ob?.providers), ...toStringArray(ob?.outbound_providers)];
    const dynamic = (ob?.use_all_providers && providerSet.size > 0) || provRefs.some(t => providerSet.has(t));
    if ((ob?.type === 'selector' || ob?.type === 'urltest') && subObs.length === 0 && !dynamic) {
      issues.push({
        id: `empty-group-${ob.tag}`,
        severity: 'error',
        category: 'reference',
        title: `策略组 "${ob.tag}" 既无静态子出站也未绑定订阅源`,
        detail: '空策略组会导致 sing-box 启动失败，请添加至少一个出站或绑定订阅。'
      });
    }
    if (ob?.type === 'selector' && typeof ob.default === 'string' && ob.default && !dynamic && !subObs.includes(ob.default)) {
      issues.push({
        id: `ref-ob-default-${ob.tag}-${ob.default}`,
        severity: 'error',
        category: 'reference',
        title: `策略组 "${ob.tag}" 的 default ("${ob.default}") 不在子出站列表中`,
        detail: '请修改 default 为有效子出站，或将其清空。'
      });
    }
    for (const sub of subObs) {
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
    for (const p of provRefs) {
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

  {
    const checkHttpClientRef = (ref: unknown, where: string) => {
      if (typeof ref === 'string' && ref.trim() && !httpClientSet.has(ref)) {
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
    dnsServers.forEach((srv: any, i) => checkHttpClientRef(srv?.http_client, 'dns.servers[' + i + ']'));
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
}

type Path = (string | number)[];
type Reference = { path: Path; owner: Record<string, any>; key: string; tags: string[] };

// Only tag-bearing fields are visited. In particular, DNS server names and
// route targets live in different namespaces.
export function outboundReferences(cfg: any): Reference[] {
  const refs: Reference[] = [];
  const field = (owner: any, path: Path, key: string) => {
    if (!isRecord(owner)) return;
    const tags = toStringArray(owner[key]);
    if (tags.length) refs.push({ path: [...path, key], key, owner, tags });
  };
  function rules(items: any, path: Path) {
    if (!Array.isArray(items)) return;
    items.forEach((r, i) => {
      field(r, [...path, i], 'outbound');
      if (r?.type === 'logical') rules(r.rules, [...path, i, 'rules']);
    });
  }
  for (const section of ['route', 'dns']) rules(cfg?.[section]?.rules, [section, 'rules']);
  field(cfg?.route, ['route'], 'final');
  const visit = (items: any, path: Path, keys: string[]) => {
    if (Array.isArray(items)) items.forEach((v, i) => keys.forEach(k => field(v, [...path, i], k)));
  };
  visit(cfg?.outbounds, ['outbounds'], ['outbounds', 'default', 'detour']);
  visit(cfg?.dns?.servers, ['dns', 'servers'], ['detour', 'endpoint']);
  visit(cfg?.route?.rule_set, ['route', 'rule_set'], ['download_detour']);
  for (const key of ['http_clients', 'endpoints', 'providers', 'outbound_providers', 'services']) {
    visit(cfg?.[key], [key], ['detour', 'download_detour']);
  }
  field(cfg?.experimental?.clash_api, ['experimental', 'clash_api'], 'external_ui_download_detour');
  field(cfg?.ntp, ['ntp'], 'detour');
  return refs;
}

// A legacy DNS outbound has a direct action equivalent only as a route
// target. Retain its definition if a group, dialer or final still needs it.
export function blockedDnsOutbounds(cfg: any): Map<string, string> {
  const blocked = new Map<string, string>();
  const legacy = new Set<string>();
  if (Array.isArray(cfg?.outbounds)) for (const o of cfg.outbounds) {
    if (o?.type === 'dns' && typeof o.tag === 'string') legacy.add(o.tag);
  }
  if (!legacy.size) return blocked;
  for (const { path, owner, tags } of outboundReferences(cfg)) {
    if (path[0] === 'route' && path[1] === 'rules' && path.length === 4
      && typeof owner.outbound === 'string' && (!owner.action || owner.action === 'route')) continue;
    for (const tag of tags) if (legacy.has(tag)) blocked.set(tag, path.join('.'));
  }
  return blocked;
}
