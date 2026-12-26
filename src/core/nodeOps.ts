import { outboundTags, tagAllocator } from './outboundTypes';
import { parseJsonc, patchJsonc, insertJsoncArrayItems } from './jsonc';
import { compileSingBoxRegex } from './analyzer';
import { DEFAULT_EXCLUDE } from './presets';

export type ProtocolTemplateId =
  | 'vless-reality'
  | 'hysteria2'
  | 'anytls'
  | 'shadowsocks-2022'
  | 'trojan'
  | 'tuic'
  | 'vmess-ws'
  | 'wireguard'
  | 'socks5'
  | 'ssh';

export const NODE_PROTOCOL_TEMPLATES: Array<{
  id: ProtocolTemplateId;
  label: string;
  create: () => Record<string, any>;
}> = [
  {
    id: 'vless-reality',
    label: 'VLESS + Vision + Reality',
    create: () => ({
      type: 'vless',
      tag: 'VLESS-Reality',
      server: 'example.com',
      server_port: 443,
      uuid: '00000000-0000-0000-0000-000000000000',
      flow: 'xtls-rprx-vision',
      packet_encoding: 'xudp',
      tls: {
        enabled: true,
        server_name: 'www.apple.com',
        utls: { enabled: true, fingerprint: 'chrome' },
        reality: { enabled: true, public_key: '', short_id: '' }
      }
    })
  },
  {
    id: 'hysteria2',
    label: 'Hysteria2 (QUIC / 端口跳跃)',
    create: () => ({
      type: 'hysteria2',
      tag: 'Hysteria2-Node',
      server: 'example.com',
      server_port: 443,
      password: 'password',
      tls: { enabled: true, server_name: 'example.com', alpn: ['h3'], insecure: false }
    })
  },
  {
    id: 'anytls',
    label: 'AnyTLS (1.12+ 抗指纹)',
    create: () => ({
      type: 'anytls',
      tag: 'AnyTLS-Node',
      server: 'example.com',
      server_port: 443,
      password: 'password',
      tls: {
        enabled: true,
        server_name: 'example.com',
        utls: { enabled: true, fingerprint: 'chrome' }
      }
    })
  },
  {
    id: 'shadowsocks-2022',
    label: 'Shadowsocks 2022',
    create: () => ({
      type: 'shadowsocks',
      tag: 'SS2022-Node',
      server: 'example.com',
      server_port: 8388,
      method: '2022-blake3-aes-128-gcm',
      password: 'base64-key-here'
    })
  },
  {
    id: 'trojan',
    label: 'Trojan + TLS',
    create: () => ({
      type: 'trojan',
      tag: 'Trojan-Node',
      server: 'example.com',
      server_port: 443,
      password: 'password',
      tls: { enabled: true, server_name: 'example.com', utls: { enabled: true, fingerprint: 'chrome' } }
    })
  },
  {
    id: 'tuic',
    label: 'TUIC v5 (QUIC BBR)',
    create: () => ({
      type: 'tuic',
      tag: 'TUIC-Node',
      server: 'example.com',
      server_port: 443,
      uuid: '00000000-0000-0000-0000-000000000000',
      password: 'password',
      congestion_control: 'bbr',
      udp_relay_mode: 'native',
      tls: { enabled: true, server_name: 'example.com', alpn: ['h3'] }
    })
  },
  {
    id: 'vmess-ws',
    label: 'VMess + WebSocket + TLS',
    create: () => ({
      type: 'vmess',
      tag: 'VMess-WS',
      server: 'example.com',
      server_port: 443,
      uuid: '00000000-0000-0000-0000-000000000000',
      security: 'auto',
      alter_id: 0,
      tls: { enabled: true, server_name: 'example.com', utls: { enabled: true, fingerprint: 'chrome' } },
      transport: { type: 'ws', path: '/ws', headers: { Host: 'example.com' } }
    })
  },
  {
    id: 'wireguard',
    label: 'WireGuard 节点',
    create: () => ({
      type: 'wireguard',
      tag: 'WG-Node',
      server: 'engage.cloudflareclient.com',
      server_port: 2408,
      local_address: ['172.16.0.2/32'],
      private_key: '',
      peer_public_key: '',
      mtu: 1408
    })
  },
  {
    id: 'socks5',
    label: 'SOCKS5 代理 (链式前置/落地)',
    create: () => ({
      type: 'socks',
      tag: 'SOCKS5-Node',
      server: '127.0.0.1',
      server_port: 1080,
      version: '5'
    })
  },
  {
    id: 'ssh',
    label: 'SSH 隧道出站',
    create: () => ({
      type: 'ssh',
      tag: 'SSH-Node',
      server: 'example.com',
      server_port: 22,
      user: 'root',
      password: ''
    })
  }
];

