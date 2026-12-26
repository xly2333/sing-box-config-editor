import {
  adsTag, canHoistDirect, collectNestedRuleArray, collectRuleConditions, isAdsRouteRule,
  isCnOrDirectRouteRule, isRejectRoute, isUnconditionalRule, toStringArray
} from './analyzerHelpers';
import type { LintContext } from './analyzerLint';
import type { LintIssue } from './types';
import type { zh } from '../i18n/zh';

export function dnsRejectMatcher(servers: any[]) {
  const blocked = new Set(servers.filter(s => s?.type === 'rcode' || (typeof s?.address === 'string' && /^rcode:/i.test(s.address)))
    .map(s => s.tag).filter(Boolean));
  return (r: any) => r?.action === 'reject' || r?.rcode != null || blocked.has(r?.server) ||
    (typeof r?.server === 'string' && /^(?:dns[-_]block|block[-_]dns|rcode)(?::|$)/i.test(r.server));
}

const allowAds = /^allow[-_ ]?ads$/i;

function hasException(rules: any[], rejects: (r: any) => boolean, index: number) {
  const named = (r: any) => [...toStringArray(r.clash_mode), ...toStringArray(r.rule_set)].some(t => allowAds.test(t));
  // An inverted mode inside a blocking guard or a preceding positive exception.
  return rules.some((r, i) => {
    if (rejects(r)) return !!adsTag(r) && collectRuleConditions([r]).some(c => c.invert && named(c));
    return i < index && (r?.server || r?.outbound) && (!r.action || r.action === 'route') &&
      !r.invert && collectRuleConditions([r]).some(c => !c.invert && named(c));
  });
}

function dnsAllowlist(r: any, directDns: Set<string>) {
  if (typeof r?.server !== 'string' || !r.server || (r.action && r.action !== 'route')) return false;
  const direct = directDns.has(r.server) || /^(?:dns[-_]?direct|direct(?:[-_]?dns)?)$/i.test(r.server);
  function positive(c: any): boolean {
    if (!c || c.invert) return false;
    if (c.type === 'logical' && Array.isArray(c.rules)) return c.rules.some(positive);
    const sets = toStringArray(c.rule_set);
    return sets.some(t => /^direct$/i.test(t)) || (direct && (
      sets.some(t => /whitelist|allowlist|^allow$|^white$/i.test(t)) ||
      ['domain', 'domain_suffix', 'domain_keyword', 'domain_regex'].some(k =>
        toStringArray(c[k]).some(v => !/^\.?cn$/i.test(v)))));
  }
  return positive(r);
}

export function checkAds(ctx: LintContext, fake: number, text: typeof zh, issues: LintIssue[]) {
  const { dnsRules, routeRules, dnsServers, directTags } = ctx;
  const rejects = dnsRejectMatcher(dnsServers);
  const dnsBlock = (r: any) => rejects(r) && !!adsTag(r);
  const dns = dnsRules.findIndex(dnsBlock), route = routeRules.findIndex(isAdsRouteRule);
  if (dns < 0 && route < 0) return;
  const directDns = new Set<string>(dnsServers.filter(s => s?.type === 'local' || directTags.includes(s?.detour)).map(s => s.tag));
  const lateWhite = dns < 0 ? [] : dnsRules.slice(dns + 1).filter(r => !rejects(r) && dnsAllowlist(r, directDns));
  const details: string[] = [];
  if (lateWhite.length) details.push(text.dnsOrder);
  const before = route < 0 ? [] : routeRules.slice(0, route);
  const lateCn = before.some(r => isCnOrDirectRouteRule(r) &&
    !(canHoistDirect(r) && toStringArray(r.rule_set).length === 1));
  let lateGeneral = false;
  if (dns >= 0 && route >= 0) {
    const dnsAllows = hasException(dnsRules, rejects, dns);
    const routeAllows = hasException(routeRules, isRejectRoute, route);
    if (dnsAllows !== routeAllows) details.push(dnsAllows ? text.missingRoute : text.missingDns);
    lateGeneral = before.some(r => !r?.invert && (!r?.action || r.action === 'route') &&
      (collectNestedRuleArray(r, 'rule_set').some(t => /^(?:cn|cnip|geo(?:site|ip)-cn|proxy)$/i.test(t)) ||
        collectNestedRuleArray(r, 'domain_suffix').some(t => /^\.?cn$/i.test(t)) ||
        (isUnconditionalRule(r) && /^proxy$/i.test(r.outbound))));
    if (lateGeneral) details.push(text.routeOrder);
  }
  const hoistWhite = lateWhite.some(canHoistDirect);
  const hoistAds = route >= 0 && (lateCn || (fake >= 0 && route > fake));
  if (details.length) issues.push({
    id: 'ads-allow-consistency', severity: 'warning', category: 'routing',
    title: text.adsTitle, detail: details.join(' '),
    fixable: hoistWhite ? 'hoist-direct-before-ads' : lateGeneral && hoistAds ? 'hoist-ads-reject' : undefined
  });

  // Keep the existing route-only fixes without duplicating the new DNS warning.
  if (route >= 0 && !hoistWhite && routeRules.slice(route + 1).some(canHoistDirect)) {
    const tag = adsTag(routeRules[route]);
    issues.push({
      id: 'ads-before-direct-whitelist', severity: 'warning', category: 'routing',
      title: '远程广告拦截规则 (' + tag + ') 排在本地强制直连白名单 (direct) 之前',
      detail: '请将 direct 白名单前置到广告规则之前，避免误拦微信 HTTPDNS / QQ 核心长连接等域名。',
      fixable: 'hoist-direct-before-ads'
    });
  }
  if (hoistAds && !lateGeneral) {
    issues.push({
      id: 'ads-rule-too-late', severity: 'warning', category: 'routing',
      title: '广告拦截路由规则 (#' + (route + 1) + ') 位于国内/FakeIP 规则之后',
      detail: '使用 HTTPDNS 或嗅探的国内 App 广告会先命中 cn/cnip/198.18.0.0/15 放行，导致路由层去广告失效；建议上移至分流规则前部。',
      fixable: 'hoist-ads-reject'
    });
  }
}
