import { stripJsoncComments } from './fs-utils.mjs';
import { normalizePortSpec, parseClashYAMLProxies, parseLeadingInt } from './sub-clash.mjs';

const PROXY_TYPES = new Set([
  'vless', 'vmess', 'trojan', 'shadowsocks', 'shadowsocksr',
  'hysteria', 'hysteria2', 'tuic', 'anytls', 'wireguard',
  'ssh', 'socks', 'http', 'shadowtls', 'tor', 'naive'
]);

function safeDecode(s) {
  if (!s) return '';
  try { return decodeURIComponent(s); } catch { return s; }
}

function decodeB64Loose(s) {
  const clean = String(s || '').trim().replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!clean || /[^A-Za-z0-9+/=]/.test(clean)) return null;
  const padded = clean.length % 4 ? clean + '='.repeat(4 - (clean.length % 4)) : clean;
  return Buffer.from(padded, 'base64').toString('utf8');
}

export function parseUserinfoHeader(h) {
  if (!h || !h.trim()) return null;
  const res = {};
  for (const seg of h.split(';')) {
    const [k, v] = seg.split('=');
    if (k && v !== undefined && /^\d+$/.test(v.trim())) {
      res[k.trim().toLowerCase()] = Number(v.trim());
    }
  }
  return Object.keys(res).length ? res : null;
}

function dedupOutboundTags(obs) {
  const used = new Set();
  for (const ob of obs) {
    const base = String(ob.tag || '').trim() || 'node';
    let cand = base;
    for (let n = 2; used.has(cand); n++) cand = `${base} #${n}`;
    used.add(cand);
    ob.tag = cand;
  }
  return obs;
}

