import { adsTag, canHoistDirect, isAdsRouteRule, isCnOrDirectRouteRule, isRejectRoute,
  isUnconditionalRule, toStringArray } from './analyzerHelpers';
import { evaluateRule } from './ruleLogic';
import type { LintContext } from './analyzerLint';
import type { LintIssue } from './types';
import type { zh } from '../i18n/zh';

export function dnsRejectMatcher(servers: any[]) {
  const blocked = new Set(servers.filter(s => s?.type === 'rcode' || (typeof s?.address === 'string' && /^rcode:/i.test(s.address)))
    .map(s => s.tag).filter(Boolean));
  return (r: any) => {
    if (r?.action === 'reject') return true;
    if (r?.action === 'predefined' || r?.rcode != null) {
      const success = /^(?:0|NOERROR)$/i.test(String(r.rcode ?? 'NOERROR'));
      const answered = [r.answer, r.answers].some(v => Array.isArray(v) ? v.length > 0 : !!v);
      return !success || !answered;
    }
    return blocked.has(r?.server) ||
      (typeof r?.server === 'string' && /^(?:dns[-_]block|block[-_]dns|rcode)(?::|$)/i.test(r.server));
  };
}

const allowAds = /^allow[-_ ]?ads$/i;
const actionKeys = new Set(['type', 'action', 'invert', 'server', 'outbound', 'rcode', 'method', 'no_drop',
  'strategy', 'disable_cache', 'rewrite_ttl', 'client_subnet']);

function matchesAllowAds(rule: any) {
  return evaluateRule(rule, item => {
    const selectors = Object.keys(item).filter(key => !actionKeys.has(key));
    if (selectors.length && selectors.every(key => (key === 'clash_mode' || key === 'rule_set')
      && toStringArray(item[key]).some(t => allowAds.test(t)))) return true;
    return undefined;
  });
}

function hasException(rules: any[], rejects: (r: any) => boolean) {
  // A later guard cannot undo a rejection that already matched. Every ad
  // block before a positive exception must exclude AllowAds on every branch.
  let guarded = false;
  for (const r of rules) {
    if (rejects(r)) {
      if (!adsTag(r)) continue;
      if (matchesAllowAds(r) !== false) return false;
      guarded = true;
    } else if ((r?.server || r?.outbound) && (!r.action || r.action === 'route') && matchesAllowAds(r) === true) {
      return true;
    }
  }
  return guarded;
}

function dnsAllowlist(r: any, directDns: Set<string>) {
  if (typeof r?.server !== 'string' || !r.server || (r.action && r.action !== 'route')) return false;
  const direct = directDns.has(r.server) || /^(?:dns[-_]?direct|direct(?:[-_]?dns)?)$/i.test(r.server);
  return evaluateRule(r, c => {
    const sets = toStringArray(c.rule_set);
    const allowed = sets.some(t => /^direct$/i.test(t)) || (direct && (
      sets.some(t => /whitelist|allowlist|^allow$|^white$/i.test(t)) ||
      ['domain', 'domain_suffix', 'domain_keyword', 'domain_regex'].some(k =>
        toStringArray(c[k]).some(v => !/^\.?cn$/i.test(v)))));
    return allowed || undefined;
  }) === true;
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
  const lateCn = before.some(r => evaluateRule(r, c => isCnOrDirectRouteRule(c) || undefined) === true &&
    !(canHoistDirect(r) && toStringArray(r.rule_set).length === 1));
  let lateGeneral = false;
  if (dns >= 0 && route >= 0) {
    const dnsAllows = hasException(dnsRules, rejects);
    const routeAllows = hasException(routeRules, isRejectRoute);
    if (dnsAllows !== routeAllows) details.push(dnsAllows ? text.missingRoute : text.missingDns);
    lateGeneral = before.some(r => (!r?.action || r.action === 'route') && evaluateRule(r, c =>
      toStringArray(c.rule_set).some(t => /^(?:cn|cnip|geo(?:site|ip)-cn|proxy)$/i.test(t)) ||
      toStringArray(c.domain_suffix).some(t => /^\.?cn$/i.test(t)) ||
      (isUnconditionalRule(c) && /^proxy$/i.test(c.outbound)) || undefined) === true);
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
