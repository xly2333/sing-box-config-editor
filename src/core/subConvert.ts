import { parseJsonc } from './jsonc';
import type { Box4ConfigInfo } from './types';

export const PROXY_OUTBOUND_TYPES = new Set([
  'vless', 'vmess', 'trojan', 'shadowsocks', 'shadowsocksr',
  'hysteria', 'hysteria2', 'tuic', 'anytls', 'wireguard',
  'ssh', 'socks', 'http', 'shadowtls', 'tor', 'naive'
]);

export const SPECIAL_OUTBOUND_TYPES = new Set([
  'selector', 'urltest', 'direct', 'block', 'dns'
]);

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

export function dedupOutbounds<T extends Record<string, any>>(obs: T[]): T[] {
  const seen = new Map<string, number>();
  return obs.map((ob) => {
    const base = String(ob.tag || ob.type || 'node').trim() || 'node';
    const count = (seen.get(base) || 0) + 1;
    seen.set(base, count);
    return count > 1 ? { ...ob, tag: `${base} #${count}` } : { ...ob, tag: base };
  });
}

function normalizePortSpec(spec: string | null): string[] | undefined {
  if (!spec || !spec.trim()) return undefined;
  const out: string[] = [];
  for (const part of spec.split(/[,;]+/)) {
    const p = part.trim().replace('-', ':');
    if (/^\d+(:\d+)?$/.test(p)) out.push(p);
  }
  return out.length > 0 ? out : undefined;
}

function applyWsEarlyData(tr: Record<string, any>, rawPath: string) {
  const qIdx = rawPath.indexOf('?ed=');
  if (qIdx !== -1) {
    const ed = Number(rawPath.slice(qIdx + 4).split('&')[0]);
    tr.path = rawPath.slice(0, qIdx) || '/';
    if (Number.isFinite(ed) && ed > 0) {
      tr.max_early_data = ed;
      tr.early_data_header_name = 'Sec-WebSocket-Protocol';
    }
  } else {
    tr.path = rawPath || '/';
  }
}

