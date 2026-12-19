import { insertJsoncArrayItem, parseJsonc, patchJsonc, patchJsoncMany } from './jsonc';
import type { Box4ConfigInfo } from './types';

export function fixShadowedRouteFinal(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg || !Array.isArray(cfg.route?.rules)) return rawText;
  const rules = cfg.route.rules;
  const idx = rules.findIndex((r: any) => {
    if (!r || typeof r !== 'object') return false;
    const keys = Object.keys(r);
    return keys.length === 1 && keys[0] === 'outbound';
  });
  if (idx === -1) return rawText;
  return patchJsonc(rawText, ['route', 'rules', idx], undefined);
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
      if ('stack' in cfg.inbounds[tunIdx]) {
        patches.push({ path: ['inbounds', tunIdx, 'stack'], value: undefined });
      }
    }
  }
  return patchJsoncMany(rawText, patches);
}

export function extractGameDomains(cfg: any): { dnsIdx: number; routeIdx: number; domains: string[] } {
  const dnsRules = Array.isArray(cfg?.dns?.rules) ? cfg.dns.rules : [];
  const routeRules = Array.isArray(cfg?.route?.rules) ? cfg.route.rules : [];
  const isGameRule = (r: any) =>
    Array.isArray(r?.domain_suffix) &&
    r.domain_suffix.some((d: string) => /mihoyo|hoyoverse|yuanshen|bhsr|juequling/i.test(d));

  const dnsIdx = dnsRules.findIndex(isGameRule);
  const routeIdx = routeRules.findIndex(isGameRule);
  const src = routeIdx !== -1 ? routeRules[routeIdx] : dnsIdx !== -1 ? dnsRules[dnsIdx] : null;
  return {
    dnsIdx,
    routeIdx,
    domains: Array.isArray(src?.domain_suffix) ? [...src.domain_suffix] : []
  };
}

export function syncGameDomains(rawText: string, domains: string[]): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;
  const clean = Array.from(new Set(domains.map((d) => d.trim()).filter(Boolean)));
  const found = extractGameDomains(cfg);
  const patches: Array<{ path: (string | number)[]; value: unknown }> = [];
  if (found.dnsIdx !== -1) patches.push({ path: ['dns', 'rules', found.dnsIdx, 'domain_suffix'], value: clean });
  if (found.routeIdx !== -1) patches.push({ path: ['route', 'rules', found.routeIdx, 'domain_suffix'], value: clean });
  return patchJsoncMany(rawText, patches);
}