function parseShareURI(line) {
  const t = String(line || '').trim();
  if (!t || t.startsWith('#')) return null;
  const low = t.toLowerCase();
  if (low.startsWith('vmess://')) {
    try {
      const m = JSON.parse(decodeB64Loose(t.slice(8)) || '');
      const server = String(m.add || ''), port = Number(m.port) || 0;
      if (!server || !port) return null;
      const ob = {
        type: 'vmess', tag: String(m.ps || `vmess-${server}`), server, server_port: port,
        uuid: String(m.id || ''), security: String(m.scy || 'auto'), alter_id: Number(m.aid) || 0
      };
      const tlsFlag = String(m.tls ?? '').toLowerCase();
      if (tlsFlag === 'tls' || tlsFlag === 'true' || tlsFlag === '1') {
        ob.tls = { enabled: true, server_name: String(m.sni || m.host || server) };
        if (m.fp) ob.tls.utls = { enabled: true, fingerprint: String(m.fp) };
        if (['true', '1'].includes(String(m.allowInsecure || m.insecure || '').toLowerCase())) ob.tls.insecure = true;
      }
      const trNet = String(m.net || '').toLowerCase();
      if (trNet === 'ws') ob.transport = { type: 'ws', path: String(m.path || '/'), ...(m.host ? { headers: { Host: String(m.host) } } : {}) };
      else if (trNet === 'grpc') ob.transport = { type: 'grpc', service_name: String(m.path || m.serviceName || '') };
      else if (trNet === 'httpupgrade') ob.transport = { type: 'httpupgrade', path: String(m.path || '/'), ...(m.host ? { headers: { Host: String(m.host) } } : {}) };
      return ob;
    } catch { return null; }
  }
  if (low.startsWith('ss://')) {
    try {
      let rest = t.slice(5), tag = '', pluginRaw = '';
      const hi = rest.lastIndexOf('#');
      if (hi >= 0) { tag = safeDecode(rest.slice(hi + 1)); rest = rest.slice(0, hi); }
      const qi = rest.indexOf('?');
      if (qi >= 0) { pluginRaw = new URLSearchParams(rest.slice(qi + 1)).get('plugin') || ''; rest = rest.slice(0, qi); }
      const full = rest.includes('@') ? rest : (decodeB64Loose(rest) || '');
      const at = full.lastIndexOf('@');
      if (at <= 0) return null;
      let ui = full.slice(0, at);
      const decUi = safeDecode(ui);
      if (decUi.includes(':')) ui = decUi;
      else if (!ui.includes(':')) ui = decodeB64Loose(ui) || '';
      const ci = ui.indexOf(':');
      const u = new URL('ss://' + full.slice(at + 1));
      const server = u.hostname.replace(/^\[|\]$/g, ''), port = Number(u.port);
      if (!server || !port || ci <= 0) return null;
      const ob = { type: 'shadowsocks', tag: tag || `ss-${server}`, server, server_port: port, method: ui.slice(0, ci), password: ui.slice(ci + 1) };
      if (pluginRaw) {
        const semi = pluginRaw.indexOf(';');
        const rawPl = (semi >= 0 ? pluginRaw.slice(0, semi) : pluginRaw).trim();
        const opts = semi >= 0 ? pluginRaw.slice(semi + 1).trim() : '';
        if (rawPl) { ob.plugin = rawPl === 'simple-obfs' ? 'obfs-local' : rawPl; if (opts) ob.plugin_opts = opts; }
      }
      return ob;
    } catch { return null; }
  }
  try {
    let rawNoFrag = t, rawFrag = '';
    const hi = t.lastIndexOf('#');
    if (hi >= 0) { rawFrag = t.slice(hi + 1); rawNoFrag = t.slice(0, hi); }
    const u = new URL(rawNoFrag);
    const proto = u.protocol.replace(/:$/, '').toLowerCase();
    const server = u.hostname.replace(/^\[|\]$/g, '');
    const defPort = proto === 'ssh' ? 22 : proto === 'http' ? 80 : proto.startsWith('socks') ? 1080 : 443;
    const port = Number(u.port) || defPort;
    const tag = safeDecode(rawFrag) || `${proto}-${server}`;
    const q = u.searchParams;
    const user = safeDecode(u.username || ''), pass = safeDecode(u.password || '');
    const authFull = u.password ? `${user}:${pass}` : user;
    const sni = q.get('sni') || q.get('peer') || server;
    const insec = q.get('insecure') === '1' || q.get('insecure') === 'true' || q.get('allowInsecure') === '1' || q.get('allow_insecure') === '1';
    const addTr = (ob) => {
      const tr = (q.get('type') || q.get('net') || '').toLowerCase();
      if (tr === 'ws' || tr === 'httpupgrade' || tr === 'xhttp' || tr === 'splithttp') {
        ob.transport = { type: tr === 'ws' ? 'ws' : 'httpupgrade', path: q.get('path') || '/', ...(q.get('host') ? { headers: { Host: q.get('host') } } : {}) };
      } else if (tr === 'grpc') ob.transport = { type: 'grpc', service_name: q.get('serviceName') || q.get('service_name') || '' };
      else if (tr === 'h2' || tr === 'http') {
        const host = q.get('host');
        ob.transport = { type: 'http', path: q.get('path') || '/', ...(host ? { host: host.split(',') } : {}) };
      }
    };
    if (proto === 'hysteria2' || proto === 'hy2') {
      const ob = { type: 'hysteria2', tag, server, server_port: port, password: authFull || q.get('auth') || '', tls: { enabled: true, server_name: sni, alpn: ['h3'], insecure: insec } };
      const hop = normalizePortSpec(q.get('mport') || q.get('ports'));
      if (hop) ob.server_ports = hop;
      if (q.get('obfs') && q.get('obfs') !== 'none') ob.obfs = { type: q.get('obfs'), password: q.get('obfs-password') || '' };
      return ob;
    }
    if (proto === 'hysteria') {
      return { type: 'hysteria', tag, server, server_port: port, auth_str: q.get('auth') || authFull, up_mbps: parseLeadingInt(q.get('upmbps')) || 50, down_mbps: parseLeadingInt(q.get('downmbps')) || 200, tls: { enabled: true, server_name: sni, alpn: ['h3'], insecure: insec } };
    }
    if (proto === 'vless') {
      const sec = (q.get('security') || (q.get('pbk') ? 'reality' : port === 80 ? 'none' : 'tls')).toLowerCase();
      const tlsObj = { enabled: sec !== 'none', server_name: sni };
      if (insec) tlsObj.insecure = true;
      if (q.get('fp')) tlsObj.utls = { enabled: true, fingerprint: q.get('fp') };
      if (sec === 'reality' || q.get('pbk')) {
        tlsObj.enabled = true;
        tlsObj.reality = { enabled: true, public_key: q.get('pbk') || '', short_id: q.get('sid') || '' };
        if (!tlsObj.utls) tlsObj.utls = { enabled: true, fingerprint: 'chrome' };
      }
      const ob = { type: 'vless', tag, server, server_port: port, uuid: user, packet_encoding: q.get('packetEncoding') || 'xudp' };
      if (tlsObj.enabled) ob.tls = tlsObj;
      if (q.get('flow')) ob.flow = q.get('flow');
      addTr(ob); return ob;
    }
    if (proto === 'trojan') {
      const tlsObj = { enabled: true, server_name: sni, insecure: insec };
      if (q.get('fp')) tlsObj.utls = { enabled: true, fingerprint: q.get('fp') };
      if (q.get('security') === 'reality' || q.get('pbk')) {
        tlsObj.reality = { enabled: true, public_key: q.get('pbk') || '', short_id: q.get('sid') || '' };
        if (!tlsObj.utls) tlsObj.utls = { enabled: true, fingerprint: 'chrome' };
      }
      const ob = { type: 'trojan', tag, server, server_port: port, password: authFull, tls: tlsObj };
      addTr(ob); return ob;
    }
    if (proto === 'anytls') {
      const tlsObj = { enabled: true, server_name: sni, insecure: insec };
      if (q.get('fp')) tlsObj.utls = { enabled: true, fingerprint: q.get('fp') };
      return { type: 'anytls', tag, server, server_port: port, password: authFull, tls: tlsObj };
    }
    if (proto === 'tuic') {
      const alpn = (q.get('alpn') || '').split(',').map((s) => s.trim()).filter(Boolean);
      return { type: 'tuic', tag, server, server_port: port, uuid: user, password: pass || q.get('password') || '', congestion_control: q.get('congestion_control') || 'bbr', udp_relay_mode: q.get('udp_relay_mode') || 'native', tls: { enabled: true, server_name: sni, alpn: alpn.length ? alpn : ['h3'], insecure: insec } };
    }
    if (proto === 'wireguard' || proto === 'wg') {
      const addrs = (q.get('address') || q.get('ip') || '10.0.0.2/32').split(',').map((a) => a.trim()).filter(Boolean).map((a) => (a.includes('/') ? a : `${a}/${a.includes(':') ? 128 : 32}`));
      return { type: 'wireguard', tag, server, server_port: port, local_address: addrs, private_key: user || q.get('privateKey') || q.get('private_key') || '', peer_public_key: q.get('publicKey') || q.get('public_key') || '', mtu: Number(q.get('mtu')) || 1408 };
    }
    if (proto === 'socks' || proto === 'socks5' || proto === 'socks5h') {
      const ob = { type: 'socks', tag, server, server_port: port, version: '5' };
      if (user) ob.username = user; if (pass) ob.password = pass; return ob;
    }
    if (proto === 'ssh') {
      const ob = { type: 'ssh', tag, server, server_port: port, user: user || 'root' };
      if (pass) ob.password = pass; return ob;
    }
  } catch { /* ignore */ }
  return null;
}

