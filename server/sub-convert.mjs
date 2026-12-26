import { normalizeLF, stripJsoncComments } from './fs-utils.mjs';
import { parseClashYAMLProxies } from './sub-clash.mjs';
import { decodeB64Loose, parseShareURI } from './sub-share.mjs';
import { parsePort, setAlpn, setTransport } from './sub-transport.mjs';

const PROXY_TYPES = new Set([
  'vless', 'vmess', 'trojan', 'shadowsocks', 'shadowsocksr',
  'hysteria', 'hysteria2', 'tuic', 'anytls', 'wireguard',
  'ssh', 'socks', 'http', 'shadowtls', 'tor', 'naive'
]);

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
  const used = new Set(), next = new Map();
  for (const ob of obs) {
    const base = String(ob.tag || '').trim() || ob.type || 'node';
    let tag = base, n = next.get(base) || 2;
    while (used.has(tag)) tag = `${base} #${n++}`;
    next.set(base, n);
    used.add(tag);
    ob.tag = tag;
  }
  return obs;
}

function xrayServer(item, server, tag, type) {
  const port = parsePort(server?.port);
  if (!port || typeof server.address !== 'string' || !server.address.trim()) return null;
  const stream = item.streamSettings || {};
  const sec = String(stream.security || 'none').toLowerCase();
  const ob = { type, tag, server: server.address, server_port: port };
  const user = server.users?.[0] || {};
  if (type === 'vless' || type === 'vmess') {
    ob.uuid = String(user.id || '');
    if (type === 'vless') {
      ob.packet_encoding = 'xudp';
      if (user.flow && !String(user.flow).includes('splice')) ob.flow = String(user.flow);
    } else {
      ob.security = String(user.security || 'auto');
      ob.alter_id = Number(user.alterId) || 0;
    }
  } else if (type === 'trojan' || type === 'shadowsocks') {
    ob.password = String(server.password || '');
    if (type === 'shadowsocks') ob.method = String(server.method || 'aes-256-gcm');
  } else if (type === 'socks' || type === 'http') {
    if (type === 'socks') ob.version = '5';
    if (user.user) ob.username = user.user;
    if (user.pass) ob.password = user.pass;
  } else return null;

  if (sec !== 'none' || (type === 'trojan' && !stream.security)) {
    const src = stream[sec + 'Settings'] || stream.tlsSettings || {};
    const tls = setAlpn({
      enabled: true, server_name: src.serverName || server.address,
      insecure: ['true', '1'].includes(String(src.allowInsecure))
    }, src.alpn);
    if (src.fingerprint) tls.utls = { enabled: true, fingerprint: src.fingerprint };
    if (sec === 'reality') {
      tls.reality = { enabled: true, public_key: src.publicKey || '', short_id: src.shortId || '' };
      tls.utls ??= { enabled: true, fingerprint: 'chrome' };
    }
    ob.tls = tls;
  }
  const net = String(stream.network || '').toLowerCase();
  const tr = stream[net + 'Settings'] || (net === 'h2' ? stream.httpSettings : null) || {};
  setTransport(ob, net, { ...tr, host: tr.headers?.Host || tr.headers?.host || tr.host });
  return ob;
}

function parseXray(items, add) {
  for (const item of items) {
    const type = String(item?.protocol || '').toLowerCase();
    if (['freedom', 'blackhole', 'dns', 'loopback'].includes(type)) continue;
    const tag = String(item?.tag || type);
    const servers = item?.settings?.[['vless', 'vmess'].includes(type) ? 'vnext' : 'servers'];
    if (!Array.isArray(servers) || !servers.length) { add(() => null); continue; }
    servers.forEach((srv, i) => add(() => xrayServer(item, srv, servers.length > 1 ? `${tag}-${i + 1}` : tag, type)));
  }
}

function sipNode(s) {
  const port = parsePort(s?.server_port);
  if (!port || typeof s.server !== 'string' || !s.server.trim() || !s.method) return null;
  const ob = {
    type: 'shadowsocks', tag: String(s.remarks || `ss-${s.server}`), server: s.server,
    server_port: port, method: String(s.method), password: String(s.password || '')
  };
  if (s.plugin) {
    ob.plugin = s.plugin === 'simple-obfs' ? 'obfs-local' : String(s.plugin);
    if (s.plugin_opts) ob.plugin_opts = String(s.plugin_opts);
  }
  return ob;
}

function stripHeader(text) {
  let s = normalizeLF(text).trim();
  while (s) {
    if (/^(?:#|\/\/|subscription-userinfo\s*:|profile-update-interval\s*:)/i.test(s)) {
      const nl = s.indexOf('\n');
      if (nl < 0) return '';
      s = s.slice(nl + 1).trimStart();
    } else if (s.startsWith('/*')) {
      const end = s.indexOf('*/', 2);
      if (end === -1) return '';
      s = s.slice(end + 2).trimStart();
    } else break;
  }
  return s;
}

export function convertSubBody(rawText, decoded = false) {
  const text = stripHeader(rawText);
  const errors = [], obs = [];
  const result = format => ({
    format, obs: dedupOutboundTags(obs), total: obs.length + errors.length,
    failed: errors.length, errors: errors.slice(0, 20)
  });
  const add = parse => {
    const index = obs.length + errors.length + 1;
    try {
      const node = parse();
      if (node) { obs.push(node); return; }
    } catch (err) {
      if (err instanceof RangeError) { errors.push(`节点 ${index} ${err.message}`); return; }
    }
    errors.push(`节点 ${index} 无效或不支持，已保留原快照`);
  };
  if (/^[{[]/.test(text)) {
    let data;
    try { data = JSON.parse(stripJsoncComments(text)); }
    catch { errors.push('订阅 JSONC 语法错误'); return result('unknown'); }
    if (Array.isArray(data?.servers)) {
      for (const server of data.servers) add(() => sipNode(server));
      return result('sip008-json');
    }
    const items = Array.isArray(data) ? data : data?.outbounds;
    if (Array.isArray(items)) {
      if (items.some(x => typeof x?.protocol === 'string')) {
        parseXray(items, add);
        return result('xray-json');
      }
      for (const item of items) {
        const type = String(item?.type || '').toLowerCase();
        if (['direct', 'block', 'dns', 'selector', 'urltest', 'group'].includes(type)) continue;
        add(() => PROXY_TYPES.has(type) ? item : null);
      }
      return result('sing-box-json');
    }
    if (Array.isArray(data?.proxies)) {
      const nodes = parseClashYAMLProxies('proxies: ' + JSON.stringify(data.proxies), errors);
      for (const node of nodes) obs.push(node);
      return result('clash-yaml');
    }
    return result('unknown');
  }
  if (/^\s*(?:proxies|"proxies"|'proxies')\s*:/m.test(text)) {
    for (const node of parseClashYAMLProxies(text, errors)) obs.push(node);
    return result('clash-yaml');
  }
  if (!decoded && !text.includes('://')) {
    const inner = decodeB64Loose(text);
    if (inner) {
      const parsed = convertSubBody(inner, true);
      if (parsed.format !== 'unknown') parsed.format = 'base64-' + (parsed.format === 'share-links' ? 'links' : parsed.format);
      return parsed;
    }
  }
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (s && !s.startsWith('#') && !s.startsWith('//')) add(() => parseShareURI(s));
  }
  return result(obs.length ? 'share-links' : 'unknown');
}
