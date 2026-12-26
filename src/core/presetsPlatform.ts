import type { Box4ConfigInfo } from './types';
import { insertJsoncArrayItem, parseJsonc, patchJsonc } from './jsonc';
import { isRecord, toStringArray } from './analyzerHelpers';
import { tagAllocator } from './outboundTypes';

export function syncBox4Inbound(rawText: string, box4: Box4ConfigInfo): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;
  const inbounds: any[] = Array.isArray(cfg.inbounds) ? cfg.inbounds : [];
  const allocate = tagAllocator(new Set(inbounds.map(i => i?.tag)));
  const method = (box4.proxyMethod || 'TPROXY').toUpperCase();

  if (method === 'CORE') {
    if (inbounds.some((i) => i?.type === 'ebpf' || i?.type === 'tun')) return rawText;
    return switchPlatformInbounds(rawText, 'android-ebpf');
  }

  if (method === 'TPROXY' || method === 'MIXED') {
    const port = box4.tproxyPort || 1536;
    const idx = inbounds.findIndex((i) => i?.type === 'tproxy');
    if (idx !== -1) return patchJsonc(rawText, ['inbounds', idx, 'listen_port'], port);
    return insertJsoncArrayItem(rawText, ['inbounds'], inbounds.length, {
      type: 'tproxy', tag: allocate('tproxy-in'), listen: '::', listen_port: port
    });
  }

  if (method === 'REDIRECT') {
    const port = box4.redirPort || 9797;
    const idx = inbounds.findIndex((i) => i?.type === 'redirect');
    if (idx !== -1) return patchJsonc(rawText, ['inbounds', idx, 'listen_port'], port);
    return insertJsoncArrayItem(rawText, ['inbounds'], inbounds.length, {
      type: 'redirect', tag: allocate('redirect-in'), listen: '::', listen_port: port
    });
  }

  const tunIdx = inbounds.findIndex((i) => i?.type === 'tun');
  const dev = box4.tunDevice || 'tun0';
  if (tunIdx !== -1) return patchJsonc(rawText, ['inbounds', tunIdx, 'interface_name'], dev);
  return insertJsoncArrayItem(rawText, ['inbounds'], inbounds.length, {
    type: 'tun',
    tag: allocate('tun-in'),
    interface_name: dev,
    mtu: 1400,
    address: box4.ipv6 === false ? ['172.19.0.1/30'] : ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'],
    auto_route: true,
    strict_route: false
  });
}

const AUX_LOCAL_INBOUND_TYPES = new Set(['mixed', 'socks', 'http', 'direct']);

