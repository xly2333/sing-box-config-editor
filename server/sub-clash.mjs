import { clashItems } from './sub-yaml.mjs';
import { parsePort, setTransport } from './sub-transport.mjs';

export function normalizePortSpec(spec) {
  if (!spec || !String(spec).trim()) return undefined;
  const out = [];
  for (const part of String(spec).split(/[,;]+/)) {
    const p = part.trim().replace('-', ':');
    const [lo, hi] = p.split(':').map(parsePort);
    if (!/^\d+(:\d+)?$/.test(p) || !lo || (hi !== undefined && (!hi || hi < lo))) return undefined;
    out.push(p);
  }
  return out.length ? out : undefined;
}

export function parseLeadingInt(s) {
  const m = /\d+/.exec(String(s || ''));
  return m ? Number(m[0]) : 0;
}

export function parseClashYAMLProxies(text, errors = []) {
  let items;
  try { items = clashItems(String(text)); }
  catch { errors.push('Clash YAML 语法不支持或不完整'); return []; }
  const out = [];
  for (const [index, m] of items.entries()) {
    const before = out.length;
    try { convertClashNode(m, out); }
    catch (e) {
      if (e instanceof RangeError) { errors.push(`节点 ${index + 1} ${e.message}`); continue; }
    }
    if (out.length === before) errors.push(`Clash 节点 ${index + 1} 无效或不支持`);
  }
  return out;
}

function convertClashNode(m, out) {
  const typ = String(m.type || '').toLowerCase(), name = m.name, srv = m.server, port = parsePort(m.port);
  if (!name || !srv || port <= 0) return;
  const sni = m.sni || m.servername || srv;
  const ins = String(m['skip-cert-verify'] || '').toLowerCase() === 'true';
  const tlsObj = (en, h3) => {
    const obj = { enabled: en, server_name: sni, insecure: ins };
    const alpnArr = String(m.alpn || '').replace(/^\[|\]$/g, '').split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    if (alpnArr.length) obj.alpn = alpnArr;
    else if (h3) obj.alpn = ['h3'];
    if (m['client-fingerprint']) obj.utls = { enabled: true, fingerprint: m['client-fingerprint'] };
    if (m['reality-opts.public-key']) {
      obj.enabled = true;
      obj.reality = { enabled: true, public_key: m['reality-opts.public-key'], short_id: m['reality-opts.short-id'] || '' };
      if (!obj.utls) obj.utls = { enabled: true, fingerprint: 'chrome' };
    }
    return obj;
  };
  const applyTr = ob => {
    const net = String(m.network || '').toLowerCase();
    const prefix = net + '-opts.';
    const h = m[prefix + 'headers.Host'] || m[prefix + 'headers.host'] || m[prefix + 'host']
      || m[prefix + 'Host'] || m['ws-headers.Host'] || m['ws-headers.host'] || m.wsHost;
    setTransport(ob, net, {
      path: m[prefix + 'path'] || m['ws-path'] || m.path,
      host: h || (net === 'ws' ? m.servername : ''),
      maxEarlyData: m['ws-opts.max-early-data'],
      earlyDataHeaderName: m['ws-opts.early-data-header-name'],
      serviceName: m['grpc-opts.grpc-service-name'] || m['grpc-service-name'] || m.serviceName
    });
  };
  if (typ === 'ss' || typ === 'shadowsocks') {
    const ob = { type: 'shadowsocks', tag: name, server: srv, server_port: port, method: m.cipher || 'aes-256-gcm', password: m.password };
    if (m.plugin === 'obfs') {
      ob.plugin = 'obfs-local';
      ob.plugin_opts = `obfs=${m['plugin-opts.mode'] || 'tls'};obfs-host=${m['plugin-opts.host'] || 'www.bing.com'}`;
    }
    out.push(ob);
  } else if (typ === 'trojan') {
    const ob = { type: 'trojan', tag: name, server: srv, server_port: port, password: m.password, tls: tlsObj(true, false) };
    applyTr(ob); out.push(ob);
  } else if (typ === 'hysteria2' || typ === 'hy2') {
    const ob = { type: 'hysteria2', tag: name, server: srv, server_port: port, password: m.password, tls: tlsObj(true, true) };
    if (m.obfs && m.obfs !== 'none') ob.obfs = { type: m.obfs, password: m['obfs-password'] || '' };
    const hop = normalizePortSpec(m.ports || m.mport);
    if (hop) ob.server_ports = hop;
    if (parseLeadingInt(m.up)) ob.up_mbps = parseLeadingInt(m.up);
    if (parseLeadingInt(m.down)) ob.down_mbps = parseLeadingInt(m.down);
    out.push(ob);
  } else if (typ === 'hysteria') {
    out.push({
      type: 'hysteria', tag: name, server: srv, server_port: port, obfs: m.obfs, auth_str: m['auth-str'] || m.auth_str || '',
      up_mbps: parseLeadingInt(m.up) || 50, down_mbps: parseLeadingInt(m.down) || 200, tls: tlsObj(true, true)
    });
  } else if (typ === 'vless') {
    const tlsEn = String(m.tls).toLowerCase() === 'true' || Boolean(m['reality-opts.public-key']);
    const ob = { type: 'vless', tag: name, server: srv, server_port: port, uuid: m.uuid, packet_encoding: 'xudp' };
    if (tlsEn) ob.tls = tlsObj(true, false);
    if (m.flow) ob.flow = m.flow;
    applyTr(ob); out.push(ob);
  } else if (typ === 'vmess') {
    const ob = { type: 'vmess', tag: name, server: srv, server_port: port, uuid: m.uuid, security: m.cipher || 'auto', alter_id: Number(m.alterId) || 0 };
    if (String(m.tls).toLowerCase() === 'true') ob.tls = tlsObj(true, false);
    applyTr(ob); out.push(ob);
  } else if (typ === 'anytls') {
    out.push({ type: 'anytls', tag: name, server: srv, server_port: port, password: m.password, tls: tlsObj(true, false) });
  } else if (typ === 'tuic') {
    out.push({
      type: 'tuic', tag: name, server: srv, server_port: port, uuid: m.uuid, password: m.password,
      congestion_control: m['congestion-controller'] || 'bbr', udp_relay_mode: m['udp-relay-mode'] || 'native', tls: tlsObj(true, true)
    });
  } else if (typ === 'socks5' || typ === 'socks') {
    const ob = { type: 'socks', tag: name, server: srv, server_port: port, version: '5' };
    if (m.username) ob.username = m.username;
    if (m.password) ob.password = m.password;
    out.push(ob);
  } else if (typ === 'http') {
    const ob = { type: 'http', tag: name, server: srv, server_port: port };
    if (m.username) ob.username = m.username;
    if (m.password) ob.password = m.password;
    if (String(m.tls).toLowerCase() === 'true') ob.tls = tlsObj(true, false);
    out.push(ob);
  } else if (typ === 'wireguard') {
    const ip = m.ip || '10.0.0.2/32';
    const addrs = [ip.includes('/') ? ip : `${ip}/32`];
    if (m.ipv6) addrs.push(m.ipv6.includes('/') ? m.ipv6 : `${m.ipv6}/128`);
    out.push({ type: 'wireguard', tag: name, server: srv, server_port: port, local_address: addrs, private_key: m['private-key'], peer_public_key: m['public-key'], mtu: Number(m.mtu) || 1408 });
  } else if (typ === 'ssh') {
    out.push({ type: 'ssh', tag: name, server: srv, server_port: port, user: m.username || 'root', password: m.password });
  }
}