const REGION_SPECS: Array<{ flag: string; tag: string; regex: RegExp; include: string }> = [
  { flag: '🇭🇰', tag: 'HongKong', regex: /香港|(?:\b|_)HK(?:\b|_)|Hong\s*Kong/i, include: '(?i)香港|\\bHK\\b|Hong ?Kong' },
  { flag: '🇯🇵', tag: 'Japan', regex: /日本|(?:\b|_)JP(?:\b|_)|Japan|Tokyo|Osaka/i, include: '(?i)日本|\\bJP\\b|Japan|Tokyo|Osaka' },
  { flag: '🇸🇬', tag: 'Singapore', regex: /新加坡|狮城|(?:\b|_)SG(?:\b|_)|Singapore/i, include: '(?i)新加坡|\\bSG\\b|Singapore|狮城' },
  { flag: '🇹🇼', tag: 'Taiwan', regex: /台湾|台北|(?:\b|_)TW(?:\b|_)|Taiwan|Taipei/i, include: '(?i)台湾|\\bTW\\b|Taiwan|Taipei' },
  { flag: '🇺🇸', tag: 'UnitedStates', regex: /美国|(?:\b|_)US(?:\b|_)|United\s*States|America|Los\s*Angeles|San\s*Jose|Seattle|New\s*York/i, include: '(?i)美国|\\bUS\\b|United ?States|America|Los ?Angeles|San ?Jose|Seattle|New ?York' },
  { flag: '🇰🇷', tag: 'Korea', regex: /韩国|首尔|(?:\b|_)KR(?:\b|_)|Korea|Seoul/i, include: '(?i)韩国|\\bKR\\b|Korea|Seoul' },
  { flag: '🇬🇧', tag: 'UnitedKingdom', regex: /英国|伦敦|(?:\b|_)(?:UK|GB)(?:\b|_)|United\s*Kingdom|London/i, include: '(?i)英国|\\b(?:UK|GB)\\b|United ?Kingdom|London' },
  { flag: '🇩🇪', tag: 'Germany', regex: /德国|法兰克福|(?:\b|_)DE(?:\b|_)|Germany|Frankfurt/i, include: '(?i)德国|\\bDE\\b|Germany|Frankfurt' },
  { flag: '🇨🇦', tag: 'Canada', regex: /加拿大|多伦多|温哥华|(?:\b|_)CA(?:\b|_)|Canada|Toronto|Vancouver/i, include: '(?i)加拿大|\\bCA\\b|Canada|Toronto|Vancouver' },
  { flag: '🇫🇷', tag: 'France', regex: /法国|巴黎|(?:\b|_)FR(?:\b|_)|France|Paris/i, include: '(?i)法国|\\bFR\\b|France|Paris' },
  { flag: '🇦🇺', tag: 'Australia', regex: /澳大利亚|澳洲|悉尼|(?:\b|_)AU(?:\b|_)|Australia|Sydney/i, include: '(?i)澳洲|澳大利亚|\\bAU\\b|Australia|Sydney' },
  { flag: '🇳🇱', tag: 'Netherlands', regex: /荷兰|阿姆斯特丹|(?:\b|_)NL(?:\b|_)|Netherlands|Amsterdam/i, include: '(?i)荷兰|\\bNL\\b|Netherlands|Amsterdam' }
];

const LEADING_FLAG_RE = /^(?:[\uD83C][\uDDE6-\uDDFF][\uD83C][\uDDE6-\uDDFF]\s*)+/;

export type NodeBatchOp =
  | { kind: 'add-flag' }
  | { kind: 'strip-flag' }
  | { kind: 'strip-ech' }
  | { kind: 'sort-name' }
  | { kind: 'regex-rename'; pattern: string; replacement: string }
  | { kind: 'regex-delete'; pattern: string }
  | { kind: 'set-detour'; detour: string };

function ensureUniqueTags(
  origNodes: Record<string, any>[],
  nextNodes: Record<string, any>[]
): { nodes: Record<string, any>[]; renameMap: Record<string, string> } {
  const allocate = tagAllocator();
  const renameMap: Record<string, string> = Object.create(null);
  const deduped = nextNodes.map((n, idx) => {
    const base = String(n.tag || 'node').trim() || 'node';
    const t = allocate(base);
    const oldTag = String(origNodes[idx]?.tag || '');
    if (oldTag && oldTag !== t) renameMap[oldTag] = t;
    return t === n.tag ? n : { ...n, tag: t };
  });
  return { nodes: deduped, renameMap };
}

