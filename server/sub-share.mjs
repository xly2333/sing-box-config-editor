import { normalizePortSpec, parseLeadingInt } from './sub-clash.mjs';
import { list, parsePort, setAlpn, setTransport } from './sub-transport.mjs';

function safeDecode(s) {
  if (!s) return '';
  try { return decodeURIComponent(s); } catch { return s; }
}

export function decodeB64Loose(s) {
  const clean = String(s || '').trim().replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!clean || /[^A-Za-z0-9+/=]/.test(clean)) return null;
  const padded = clean.length % 4 ? clean + '='.repeat(4 - (clean.length % 4)) : clean;
  return Buffer.from(padded, 'base64').toString('utf8');
}

export function parseShareURI(line) {
  const t = String(line || '').trim();
  if (!t || t.startsWith('#')) return null;
  const low = t.toLowerCase();
  if (low.startsWith('vmess://')) {
    try {
      const [payload, fragment] = t.slice(8).split('#');
      const m = JSON.parse(decodeB64Loose(payload) || '');
      const server = String(m.add || ''), port = parsePort(m.port);
      if (!server || !port) return null;
      const ob = {
        type: 'vmess', tag: String(safeDecode(fragment) || m.ps || `vmess-${server}`), server, server_port: port,
        uuid: String(m.id || ''), security: String(m.scy || 'auto'), alter_id: Number(m.aid) || 0
      };
      const tlsFlag = String(m.tls ?? '').toLowerCase();
      if (tlsFlag === 'tls' || tlsFlag === 'true' || tlsFlag === '1') {
        ob.tls = { enabled: true, server_name: String(m.sni || m.host || server) };
        if (m.fp) ob.tls.utls = { enabled: true, fingerprint: String(m.fp) };
        if (['true', '1'].includes(String(m.allowInsecure || m.insecure || '').toLowerCase())) ob.tls.insecure = true;
      }
      if (ob.tls) setAlpn(ob.tls, m.alpn);
      setTransport(ob, m.net, m);
      return ob;
    } catch (e) { if (e instanceof RangeError) throw e; return null; }
  }
  if (low.startsWith('ss://')) {
    try {
      let rest = t.slice(5), tag = '', pluginRaw = '';
      const hi = rest.lastIndexOf('#');
      if (hi >= 0) { tag = safeDecode(rest.slice(hi + 1)); rest = rest.slice(0, hi); }
      const qi = rest.indexOf('?');
      if (qi >= 0) { pluginRaw = new URLSearchParams(rest.slice(qi + 1)).get('plugin') || ''; rest = rest.slice(0, qi); }
      const legacy = !rest.includes('@');
      const full = !legacy ? rest : (decodeB64Loose(rest) || '');
      const at = full.lastIndexOf('@');
      if (at <= 0) return null;
      let ui = full.slice(0, at);
      if (!legacy) {
        ui = safeDecode(ui);
        if (!ui.includes(':')) ui = decodeB64Loose(ui) || '';
      }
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
    let range;
    if (/^(hy2|hysteria2):\/\//i.test(rawNoFrag)) {
      rawNoFrag = rawNoFrag.replace(/:([\d]+(?:[-:,;]\d+)+)(?=[/?]|$)/, (_, spec) => {
        range = spec;
        return ':' + spec.match(/^\d+/)[0];
      });
    }
    const u = new URL(rawNoFrag);
    const proto = u.protocol.replace(/:$/, '').toLowerCase();
    const server = u.hostname.replace(/^\[|\]$/g, '');
    const defPort = proto === 'ssh' ? 22 : proto === 'http' ? 80 : proto.startsWith('socks') ? 1080 : 443;
    const port = parsePort(u.port || defPort);
    if (!server || !port) return null;
    const tag = safeDecode(rawFrag) || `${proto}-${server}`;
    const q = u.searchParams;
    const user = safeDecode(u.username || ''), pass = safeDecode(u.password || '');
    const authFull = u.password ? `${user}:${pass}` : user;
    const sni = q.get('sni') || q.get('peer') || server;
    const insec = q.get('insecure') === '1' || q.get('insecure') === 'true' || q.get('allowInsecure') === '1' || q.get('allow_insecure') === '1';
    const addTr = ob => setTransport(ob, q.get('type') || q.get('net'), Object.fromEntries(q));
    const alpn = list(q.get('alpn'));
    if (proto === 'hysteria2' || proto === 'hy2') {
      const ob = { type: 'hysteria2', tag, server, server_port: port, password: authFull || q.get('auth') || '', tls: { enabled: true, server_name: sni, alpn: alpn.length ? alpn : ['h3'], insecure: insec } };
      const hop = normalizePortSpec(q.get('mport') || q.get('ports') || range);
      if (range && !hop) return null;
      if (hop) ob.server_ports = hop;
      for (const dir of ['up', 'down']) {
        const value = Number(q.get(dir + 'mbps'));
        if (Number.isFinite(value) && value > 0) ob[dir + '_mbps'] = value;
      }
      if (q.get('obfs') && q.get('obfs') !== 'none') ob.obfs = { type: q.get('obfs'), password: q.get('obfs-password') || '' };
      return ob;
    }
    if (proto === 'hysteria') {
      return { type: 'hysteria', tag, server, server_port: port, auth_str: q.get('auth') || authFull, obfs: q.get('obfsParam') || q.get('obfs') || undefined, up_mbps: parseLeadingInt(q.get('upmbps')) || 50, down_mbps: parseLeadingInt(q.get('downmbps')) || 200, tls: { enabled: true, server_name: sni, alpn: alpn.length ? alpn : ['h3'], insecure: insec } };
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
      if (tlsObj.enabled) ob.tls = setAlpn(tlsObj, alpn);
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
      const ob = { type: 'trojan', tag, server, server_port: port, password: authFull, tls: setAlpn(tlsObj, alpn) };
      addTr(ob); return ob;
    }
    if (proto === 'anytls') {
      const tlsObj = { enabled: true, server_name: sni, insecure: insec };
      if (q.get('fp')) tlsObj.utls = { enabled: true, fingerprint: q.get('fp') };
      return { type: 'anytls', tag, server, server_port: port, password: authFull, tls: setAlpn(tlsObj, alpn) };
    }
    if (proto === 'tuic') {
      return { type: 'tuic', tag, server, server_port: port, uuid: user, password: pass || q.get('password') || '', congestion_control: q.get('congestion_control') || 'bbr', udp_relay_mode: q.get('udp_relay_mode') || 'native', tls: { enabled: true, server_name: sni, alpn: alpn.length ? alpn : ['h3'], insecure: insec } };
    }
    if (proto === 'wireguard' || proto === 'wg') {
      const addrs = (q.get('address') || q.get('ip') || '10.0.0.2/32').split(',').map((a) => a.trim()).filter(Boolean).map((a) => (a.includes('/') ? a : `${a}/${a.includes(':') ? 128 : 32}`));
      const ob = { type: 'wireguard', tag, server, server_port: port, local_address: addrs, private_key: user || q.get('privateKey') || q.get('private_key') || '', peer_public_key: q.get('publicKey') || q.get('public_key') || '', mtu: Number(q.get('mtu')) || 1408 };
      const psk = q.get('presharedKey') || q.get('pre_shared_key');
      if (psk) ob.pre_shared_key = psk;
      if (q.has('reserved')) {
        const nums = q.get('reserved').split(',').map(n => n.trim());
        if (nums.length !== 3 || nums.some(n => !/^\d+$/.test(n) || Number(n) > 255)) return null;
        ob.reserved = nums.map(Number);
      }
      return ob;
    }
    if ((proto === 'http' || proto === 'https') && (user || rawFrag || u.port || /:\d+(?:\/|$)/.test(rawNoFrag))) {
      const ob = { type: 'http', tag, server, server_port: port };
      if (user) ob.username = user;
      if (pass) ob.password = pass;
      if (proto === 'https') ob.tls = setAlpn({ enabled: true, server_name: sni, insecure: insec }, alpn);
      return ob;
    }
    if (proto === 'socks' || proto === 'socks5' || proto === 'socks5h') {
      const ob = { type: 'socks', tag, server, server_port: port, version: '5' };
      if (user) ob.username = user; if (pass) ob.password = pass; return ob;
    }
    if (proto === 'ssh') {
      const ob = { type: 'ssh', tag, server, server_port: port, user: user || 'root' };
      if (pass) ob.password = pass; return ob;
    }
  } catch (e) { if (e instanceof RangeError) throw e; }
  return null;
}
