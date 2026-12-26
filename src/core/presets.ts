import { isPublicListenAddr, toStringArray } from './analyzerHelpers';
import { parseJsonc, patchJsonc, patchJsoncMany, insertJsoncArrayItem } from './jsonc';
import { DEFAULT_EXCLUDE } from './presetsModernize';

export { DEFAULT_EXCLUDE, modernizeConfig114, applyIpv6Mode } from './presetsModernize';
export { addEbpfCnipBypass, syncBox4Inbound, switchPlatformInbounds } from './presetsPlatform';
export {
  fixShadowedRouteFinal, fixFakeipRouteOrder, hoistAdsRejectRule, fixDnsProxyFrontOrder,
  removeDeadRouteOptions, hoistDirectBeforeAds
} from './presetsRouting';

export function addUrltestExclude(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  const obs: any[] = Array.isArray(cfg?.outbounds) ? cfg.outbounds : [];
  let next = rawText;
  obs.forEach((o, idx) => {
    const hasProv = Boolean(o?.use_all_providers || toStringArray(o?.providers).length > 0 || toStringArray(o?.outbound_providers).length > 0);
    if (o?.type === 'urltest' && hasProv && !o?.include && !o?.exclude) {
      next = patchJsonc(next, ['outbounds', idx, 'exclude'], DEFAULT_EXCLUDE);
    }
  });
  return next;
}

export function lockApiToLoopback(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;
  let next = rawText;
  const ctrl = String(cfg.experimental?.clash_api?.external_controller || '').trim();
  if (isPublicListenAddr(ctrl) && !String(cfg.experimental?.clash_api?.secret || '').trim()) {
    const portMatch = /:(\d+)$/.exec(ctrl);
    const port = portMatch ? portMatch[1] : '9090';
    next = patchJsonc(next, ['experimental', 'clash_api', 'external_controller'], `127.0.0.1:${port}`);
  }
  if (Array.isArray(cfg.services)) {
    cfg.services.forEach((s: any, idx: number) => {
      if (s?.type === 'api' && !String(s?.secret || '').trim() && (!s.listen || s.listen === '::' || s.listen === '0.0.0.0')) {
        next = patchJsonc(next, ['services', idx, 'listen'], '127.0.0.1');
      }
    });
  }
  return next;
}

export function preferAlidnsForCn(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;
  const dnsServers: any[] = Array.isArray(cfg.dns?.servers) ? cfg.dns.servers : [];
  const dohPub = dnsServers.find((s) => s?.server === 'doh.pub' || (typeof s?.address === 'string' && s.address.includes('doh.pub')));
  const ali = dnsServers.find((s) => s?.tag === 'alidns-quic' || s?.server === 'dns.alidns.com');
  if (!dohPub?.tag || !ali?.tag || !Array.isArray(cfg.dns?.rules)) return rawText;
  let next = rawText;
  for (let i = cfg.dns.rules.length - 1; i >= 0; i--) {
    const r = cfg.dns.rules[i];
    const sets = toStringArray(r?.rule_set);
    if (!sets.includes('cn') || r.server !== dohPub.tag || r.invert || r.type === 'logical') continue;
    const other = sets.filter(t => t !== 'cn');
    if (other.length) {
      next = patchJsonc(next, ['dns', 'rules', i, 'rule_set'], other);
      next = insertJsoncArrayItem(next, ['dns', 'rules'], i, { ...r, rule_set: ['cn'], server: ali.tag });
    } else next = patchJsonc(next, ['dns', 'rules', i, 'server'], ali.tag);
  }
  return next;
}

export function applyAntiCheatShield(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;
  const patches: Array<{ path: (string | number)[]; value: unknown }> = [
    { path: ['route', 'find_process'], value: false }
  ];
  if (Array.isArray(cfg.inbounds)) {
    const tunIdx = cfg.inbounds.findIndex((i: any) => i?.type === 'tun');
    if (tunIdx !== -1) {
      patches.push({ path: ['inbounds', tunIdx, 'strict_route'], value: false });
    }
  }
  return patchJsoncMany(rawText, patches);
}