export function applyBatchNodeOperator(
  nodes: Record<string, any>[],
  op: NodeBatchOp
): { nodes: Record<string, any>[]; changed: number; renameMap?: Record<string, string>; error?: string } {
  let changed = 0;

  if (op.kind === 'add-flag') {
    const mapped = nodes.map((n) => {
      const tag = String(n.tag || '');
      const stripped = tag.replace(LEADING_FLAG_RE, '').trim();
      const hit = REGION_SPECS.find((r) => r.regex.test(stripped));
      if (!hit) return n;
      const desired = `${hit.flag} ${stripped}`;
      if (desired === tag) return n;
      changed++;
      return { ...n, tag: desired };
    });
    const uniq = ensureUniqueTags(nodes, mapped);
    return { nodes: uniq.nodes, changed, renameMap: uniq.renameMap };
  }

  if (op.kind === 'strip-flag') {
    const mapped = nodes.map((n) => {
      const tag = String(n.tag || '');
      const stripped = tag.replace(LEADING_FLAG_RE, '').trim();
      if (!stripped || stripped === tag) return n;
      changed++;
      return { ...n, tag: stripped };
    });
    const uniq = ensureUniqueTags(nodes, mapped);
    return { nodes: uniq.nodes, changed, renameMap: uniq.renameMap };
  }

  if (op.kind === 'strip-ech') {
    const next = nodes.map((n) => {
      if (!n?.tls?.ech) return n;
      changed++;
      const nextTls = { ...n.tls };
      delete nextTls.ech;
      return { ...n, tls: nextTls };
    });
    return { nodes: next, changed };
  }

  if (op.kind === 'sort-name') {
    const sorted = [...nodes].sort((a, b) => String(a.tag || '').localeCompare(String(b.tag || ''), 'zh-CN'));
    const moved = sorted.some((n, idx) => n !== nodes[idx]);
    return { nodes: sorted, changed: moved ? sorted.length : 0 };
  }

  if (op.kind === 'regex-rename') {
    const compiled = compileSingBoxRegex(op.pattern);
    if (!compiled.regex || compiled.error) return { nodes, changed: 0, error: compiled.error || '无效正则' };
    const globalRe = new RegExp(compiled.regex.source, compiled.regex.flags.includes('g') ? compiled.regex.flags : compiled.regex.flags + 'g');
    const mapped = nodes.map((n) => {
      const tag = String(n.tag || '');
      const renamed = tag.replace(globalRe, op.replacement).trim();
      if (!renamed || renamed === tag) return n;
      changed++;
      return { ...n, tag: renamed };
    });
    const uniq = ensureUniqueTags(nodes, mapped);
    return { nodes: uniq.nodes, changed, renameMap: uniq.renameMap };
  }

  if (op.kind === 'regex-delete') {
    const compiled = compileSingBoxRegex(op.pattern);
    if (!compiled.regex || compiled.error) return { nodes, changed: 0, error: compiled.error || '无效正则' };
    const next = nodes.filter((n) => {
      const drop = compiled.regex!.test(String(n.tag || ''));
      if (drop) changed++;
      return !drop;
    });
    return { nodes: next, changed };
  }

  if (op.kind === 'set-detour') {
    const d = op.detour.trim();
    const next = nodes.map((n) => {
      if (d && n.tag === d) return n;
      if (!d) {
        if (!n.detour) return n;
        changed++;
        const copy = { ...n };
        delete copy.detour;
        return copy;
      }
      if (n.detour === d) return n;
      changed++;
      return { ...n, detour: d };
    });
    return { nodes: next, changed };
  }

  return { nodes, changed: 0 };
}

