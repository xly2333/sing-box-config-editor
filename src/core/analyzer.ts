import { findDuplicateJsoncKeys, parseJsonc } from './jsonc';
import { PROXY_OUTBOUND_TYPES } from './outboundTypes';
import {
  isRecord,
  collectRuleConditions,
  hasRef1ndExtensions,
  detectLocalProxyUrl,
  detectPrimaryProxyTag,
  expandRuleSets,
  toStringArray
} from './analyzerHelpers';
import { runConfigLintRules } from './analyzerLint';
import { checkConfigReferences } from './analyzerRefs';
import { checkLocalProviders } from './providerLint';
import { getProviderKey, providerList } from './providerPaths';
import type { AnalyzeOptions, Box4ConfigInfo, ConfigAnalysis, LintIssue, ProviderNode } from './types';
export type { AnalyzeOptions } from './types';

export {
  compileSingBoxRegex,
  detectLocalProxyUrl,
  detectPrimaryProxyTag,
  expandRuleSets,
  filterNodesByPattern,
  isAdsRouteRule,
  isCnOrDirectRouteRule,
  isUnconditionalRule,
  parseProviderFile
} from './analyzerHelpers';
export { simulateDomainMatch } from './simulator';

function formatHostForUrl(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

export function analyzeConfig(rawText: string, box4?: Box4ConfigInfo | null, options: AnalyzeOptions = {}): ConfigAnalysis {
  const { data: cfg, errors: syntaxErrors } = parseJsonc<Record<string, any>>(rawText);
  const issues: LintIssue[] = [];

  const isPlainObj = isRecord(cfg);
  if (!isPlainObj || syntaxErrors.length > 0) {
    if (syntaxErrors.length > 0) {
      for (const e of syntaxErrors) {
        issues.push({
          id: `syntax-${e.offset}`,
          severity: 'error',
          category: 'syntax',
          title: `JSONC 语法错误 (第 ${e.line} 行 第 ${e.col} 列)`,
          detail: e.message
        });
      }
    } else {
      issues.push({
        id: 'syntax-root-object',
        severity: 'error',
        category: 'syntax',
        title: '配置顶层必须是 JSON 对象',
        detail: 'sing-box 配置文件顶层须为 `{ ... }` 对象。'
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

  for (const { path, offset, firstOffset } of findDuplicateJsoncKeys(rawText)) {
    issues.push({
      id: 'dup-jsonc-key-' + offset, severity: 'error', category: 'syntax',
      title: 'JSONC 同级键重复 ' + JSON.stringify(path),
      detail: `键位于偏移 ${firstOffset} 和 ${offset}。请先在源码中合并或删除重复键，再进行结构化编辑。`
    });
  }
  checkStructure(cfg, issues);
  const expandedRuleSets = expandRuleSets(cfg.route?.rule_set);
  const ruleSetSet = new Set(expandedRuleSets.map((r) => r.tag));
  const outbounds = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
  const endpoints = Array.isArray(cfg.endpoints) ? cfg.endpoints : [];
  const endpointTags: string[] = endpoints.map((e: any) => e?.tag).filter((t: any): t is string => typeof t === 'string');
  const endpointSet = new Set<string>(endpointTags);
  const outboundTags: string[] = [
    ...outbounds.map((o: any) => o?.tag).filter((t: any): t is string => typeof t === 'string'),
    ...endpointTags
  ];
  const outboundSet = new Set<string>(outboundTags);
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
  const dnsServerTags: string[] = dnsServers.map((s: any) => s?.tag).filter((t: any): t is string => typeof t === 'string');
  const dnsServerSet = new Set<string>(dnsServerTags);

  const providerFieldKey = getProviderKey(cfg);
  const providers = providerList(cfg);
  const providerTags: string[] = providers.map((p: any) => p?.tag).filter((t: any): t is string => typeof t === 'string');
  const providerSet = new Set<string>(providerTags);

  const httpClients = Array.isArray(cfg.http_clients) ? cfg.http_clients : [];
  const httpClientTags: string[] = httpClients.map((h: any) => h?.tag).filter((t: any): t is string => typeof t === 'string');
  const httpClientSet = new Set<string>(httpClientTags);

  const inbounds = Array.isArray(cfg.inbounds) ? cfg.inbounds : [];
  const hasLegacyDns = dnsServers.some((s: any) => typeof s?.address === 'string' && !s?.type) || Boolean(cfg.dns?.fakeip);
  const hasLegacyInboundSniff = inbounds.some((i: any) => isRecord(i) && 'sniff' in i);
  const schemaFlavor: ConfigAnalysis['schemaFlavor'] = hasLegacyDns || hasLegacyInboundSniff
    ? 'legacy-111'
    : hasRef1ndExtensions(cfg)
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
    const trimmedCtrl = clashCtrl.trim();
    const host = trimmedCtrl.startsWith(':')
      ? `127.0.0.1${trimmedCtrl}`
      : trimmedCtrl.replace(/^(0\.0\.0\.0|\[::\]|::)(?=:|$)/, '127.0.0.1');
    dashboards.push({ label: 'Zashboard / Clash API', url: `http://${host}/ui/`, kind: 'clash' });
  }
  if (Array.isArray(cfg.services)) {
    for (const svc of cfg.services) {
      if (svc?.type === 'api' && svc.listen_port) {
        const rawHost = !svc.listen || svc.listen === '0.0.0.0' || svc.listen === '::' ? '127.0.0.1' : String(svc.listen);
        dashboards.push({ label: 'sing-box 原生 API 面板', url: `http://${formatHostForUrl(rawHost)}:${svc.listen_port}/dashboard/`, kind: 'native' });
      }
    }
  }

  checkConfigReferences(
    {
      cfg, inbounds, outbounds, endpoints, dnsServers, providers, httpClients,
      expandedRuleSets, allDnsConds, allRouteConds, outboundSet, endpointSet,
      dnsServerTags, dnsServerSet, ruleSetSet, providerSet, providerFieldKey,
      httpClientTags, httpClientSet, primaryProxyTag
    },
    issues
  );

  const { ipv6Mode, antiCheatSafe } = runConfigLintRules(
    {
      cfg, box4, inbounds, outbounds, dnsServers, dnsRules, routeRules,
      allDnsConds, allRouteConds, directTags, ruleSetSet,
      hasLegacyDns, hasLegacyInboundSniff, clashCtrl, lang: options.lang
    },
    issues
  );

  checkLocalProviders(cfg, expandedRuleSets, options, issues);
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

function checkStructure(cfg: Record<string, any>, issues: LintIssue[]) {
  const invalid = (path: string, expected: string) => issues.push({
    id: 'structure-' + path, severity: 'error', category: 'syntax',
    title: path + ' 结构错误', detail: '该位置应为' + expected + '，请检查源码。'
  });
  const objects = (value: unknown, path: string, rule = false) => {
    if (value === undefined) return;
    if (!Array.isArray(value)) { invalid(path, '数组'); return; }
    value.forEach((item, i) => {
      const at = path + '[' + i + ']';
      if (!isRecord(item)) { invalid(at, '对象'); return; }
      if (rule && item.type === 'logical') {
        if (!['and', 'or'].includes(item.mode)) invalid(at + '.mode', 'and 或 or');
        if (!Array.isArray(item.rules) || !item.rules.length) invalid(at + '.rules', '非空规则数组');
        else objects(item.rules, at + '.rules', true);
      }
      if (path === 'route.rule_set') objects(item.rules, at + '.rules', true);
    });
  };
  for (const key of ['dns', 'experimental', 'route']) {
    if (cfg[key] !== undefined && !isRecord(cfg[key])) invalid(key, '对象');
  }
  for (const [parent, key] of [['experimental', 'cache_file'], ['experimental', 'clash_api'], ['dns', 'fakeip']]) {
    if (cfg[parent]?.[key] !== undefined && !isRecord(cfg[parent][key])) invalid(parent + '.' + key, '对象');
  }
  for (const key of ['inbounds', 'outbounds', 'endpoints', 'services', 'http_clients', 'providers', 'outbound_providers']) {
    objects(cfg[key], key);
  }
  objects(cfg.dns?.servers, 'dns.servers');
  objects(cfg.route?.rule_set, 'route.rule_set');
  for (const key of ['route', 'dns']) objects(cfg[key]?.rules, key + '.rules', true);
}
