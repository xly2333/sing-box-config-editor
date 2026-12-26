import { dedupOutbounds, normalizePortSpec } from './subShareUri';
import { applyTransport, stringList, truthy } from './subTransport';
import { clashRows } from './subClashYaml';
export { parseClashProxyProviders } from './subClashYaml';

function clashMapToSingBox(m: Record<string, string>): Record<string, any> | null {
  const typ = (m.type || '').toLowerCase();
  const name = m.name;
  const srv = m.server;
  const port = Number(m.port) || 0;
  if (!name || !srv || port <= 0) return null;

  const sni = m.sni || m.servername || srv;
  const ins = truthy(m['skip-cert-verify']);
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
    const wsHost = m['ws-opts.headers.Host'] || m['ws-opts.headers.host'] || m['ws-headers.Host'] ||
      m['ws-headers.host'] || m['ws-opts.Host'] || m['ws-opts.host'] || m.wsHost;
    const http = net === 'http' || net === 'h2';
    applyTransport(ob, net, {
      path: m[`${net}-opts.path`] || (http ? m['http-opts.path'] || m['h2-opts.path'] : m['ws-opts.path'] || m['ws-path']) || m.path,
      host: http ? m['h2-opts.host'] || m['http-opts.host'] || m['http-opts.headers.Host']
        : m['httpupgrade-opts.host'] || wsHost || m.host || m.servername,
      serviceName: m['grpc-opts.grpc-service-name'] || m['grpc-opts.serviceName'] || m['grpc-service-name'] || m.serviceName,
      ed: m['ws-opts.max-early-data'], header: m['ws-opts.early-data-header-name']
    });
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
    for (const dir of ['up', 'down']) {
      const mbps = parseInt(m[dir] || m[dir + '-mbps'], 10);
      if (mbps > 0) ob[dir + '_mbps'] = mbps;
    }
    return ob;
  }
  if (typ === 'hysteria') {
    const parseBw = (s: string | undefined, fb: number) => {
      const hit = /^\s*(\d+)/.exec(s || '');
      return hit ? Number(hit[1]) || fb : fb;
    };
    return {
      type: 'hysteria', tag: name, server: srv, server_port: port,
      ...(m.obfs ? { obfs: m.obfs } : {}),
      auth_str: m['auth-str'] || m.auth_str || '',
      up_mbps: parseBw(m.up, 50),
      down_mbps: parseBw(m.down, 200),
      tls: buildTls(true, true)
    };
  }
  if (typ === 'vless') {
    const tlsEn = truthy(m.tls) || Boolean(m['reality-opts.public-key']);
    const ob: Record<string, any> = { type: 'vless', tag: name, server: srv, server_port: port, uuid: m.uuid || '', packet_encoding: m['packet-encoding'] || 'xudp' };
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
    if (truthy(m.tls)) ob.tls = buildTls(true, false);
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
    if (truthy(m.tls)) ob.tls = buildTls(true, false);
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
      ...(m['pre-shared-key'] ? { pre_shared_key: m['pre-shared-key'] } : {}),
      ...(m.reserved ? { reserved: stringList(m.reserved).map(Number) } : {}),
      mtu: Number(m.mtu) || 1408
    };
  }
  if (typ === 'ssh') {
    return { type: 'ssh', tag: name, server: srv, server_port: port, user: m.username || 'root', password: m.password || '' };
  }
  return null;
}

export function parseClashYamlProxies(yamlText: string): Record<string, any>[] {
  const out: Record<string, any>[] = [];
  for (const row of clashRows(yamlText, 'proxies')) {
    const ob = clashMapToSingBox(row.fields);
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
        insecure: truthy(src?.allowInsecure)
      };
      if (src?.alpn) t.alpn = stringList(src.alpn);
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

    const opts = st[net + 'Settings'] || (net === 'h2' ? st.httpSettings : null) || {};
    const vm = proto === 'vless' || proto === 'vmess';
    if (!vm && !['socks', 'http', 'trojan', 'shadowsocks'].includes(proto)) continue;
    const servers = vm ? item.settings?.vnext : item.settings?.servers;
    const entries = Array.isArray(servers) ? servers : [item.settings];
    for (const srv of entries) {
      const port = Number(srv?.port);
      if (!srv?.address || !Number.isInteger(port) || port < 1 || port > 65535) continue;
      const users = Array.isArray(srv.users) && srv.users.length ? srv.users : [srv];
      for (const usr of users) {
        if (!usr) continue;
        const ob: Record<string, any> = {
          type: proto, tag: baseTag, server: String(srv.address), server_port: port
        };
        if (vm) {
          ob.uuid = String(usr.id || '');
          if (proto === 'vless') {
            ob.packet_encoding = usr.packetEncoding || item.settings?.packetEncoding || 'xudp';
            if (usr.flow && !String(usr.flow).includes('splice')) ob.flow = String(usr.flow);
          } else {
            ob.security = String(usr.security || 'auto');
            ob.alter_id = Number(usr.alterId) || 0;
          }
        } else if (proto === 'socks' || proto === 'http') {
          if (proto === 'socks') ob.version = '5';
          if (usr.user) {
            ob.username = String(usr.user);
            ob.password = String(usr.pass || '');
          }
        } else {
          ob.password = String(usr.password || '');
          if (proto === 'shadowsocks') ob.method = String(srv.method || 'aes-256-gcm');
        }
        const tls = buildTls(ob.server);
        if (tls) ob.tls = tls;
        else if (proto === 'trojan') ob.tls = { enabled: true, server_name: ob.server };
        applyTransport(ob, net, {
          path: opts.path || st.path, host: opts.headers?.Host || opts.headers?.host || opts.host || opts.wsHost,
          serviceName: opts.serviceName || opts.service_name,
          ed: opts.maxEarlyData || opts.ed, header: opts.earlyDataHeaderName || opts.eh
        });
        out.push(ob);
      }
    }
  }
  return dedupOutbounds(out);
}