function utf8ToB64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function formatHostForUri(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

function appendTransportParams(q: URLSearchParams, ob: Record<string, any>) {
  const tr = ob.transport;
  if (!tr || typeof tr !== 'object') return;
  if (tr.type === 'ws') {
    q.set('type', 'ws');
    if (tr.path) q.set('path', String(tr.path));
    const h = tr.headers?.Host || tr.headers?.host;
    if (h) q.set('host', String(h));
  } else if (tr.type === 'grpc') {
    q.set('type', 'grpc');
    if (tr.service_name) q.set('serviceName', String(tr.service_name));
  } else if (tr.type === 'httpupgrade') {
    q.set('type', 'httpupgrade');
    if (tr.path) q.set('path', String(tr.path));
    const h = tr.headers?.Host || tr.headers?.host;
    if (h) q.set('host', String(h));
  } else if (tr.type === 'http') {
    q.set('type', 'http');
    if (tr.path) q.set('path', String(tr.path));
    if (Array.isArray(tr.host) && tr.host.length) q.set('host', tr.host.join(','));
  }
}

export function exportNodeToShareUri(ob: Record<string, any>): string | null {
  if (!ob || typeof ob !== 'object') return null;
  const typ = String(ob.type || '').toLowerCase();
  const srv = String(ob.server || '').trim();
  let port = Number(ob.server_port) || 0;
  if (!port && typ === 'hysteria2' && Array.isArray(ob.server_ports) && ob.server_ports.length > 0) {
    const mPort = /^(\d+)/.exec(String(ob.server_ports[0]).trim());
    if (mPort) port = Number(mPort[1]);
  }
  const tag = encodeURIComponent(String(ob.tag || typ));
  if (!srv || !port) return null;
  const hostPort = `${formatHostForUri(srv)}:${port}`;

  if (typ === 'vless') {
    const q = new URLSearchParams();
    q.set('encryption', 'none');
    if (ob.flow) q.set('flow', String(ob.flow));
    if (ob.tls?.reality?.enabled) {
      q.set('security', 'reality');
      if (ob.tls.server_name) q.set('sni', String(ob.tls.server_name));
      if (ob.tls.reality.public_key) q.set('pbk', String(ob.tls.reality.public_key));
      if (ob.tls.reality.short_id) q.set('sid', String(ob.tls.reality.short_id));
    } else if (ob.tls?.enabled) {
      q.set('security', 'tls');
      if (ob.tls.server_name) q.set('sni', String(ob.tls.server_name));
      if (ob.tls.insecure) q.set('insecure', '1');
    } else {
      q.set('security', 'none');
    }
    if (ob.tls?.utls?.fingerprint) q.set('fp', String(ob.tls.utls.fingerprint));
    if (Array.isArray(ob.tls?.alpn) && ob.tls.alpn.length) q.set('alpn', ob.tls.alpn.join(','));
    appendTransportParams(q, ob);
    return `vless://${encodeURIComponent(String(ob.uuid || ''))}@${hostPort}?${q.toString()}#${tag}`;
  }

  if (typ === 'hysteria2') {
    const q = new URLSearchParams();
    if (ob.tls?.server_name) q.set('sni', String(ob.tls.server_name));
    if (ob.tls?.insecure) q.set('insecure', '1');
    if (Array.isArray(ob.server_ports) && ob.server_ports.length) {
      q.set('mport', ob.server_ports.map((p: string) => String(p).replace(':', '-')).join(','));
    }
    if (ob.obfs?.type) {
      q.set('obfs', String(ob.obfs.type));
      if (ob.obfs.password) q.set('obfs-password', String(ob.obfs.password));
    }
    const qs = q.toString();
    return `hysteria2://${encodeURIComponent(String(ob.password || ''))}@${hostPort}/${qs ? `?${qs}` : ''}#${tag}`;
  }

  if (typ === 'anytls') {
    const q = new URLSearchParams();
    if (ob.tls?.server_name) q.set('sni', String(ob.tls.server_name));
    if (ob.tls?.insecure) q.set('insecure', '1');
    if (ob.tls?.utls?.fingerprint) q.set('fp', String(ob.tls.utls.fingerprint));
    const qs = q.toString();
    return `anytls://${encodeURIComponent(String(ob.password || ''))}@${hostPort}${qs ? `?${qs}` : ''}#${tag}`;
  }

  if (typ === 'trojan') {
    const q = new URLSearchParams();
    if (ob.tls?.server_name) q.set('sni', String(ob.tls.server_name));
    if (ob.tls?.insecure) q.set('allowInsecure', '1');
    if (ob.tls?.utls?.fingerprint) q.set('fp', String(ob.tls.utls.fingerprint));
    appendTransportParams(q, ob);
    const qs = q.toString();
    return `trojan://${encodeURIComponent(String(ob.password || ''))}@${hostPort}${qs ? `?${qs}` : ''}#${tag}`;
  }

  if (typ === 'shadowsocks') {
    const auth = utf8ToB64(`${ob.method || 'aes-256-gcm'}:${ob.password || ''}`);
    return `ss://${auth}@${hostPort}#${tag}`;
  }

  if (typ === 'vmess') {
    const tr = ob.transport || {};
    const vmessObj = {
      v: '2',
      ps: String(ob.tag || `vmess-${srv}`),
      add: srv,
      port: String(port),
      id: String(ob.uuid || ''),
      aid: String(ob.alter_id || 0),
      scy: String(ob.security || 'auto'),
      net: tr.type || 'tcp',
      type: 'none',
      host: tr.headers?.Host || (Array.isArray(tr.host) ? tr.host[0] : '') || '',
      path: tr.path || tr.service_name || '',
      tls: ob.tls?.enabled ? 'tls' : '',
      sni: ob.tls?.server_name || '',
      fp: ob.tls?.utls?.fingerprint || ''
    };
    return `vmess://${utf8ToB64(JSON.stringify(vmessObj))}`;
  }

  if (typ === 'tuic') {
    const q = new URLSearchParams();
    if (ob.tls?.server_name) q.set('sni', String(ob.tls.server_name));
    if (ob.congestion_control) q.set('congestion_control', String(ob.congestion_control));
    if (ob.udp_relay_mode) q.set('udp_relay_mode', String(ob.udp_relay_mode));
    if (ob.tls?.insecure) q.set('allow_insecure', '1');
    return `tuic://${encodeURIComponent(String(ob.uuid || ''))}:${encodeURIComponent(String(ob.password || ''))}@${hostPort}?${q.toString()}#${tag}`;
  }

  if (typ === 'socks') {
    const auth = ob.username ? `${encodeURIComponent(String(ob.username))}:${encodeURIComponent(String(ob.password || ''))}@` : '';
    return `socks5://${auth}${hostPort}#${tag}`;
  }

  return null;
}

export function exportNodesToSubscription(nodes: Record<string, any>[], asBase64 = false): { text: string; count: number } {
  const links = nodes.map(exportNodeToShareUri).filter((x): x is string => Boolean(x));
  const plain = links.join('\n');
  return { text: asBase64 && plain ? utf8ToB64(plain) : plain, count: links.length };
}

/**
 * Borrowed from `Oterea/sing-box-sub-store`: 1-click scan available provider/inline nodes,
 * generate missing regional policy groups (`selector` or `urltest`), and mount them to the primary group.
 */
export function autoGenerateCountryGroupsInConfig(
  rawConfig: string,
  allCandidateNodeTags: string[],
  groupType: 'selector' | 'urltest',
  primaryGroupTag: string | null
): { nextConfig: string; createdTags: string[] } {
  const { data: cfg } = parseJsonc<any>(rawConfig);
  if (!cfg) return { nextConfig: rawConfig, createdTags: [] };

  const outbounds: any[] = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
  const existingTags = outboundTags(cfg);
  const hasProviders = (Array.isArray(cfg.providers) && cfg.providers.length > 0) || (Array.isArray(cfg.outbound_providers) && cfg.outbound_providers.length > 0);

  const groups: Record<string, any>[] = [];
  const createdTags: string[] = [];

  for (const spec of REGION_SPECS) {
    if (existingTags.has(spec.tag) || existingTags.has(`${spec.tag}-Auto`)) continue;
    const matchedInline = allCandidateNodeTags.filter((t) => spec.regex.test(t));
    if (matchedInline.length === 0) continue;

    const grp: Record<string, any> = {
      type: groupType,
      tag: spec.tag
    };
    if (hasProviders) {
      grp.use_all_providers = true;
      grp.include = spec.include;
      grp.exclude = DEFAULT_EXCLUDE;
    } else {
      grp.outbounds = matchedInline;
    }
    if (groupType === 'urltest') {
      grp.url = 'https://www.gstatic.com/generate_204';
      grp.interval = '10m';
      grp.tolerance = 50;
      grp.idle_timeout = '30m0s';
    } else {
      grp.interrupt_exist_connections = true;
    }
    groups.push(grp);
    createdTags.push(spec.tag);
  }

  let next = insertJsoncArrayItems(rawConfig, ['outbounds'], outbounds.length, groups);
  if (createdTags.length > 0 && primaryGroupTag) {
    const { data: c2 } = parseJsonc<any>(next);
    const pIdx = (Array.isArray(c2?.outbounds) ? c2.outbounds : []).findIndex(
      (o: any) => o?.tag === primaryGroupTag && (o?.type === 'selector' || o?.type === 'urltest')
    );
    if (pIdx !== -1) {
      const cur: string[] = Array.isArray(c2.outbounds[pIdx].outbounds) ? c2.outbounds[pIdx].outbounds : [];
      const merged = [...cur, ...createdTags.filter((t) => !cur.includes(t))];
      next = patchJsonc(next, ['outbounds', pIdx, 'outbounds'], merged);
    }
  }
  return { nextConfig: next, createdTags };
}