export function applyIpv6Mode(rawText: string, mode: 'disabled' | 'direct-only' | 'dual-stack'): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;

  let next = rawText;
  const tunIdx = Array.isArray(cfg.inbounds) ? cfg.inbounds.findIndex((i: any) => i?.type === 'tun') : -1;

  if (mode === 'disabled') {
    next = patchJsonc(next, ['dns', 'strategy'], 'ipv4_only');
    if (tunIdx !== -1) {
      const addrs: string[] = Array.isArray(cfg.inbounds[tunIdx].address) ? cfg.inbounds[tunIdx].address : ['10.8.0.1/24'];
      const v4Only = addrs.filter((a) => !a.includes(':'));
      next = patchJsonc(next, ['inbounds', tunIdx, 'address'], v4Only.length ? v4Only : ['10.8.0.1/24']);
    }
  } else if (mode === 'direct-only') {
    next = patchJsonc(next, ['dns', 'strategy'], 'prefer_ipv4');
    if (tunIdx !== -1) {
      const addrs: string[] = Array.isArray(cfg.inbounds[tunIdx].address) ? [...cfg.inbounds[tunIdx].address] : ['10.8.0.1/24'];
      if (!addrs.some((a) => a.includes(':'))) addrs.push('fdfe:dcba:9876::1/126');
      next = patchJsonc(next, ['inbounds', tunIdx, 'address'], addrs);
    }
    const { data: c2 } = parseJsonc<any>(next);
    if (Array.isArray(c2?.dns?.rules)) {
      const hasAaaaBlock = c2.dns.rules.some(
        (r: any) => Array.isArray(r?.query_type) && r.query_type.includes('AAAA') && r.action === 'predefined'
      );
      if (!hasAaaaBlock) {
        const insertAt = Math.max(0, c2.dns.rules.length - 1);
        next = insertJsoncArrayItem(next, ['dns', 'rules'], insertAt, { query_type: ['AAAA'], action: 'predefined', rcode: 'NOERROR' });
      }
    }
    const { data: c3 } = parseJsonc<any>(next);
    if (Array.isArray(c3?.route?.rules)) {
      const hasV6Reject = c3.route.rules.some((r: any) => r?.ip_version === 6 && r?.action === 'reject');
      if (!hasV6Reject) {
        const insertAt = Math.max(0, c3.route.rules.length - 1);
        next = insertJsoncArrayItem(next, ['route', 'rules'], insertAt, { ip_version: 6, action: 'reject' });
      }
    }
  } else if (mode === 'dual-stack') {
    next = patchJsonc(next, ['dns', 'strategy'], 'prefer_ipv4');
    if (tunIdx !== -1) {
      const addrs: string[] = Array.isArray(cfg.inbounds[tunIdx].address) ? [...cfg.inbounds[tunIdx].address] : ['10.8.0.1/24'];
      if (!addrs.some((a) => a.includes(':'))) addrs.push('fdfe:dcba:9876::1/126');
      next = patchJsonc(next, ['inbounds', tunIdx, 'address'], addrs);
    }
    const { data: c2 } = parseJsonc<any>(next);
    if (Array.isArray(c2?.dns?.rules)) {
      for (let i = c2.dns.rules.length - 1; i >= 0; i--) {
        const r = c2.dns.rules[i];
        if (Array.isArray(r?.query_type) && r.query_type.length === 1 && r.query_type[0] === 'AAAA' && (r.action === 'predefined' || r.action === 'reject')) {
          next = patchJsonc(next, ['dns', 'rules', i], undefined);
        }
      }
    }
    const { data: c3 } = parseJsonc<any>(next);
    if (Array.isArray(c3?.route?.rules)) {
      for (let i = c3.route.rules.length - 1; i >= 0; i--) {
        const r = c3.route.rules[i];
        if (r?.ip_version === 6 && r?.action === 'reject') {
          next = patchJsonc(next, ['route', 'rules', i], undefined);
        }
      }
    }
  }
  return next;
}

export function syncBox4Inbound(rawText: string, box4: Box4ConfigInfo): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;
  const inbounds: any[] = Array.isArray(cfg.inbounds) ? cfg.inbounds : [];
  const method = (box4.proxyMethod || 'TPROXY').toUpperCase();

  if (method === 'TPROXY' || method === 'MIXED') {
    const port = box4.tproxyPort || 9898;
    const idx = inbounds.findIndex((i) => i?.type === 'tproxy');
    if (idx !== -1) {
      return patchJsonc(rawText, ['inbounds', idx, 'listen_port'], port);
    }
    return insertJsoncArrayItem(rawText, ['inbounds'], inbounds.length, {
      type: 'tproxy',
      tag: 'tproxy-in',
      listen: '::',
      listen_port: port
    });
  }

  if (method === 'REDIRECT') {
    const port = box4.redirPort || 9797;
    const idx = inbounds.findIndex((i) => i?.type === 'redirect');
    if (idx !== -1) {
      return patchJsonc(rawText, ['inbounds', idx, 'listen_port'], port);
    }
    return insertJsoncArrayItem(rawText, ['inbounds'], inbounds.length, {
      type: 'redirect',
      tag: 'redirect-in',
      listen: '::',
      listen_port: port
    });
  }

  const tunIdx = inbounds.findIndex((i) => i?.type === 'tun');
  const dev = box4.tunDevice || 'tun0';
  if (tunIdx !== -1) {
    return patchJsonc(rawText, ['inbounds', tunIdx, 'interface_name'], dev);
  }
  return insertJsoncArrayItem(rawText, ['inbounds'], inbounds.length, {
    type: 'tun',
    tag: 'tun-in',
    interface_name: dev,
    mtu: 1400,
    address: box4.ipv6 === false ? ['172.19.0.1/30'] : ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'],
    auto_route: true,
    strict_route: false
  });
}