export function extractGameDomains(cfg: any): {
  dnsIdx: number;
  routeIdx: number;
  dnsIndices: number[];
  routeIndices: number[];
  domains: string[];
} {
  const dnsRules: any[] = Array.isArray(cfg?.dns?.rules) ? cfg.dns.rules : [];
  const routeRules: any[] = Array.isArray(cfg?.route?.rules) ? cfg.route.rules : [];
  const isGameRule = (r: any) =>
    Array.isArray(r?.domain_suffix) &&
    r.domain_suffix.some((d: string) => /mihoyo|hoyoverse|yuanshen|bhsr|juequling/i.test(d));

  const dnsIndices: number[] = [];
  dnsRules.forEach((r, idx) => { if (isGameRule(r)) dnsIndices.push(idx); });
  const routeIndices: number[] = [];
  routeRules.forEach((r, idx) => { if (isGameRule(r)) routeIndices.push(idx); });

  const dnsIdx = dnsIndices[0] ?? -1;
  const routeIdx = routeIndices[0] ?? -1;
  const src = routeIdx !== -1 ? routeRules[routeIdx] : dnsIdx !== -1 ? dnsRules[dnsIdx] : null;
  return {
    dnsIdx,
    routeIdx,
    dnsIndices,
    routeIndices,
    domains: Array.isArray(src?.domain_suffix) ? [...src.domain_suffix] : []
  };
}

export function syncGameDomains(rawText: string, domains: string[]): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;
  const clean = Array.from(new Set(domains.map((d) => d.trim()).filter(Boolean)));
  const found = extractGameDomains(cfg);
  const patches: Array<{ path: (string | number)[]; value: unknown }> = [];
  for (const di of found.dnsIndices) patches.push({ path: ['dns', 'rules', di, 'domain_suffix'], value: clean });
  for (const ri of found.routeIndices) patches.push({ path: ['route', 'rules', ri, 'domain_suffix'], value: clean });
  return patchJsoncMany(rawText, patches);
}

export function switchRuleSetMirror(rawText: string, target: 'jsdelivr' | 'gh-proxy' | 'raw'): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg || !Array.isArray(cfg.route?.rule_set)) return rawText;
  let next = rawText;
  cfg.route.rule_set.forEach((rs: any, idx: number) => {
    if (rs?.type !== 'remote' || typeof rs.url !== 'string') return;
    const u = rs.url;
    let owner = '', repo = '', ref = '', filePath = '';
    const jsd = /^https:\/\/cdn\.jsdelivr\.net\/gh\/([^/]+)\/([^/@]+)@([^/]+)\/(.+)$/.exec(u);
    const rawRefs = /^(?:https:\/\/gh-proxy\.com\/)?https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/refs\/(?:heads|tags)\/([^/]+)\/(.+)$/.exec(u);
    const raw = /^(?:https:\/\/gh-proxy\.com\/)?https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/.exec(u);
    if (jsd) [, owner, repo, ref, filePath] = jsd;
    else if (rawRefs) [, owner, repo, ref, filePath] = rawRefs;
    else if (raw) [, owner, repo, ref, filePath] = raw;
    else return;

    const newUrl = target === 'jsdelivr'
      ? `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${ref}/${filePath}`
      : target === 'gh-proxy'
        ? `https://gh-proxy.com/https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${filePath}`
        : `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${filePath}`;
    if (newUrl !== u) next = patchJsonc(next, ['route', 'rule_set', idx, 'url'], newUrl);
  });
  return next;
}

export function switchRuleSetDownloadChannel(rawText: string, channel: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg || !Array.isArray(cfg.route?.rule_set)) return rawText;
  const usesHttpClients = Array.isArray(cfg.http_clients) && cfg.http_clients.length > 0;
  const field = usesHttpClients ? 'http_client' : 'download_detour';
  const val = channel.trim() || undefined;
  let next = rawText;
  cfg.route.rule_set.forEach((rs: any, idx: number) => {
    if (rs?.type === 'remote') {
      next = patchJsonc(next, ['route', 'rule_set', idx, field], val);
    }
  });
  return next;
}