function applyXrayTransport(ob, st) {
  const netType = String(st?.network || '').toLowerCase();
  if (netType === 'ws') {
    const ws = st.wsSettings || {}, h = ws.headers?.Host || ws.host || '';
    ob.transport = { type: 'ws', path: ws.path || '/', ...(h ? { headers: { Host: h } } : {}) };
  } else if (netType === 'grpc') ob.transport = { type: 'grpc', service_name: st.grpcSettings?.serviceName || '' };
  else if (['httpupgrade', 'xhttp', 'splithttp'].includes(netType)) {
    const hs = st.httpupgradeSettings || st.xhttpSettings || {};
    ob.transport = { type: 'httpupgrade', path: hs.path || '/', ...(hs.host ? { headers: { Host: hs.host } } : {}) };
  } else if (netType === 'h2' || netType === 'http') {
    const hs = st.httpSettings || {};
    ob.transport = { type: 'http', path: hs.path || '/', ...(Array.isArray(hs.host) && hs.host.length ? { host: hs.host } : {}) };
  }
}

function parseXrayJSON(obj) {
  if (!Array.isArray(obj?.outbounds) || !obj.outbounds.some((o) => typeof o?.protocol === 'string')) return [];
  const out = [];
  for (const item of obj.outbounds) {
    const proto = String(item?.protocol || '').toLowerCase();
    if (!proto || ['freedom', 'blackhole', 'dns', 'loopback'].includes(proto)) continue;
    const tag = String(item.tag || proto), st = item.streamSettings || {}, sec = String(st.security || 'none').toLowerCase();
    const buildTls = (defHost) => {
      if (sec === 'none') return undefined;
      const src = sec === 'reality' ? st.realitySettings : sec === 'xtls' ? st.xtlsSettings : st.tlsSettings;
      const t = { enabled: true, server_name: String(src?.serverName || defHost), insecure: Boolean(src?.allowInsecure) };
      if (src?.fingerprint) t.utls = { enabled: true, fingerprint: String(src.fingerprint) };
      if (sec === 'reality') {
        t.reality = { enabled: true, public_key: String(src?.publicKey || ''), short_id: String(src?.shortId || '') };
        if (!t.utls) t.utls = { enabled: true, fingerprint: 'chrome' };
      }
      return t;
    };
    if (proto === 'vless' || proto === 'vmess') {
      for (const vn of item.settings?.vnext || []) {
        if (!vn?.address || !vn?.port) continue;
        const usr = vn.users?.[0] || {};
        const ob = { type: proto, tag, server: String(vn.address), server_port: Number(vn.port), uuid: String(usr.id || '') };
        if (proto === 'vless') { ob.packet_encoding = 'xudp'; if (usr.flow && !String(usr.flow).includes('splice')) ob.flow = String(usr.flow); }
        else { ob.security = String(usr.security || 'auto'); ob.alter_id = Number(usr.alterId) || 0; }
        const t = buildTls(String(vn.address)); if (t) ob.tls = t;
        applyXrayTransport(ob, st); out.push(ob);
      }
    } else if (proto === 'trojan' || proto === 'shadowsocks') {
      for (const srv of item.settings?.servers || []) {
        if (!srv?.address || !srv?.port) continue;
        if (proto === 'trojan') {
          const ob = { type: 'trojan', tag, server: String(srv.address), server_port: Number(srv.port), password: String(srv.password || ''), tls: buildTls(String(srv.address)) || { enabled: true, server_name: String(srv.address) } };
          applyXrayTransport(ob, st); out.push(ob);
        } else {
          out.push({ type: 'shadowsocks', tag, server: String(srv.address), server_port: Number(srv.port), method: String(srv.method || 'aes-256-gcm'), password: String(srv.password || '') });
        }
      }
    }
  }
  return out;
}