function applyUriTransport(ob: Record<string, any>, q: URLSearchParams) {
  const t = (q.get('type') || q.get('net') || '').toLowerCase();
  const host = q.get('host') || q.get('wsHost') || '';
  const rawPath = q.get('path') || '/';
  if (t === 'ws') {
    const tr: Record<string, any> = { type: 'ws' };
    applyWsEarlyData(tr, rawPath);
    if (host) tr.headers = { Host: host };
    ob.transport = tr;
  } else if (t === 'httpupgrade' || t === 'xhttp' || t === 'splithttp') {
    const tr: Record<string, any> = { type: 'httpupgrade', path: rawPath };
    if (host) tr.headers = { Host: host };
    ob.transport = tr;
  } else if (t === 'grpc') {
    ob.transport = {
      type: 'grpc',
      service_name: q.get('serviceName') || q.get('service_name') || rawPath.replace(/^\//, '')
    };
  } else if (t === 'http' || t === 'h2') {
    const tr: Record<string, any> = { type: 'http', path: rawPath };
    if (host) tr.host = host.split(',').map((h) => h.trim()).filter(Boolean);
    ob.transport = tr;
  } else if (t === 'quic') {
    ob.transport = { type: 'quic' };
  }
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
      const port = Number(m.port) || 0;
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
      const isTls = String(m.tls || '').toLowerCase() === 'tls';
      if (isTls) {
        const tls: Record<string, any> = { enabled: true, server_name: String(m.sni || m.host || server) };
        if (m.fp) tls.utls = { enabled: true, fingerprint: String(m.fp) };
        if (m.alpn) tls.alpn = String(m.alpn).split(',').map((s) => s.trim()).filter(Boolean);
        ob.tls = tls;
      }
      const net = String(m.net || '').toLowerCase();
      if (net === 'ws') {
        const tr: Record<string, any> = { type: 'ws' };
        applyWsEarlyData(tr, String(m.path || '/'));
        if (m.host) tr.headers = { Host: String(m.host) };
        ob.transport = tr;
      } else if (net === 'grpc') {
        ob.transport = { type: 'grpc', service_name: String(m.path || m.serviceName || '') };
      } else if (net === 'httpupgrade') {
        const tr: Record<string, any> = { type: 'httpupgrade', path: String(m.path || '/') };
        if (m.host) tr.headers = { Host: String(m.host) };
        ob.transport = tr;
      } else if (net === 'h2' || net === 'http') {
        const tr: Record<string, any> = { type: 'http', path: String(m.path || '/') };
        if (m.host) tr.host = String(m.host).split(',').map((s) => s.trim()).filter(Boolean);
        ob.transport = tr;
      }
      return { outbound: ob };
    } catch {
      return { error: 'vmess JSON 解析失败' };
    }
  }

  if (low.startsWith('ss://')) {
    try {
      let rest = trimmed.slice(5);
      let tag = '';
      const hi = rest.lastIndexOf('#');
      if (hi >= 0) {
        tag = decodeURIComponent(rest.slice(hi + 1));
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
      let ui = full.slice(0, at);
      if (!ui.includes(':')) ui = decodeBase64Utf8(ui) || decodeURIComponent(ui);
      else ui = decodeURIComponent(ui);
      const ci = ui.indexOf(':');
      const u = new URL('http://' + full.slice(at + 1));
      const server = u.hostname.replace(/^\[|\]$/g, '');
      const port = Number(u.port);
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
    const u = new URL(trimmed);
    const proto = u.protocol.replace(/:$/, '').toLowerCase();
    const tag = decodeURIComponent(u.hash.replace(/^#/, '')) || `${proto}-${u.hostname}`;
    const server = u.hostname.replace(/^\[|\]$/g, '');
    const q = u.searchParams;
    const defaultPort = proto === 'ssh' ? 22 : proto === 'http' ? 80 : proto === 'socks' || proto === 'socks5' || proto === 'socks5h' ? 1080 : 443;
    const port = Number(u.port) || defaultPort;
    const sni = q.get('sni') || q.get('peer') || server;
    const insecure = q.get('insecure') === '1' || q.get('insecure') === 'true' || q.get('allowInsecure') === '1';
    const alpn = q.get('alpn') ? q.get('alpn')!.split(',').map((s) => s.trim()).filter(Boolean) : undefined;

    if (proto === 'hysteria2' || proto === 'hy2') {
      const ob: Record<string, any> = {
        type: 'hysteria2',
        tag,
        server,
        server_port: port,
        password: decodeURIComponent(u.username || q.get('auth') || ''),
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
        auth_str: q.get('auth') || decodeURIComponent(u.username || ''),
        up_mbps: Number(q.get('upmbps')) || 50,
        down_mbps: Number(q.get('downmbps')) || 200,
        tls: { enabled: true, server_name: sni, alpn: alpn || ['h3'], insecure }
      };
      if (q.get('obfsParam') || q.get('obfs')) ob.obfs = q.get('obfsParam') || q.get('obfs');
      return { outbound: ob };
    }

    if (proto === 'vless') {
      const sec = (q.get('security') || 'tls').toLowerCase();
      const tls: Record<string, any> = { enabled: sec !== 'none', server_name: sni };
      if (insecure) tls.insecure = true;
      if (alpn) tls.alpn = alpn;
      if (q.get('fp')) tls.utls = { enabled: true, fingerprint: q.get('fp') };
      if (sec === 'reality' || q.get('pbk')) {
        tls.enabled = true;
        tls.reality = { enabled: true, public_key: q.get('pbk') || '', short_id: q.get('sid') || '' };
      }
      const ob: Record<string, any> = {
        type: 'vless',
        tag,
        server,
        server_port: port,
        uuid: decodeURIComponent(u.username || ''),
        packet_encoding: q.get('packetEncoding') || 'xudp'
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
        tls.reality = { enabled: true, public_key: q.get('pbk') || '', short_id: q.get('sid') || '' };
      }
      const ob: Record<string, any> = {
        type: 'trojan',
        tag,
        server,
        server_port: port,
        password: decodeURIComponent(u.username || ''),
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
          password: decodeURIComponent(u.username || ''),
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
          uuid: decodeURIComponent(u.username || ''),
          password: decodeURIComponent(u.password || q.get('password') || ''),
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
        private_key: decodeURIComponent(u.username || q.get('privateKey') || q.get('private_key') || ''),
        peer_public_key: q.get('publicKey') || q.get('public_key') || '',
        mtu: Number(q.get('mtu')) || 1408
      };
      if (q.get('presharedKey') || q.get('pre_shared_key')) {
        ob.pre_shared_key = q.get('presharedKey') || q.get('pre_shared_key');
      }
      if (q.get('reserved')) {
        const nums = q.get('reserved')!.split(',').map((n) => Number(n.trim())).filter((n) => Number.isFinite(n));
        if (nums.length === 3) ob.reserved = nums;
      }
      return { outbound: ob };
    }

    if (proto === 'socks' || proto === 'socks5' || proto === 'socks5h') {
      const ob: Record<string, any> = { type: 'socks', tag, server, server_port: port, version: '5' };
      if (u.username) ob.username = decodeURIComponent(u.username);
      if (u.password) ob.password = decodeURIComponent(u.password);
      return { outbound: ob };
    }

    if ((proto === 'http' || proto === 'https') && (u.username || u.hash || u.port)) {
      const ob: Record<string, any> = { type: 'http', tag, server, server_port: port };
      if (u.username) ob.username = decodeURIComponent(u.username);
      if (u.password) ob.password = decodeURIComponent(u.password);
      if (proto === 'https') ob.tls = { enabled: true, server_name: sni, insecure };
      return { outbound: ob };
    }

    if (proto === 'ssh') {
      const ob: Record<string, any> = {
        type: 'ssh',
        tag,
        server,
        server_port: port,
        user: decodeURIComponent(u.username || 'root')
      };
      if (u.password) ob.password = decodeURIComponent(u.password);
      return { outbound: ob };
    }

    return { error: `暂不支持的协议: ${proto}://` };
  } catch (e: any) {
    return { error: `分享链接格式无效: ${e?.message || e}` };
  }
}

function splitInlineYamlMap(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  let depth = 0;
  let inQuote = '';
  let start = 0;
  const pushSeg = (seg: string) => {
    const idx = seg.indexOf(':');
    if (idx <= 0) return;
    const k = seg.slice(0, idx).trim();
    let v = seg.slice(idx + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (k) out[k] = v;
  };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (inQuote) {
      if (ch === inQuote && body[i - 1] !== '\\') inQuote = '';
      continue;
    }
    if (ch === '"' || ch === "'") inQuote = ch;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      pushSeg(body.slice(start, i));
      start = i + 1;
    }
  }
  pushSeg(body.slice(start));
  return out;
}

function clashMapToSingBox(m: Record<string, string>): Record<string, any> | null {
  const typ = (m.type || '').toLowerCase();
  const name = m.name;
  const srv = m.server;
  const port = Number(m.port) || 0;
  if (!name || !srv || port <= 0) return null;

  const sni = m.sni || m.servername || srv;
  const ins = (m['skip-cert-verify'] || '').toLowerCase() === 'true';
  const buildTls = (en: boolean, h3: boolean) => {
    const t: Record<string, any> = { enabled: en, server_name: sni, insecure: ins };
    if (m.alpn) {
      const arr = m.alpn.replace(/^\[|\]$/g, '').split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
      if (arr.length) t.alpn = arr;
    } else if (h3) {
      t.alpn = ['h3'];
    }
    if (m['client-fingerprint']) t.utls = { enabled: true, fingerprint: m['client-fingerprint'] };
    if (m['reality-opts.public-key']) {
      t.enabled = true;
      t.reality = {
        enabled: true,
        public_key: m['reality-opts.public-key'],
        short_id: m['reality-opts.short-id'] || ''
      };
    }
    return t;
  };

  const applyTr = (ob: Record<string, any>) => {
    const net = (m.network || '').toLowerCase();
    if (net === 'ws') {
      const tr: Record<string, any> = { type: 'ws' };
      applyWsEarlyData(tr, m['ws-opts.path'] || m['ws-path'] || '/');
      const h = m['ws-headers.Host'] || m['ws-headers.host'] || m['ws-opts.Host'] || m.servername || '';
      if (h) tr.headers = { Host: h };
      if (Number(m['ws-opts.max-early-data']) > 0) {
        tr.max_early_data = Number(m['ws-opts.max-early-data']);
        tr.early_data_header_name = m['ws-opts.early-data-header-name'] || 'Sec-WebSocket-Protocol';
      }
      ob.transport = tr;
    } else if (net === 'grpc') {
      ob.transport = { type: 'grpc', service_name: m['grpc-opts.grpc-service-name'] || m['grpc-service-name'] || '' };
    } else if (net === 'httpupgrade') {
      const tr: Record<string, any> = { type: 'httpupgrade', path: m['ws-opts.path'] || m['httpupgrade-opts.path'] || '/' };
      const h = m['httpupgrade-opts.host'] || m['ws-headers.Host'] || '';
      if (h) tr.headers = { Host: h };
      ob.transport = tr;
    } else if (net === 'h2' || net === 'http') {
      const tr: Record<string, any> = { type: 'http', path: m['h2-opts.path'] || m['http-opts.path'] || '/' };
      const h = m['h2-opts.host'] || '';
      if (h) tr.host = h.replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).filter(Boolean);
      ob.transport = tr;
    }
  };

  if (typ === 'ss' || typ === 'shadowsocks') {
    const ob: Record<string, any> = { type: 'shadowsocks', tag: name, server: srv, server_port: port, method: m.cipher || 'aes-256-gcm', password: m.password || '' };
    if (m.plugin === 'obfs') {
      ob.plugin = 'obfs-local';
      ob.plugin_opts = `obfs=${m['plugin-opts.mode'] || 'tls'};obfs-host=${m['plugin-opts.host'] || 'www.bing.com'}`;
    }
    return ob;
  }
  if (typ === 'trojan') {
    const ob: Record<string, any> = { type: 'trojan', tag: name, server: srv, server_port: port, password: m.password || '', tls: buildTls(true, false) };
    applyTr(ob);
    return ob;
  }
  if (typ === 'hysteria2' || typ === 'hy2') {
    const ob: Record<string, any> = { type: 'hysteria2', tag: name, server: srv, server_port: port, password: m.password || '', tls: buildTls(true, true) };
    if (m.obfs && m.obfs !== 'none') ob.obfs = { type: m.obfs, password: m['obfs-password'] || '' };
    const hop = normalizePortSpec(m.ports || m.mport || null);
    if (hop) ob.server_ports = hop;
    return ob;
  }
  if (typ === 'hysteria') {
    return {
      type: 'hysteria', tag: name, server: srv, server_port: port,
      auth_str: m['auth-str'] || m.auth_str || '',
      up_mbps: parseInt(m.up || '50', 10) || 50,
      down_mbps: parseInt(m.down || '200', 10) || 200,
      tls: buildTls(true, true)
    };
  }
  if (typ === 'vless') {
    const tlsEn = (m.tls || '').toLowerCase() === 'true' || Boolean(m['reality-opts.public-key']);
    const ob: Record<string, any> = { type: 'vless', tag: name, server: srv, server_port: port, uuid: m.uuid || '', packet_encoding: 'xudp' };
    if (tlsEn) ob.tls = buildTls(true, false);
    if (m.flow) ob.flow = m.flow;
    applyTr(ob);
    return ob;
  }
  if (typ === 'vmess') {
    const ob: Record<string, any> = {
      type: 'vmess', tag: name, server: srv, server_port: port,
      uuid: m.uuid || '', security: m.cipher || 'auto', alter_id: Number(m.alterId) || 0
    };
    if ((m.tls || '').toLowerCase() === 'true') ob.tls = buildTls(true, false);
    applyTr(ob);
    return ob;
  }
  if (typ === 'anytls') {
    return { type: 'anytls', tag: name, server: srv, server_port: port, password: m.password || '', tls: buildTls(true, false) };
  }
  if (typ === 'tuic') {
    return {
      type: 'tuic', tag: name, server: srv, server_port: port,
      uuid: m.uuid || '', password: m.password || '',
      congestion_control: m['congestion-controller'] || 'bbr',
      udp_relay_mode: m['udp-relay-mode'] || 'native',
      tls: buildTls(true, true)
    };
  }
  if (typ === 'socks5') {
    const ob: Record<string, any> = { type: 'socks', tag: name, server: srv, server_port: port, version: '5' };
    if (m.username) ob.username = m.username;
    if (m.password) ob.password = m.password;
    return ob;
  }
  if (typ === 'http') {
    const ob: Record<string, any> = { type: 'http', tag: name, server: srv, server_port: port };
    if (m.username) ob.username = m.username;
    if (m.password) ob.password = m.password;
    if ((m.tls || '').toLowerCase() === 'true') ob.tls = buildTls(true, false);
    return ob;
  }
  if (typ === 'wireguard') {
    const ips = [m.ip ? (m.ip.includes('/') ? m.ip : `${m.ip}/32`) : '10.0.0.2/32'];
    if (m.ipv6) ips.push(m.ipv6.includes('/') ? m.ipv6 : `${m.ipv6}/128`);
    return {
      type: 'wireguard', tag: name, server: srv, server_port: port,
      local_address: ips,
      private_key: m['private-key'] || '',
      peer_public_key: m['public-key'] || '',
      mtu: Number(m.mtu) || 1408
    };
  }
  if (typ === 'ssh') {
    return { type: 'ssh', tag: name, server: srv, server_port: port, user: m.username || 'root', password: m.password || '' };
  }
  return null;
}

export function parseClashYamlProxies(yamlText: string): Record<string, any>[] {
  const lines = yamlText.replace(/\r\n/g, '\n').split('\n');
  let inP = false;
  const items: Array<Record<string, string>> = [];
  let cur: Record<string, string> | null = null;
  let subSection = '';

  const flush = () => {
    if (cur && Object.keys(cur).length > 0) items.push(cur);
    cur = null;
    subSection = '';
  };

  for (const rl of lines) {
    const t = rl.trim();
    if (!t || t.startsWith('#')) continue;
    const indent = rl.length - rl.trimStart().length;
    if (indent === 0 && !t.startsWith('-')) {
      if (t.startsWith('proxies:')) {
        inP = true;
        continue;
      }
      if (inP) break;
    }
    if (!inP) continue;
    if (t.startsWith('- {') && t.endsWith('}')) {
      flush();
      const map = splitInlineYamlMap(t.slice(3, -1));
      if (Object.keys(map).length > 0) items.push(map);
      continue;
    }
    let body = t;
    let effIndent = indent;
    if (body.startsWith('- ')) {
      flush();
      cur = {};
      body = body.slice(2).trim();
      effIndent = 2;
    }
    if (cur) {
      const idx = body.indexOf(':');
      if (idx > 0) {
        const k = body.slice(0, idx).trim();
        let v = body.slice(idx + 1).trim();
        if (v.startsWith('{') && v.endsWith('}')) {
          const nested = splitInlineYamlMap(v.slice(1, -1));
          const prefix = k === 'headers' && subSection === 'ws-opts' ? 'ws-headers' : k;
          for (const [nk, nv] of Object.entries(nested)) cur[`${prefix}.${nk}`] = nv;
          continue;
        }
        v = v.replace(/^["']|["']$/g, '');
        if (!v) {
          if (['ws-opts', 'grpc-opts', 'reality-opts', 'httpupgrade-opts', 'h2-opts', 'http-opts', 'plugin-opts', 'headers'].includes(k)) {
            subSection = k === 'headers' && subSection === 'ws-opts' ? 'ws-headers' : k;
          }
          continue;
        }
        if (effIndent <= 4 && subSection && !['path', 'Host', 'host', 'grpc-service-name', 'public-key', 'short-id', 'mode', 'max-early-data', 'early-data-header-name'].includes(k)) {
          subSection = '';
        }
        cur[subSection ? `${subSection}.${k}` : k] = v;
      }
    }
  }
  flush();

  const out: Record<string, any>[] = [];
  for (const it of items) {
    const ob = clashMapToSingBox(it);
    if (ob) out.push(ob);
  }
  return dedupOutbounds(out);
}

export function isXrayConfigObject(obj: any): boolean {
  if (!obj || typeof obj !== 'object') return false;
  if (obj.routing && Array.isArray(obj.routing.rules)) return true;
  if (Array.isArray(obj.outbounds) && obj.outbounds.some((o: any) => typeof o?.protocol === 'string')) return true;
  if (Array.isArray(obj.inbounds) && obj.inbounds.some((i: any) => typeof i?.protocol === 'string')) return true;
  return false;
}

export function parseXrayOutbounds(obj: any): Record<string, any>[] {
  const rawList: any[] = Array.isArray(obj?.outbounds) ? obj.outbounds : [];
  const out: Record<string, any>[] = [];

  for (const item of rawList) {
    const proto = String(item?.protocol || '').toLowerCase();
    if (!proto || ['freedom', 'blackhole', 'dns', 'loopback'].includes(proto)) continue;
    const tag = String(item.tag || proto);
    const st = item.streamSettings || {};
    const net = String(st.network || 'tcp').toLowerCase();
    const sec = String(st.security || 'none').toLowerCase();

    const buildTls = (defaultServer: string) => {
      if (sec === 'none') return undefined;
      const src = sec === 'reality' ? st.realitySettings : sec === 'xtls' ? st.xtlsSettings : st.tlsSettings;
      const t: Record<string, any> = {
        enabled: true,
        server_name: String(src?.serverName || defaultServer),
        insecure: Boolean(src?.allowInsecure)
      };
      if (Array.isArray(src?.alpn) && src.alpn.length) t.alpn = src.alpn;
      if (src?.fingerprint) t.utls = { enabled: true, fingerprint: String(src.fingerprint) };
      if (sec === 'reality') {
        t.reality = {
          enabled: true,
          public_key: String(src?.publicKey || ''),
          short_id: String(src?.shortId || '')
        };
      }
      return t;
    };

    const attachTransport = (ob: Record<string, any>) => {
      if (net === 'ws') {
        const ws = st.wsSettings || {};
        const tr: Record<string, any> = { type: 'ws', path: ws.path || '/' };
        const h = ws.headers?.Host || ws.host;
        if (h) tr.headers = { Host: String(h) };
        ob.transport = tr;
      } else if (net === 'grpc') {
        ob.transport = { type: 'grpc', service_name: String(st.grpcSettings?.serviceName || '') };
      } else if (net === 'httpupgrade') {
        const hu = st.httpupgradeSettings || {};
        ob.transport = { type: 'httpupgrade', path: hu.path || '/', ...(hu.host ? { headers: { Host: String(hu.host) } } : {}) };
      }
    };

    if (proto === 'vless' || proto === 'vmess') {
      const vn = item.settings?.vnext?.[0];
      if (!vn?.address || !vn?.port) continue;
      const usr = vn.users?.[0] || {};
      const ob: Record<string, any> = {
        type: proto,
        tag,
        server: String(vn.address),
        server_port: Number(vn.port),
        uuid: String(usr.id || '')
      };
      if (proto === 'vless') {
        ob.packet_encoding = 'xudp';
        if (usr.flow && !String(usr.flow).includes('splice')) ob.flow = String(usr.flow);
      } else {
        ob.security = String(usr.security || 'auto');
        ob.alter_id = Number(usr.alterId) || 0;
      }
      const tls = buildTls(String(vn.address));
      if (tls) ob.tls = tls;
      attachTransport(ob);
      out.push(ob);
    } else if (proto === 'trojan' || proto === 'shadowsocks' || proto === 'socks') {
      const srv = item.settings?.servers?.[0];
      if (!srv?.address || !srv?.port) continue;
      if (proto === 'trojan') {
        const ob: Record<string, any> = {
          type: 'trojan', tag, server: String(srv.address), server_port: Number(srv.port),
          password: String(srv.password || ''), tls: buildTls(String(srv.address)) || { enabled: true, server_name: String(srv.address) }
        };
        attachTransport(ob);
        out.push(ob);
      } else if (proto === 'shadowsocks') {
        out.push({
          type: 'shadowsocks', tag, server: String(srv.address), server_port: Number(srv.port),
          method: String(srv.method || 'aes-256-gcm'), password: String(srv.password || '')
        });
      } else {
        const u = srv.users?.[0];
        out.push({
          type: 'socks', tag, server: String(srv.address), server_port: Number(srv.port), version: '5',
          ...(u?.user ? { username: String(u.user), password: String(u.pass || '') } : {})
        });
      }
    }
  }
  return dedupOutbounds(out);
}

export function convertAnyInputToNodes(raw: string): { format: string; outbounds: Record<string, any>[]; failed: number } {
  const tr = raw.trim();
  if (!tr) return { format: 'empty', outbounds: [], failed: 0 };

  // Strip optional `# upload=...` subscription header
  const lines = tr.replace(/\r\n/g, '\n').split('\n');
  let startIdx = 0;
  while (startIdx < lines.length && (!lines[startIdx].trim() || lines[startIdx].trim().startsWith('#'))) startIdx++;
  const body = lines.slice(startIdx).join('\n').trim();

  if (body.startsWith('{') || body.startsWith('[')) {
    const parsed = parseJsonc<any>(body);
    if (parsed.data) {
      if (Array.isArray(parsed.data?.servers) && parsed.data.servers.some((x: any) => x?.server && x?.method && x?.password)) {
        const sipNodes = parsed.data.servers
          .filter((x: any) => x?.server && Number(x?.server_port) > 0 && x?.method)
          .map((x: any) => {
            const ob: Record<string, any> = {
              type: 'shadowsocks',
              tag: String(x.remarks || `ss-${x.server}`),
              server: String(x.server),
              server_port: Number(x.server_port),
              method: String(x.method),
              password: String(x.password || '')
            };
            if (x.plugin) {
              ob.plugin = x.plugin === 'simple-obfs' ? 'obfs-local' : String(x.plugin);
              if (x.plugin_opts) ob.plugin_opts = String(x.plugin_opts);
            }
            return ob;
          });
        if (sipNodes.length > 0) return { format: 'sip008-json', outbounds: dedupOutbounds(sipNodes), failed: 0 };
      }
      if (isXrayConfigObject(parsed.data)) {
        const xr = parseXrayOutbounds(parsed.data);
        if (xr.length > 0) return { format: 'xray-json', outbounds: xr, failed: 0 };
      }
      const list = Array.isArray(parsed.data)
        ? parsed.data
        : Array.isArray(parsed.data.outbounds)
          ? parsed.data.outbounds
          : [];
      const nodes = list.filter((o: any) => o && typeof o === 'object' && PROXY_OUTBOUND_TYPES.has(String(o.type || '').toLowerCase()));
      if (nodes.length > 0) return { format: 'sing-box-json', outbounds: dedupOutbounds(nodes), failed: 0 };
    }
  }

  if (tr.includes('proxies:')) {
    const clashNodes = parseClashYamlProxies(tr);
    if (clashNodes.length > 0) return { format: 'clash-yaml', outbounds: clashNodes, failed: 0 };
  }

  const parseUriLines = (txt: string) => {
    const outbounds: Record<string, any>[] = [];
    let failed = 0;
    for (const ln of txt.split(/\r?\n/)) {
      const s = ln.trim();
      if (!s || s.startsWith('#')) continue;
      const r = parseAnyShareLink(s);
      if (r.outbound) outbounds.push(r.outbound);
      else failed++;
    }
    return { outbounds: dedupOutbounds(outbounds), failed };
  };

  const direct = parseUriLines(tr);
  if (direct.outbounds.length > 0) return { format: 'share-links', ...direct };

  const dec = decodeBase64Utf8(tr);
  if (dec) {
    if (dec.includes('proxies:')) {
      const cy = parseClashYamlProxies(dec);
      if (cy.length > 0) return { format: 'base64-clash-yaml', outbounds: cy, failed: 0 };
    }
    const b64Res = parseUriLines(dec);
    if (b64Res.outbounds.length > 0) return { format: 'base64-links', ...b64Res };
  }

  return { format: 'unknown', outbounds: direct.outbounds, failed: direct.failed };
}

export function parseBulkShareLinks(raw: string): { outbounds: Record<string, any>[]; failed: number } {
  const res = convertAnyInputToNodes(raw);
  return { outbounds: res.outbounds, failed: res.failed };
}

export function parseClashProxyProviders(yamlText: string): Array<{ tag: string; url: string; interval?: string }> {
  const lines = yamlText.replace(/\r\n/g, '\n').split('\n');
  let inPP = false;
  const out: Array<{ tag: string; url: string; interval?: string }> = [];
  let curTag = '';
  let curUrl = '';
  let curInterval = '';

  const flush = () => {
    if (curTag) {
      out.push({ tag: curTag, url: curUrl, ...(curInterval ? { interval: curInterval } : {}) });
    }
    curTag = '';
    curUrl = '';
    curInterval = '';
  };

  for (const rl of lines) {
    const t = rl.trim();
    if (!t || t.startsWith('#')) continue;
    const indent = rl.length - rl.trimStart().length;
    if (indent === 0 && !t.startsWith('-')) {
      if (t.startsWith('proxy-providers:')) {
        inPP = true;
        continue;
      }
      if (inPP) break;
    }
    if (!inPP) continue;
    if (indent === 2 && t.endsWith(':') && !t.includes(' ')) {
      flush();
      curTag = t.slice(0, -1).trim();
      continue;
    }
    if (curTag && indent >= 4) {
      const idx = t.indexOf(':');
      if (idx > 0) {
        const k = t.slice(0, idx).trim();
        const v = t.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
        if (k === 'url') curUrl = v;
        else if (k === 'interval' && /^\d+$/.test(v)) curInterval = `${Math.max(1, Math.round(Number(v) / 60))}m`;
      }
    }
  }
  flush();
  return out;
}

export function buildSingBoxTemplateWithNodes(nodes: Record<string, any>[], sourceLabel: string): string {
  const tags = nodes.map((n) => String(n.tag));
  const doc = {
    $schema: 'https://sing-box.sagernet.org/schema.json',
    log: { level: 'warn', timestamp: true },
    experimental: {
      cache_file: { enabled: true, path: 'cache.db', store_fakeip: true, store_dns: true },
      clash_api: { default_mode: 'Rule', external_controller: '127.0.0.1:9090', secret: '', external_ui: 'zashboard' }
    },
    dns: {
      strategy: 'prefer_ipv4',
      servers: [
        {
          type: 'hosts',
          tag: 'hosts_fix',
          predefined: {
            'dns.alidns.com': ['223.5.5.5', '223.6.6.6'],
            'cloudflare-dns.com': ['104.16.248.249', '104.16.249.249']
          }
        },
        { type: 'quic', tag: 'alidns-quic', server: 'dns.alidns.com', domain_resolver: { server: 'hosts_fix', strategy: 'prefer_ipv4' } },
        { type: 'https', tag: 'cf-doh', detour: '📦 sing-box', server: 'cloudflare-dns.com', path: '/dns-query', domain_resolver: { server: 'hosts_fix', strategy: 'prefer_ipv4' } },
        { type: 'fakeip', tag: 'fakeip', inet4_range: '198.18.0.0/15' }
      ],
      rules: [
        { query_type: ['SVCB', 'HTTPS', 'PTR'], action: 'reject' },
        { clash_mode: 'Direct', server: 'alidns-quic' },
        { domain_suffix: ['.cn', '.xn--fiqs8s'], server: 'alidns-quic' },
        { rule_set: ['cn'], server: 'alidns-quic' },
        { query_type: ['AAAA'], action: 'predefined', rcode: 'NOERROR' },
        { server: 'fakeip' }
      ],
      final: 'cf-doh',
      reverse_mapping: true,
      optimistic: { enabled: true, timeout: '1h0m0s' }
    },
    inbounds: [
      {
        type: 'tun',
        tag: 'tun-in',
        mtu: 1400,
        address: ['10.8.0.1/24'],
        route_exclude_address: ['192.168.0.0/16', '172.16.0.0/12', '100.64.0.0/10', 'fd7a:115c:a1e0::/48'],
        auto_route: true,
        strict_route: false
      },
      { type: 'mixed', tag: 'mixed_in', listen: '127.0.0.1', listen_port: 7080 }
    ],
    outbounds: [
      { type: 'selector', tag: '📦 sing-box', outbounds: ['🟢 自动-测速', ...tags], interrupt_exist_connections: true },
      { type: 'urltest', tag: '🟢 自动-测速', outbounds: tags, url: 'https://www.gstatic.com/generate_204', interval: '10m', tolerance: 50 },
      { type: 'selector', tag: '🇨🇳 国内流量', outbounds: ['direct', '📦 sing-box'], default: 'direct' },
      { type: 'selector', tag: 'FINAL', outbounds: ['📦 sing-box', 'direct'], default: '📦 sing-box' },
      { type: 'direct', tag: 'direct', domain_resolver: { server: 'alidns-quic', strategy: 'prefer_ipv4' } },
      ...nodes
    ],
    route: {
      rules: [
        { action: 'sniff', timeout: '300ms' },
        { protocol: 'dns', action: 'hijack-dns' },
        { clash_mode: 'Direct', outbound: 'direct' },
        { clash_mode: 'Global', outbound: '📦 sing-box' },
        { domain_suffix: ['.cn', '.xn--fiqs8s'], outbound: '🇨🇳 国内流量' },
        { rule_set: ['private', 'cn', 'cnip'], outbound: '🇨🇳 国内流量' },
        { ip_cidr: ['198.18.0.0/15'], outbound: 'FINAL' },
        { ip_is_private: true, outbound: '🇨🇳 国内流量' }
      ],
      rule_set: [
        {
          type: 'remote',
          tag: 'private',
          url: 'https://cdn.jsdelivr.net/gh/DustinWin/ruleset_geodata@sing-box-ruleset/private.srs'
        },
        {
          type: 'remote',
          tag: 'cn',
          url: 'https://cdn.jsdelivr.net/gh/DustinWin/ruleset_geodata@sing-box-ruleset/cn.srs'
        },
        {
          type: 'remote',
          tag: 'cnip',
          url: 'https://cdn.jsdelivr.net/gh/DustinWin/ruleset_geodata@sing-box-ruleset/cnip.srs'
        }
      ],
      final: 'FINAL',
      auto_detect_interface: true,
      default_domain_resolver: { server: 'alidns-quic', strategy: 'prefer_ipv4' }
    }
  };
  return `// 由 ${sourceLabel} 自动转换生成（共 ${nodes.length} 个节点，可在「特性」页切换 Windows TUN / Android eBPF / TPROXY 入站）\n` + JSON.stringify(doc, null, 2) + '\n';
}

export function convertExternalConfigToSingBox(rawText: string, fileName = ''): {
  kind: 'sing-box' | 'converted' | 'invalid';
  format: string;
  nodeCount: number;
  content: string;
  error?: string;
} {
  const trimmed = rawText.trim();
  if (!trimmed) return { kind: 'invalid', format: 'empty', nodeCount: 0, content: '', error: '文件内容为空' };

  // Check if it is already a full sing-box JSON/JSONC config
  const nonComment = trimmed.replace(/^#.*$/m, '').trim();
  if (nonComment.startsWith('{')) {
    const parsed = parseJsonc<any>(trimmed);
    if (parsed.data && !isXrayConfigObject(parsed.data)) {
      const d = parsed.data;
      const isFullSingBox = Boolean(d.inbounds || d.route || d.dns || d.providers || d.outbound_providers || d.endpoints || d.services);
      if (isFullSingBox) {
        return { kind: 'sing-box', format: 'sing-box-jsonc', nodeCount: Array.isArray(d.outbounds) ? d.outbounds.length : 0, content: rawText };
      }
    }
  }

  // Otherwise try converting Clash/Mihomo YAML, Xray JSON, sing-box node-only JSON, Base64, or Share URIs
  const conv = convertAnyInputToNodes(trimmed);
  if (conv.outbounds.length > 0) {
    const label = fileName ? `${fileName} (${conv.format})` : conv.format;
    return {
      kind: 'converted',
      format: conv.format,
      nodeCount: conv.outbounds.length,
      content: buildSingBoxTemplateWithNodes(conv.outbounds, label)
    };
  }

  // Support Clash / Mihomo YAML configs that rely on proxy-providers (with or without inline proxies)
  if (/(?:^|\n)\s*(?:proxy-providers|proxy-groups|mixed-port|tproxy-port|redir-port)\s*:/m.test(trimmed)) {
    const pps = parseClashProxyProviders(trimmed);
    const validRemote = pps.filter((p) => /^https?:\/\//i.test(p.url));
    const label = fileName || 'Clash/Mihomo YAML';
    const baseTxt = buildSingBoxTemplateWithNodes([], label);
    const parsedBase = parseJsonc<any>(baseTxt).data;
    if (parsedBase) {
      if (validRemote.length > 0) {
        parsedBase.http_clients = [
          { tag: 'default', version: 2, detour: 'direct' },
          { tag: 'provider-dl', version: 2, detour: 'direct' }
        ];
        parsedBase.providers = validRemote.map((p) => ({
          type: 'remote',
          tag: p.tag,
          url: p.url,
          path: `./source/${p.tag}.json`,
          http_client: 'provider-dl',
          update_interval: p.interval || '12h'
        }));
        parsedBase.outbounds = [
          { type: 'selector', tag: '📦 sing-box', outbounds: ['🟢 自动-测速', 'direct'], use_all_providers: true, interrupt_exist_connections: true },
          { type: 'urltest', tag: '🟢 自动-测速', use_all_providers: true, exclude: '(?i)官网|剩余|到期|套餐|流量|重置|Expire|Traffic', url: 'https://www.gstatic.com/generate_204', interval: '10m', tolerance: 50 },
          { type: 'selector', tag: '🇨🇳 国内流量', outbounds: ['direct', '📦 sing-box'], default: 'direct' },
          { type: 'selector', tag: 'FINAL', outbounds: ['📦 sing-box', 'direct'], default: '📦 sing-box' },
          { type: 'direct', tag: 'direct', domain_resolver: { server: 'alidns-quic', strategy: 'prefer_ipv4' } }
        ];
        return {
          kind: 'converted',
          format: 'clash-provider-yaml',
          nodeCount: validRemote.length,
          content: `// 由 ${label} 自动转换生成（提取 ${validRemote.length} 个远程订阅源 providers）\n` + JSON.stringify(parsedBase, null, 2) + '\n'
        };
      }
      // Pure Clash/Mihomo skeleton template (empty proxy-providers URLs): keep valid direct fallback so sing-box check passes
      parsedBase.outbounds = [
        { type: 'selector', tag: '📦 sing-box', outbounds: ['direct'], interrupt_exist_connections: true },
        { type: 'selector', tag: '🇨🇳 国内流量', outbounds: ['direct', '📦 sing-box'], default: 'direct' },
        { type: 'selector', tag: 'FINAL', outbounds: ['📦 sing-box', 'direct'], default: '📦 sing-box' },
        { type: 'direct', tag: 'direct', domain_resolver: { server: 'alidns-quic', strategy: 'prefer_ipv4' } }
      ];
      return {
        kind: 'converted',
        format: 'clash-template-yaml',
        nodeCount: 0,
        content: `// 由 ${label} 模板转换生成（原文件未内嵌节点，可在「节点/订阅」页粘贴分享链接或添加订阅）\n` + JSON.stringify(parsedBase, null, 2) + '\n'
      };
    }
  }

  // Even if JSONC has syntax errors, let raw sing-box JSONC load into CodeTab so user can fix syntax
  if (fileName.toLowerCase().endsWith('.json') || fileName.toLowerCase().endsWith('.jsonc') || trimmed.startsWith('{')) {
    return { kind: 'sing-box', format: 'jsonc-draft', nodeCount: 0, content: rawText };
  }

  return {
    kind: 'invalid',
    format: 'unknown',
    nodeCount: 0,
    content: '',
    error: '未能识别该配置格式（支持 sing-box JSONC / Clash·Mihomo YAML / Xray JSON / Base64 / 分享链接 / box.zip）'
  };
}

function parseShellKVSimple(txt: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of txt.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^export\s+/, '');
    if (!line || line.startsWith('#') || line.startsWith(';') || line.startsWith('[')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    let v = line.slice(idx + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[k] = v;
  }
  return out;
}

/**
 * Pure Web API ZIP extractor for phone `box.zip` or config bundles (zero external dependencies).
 */
export async function extractZipWorkspace(buf: ArrayBuffer): Promise<{
  files: Record<string, string>;
  configFiles: string[];
  primaryConfig: string;
  box4: Box4ConfigInfo | null;
}> {
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);
  // Locate End of Central Directory (0x06054b50)
  let eocd = -1;
  const minPos = Math.max(0, u8.length - 65558);
  for (let i = u8.length - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('无效的 ZIP 压缩包');

  const totalEntries = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  const dec = new TextDecoder('utf-8', { fatal: false });
  const rawEntries: Array<{ name: string; method: number; compSize: number; uncompSize: number; localOffset: number }> = [];

  let ptr = cdOffset;
  for (let i = 0; i < totalEntries && ptr + 46 <= u8.length; i++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) break;
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const uncompSize = view.getUint32(ptr + 24, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localOffset = view.getUint32(ptr + 42, true);
    const name = dec.decode(u8.subarray(ptr + 46, ptr + 46 + nameLen)).replace(/\\/g, '/');
    ptr += 46 + nameLen + extraLen + commentLen;
    if (!name.endsWith('/') && uncompSize <= 4 * 1024 * 1024) {
      rawEntries.push({ name, method, compSize, uncompSize, localOffset });
    }
  }

  const shouldExtract = (n: string) => {
    const low = n.toLowerCase();
    if (low.includes('/dashboard/') || low.includes('/zashboard/') || low.includes('/webroot/') || low.includes('/ui/') || low.includes('/tailscale/')) {
      return false;
    }
    return (
      /\.(json|jsonc|yaml|yml|conf|config|ini)$/i.test(low) ||
      /config\.json[a-z0-9._-]*$/i.test(low)
    );
  };

  const readEntryText = async (e: typeof rawEntries[number]): Promise<string | null> => {
    if (e.localOffset + 30 > u8.length || view.getUint32(e.localOffset, true) !== 0x04034b50) return null;
    const nLen = view.getUint16(e.localOffset + 26, true);
    const xLen = view.getUint16(e.localOffset + 28, true);
    const dataStart = e.localOffset + 30 + nLen + xLen;
    const slice = u8.subarray(dataStart, dataStart + e.compSize);
    if (e.method === 0) return dec.decode(slice);
    if (e.method === 8 && typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      writer.write(slice);
      writer.close();
      const ab = await new Response(ds.readable).arrayBuffer();
      return dec.decode(new Uint8Array(ab));
    }
    return null;
  };

  const allTexts: Record<string, string> = {};
  for (const e of rawEntries) {
    if (!shouldExtract(e.name)) continue;
    const txt = await readEntryText(e).catch(() => null);
    if (txt !== null) allTexts[e.name] = txt;
  }

  // Detect prefix for sing-box workDir inside zip (e.g. `box/sing-box/`, `sing-box/`, or ``)
  let sbPrefix = '';
  for (const cand of ['box/sing-box/', 'sing-box/', 'box/']) {
    if (Object.keys(allTexts).some((k) => k === `${cand}config.json`)) {
      sbPrefix = cand;
      break;
    }
  }

  const files: Record<string, string> = {};
  const configFiles: string[] = [];
  for (const [fullKey, content] of Object.entries(allTexts)) {
    if (sbPrefix && fullKey.startsWith(sbPrefix)) {
      const rel = fullKey.slice(sbPrefix.length);
      files[rel] = content;
      if (!rel.includes('/') && !rel.startsWith('.')) {
        configFiles.push(rel);
      } else if (rel.startsWith('.editor-backups/') && rel.endsWith('.bak')) {
        files[rel] = content;
      }
    } else if (!sbPrefix) {
      files[fullKey] = content;
      if (!fullKey.includes('/') && /\.(json|jsonc|yaml|yml)$/i.test(fullKey)) configFiles.push(fullKey);
    }
  }

  // Parse box4 scripts/box.config & scripts/tproxy.conf if present in zip
  let box4: Box4ConfigInfo | null = null;
  const boxRootPrefix = sbPrefix.endsWith('sing-box/') ? sbPrefix.slice(0, -'sing-box/'.length) : '';
  const boxCfgTxt = allTexts[`${boxRootPrefix}scripts/box.config`];
  const tpCfgTxt = allTexts[`${boxRootPrefix}scripts/tproxy.conf`];
  const setIniTxt = allTexts[`${boxRootPrefix}settings.ini`];
  if (boxCfgTxt || tpCfgTxt || setIniTxt) {
    const kv = {
      ...(setIniTxt ? parseShellKVSimple(setIniTxt) : {}),
      ...(boxCfgTxt ? parseShellKVSimple(boxCfgTxt) : {}),
      ...(tpCfgTxt ? parseShellKVSimple(tpCfgTxt) : {})
    };
    const rawMode = kv.PROXY_MODE !== undefined ? Number(kv.PROXY_MODE) : null;
    const method = kv.proxy_method
      ? kv.proxy_method.toUpperCase()
      : rawMode === 2
        ? 'REDIRECT'
        : rawMode === 3
          ? 'CORE'
          : 'TPROXY';
    box4 = {
      variant: setIniTxt && !boxCfgTxt ? 'bfr' : 'box4magisk',
      configFile: tpCfgTxt ? `${boxRootPrefix}scripts/tproxy.conf` : `${boxRootPrefix}scripts/box.config`,
      binName: kv.bin_name || kv.BIN_NAME || 'sing-box',
      proxyMode: kv.APP_PROXY_MODE || kv.proxy_mode || 'blacklist',
      proxyMethod: method,
      rawProxyModeNum: rawMode,
      tproxyPort: Number(kv.tproxy_port || kv.PROXY_TCP_PORT) || null,
      redirPort: Number(kv.redir_port || kv.REDIR_PORT) || null,
      tunDevice: kv.tun_device || 'tun0',
      ipv6: kv.PROXY_IPV6 !== undefined ? kv.PROXY_IPV6 === '1' : kv.ipv6 !== undefined ? kv.ipv6 === 'true' || kv.ipv6 === '1' : null,
      raw: kv
    };
  }

  configFiles.sort((a, b) => (a === 'config.json' ? -1 : b === 'config.json' ? 1 : a.localeCompare(b)));
  const primaryConfig = configFiles[0] || Object.keys(files)[0] || 'config.json';
  return { files, configFiles, primaryConfig, box4 };
}
