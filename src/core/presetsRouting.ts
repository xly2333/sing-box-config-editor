import {
  adsTag, canHoistDirect, dnsProxyPlan, fakeRouteMatcher,
  isAdsRouteRule, isCnOrDirectRouteRule, isUnconditionalRule, toStringArray
} from './analyzerHelpers';
import { dnsRejectMatcher } from './adsLint';
import {
  insertJsoncArrayItem, insertJsoncArrayItems, moveJsoncArrayItem, parseJsonc, patchJsonc, removeJsoncArrayItem
} from './jsonc';

const path = ['route', 'rules'];

export function fixShadowedRouteFinal(rawText: string): string {
  const cfg = parseJsonc(rawText).data;
  if (!cfg?.route?.final || !Array.isArray(cfg.route.rules)) return rawText;
  let next = rawText;
  for (let i = cfg.route.rules.length - 1; i >= 0; i--) {
    const r = cfg.route.rules[i];
    if (isUnconditionalRule(r) && typeof r.outbound === 'string' && (!r.action || r.action === 'route')) {
      next = removeJsoncArrayItem(next, path, i);
    }
  }
  return next;
}

export function fixFakeipRouteOrder(rawText: string): string {
  const cfg = parseJsonc(rawText).data;
  const rules: any[] = Array.isArray(cfg?.route?.rules) ? cfg.route.rules : [];
  const fake = fakeRouteMatcher(cfg);
  let lastCn = -1;
  rules.forEach((r, i) => { if (isCnOrDirectRouteRule(r)) lastCn = i; });
  let next = rawText;
  // Move right-to-left. Earlier source indices stay valid and the destination
  // shrinks by one per move, keeping both partitions stable.
  let dest = lastCn;
  for (let i = lastCn - 1; i >= 0; i--) {
    if (fake(rules[i])) next = moveJsoncArrayItem(next, path, i, dest--);
  }
  return next;
}

export function hoistAdsRejectRule(rawText: string): string {
  const cfg = parseJsonc(rawText).data;
  const rules: any[] = Array.isArray(cfg?.route?.rules) ? cfg.route.rules : [];
  const ads = rules.findIndex(isAdsRouteRule);
  const fake = fakeRouteMatcher(cfg);
  const first = rules.findIndex(r => fake(r) ||
    (isCnOrDirectRouteRule(r) && !(canHoistDirect(r) && toStringArray(r.rule_set).length === 1)));
  return first >= 0 && first < ads ? moveJsoncArrayItem(rawText, path, ads, first) : rawText;
}

export function fixDnsProxyFrontOrder(rawText: string): string {
  const { index, missing } = dnsProxyPlan(parseJsonc(rawText).data);
  return insertJsoncArrayItems(rawText, ['dns', 'rules'], index, missing);
}

// Options can apply to route.final. Preserve the legacy entry point for callers
// holding an old diagnostic, without guessing whether an option is dead.
export function removeDeadRouteOptions(rawText: string): string {
  return rawText;
}

export function hoistDirectBeforeAds(rawText: string): string {
  const cfg = parseJsonc(rawText).data;
  const rejects = dnsRejectMatcher(Array.isArray(cfg?.dns?.servers) ? cfg.dns.servers : []);
  let next = rawText;
  for (const section of ['dns', 'route']) {
    const rules: any[] = Array.isArray(cfg?.[section]?.rules) ? cfg[section].rules : [];
    const list = [section, 'rules'];
    let ads = rules.findIndex(section === 'route' ? isAdsRouteRule : r => rejects(r) && !!adsTag(r));
    if (ads < 0) continue;
    let extra = 0;
    for (let i = ads + 1; i < rules.length; i++) {
      const r = rules[i];
      if (!canHoistDirect(r) || (section === 'dns' && rejects(r))) continue;
      const rest = toStringArray(r.rule_set).filter(t => t !== 'direct');
      if (rest.length) {
        next = patchJsonc(next, [...list, i + extra, 'rule_set'], rest);
        next = insertJsoncArrayItem(next, list, ads, { ...r, rule_set: ['direct'] });
        extra++;
      } else {
        next = moveJsoncArrayItem(next, list, i + extra, ads);
      }
      ads++;
    }
  }
  return next;
}
