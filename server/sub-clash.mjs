export function normalizePortSpec(spec) {
  if (!spec || !String(spec).trim()) return undefined;
  const out = [];
  for (const part of String(spec).split(/[,;]+/)) {
    const p = part.trim().replace('-', ':');
    if (/^\d+(:\d+)?$/.test(p)) out.push(p);
  }
  return out.length ? out : undefined;
}

export function parseLeadingInt(s) {
  const m = /\d+/.exec(String(s || ''));
  return m ? Number(m[0]) : 0;
}

function stripYamlComment(s) {
  const str = String(s || '').trim();
  let quote = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      if (ch === quote && str[i - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#' && (i === 0 || str[i - 1] === ' ' || str[i - 1] === '\t')) return str.slice(0, i).trim();
  }
  return str;
}

function splitInlineYamlMapInto(body, prefix, out) {
  let depth = 0, quote = '', start = 0;
  const push = (seg) => {
    const idx = seg.indexOf(':');
    if (idx <= 0) return;
    const k = seg.slice(0, idx).trim();
    const rawV = seg.slice(idx + 1).trim();
    if (!k) return;
    if (rawV.startsWith('{') && rawV.endsWith('}')) {
      const nextPrefix = prefix === 'ws-opts' && k === 'headers' ? 'ws-headers' : (prefix ? `${prefix}.${k}` : k);
      splitInlineYamlMapInto(rawV.slice(1, -1), nextPrefix, out);
      return;
    }
    out[prefix ? `${prefix}.${k}` : k] = rawV.replace(/^["']|["']$/g, '');
  };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote) { if (ch === quote && body[i - 1] !== '\\') quote = ''; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) { push(body.slice(start, i)); start = i + 1; }
  }
  push(body.slice(start));
}

export function parseClashYAMLProxies(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  let inP = false, cur = null, itemIndent = -1, subSection = '', subIndent = -1, listKey = '', listIndent = -1;
  const items = [];
  const flush = () => {
    if (cur && Object.keys(cur).length) items.push(cur);
    cur = null; subSection = ''; subIndent = -1; listKey = ''; listIndent = -1;
  };
  for (const rl of lines) {
    const t = rl.trim();
    if (!t || t.startsWith('#')) continue;
    let indent = rl.length - rl.trimStart().length;
    if (indent === 0 && !t.startsWith('-')) {
      if (t.startsWith('proxies:')) { inP = true; continue; }
      if (inP) break;
    }
    if (!inP) continue;
    if (cur && listKey && t.startsWith('- ') && indent > itemIndent && indent >= listIndent) {
      const val = stripYamlComment(t.slice(2)).replace(/^["']|["']$/g, '');
      if (val) cur[listKey] = cur[listKey] ? `${cur[listKey]},${val}` : val;
      continue;
    }
    const cleanT = stripYamlComment(t);
    if (cleanT.startsWith('- {') && cleanT.endsWith('}')) {
      flush();
      const it = {};
      splitInlineYamlMapInto(cleanT.slice(3, -1), '', it);
      if (Object.keys(it).length) items.push(it);
      continue;
    }
    let body = t;
    if (body.startsWith('- ') && (itemIndent < 0 || indent <= itemIndent)) {
      flush();
      itemIndent = indent;
      cur = {};
      body = body.slice(2).trim();
      indent = itemIndent + 2;
    }
    if (!cur) continue;
    if (listKey && indent <= listIndent) { listKey = ''; listIndent = -1; }
    if (subSection && indent <= subIndent) { subSection = ''; subIndent = -1; }
    const idx = body.indexOf(':');
    if (idx > 0) {
      const k = body.slice(0, idx).trim();
      const rawV = stripYamlComment(body.slice(idx + 1));
      if (rawV.startsWith('{') && rawV.endsWith('}')) {
        const prefix = k === 'headers' && subSection === 'ws-opts' ? 'ws-headers' : (subSection ? `${subSection}.${k}` : k);
        splitInlineYamlMapInto(rawV.slice(1, -1), prefix, cur);
        continue;
      }
      const v = rawV.replace(/^["']|["']$/g, '');
      if (!v) {
        if (['ws-opts', 'grpc-opts', 'reality-opts', 'httpupgrade-opts', 'h2-opts', 'http-opts', 'plugin-opts', 'headers'].includes(k)) {
          subSection = k === 'headers' && subSection === 'ws-opts' ? 'ws-headers' : k;
          subIndent = indent;
        } else {
          listKey = subSection ? `${subSection}.${k}` : k;
          listIndent = indent;
        }
        continue;
      }
      cur[subSection ? `${subSection}.${k}` : k] = v;
    }
  }
  flush();
  const out = [];
  for (const m of items) {
    const typ = String(m.type || '').toLowerCase(), name = m.name, srv = m.server, port = Number(m.port) || 0;
    if (!name || !srv || port <= 0) continue;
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
    const applyTr = (ob) => {
      const netKind = String(m.network || '').toLowerCase();
      if (netKind === 'ws') {
        const tr = { type: 'ws', path: m['ws-opts.path'] || m['ws-path'] || '/' };
        const h = m['ws-headers.Host'] || m['ws-headers.host'] || m['ws-opts.Host'] || m.servername || '';
        if (h) tr.headers = { Host: h };
        if (Number(m['ws-opts.max-early-data']) > 0) {
          tr.max_early_data = Number(m['ws-opts.max-early-data']);
          tr.early_data_header_name = m['ws-opts.early-data-header-name'] || 'Sec-WebSocket-Protocol';
        }
        ob.transport = tr;
      } else if (netKind === 'grpc') {
        ob.transport = { type: 'grpc', service_name: m['grpc-opts.grpc-service-name'] || m['grpc-service-name'] || '' };
      } else if (netKind === 'httpupgrade') {
        const tr = { type: 'httpupgrade', path: m['httpupgrade-opts.path'] || m['ws-opts.path'] || '/' };
        const h = m['httpupgrade-opts.host'] || m['ws-headers.Host'] || '';
        if (h) tr.headers = { Host: h };
        ob.transport = tr;
      } else if (netKind === 'h2' || netKind === 'http') {
        const tr = { type: 'http', path: m['h2-opts.path'] || m['http-opts.path'] || '/' };
        const hosts = String(m['h2-opts.host'] || '').replace(/^\[|\]$/g, '').split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
        if (hosts.length) tr.host = hosts;
        ob.transport = tr;
      }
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
      out.push(ob);
    } else if (typ === 'hysteria') {
      out.push({
        type: 'hysteria', tag: name, server: srv, server_port: port, auth_str: m['auth-str'] || m.auth_str || '',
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
    } else if (typ === 'socks5') {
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
  return out;
}