export function switchPlatformInbounds(
  rawText: string,
  target: 'windows-tun' | 'box4-tproxy' | 'box4-redirect' | 'android-ebpf' | 'mixed-only',
  tproxyPort = 1536
): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg) return rawText;

  const existingInbounds: any[] = Array.isArray(cfg.inbounds) ? cfg.inbounds : [];
  const auxInbounds = existingInbounds.filter((i) => AUX_LOCAL_INBOUND_TYPES.has(String(i?.type || '').toLowerCase()));
  const defaultMixed = { type: 'mixed', tag: 'mixed_in', listen: '127.0.0.1', listen_port: 7080 };

  const next = rawText;
  const allocate = tagAllocator(new Set(auxInbounds.map(i => i?.tag)));

  if (target === 'android-ebpf') {
    const oldEbpf = existingInbounds.find((i) => i?.type === 'ebpf');
    const hasTs = Array.isArray(cfg.endpoints) && cfg.endpoints.some((e: any) => e?.type === 'tailscale');
    const prevLocal = isRecord(oldEbpf?.local) ? oldEbpf.local : {};
    const localObj: Record<string, any> = {
      ...prevLocal,
      enabled: prevLocal.enabled !== undefined ? prevLocal.enabled : true
    };
    const rsTags = new Set<string>();
    (Array.isArray(cfg.route?.rule_set) ? cfg.route.rule_set : []).forEach((rs: any) => toStringArray(rs?.tag).forEach((t) => rsTags.add(t)));
    const cnipTag = ['cnip', 'geoip-cn', 'cn-ip'].find((t) => rsTags.has(t));
    if (cnipTag) localObj.bypass_rule_set = [...new Set([...toStringArray(localObj.bypass_rule_set), cnipTag])];
    if (hasTs) localObj.bypass_exclude = [...new Set([
      ...toStringArray(localObj.bypass_exclude), '100.64.0.0/10', 'fd7a:115c:a1e0::/48'
    ])];
    const ebpfObj: Record<string, any> = {
      ...(oldEbpf || {}),
      type: 'ebpf',
      tag: oldEbpf?.tag || allocate('ebpf-in'),
      local: localObj
    };
    return patchJsonc(next, ['inbounds'], [ebpfObj, ...auxInbounds]);
  }

  if (target === 'box4-tproxy') {
    return patchJsonc(next, ['inbounds'], [
      { type: 'tproxy', tag: allocate('tproxy-in'), listen: '::', listen_port: tproxyPort },
      ...(auxInbounds.length ? auxInbounds : [defaultMixed])
    ]);
  }

  if (target === 'box4-redirect') {
    return patchJsonc(next, ['inbounds'], [
      { type: 'redirect', tag: allocate('redirect-in'), listen: '::', listen_port: tproxyPort },
      ...(auxInbounds.length ? auxInbounds : [defaultMixed])
    ]);
  }

  if (target === 'mixed-only') {
    return patchJsonc(next, ['inbounds'], auxInbounds.length ? auxInbounds : [defaultMixed]);
  }

  const oldTun = existingInbounds.find((i) => i?.type === 'tun');
  const tunObj: Record<string, any> = {
    ...(oldTun || {}),
    type: 'tun',
    tag: oldTun?.tag || allocate('tun-in'),
    mtu: oldTun?.mtu || 1400,
    address: Array.isArray(oldTun?.address) && oldTun.address.length ? oldTun.address : ['10.8.0.1/24', 'fdfe:dcba:9876::1/126'],
    route_exclude_address: Array.isArray(oldTun?.route_exclude_address) && oldTun.route_exclude_address.length
      ? oldTun.route_exclude_address
      : ['192.168.0.0/16', '172.16.0.0/12', '100.64.0.0/10', 'fd7a:115c:a1e0::/48'],
    auto_route: true,
    strict_route: false
  };
  return patchJsonc(next, ['inbounds'], [
    tunObj,
    ...(auxInbounds.length ? auxInbounds : [defaultMixed])
  ]);
}

export function addEbpfCnipBypass(rawText: string): string {
  const { data: cfg } = parseJsonc<any>(rawText);
  if (!cfg || !Array.isArray(cfg.inbounds)) return rawText;
  const ebpfIdx = cfg.inbounds.findIndex((i: any) => i?.type === 'ebpf');
  if (ebpfIdx === -1) return rawText;
  const rsTags = new Set<string>();
  (Array.isArray(cfg.route?.rule_set) ? cfg.route.rule_set : []).forEach((rs: any) => toStringArray(rs?.tag).forEach((t) => rsTags.add(t)));
  const cnipTag = ['cnip', 'geoip-cn', 'cn-ip'].find((t) => rsTags.has(t));
  if (!cnipTag) return rawText;
  const cur = toStringArray(cfg.inbounds[ebpfIdx]?.local?.bypass_rule_set);
  if (cur.includes(cnipTag)) return rawText;
  let next = patchJsonc(rawText, ['inbounds', ebpfIdx, 'local', 'enabled'], true);
  next = patchJsonc(next, ['inbounds', ebpfIdx, 'local', 'bypass_rule_set'], [...cur, cnipTag]);
  return next;
}
