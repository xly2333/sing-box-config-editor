import { applyTransport, stringList, truthy } from './subTransport';
export { applyWsEarlyData } from './subTransport';
export { exportNodeToShareUri, exportNodesToSubscription } from './subExport';
import { PROXY_OUTBOUND_TYPES } from './outboundTypes';

export { PROXY_OUTBOUND_TYPES };

export function safeDecodeUri(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function decodeBase64Utf8(s: string): string | null {
  const clean = s.trim().replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!clean || /[^A-Za-z0-9+/=]/.test(clean)) return null;
  try {
    const padded = clean.length % 4 ? clean + '='.repeat(4 - (clean.length % 4)) : clean;
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

export function dedupOutbounds<T extends Record<string, any>>(obs: T[], reserved: Iterable<string> = []): T[] {
  const used = new Set(reserved);
  const next = new Map<string, number>();
  return obs.map((ob) => {
    const base = String(ob.tag || 'node').trim() || 'node';
    let tag = base;
    let seq = next.get(base) ?? 2;
    while (used.has(tag)) tag = `${base} #${seq++}`;
    next.set(base, seq);
    used.add(tag);
    return tag === ob.tag ? ob : { ...ob, tag };
  });
}

export function parseServerPort(value: unknown): number | undefined {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) return;
  const port = Number(value);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : undefined;
}

export function normalizePortSpec(spec: string | null): string[] | undefined {
  if (!spec || !spec.trim()) return undefined;
  const out: string[] = [];
  for (const part of spec.split(/[,;]+/)) {
    const p = part.trim().replace('-', ':');
    const bounds = p.split(':');
    if (bounds.length <= 2 && bounds.every(parseServerPort) && Number(bounds[0]) <= Number(bounds.at(-1))) out.push(p);
  }
  return out.length > 0 ? out : undefined;
}

function applyUriTransport(ob: Record<string, any>, q: URLSearchParams) {
  applyTransport(ob, q.get('type') || q.get('net'), {
    path: q.get('path'), host: q.get('host') || q.get('wsHost') || q.get('Host'),
    serviceName: q.get('serviceName') || q.get('service_name'),
    ed: q.get('ed') || q.get('max_early_data'),
    header: q.get('eh') || q.get('early_data_header_name')
  });
}

function fullUserPass(u: URL): string {
  const user = safeDecodeUri(u.username || '');
  const pass = safeDecodeUri(u.password || '');
  return pass ? `${user}:${pass}` : user;
}

export function parseAnyShareLink(uri: string): { outbound?: Record<string, any>; error?: string } {
  const trimmed = uri.trim();
  if (!trimmed || trimmed.startsWith('#')) return { error: '空行' };
  const low = trimmed.toLowerCase();

  if (low.startsWith('vmess://')) {
    try {
      const dec = decodeBase64Utf8(trimmed.slice(8));
      if (!dec) return { error: 'vmess Base64 解码失败' };
      const m = JSON.parse(dec);
      const server = String(m.add || '').trim();
      const port = parseServerPort(m.port);
      if (!server || !port) return { error: 'vmess 缺少地址或端口' };
      const ob: Record<string, any> = {
        type: 'vmess',
        tag: String(m.ps || `vmess-${server}`),
        server,
        server_port: port,
        uuid: String(m.id || ''),
        security: String(m.scy || 'auto'),
        alter_id: Number(m.aid) || 0
      };
      if (truthy(m.tls)) {
        const tls: Record<string, any> = { enabled: true, server_name: String(m.sni || stringList(m.host)[0] || server) };
        if (truthy(m.insecure) || truthy(m.allowInsecure)) tls.insecure = true;
        if (m.fp) tls.utls = { enabled: true, fingerprint: String(m.fp) };
        if (m.alpn) tls.alpn = stringList(m.alpn);
        ob.tls = tls;
      }
      if (m.packetEncoding) ob.packet_encoding = m.packetEncoding;
      applyTransport(ob, m.net, {
        path: m.path, host: m.host || m.wsHost, serviceName: m.serviceName || m.service_name,
        ed: m.ed || m.max_early_data, header: m.eh || m.early_data_header_name
      });
      return { outbound: ob };
    } catch (e: any) {
      return { error: e.message?.startsWith('不支持的传输') ? e.message : 'vmess JSON 解析失败' };
    }
  }

  if (low.startsWith('ss://')) {
    try {
      let rest = trimmed.slice(5);
      let tag = '';
      const hi = rest.lastIndexOf('#');
      if (hi >= 0) {
        tag = safeDecodeUri(rest.slice(hi + 1));
        rest = rest.slice(0, hi);
      }
      let queryStr = '';
      const qi = rest.indexOf('?');
      if (qi >= 0) {
        queryStr = rest.slice(qi + 1);
        rest = rest.slice(0, qi);
      }
      const full = rest.includes('@') ? rest : (decodeBase64Utf8(rest) || '');
      const at = full.lastIndexOf('@');
      if (at <= 0) return { error: 'ss 缺少认证段' };
      if (/[\t\r\n]/.test(full.slice(at + 1))) return { error: 'ss 地址或端口无效' };
      let ui = full.slice(0, at);
      if (!ui.includes(':')) ui = decodeBase64Utf8(ui) || safeDecodeUri(ui);
      else ui = safeDecodeUri(ui);
      const ci = ui.indexOf(':');
      // Use ss:// scheme instead of http:// so explicit port 80 is never stripped by WHATWG URL
      const u = new URL('ss://' + full.slice(at + 1));
      const server = u.hostname.replace(/^\[|\]$/g, '');
      const port = parseServerPort(u.port);
      if (!server || !port || ci <= 0) return { error: 'ss 格式无效' };
      const ob: Record<string, any> = {
        type: 'shadowsocks',
        tag: tag || `ss-${server}`,
        server,
        server_port: port,
        method: ui.slice(0, ci),
        password: ui.slice(ci + 1)
      };
      if (queryStr) {
        const qp = new URLSearchParams(queryStr);
        const pluginRaw = qp.get('plugin');
        if (pluginRaw) {
          const [pName, ...pOpts] = pluginRaw.split(';');
          ob.plugin = pName === 'simple-obfs' ? 'obfs-local' : pName;
          if (pOpts.length > 0) ob.plugin_opts = pOpts.join(';');
        }
      }
      return { outbound: ob };
    } catch {
      return { error: 'ss 解析失败' };
    }
  }

  try {
    // Pre-split #fragment before new URL() so unescaped `%` in remarks (e.g. `#HK 50%+`) never throws
    let mainPart = trimmed;
    let rawHash = '';
    const hashIdx = trimmed.indexOf('#');
    if (hashIdx >= 0) {
      rawHash = trimmed.slice(hashIdx + 1);
      mainPart = trimmed.slice(0, hashIdx);
    }
    // WHATWG URL drops tabs/newlines and normalizes an empty port to absent.
    const authority = /^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/i.exec(mainPart)?.[1];
    if (!authority || /[\t\r\n]|:$/.test(authority)) return { error: '地址或端口无效' };
    const u = new URL(mainPart);
    const proto = u.protocol.replace(/:$/, '').toLowerCase();
    const tag = safeDecodeUri(rawHash) || `${proto}-${u.hostname}`;
    const server = u.hostname.replace(/^\[|\]$/g, '');
    const q = u.searchParams;
    const defaultPort = proto === 'ssh' ? 22 : proto === 'http' ? 80 : proto === 'socks' || proto === 'socks5' || proto === 'socks5h' ? 1080 : 443;
    const port = u.port === '' ? defaultPort : parseServerPort(u.port);
    if (!port) return { error: '端口必须为 1 到 65535 的整数' };
    const sni = q.get('sni') || q.get('peer') || server;
    const insecure = ['insecure', 'allowInsecure', 'allow_insecure'].some(k => truthy(q.get(k)));
    const alpn = q.get('alpn') ? stringList(q.get('alpn')) : undefined;

    if (proto === 'hysteria2' || proto === 'hy2') {
      const ob: Record<string, any> = {
        type: 'hysteria2',
        tag,
        server,
        server_port: port,
        password: fullUserPass(u) || q.get('auth') || '',
        tls: { enabled: true, server_name: sni, alpn: alpn || ['h3'], insecure }
      };
      const hop = normalizePortSpec(q.get('mport') || q.get('ports'));
      if (hop) ob.server_ports = hop;
      if (q.get('obfs') && q.get('obfs') !== 'none') {
        ob.obfs = { type: q.get('obfs'), password: q.get('obfs-password') || '' };
      }
      if (Number(q.get('upmbps')) > 0) ob.up_mbps = Number(q.get('upmbps'));
      if (Number(q.get('downmbps')) > 0) ob.down_mbps = Number(q.get('downmbps'));
      return { outbound: ob };
    }

    if (proto === 'hysteria') {
      const ob: Record<string, any> = {
        type: 'hysteria',
        tag,
        server,
        server_port: port,
        auth_str: q.get('auth') || fullUserPass(u),
        up_mbps: Number(q.get('upmbps')) || 50,
        down_mbps: Number(q.get('downmbps')) || 200,
        tls: { enabled: true, server_name: sni, alpn: alpn || ['h3'], insecure }
      };
      if (q.get('obfsParam') || q.get('obfs')) ob.obfs = q.get('obfsParam') || q.get('obfs');
      return { outbound: ob };
    }

    if (proto === 'vless') {
      const sec = (q.get('security') || (port === 80 ? 'none' : 'tls')).toLowerCase();
      const tls: Record<string, any> = { enabled: sec !== 'none', server_name: sni };
      if (insecure) tls.insecure = true;
      if (alpn) tls.alpn = alpn;
      if (q.get('fp')) tls.utls = { enabled: true, fingerprint: q.get('fp') };
      if (sec === 'reality' || q.get('pbk')) {
        tls.enabled = true;
        if (!tls.utls) tls.utls = { enabled: true, fingerprint: 'chrome' };
        tls.reality = { enabled: true, public_key: q.get('pbk') || '', short_id: q.get('sid') || '' };
      }
      const ob: Record<string, any> = {
        type: 'vless',
        tag,
        server,
        server_port: port,
        uuid: safeDecodeUri(u.username || ''),
        packet_encoding: q.get('packetEncoding') ?? q.get('packet_encoding') ?? 'xudp'
      };
      if (tls.enabled) ob.tls = tls;
      if (q.get('flow')) ob.flow = q.get('flow');
      applyUriTransport(ob, q);
      return { outbound: ob };
    }

    if (proto === 'trojan') {
      const tls: Record<string, any> = { enabled: true, server_name: sni, insecure };
      if (alpn) tls.alpn = alpn;
      if (q.get('fp')) tls.utls = { enabled: true, fingerprint: q.get('fp') };
      if (q.get('security') === 'reality' || q.get('pbk')) {
        if (!tls.utls) tls.utls = { enabled: true, fingerprint: 'chrome' };
        tls.reality = { enabled: true, public_key: q.get('pbk') || '', short_id: q.get('sid') || '' };
      }
      const ob: Record<string, any> = {
        type: 'trojan',
        tag,
        server,
        server_port: port,
        password: fullUserPass(u),
        tls
      };
      applyUriTransport(ob, q);
      return { outbound: ob };
    }

    if (proto === 'anytls') {
      const tls: Record<string, any> = { enabled: true, server_name: sni, insecure };
      if (alpn) tls.alpn = alpn;
      if (q.get('fp')) tls.utls = { enabled: true, fingerprint: q.get('fp') };
      return {
        outbound: {
          type: 'anytls',
          tag,
          server,
          server_port: port,
          password: fullUserPass(u),
          tls
        }
      };
    }

    if (proto === 'tuic') {
      return {
        outbound: {
          type: 'tuic',
          tag,
          server,
          server_port: port,
          uuid: safeDecodeUri(u.username || ''),
          password: safeDecodeUri(u.password || q.get('password') || ''),
          congestion_control: q.get('congestion_control') || 'bbr',
          udp_relay_mode: q.get('udp_relay_mode') || 'native',
          tls: { enabled: true, server_name: sni, alpn: alpn || ['h3'], insecure }
        }
      };
    }

    if (proto === 'wireguard' || proto === 'wg') {
      const addrRaw = q.get('address') || q.get('ip') || '10.0.0.2/32';
      const localAddr = addrRaw.split(',').map((a) => {
        const s = a.trim();
        return s.includes('/') ? s : `${s}/${s.includes(':') ? 128 : 32}`;
      });
      const ob: Record<string, any> = {
        type: 'wireguard',
        tag,
        server,
        server_port: port,
        local_address: localAddr,
        private_key: safeDecodeUri(u.username || q.get('privateKey') || q.get('private_key') || ''),
        peer_public_key: q.get('publicKey') || q.get('public_key') || '',
        mtu: Number(q.get('mtu')) || 1408
      };
      if (q.get('presharedKey') || q.get('pre_shared_key')) {
        ob.pre_shared_key = q.get('presharedKey') || q.get('pre_shared_key');
      }
      if (q.get('reserved')) {
        const nums = q.get('reserved')!.split(',').map((n) => Number(n.trim())).filter((n) => Number.isFinite(n));
        if (nums.length === 3 && nums.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) ob.reserved = nums;
      }
      return { outbound: ob };
    }

    if (proto === 'socks' || proto === 'socks5' || proto === 'socks5h') {
      const ob: Record<string, any> = { type: 'socks', tag, server, server_port: port, version: '5' };
      if (u.username) ob.username = safeDecodeUri(u.username);
      if (u.password) ob.password = safeDecodeUri(u.password);
      return { outbound: ob };
    }

    if ((proto === 'http' || proto === 'https') && (u.username || rawHash || u.port)) {
      const ob: Record<string, any> = { type: 'http', tag, server, server_port: port };
      if (u.username) ob.username = safeDecodeUri(u.username);
      if (u.password) ob.password = safeDecodeUri(u.password);
      if (proto === 'https') ob.tls = { enabled: true, server_name: sni, insecure, ...(alpn ? { alpn } : {}) };
      return { outbound: ob };
    }

    if (proto === 'ssh') {
      const ob: Record<string, any> = {
        type: 'ssh',
        tag,
        server,
        server_port: port,
        user: safeDecodeUri(u.username || 'root')
      };
      if (u.password) ob.password = safeDecodeUri(u.password);
      return { outbound: ob };
    }

    return { error: `暂不支持的协议: ${proto}://` };
  } catch (e: any) {
    return { error: `分享链接格式无效: ${e?.message || e}` };
  }
}
