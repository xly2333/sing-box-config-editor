import type { Box4ConfigInfo, Box4ExtraInfo } from './types';

export interface BuildBox4InfoInput {
  variant: Box4ConfigInfo['variant'];
  configFile: string;
  kv: Record<string, string | undefined>;
  parseBool: (v?: string) => boolean | null;
  parseNum: (v?: string) => number | null;
  includeRawProxyModeNum?: boolean;
}

export function buildBox4Info(input: BuildBox4InfoInput): Box4ConfigInfo {
  const { variant, configFile, kv, parseBool, parseNum, includeRawProxyModeNum } = input;
  const rawMode = kv.PROXY_MODE !== undefined ? Number(kv.PROXY_MODE) : null;
  const method = variant === 'bfr'
    ? (kv.network_mode || kv.proxy_method || 'tproxy').toUpperCase()
    : kv.proxy_method
      ? kv.proxy_method.toUpperCase()
      : rawMode === 2 ? 'REDIRECT' : rawMode === 3 ? 'CORE' : 'TPROXY';
  const info: Box4ConfigInfo = {
    variant,
    configFile,
    binName: kv.bin_name || kv.BIN_NAME || 'sing-box',
    proxyMode: (variant === 'bfr' ? kv.proxy_mode : (kv.APP_PROXY_MODE || kv.proxy_mode)) || 'blacklist',
    proxyMethod: method,
    tproxyPort: parseNum(kv.tproxy_port || kv.PROXY_TCP_PORT),
    redirPort: parseNum(kv.redir_port || kv.REDIR_PORT),
    tunDevice: kv.tun_device || 'tun0',
    ipv6: parseBool(kv.PROXY_IPV6 ?? kv.ipv6),
    raw: kv as Record<string, string>
  };
  if (includeRawProxyModeNum && variant !== 'bfr') {
    info.rawProxyModeNum = rawMode;
  }
  return info;
}

export interface BuildBox4ExtraInput {
  tproxyConf: string;
  kv: Record<string, string | undefined>;
  bypassIpv4: string;
  cgnatRe: RegExp;
  parseBool: (v?: string) => boolean | null;
  proxyMode?: number;
}

export function buildBox4Extra(input: BuildBox4ExtraInput): Box4ExtraInfo {
  const { tproxyConf, kv, bypassIpv4, cgnatRe, parseBool, proxyMode } = input;
  return {
    available: true,
    tproxyConf,
    hasTailscaleCgnatIssue: cgnatRe.test(bypassIpv4),
    bypassIpv4,
    blockQuic: parseBool(kv.BLOCK_QUIC) === true,
    perfMode: parseBool(kv.PERFORMANCE_MODE) === true,
    proxyMode: proxyMode ?? (Number(kv.PROXY_MODE) || 0),
    proxyIpv6: Number(parseBool(kv.PROXY_IPV6)),
    appProxyEnable: parseBool(kv.APP_PROXY_ENABLE) === true,
    appProxyMode: kv.APP_PROXY_MODE || 'blacklist',
    bypassAppsList: kv.BYPASS_APPS_LIST || '',
    proxyAppsList: kv.PROXY_APPS_LIST || ''
  };
}
