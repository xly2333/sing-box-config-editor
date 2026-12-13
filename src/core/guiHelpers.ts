import { parseShareLink } from './presets';

function decodeB64(s: string): string {
  const c = s.trim().replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(c.length % 4 ? c + '='.repeat(4 - (c.length % 4)) : c);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

export function parseAnyShareLink(uri: string): { outbound?: Record<string, any>; error?: string } {
  const t = uri.trim();
  if (!t || t.startsWith('#')) return { error: '空行' };
  const low = t.toLowerCase();
  if (low.startsWith('vmess://')) {
    try {
      const m = JSON.parse(decodeB64(t.slice(8)));
      const server = String(m.add || ''), port = Number(m.port) || 0;
      if (!server || !port) return { error: 'vmess 缺少地址或端口' };
      const ob: Record<string, any> = {
        type: 'vmess', tag: String(m.ps || `vmess-${server}`), server, server_port: port,
        uuid: String(m.id || ''), security: String(m.scy || 'auto'), alter_id: Number(m.aid) || 0
      };
      if (String(m.tls || '').toLowerCase() === 'tls') ob.tls = { enabled: true, server_name: String(m.sni || m.host || server) };
      if (m.net === 'ws') ob.transport = { type: 'ws', path: String(m.path || '/'), ...(m.host ? { headers: { Host: String(m.host) } } : {}) };
      return { outbound: ob };
    } catch { return { error: 'vmess 解析失败' }; }
  }
  if (low.startsWith('ss://')) {
    try {
      let rest = t.slice(5), tag = '';
      const hi = rest.lastIndexOf('#');
      if (hi >= 0) { tag = decodeURIComponent(rest.slice(hi + 1)); rest = rest.slice(0, hi); }
      const qi = rest.indexOf('?'); if (qi >= 0) rest = rest.slice(0, qi);
      const full = rest.includes('@') ? rest : decodeB64(rest);
      const at = full.lastIndexOf('@');
      let ui = full.slice(0, at);
      if (!ui.includes(':')) ui = decodeB64(ui);
      const ci = ui.indexOf(':');
      const u = new URL('http://' + full.slice(at + 1));
      const server = u.hostname.replace(/^\[|\]$/g, ''), port = Number(u.port);
      if (!server || !port || ci <= 0) return { error: 'ss 格式无效' };
      return { outbound: { type: 'shadowsocks', tag: tag || `ss-${server}`, server, server_port: port, method: ui.slice(0, ci), password: ui.slice(ci + 1) } };
    } catch { return { error: 'ss 解析失败' }; }
  }
  if (low.startsWith('tuic://')) {
    try {
      const u = new URL(t), server = u.hostname.replace(/^\[|\]$/g, ''), q = u.searchParams;
      return {
        outbound: {
          type: 'tuic', tag: decodeURIComponent(u.hash.replace(/^#/, '')) || `tuic-${server}`,
          server, server_port: Number(u.port) || 443, uuid: decodeURIComponent(u.username || ''),
          password: decodeURIComponent(u.password || ''), congestion_control: q.get('congestion_control') || 'bbr',
          tls: { enabled: true, server_name: q.get('sni') || server, alpn: ['h3'], insecure: q.get('insecure') === '1' }
        }
      };
    } catch { return { error: 'tuic 解析失败' }; }
  }
  return parseShareLink(t);
}

export function parseBulkShareLinks(raw: string): { outbounds: Record<string, any>[]; failed: number } {
  const tr = raw.trim();
  if (!tr) return { outbounds: [], failed: 0 };
  const run = (text: string) => {
    const outbounds: Record<string, any>[] = [];
    let failed = 0;
    for (const line of text.split(/\r?\n/)) {
      const s = line.trim();
      if (!s || s.startsWith('#')) continue;
      const r = parseAnyShareLink(s);
      if (r.outbound) outbounds.push(r.outbound); else failed++;
    }
    return { outbounds, failed };
  };
  const d = run(tr);
  if (d.outbounds.length > 0) return d;
  try { return run(decodeB64(tr)); } catch { return d; }
}
