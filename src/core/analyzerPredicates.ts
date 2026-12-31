import { isPublicListenAddr, isUnconditionalRule, toStringArray } from './analyzerHelpers';

export function findCnipRuleSet(ruleSets: readonly any[] | undefined): string | undefined {
  if (!Array.isArray(ruleSets)) return undefined;
  const rsTags = new Set<string>();
  for (const rs of ruleSets) {
    for (const t of toStringArray(rs?.tag)) rsTags.add(t);
  }
  return ['cnip', 'geoip-cn', 'cn-ip'].find((t) => rsTags.has(t));
}

export function isUnsecuredApiService(svc: any): boolean {
  if (svc?.type !== 'api') return false;
  if (String(svc?.secret || '').trim()) return false;
  return !svc?.listen || isPublicListenAddr(svc.listen);
}

export function findDohPubAndAliDns(dnsServers: readonly any[] | undefined): {
  dohPub: any | undefined;
  aliDns: any | undefined;
} {
  const list = Array.isArray(dnsServers) ? dnsServers : [];
  const dohPub = list.find(
    (s) => s?.server === 'doh.pub' || (typeof s?.address === 'string' && s.address.includes('doh.pub'))
  );
  const aliDns = list.find((s) => s?.tag === 'alidns-quic' || s?.server === 'dns.alidns.com');
  return { dohPub, aliDns };
}

export function isUrltestMissingExclude(outbound: any): boolean {
  if (outbound?.type !== 'urltest') return false;
  const hasProv = Boolean(
    outbound?.use_all_providers ||
    toStringArray(outbound?.providers).length > 0 ||
    toStringArray(outbound?.outbound_providers).length > 0
  );
  return hasProv && !outbound?.include && !outbound?.exclude;
}

export function isShadowRouteRule(rule: any): boolean {
  return isUnconditionalRule(rule) && typeof rule?.outbound === 'string' && (!rule?.action || rule.action === 'route');
}