export function convertSubBody(rawText) {
  const tr = String(rawText || '').replace(/^\uFEFF/, '').trim();
  const lines = tr.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && (!lines[i].trim() || lines[i].trim().startsWith('#') || lines[i].trim().startsWith('//'))) i++;
  const nc = lines.slice(i).join('\n').trim();
  if (nc.startsWith('{') || nc.startsWith('[')) {
    try {
      const o = JSON.parse(stripJsoncComments(nc));
      if (Array.isArray(o)) {
        const nodes = o.filter((x) => PROXY_TYPES.has(String(x?.type || '').toLowerCase()));
        if (nodes.length) return { format: 'sing-box-array', obs: dedupOutboundTags(nodes) };
      } else if (o && typeof o === 'object') {
        if (Array.isArray(o.servers)) {
          const sip = o.servers.filter((x) => x?.server && Number(x?.server_port) > 0 && x?.method).map((x) => ({
            type: 'shadowsocks', tag: String(x.remarks || `ss-${x.server}`), server: String(x.server),
            server_port: Number(x.server_port), method: String(x.method), password: String(x.password || ''),
            ...(x.plugin ? { plugin: x.plugin === 'simple-obfs' ? 'obfs-local' : String(x.plugin), ...(x.plugin_opts ? { plugin_opts: String(x.plugin_opts) } : {}) } : {})
          }));
          if (sip.length) return { format: 'sip008-json', obs: dedupOutboundTags(sip) };
        }
        const xr = parseXrayJSON(o);
        if (xr.length) return { format: 'xray-json', obs: dedupOutboundTags(xr) };
        if (Array.isArray(o.outbounds)) {
          const nodes = o.outbounds.filter((x) => PROXY_TYPES.has(String(x?.type || '').toLowerCase()));
          if (nodes.length) return { format: 'sing-box-json', obs: dedupOutboundTags(nodes) };
        }
      }
    } catch { /* ignore */ }
  }
  if (tr.includes('proxies:')) {
    const obs = parseClashYAMLProxies(tr);
    if (obs.length) return { format: 'clash-yaml', obs: dedupOutboundTags(obs) };
  }
  const parseLines = (s) => String(s || '').split(/\r?\n/).map(parseShareURI).filter(Boolean);
  const direct = parseLines(tr);
  if (direct.length) return { format: 'share-links', obs: dedupOutboundTags(direct) };
  const dec = decodeB64Loose(tr);
  if (dec) {
    const cleanDec = dec.replace(/^\uFEFF/, '');
    if (cleanDec.includes('proxies:')) {
      const cy = parseClashYAMLProxies(cleanDec);
      if (cy.length) return { format: 'base64-clash-yaml', obs: dedupOutboundTags(cy) };
    }
    const b64Obs = parseLines(cleanDec);
    if (b64Obs.length) return { format: 'base64-links', obs: dedupOutboundTags(b64Obs) };
  }
  return { format: 'unknown', obs: [] };
}