export function switchPlatformInbounds(
  rawText: string,
  target: 'windows-tun' | 'box4-tproxy',
  tproxyPort = 9898
): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;
  if (target === 'box4-tproxy') {
    return patchJsonc(rawText, ['inbounds'], [
      { type: 'tproxy', tag: 'tproxy-in', listen: '::', listen_port: tproxyPort },
      { type: 'mixed', tag: 'mixed_in', listen: '127.0.0.1', listen_port: 7080 }
    ]);
  }
  return patchJsonc(rawText, ['inbounds'], [
    {
      type: 'tun',
      tag: 'tun-in',
      mtu: 1400,
      address: ['10.8.0.1/24', 'fdfe:dcba:9876::1/126'],
      auto_route: true,
      strict_route: false
    },
    { type: 'mixed', tag: 'mixed_in', listen: '127.0.0.1', listen_port: 7080 }
  ]);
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
    const raw = /^(?:https:\/\/gh-proxy\.com\/)?https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/.exec(u);
    if (jsd) [, owner, repo, ref, filePath] = jsd;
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

function applyUriTransport(ob: Record<string, any>, q: URLSearchParams) {
  const t = (q.get('type') || '').toLowerCase();
  if (t === 'ws' || t === 'httpupgrade') {
    const tr: Record<string, any> = { type: t, path: q.get('path') || '/' };
    if (q.get('host')) tr.headers = { Host: q.get('host') };
    ob.transport = tr;
  } else if (t === 'grpc') {
    ob.transport = { type: 'grpc', service_name: q.get('serviceName') || q.get('service_name') || '' };
  }
}

export function parseShareLink(uri: string): { outbound?: Record<string, any>; error?: string } {
  const trimmed = uri.trim();
  if (!trimmed) return { error: '链接为空' };
  try {
    const u = new URL(trimmed);
    const proto = u.protocol.replace(/:$/, '').toLowerCase();
    const tag = decodeURIComponent(u.hash.replace(/^#/, '')) || `${proto}-${u.hostname}`;
    const server = u.hostname.replace(/^\[|\]$/g, '');
    const port = Number(u.port) || 443;
    const q = u.searchParams;
    const sni = q.get('sni') || q.get('peer') || server;
    const insecure = q.get('insecure') === '1' || q.get('insecure') === 'true' || q.get('allowInsecure') === '1';

    if (proto === 'hysteria2' || proto === 'hy2') {
      const ob: Record<string, any> = {
        type: 'hysteria2', tag, server, server_port: port,
        password: decodeURIComponent(u.username || ''),
        tls: { enabled: true, server_name: sni, alpn: ['h3'], insecure }
      };
      if (q.get('obfs')) ob.obfs = { type: q.get('obfs'), password: q.get('obfs-password') || '' };
      return { outbound: ob };
    }

    if (proto === 'vless') {
      const tls: Record<string, any> = { enabled: q.get('security') !== 'none', server_name: sni };
      if (insecure) tls.insecure = true;
      if (q.get('fp')) tls.utls = { enabled: true, fingerprint: q.get('fp') };
      if (q.get('security') === 'reality' || q.get('pbk')) {
        tls.reality = { enabled: true, public_key: q.get('pbk') || '', short_id: q.get('sid') || '' };
      }
      const ob: Record<string, any> = {
        type: 'vless', tag, server, server_port: port,
        uuid: decodeURIComponent(u.username || ''), tls, packet_encoding: 'xudp'
      };
      if (q.get('flow')) ob.flow = q.get('flow');
      applyUriTransport(ob, q);
      return { outbound: ob };
    }

    if (proto === 'anytls') {
      const tls: Record<string, any> = { enabled: true, server_name: sni, insecure };
      if (q.get('fp')) tls.utls = { enabled: true, fingerprint: q.get('fp') };
      return {
        outbound: { type: 'anytls', tag, server, server_port: port, password: decodeURIComponent(u.username || ''), tls }
      };
    }

    if (proto === 'trojan') {
      const tls: Record<string, any> = { enabled: true, server_name: sni, insecure };
      if (q.get('fp')) tls.utls = { enabled: true, fingerprint: q.get('fp') };
      const ob: Record<string, any> = {
        type: 'trojan', tag, server, server_port: port,
        password: decodeURIComponent(u.username || ''), tls
      };
      applyUriTransport(ob, q);
      return { outbound: ob };
    }

    return { error: `暂不支持的协议: ${proto}://` };
  } catch (e: any) {
    return { error: `分享链接格式无效: ${e?.message || e}` };
  }
}
