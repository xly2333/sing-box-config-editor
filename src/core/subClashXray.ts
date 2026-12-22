import { applyWsEarlyData, dedupOutbounds, normalizePortSpec } from './subShareUri';

function stripUnquotedYamlComment(val: string): string {
  let inQ = '';
  for (let i = 0; i < val.length; i++) {
    const ch = val[i];
    if (inQ) {
      if (ch === inQ && (inQ === "'" || val[i - 1] !== '\\')) inQ = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQ = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(val[i - 1]))) {
      return val.slice(0, i).trim();
    }
  }
  return val.trim();
}

function unquoteYamlScalar(raw: string): string {
  const v = stripUnquotedYamlComment(raw);
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    const inner = v.slice(1, -1);
    return v[0] === '"' ? inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\') : inner;
  }
  return v;
}

function splitInlineYamlMap(body: string, parentPrefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  let depth = 0;
  let inQuote = '';
  let start = 0;

  const pushSeg = (seg: string) => {
    const idx = seg.indexOf(':');
    if (idx <= 0) return;
    const k = seg.slice(0, idx).trim().replace(/^["']|["']$/g, '');
    const rawV = stripUnquotedYamlComment(seg.slice(idx + 1).trim());
    if (!k) return;
    if (rawV.startsWith('{') && rawV.endsWith('}')) {
      const nextPrefix = k === 'headers' && parentPrefix === 'ws-opts' ? 'ws-headers' : parentPrefix ? `${parentPrefix}.${k}` : k;
      Object.assign(out, splitInlineYamlMap(rawV.slice(1, -1), nextPrefix));
      return;
    }
    const v = unquoteYamlScalar(rawV);
    out[parentPrefix ? `${parentPrefix}.${k}` : k] = v;
  };

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (inQuote) {
      if (ch === inQuote && (inQuote === "'" || body[i - 1] !== '\\')) inQuote = '';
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
      if (!t.utls) t.utls = { enabled: true, fingerprint: 'chrome' };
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
    const parseBw = (s: string | undefined, fb: number) => {
      const hit = /^\s*(\d+)/.exec(s || '');
      return hit ? Number(hit[1]) || fb : fb;
    };
    return {
      type: 'hysteria', tag: name, server: srv, server_port: port,
      auth_str: m['auth-str'] || m.auth_str || '',
      up_mbps: parseBw(m.up, 50),
      down_mbps: parseBw(m.down, 200),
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
  let listKey = '';
  let listIndent = 0;

  const flush = () => {
    if (cur && Object.keys(cur).length > 0) items.push(cur);
    cur = null;
    subSection = '';
    listKey = '';
    listIndent = 0;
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
    if (t.startsWith('- {') && stripUnquotedYamlComment(t).endsWith('}')) {
      flush();
      const cleaned = stripUnquotedYamlComment(t);
      const map = splitInlineYamlMap(cleaned.slice(3, -1));
      if (Object.keys(map).length > 0) items.push(map);
      continue;
    }
    // Block list items under keys like `alpn:` or `h2-opts.host:`
    if (cur && listKey && t.startsWith('- ') && indent > listIndent) {
      const val = unquoteYamlScalar(t.slice(2).trim());
      if (val) cur[listKey] = cur[listKey] ? `${cur[listKey]},${val}` : val;
      continue;
    }
    let body = t;
    let effIndent = indent;
    if (body.startsWith('- ')) {
      flush();
      cur = {};
      body = body.slice(2).trim();
      effIndent = 2;
    } else if (listKey && indent <= listIndent) {
      listKey = '';
    }
    if (cur) {
      const idx = body.indexOf(':');
      if (idx > 0) {
        const k = body.slice(0, idx).trim();
        const rawV = stripUnquotedYamlComment(body.slice(idx + 1).trim());
        if (rawV.startsWith('{') && rawV.endsWith('}')) {
          const prefix = k === 'headers' && subSection === 'ws-opts' ? 'ws-headers' : k;
          Object.assign(cur, splitInlineYamlMap(rawV.slice(1, -1), prefix));
          continue;
        }
        const v = unquoteYamlScalar(rawV);
        if (!v) {
          if (['ws-opts', 'grpc-opts', 'reality-opts', 'httpupgrade-opts', 'h2-opts', 'http-opts', 'plugin-opts', 'headers'].includes(k)) {
            subSection = k === 'headers' && subSection === 'ws-opts' ? 'ws-headers' : k;
            listKey = '';
          } else if (k === 'alpn' || (k === 'host' && (subSection === 'h2-opts' || subSection === 'http-opts'))) {
            listKey = subSection && k !== 'alpn' ? `${subSection}.${k}` : k;
            listIndent = effIndent;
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
    const baseTag = String(item.tag || proto);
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
        if (!t.utls) t.utls = { enabled: true, fingerprint: 'chrome' };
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
        const tr: Record<string, any> = { type: 'ws' };
        applyWsEarlyData(tr, String(ws.path || '/'));
        const h = ws.headers?.Host || ws.host;
        if (h) tr.headers = { Host: String(h) };
        ob.transport = tr;
      } else if (net === 'grpc') {
        ob.transport = { type: 'grpc', service_name: String(st.grpcSettings?.serviceName || '') };
      } else if (net === 'httpupgrade' || net === 'xhttp' || net === 'splithttp') {
        const hu = st.httpupgradeSettings || st.xhttpSettings || st.splithttpSettings || {};
        ob.transport = { type: 'httpupgrade', path: hu.path || '/', ...(hu.host ? { headers: { Host: String(hu.host) } } : {}) };
      } else if (net === 'h2' || net === 'http') {
        const hs = st.httpSettings || {};
        const tr: Record<string, any> = { type: 'http', path: hs.path || '/' };
        if (Array.isArray(hs.host) && hs.host.length) tr.host = hs.host.map(String);
        ob.transport = tr;
      } else if (net === 'quic') {
        ob.transport = { type: 'quic' };
      }
    };

    if (proto === 'vless' || proto === 'vmess') {
      const vnexts: any[] = Array.isArray(item.settings?.vnext) ? item.settings.vnext : [];
      vnexts.forEach((vn, idx) => {
        if (!vn?.address || !vn?.port) return;
        const usr = vn.users?.[0] || {};
        const tag = vnexts.length > 1 ? `${baseTag}-${idx + 1}` : baseTag;
        const ob: Record<string, any> = {
          type: proto, tag, server: String(vn.address), server_port: Number(vn.port), uuid: String(usr.id || '')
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
      });
    } else if (proto === 'trojan' || proto === 'shadowsocks' || proto === 'socks') {
      const srvs: any[] = Array.isArray(item.settings?.servers) ? item.settings.servers : [];
      srvs.forEach((srv, idx) => {
        if (!srv?.address || !srv?.port) return;
        const tag = srvs.length > 1 ? `${baseTag}-${idx + 1}` : baseTag;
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
      });
    }
  }
  return dedupOutbounds(out);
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
        const v = unquoteYamlScalar(t.slice(idx + 1).trim());
        if (k === 'url') curUrl = v;
        else if (k === 'interval' && /^\d+$/.test(v)) curInterval = `${Math.max(1, Math.round(Number(v) / 60))}m`;
      }
    }
  }
  flush();
  return out;
}
