type Transport = Record<string, any>;

export function stringList(input: unknown): string[] {
  return String(input ?? '').replace(/^\[|\]$/g, '').split(',')
    .map(s => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
}

export function truthy(input: unknown) {
  return /^(?:true|1|tls|yes)$/i.test(String(input));
}

export function applyWsEarlyData(tr: Transport, rawPath: string) {
  const path = rawPath || '/';
  const split = path.indexOf('?');
  tr.path = path;
  if (split < 0) return;
  const keep = path.slice(split + 1).split('&').filter(param => {
    const hit = /^ed=(\d+)$/.exec(param);
    if (!hit || Number(hit[1]) <= 0 || !Number.isSafeInteger(Number(hit[1]))) return true;
    tr.max_early_data = Number(hit[1]);
    tr.early_data_header_name = 'Sec-WebSocket-Protocol';
    return false;
  });
  if (tr.max_early_data) tr.path = (path.slice(0, split) || '/') + (keep.length ? '?' + keep.join('&') : '');
}

export function applyTransport(ob: Transport, net: unknown, opts: {
  path?: unknown; host?: unknown; serviceName?: unknown; ed?: unknown; header?: unknown;
}) {
  const type = String(net || 'tcp').toLowerCase();
  if (type === 'tcp' || type === 'raw' || type === 'none') return;
  const path = String(opts.path || '/');
  const hosts = stringList(opts.host);
  const tr: Transport = { type };
  switch (type) {
    case 'ws':
      applyWsEarlyData(tr, path);
      if (hosts.length) tr.headers = { Host: hosts[0] };
      if (Number.isSafeInteger(Number(opts.ed)) && Number(opts.ed) > 0) tr.max_early_data = Number(opts.ed);
      if (tr.max_early_data) tr.early_data_header_name = opts.header || 'Sec-WebSocket-Protocol';
      break;
    case 'httpupgrade':
      tr.path = path;
      if (hosts.length) tr.host = hosts[0];
      break;
    case 'grpc':
      tr.service_name = String(opts.serviceName || path.replace(/^\//, ''));
      break;
    case 'h2':
    case 'http':
      tr.type = 'http';
      tr.path = path;
      if (hosts.length) tr.host = hosts;
      break;
    case 'quic': break;
    default: throw new Error(`不支持的传输协议: ${type}`);
  }
  ob.transport = tr;
}
