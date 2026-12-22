import { CGNAT8_RE } from './bridge';
import {
  base64ToUtf8,
  ksuExec,
  parseBool,
  parseNum,
  parseShellKeyValues,
  replaceShellKVLine,
  rewriteBox4CgnatText,
  sq
} from './ksuShell';
import type { Box4ConfigInfo, Box4ExtraInfo, LogResult, ServiceResult } from '../core/types';

export interface KsuBox4Context {
  boxRoot: string;
  workDir: string;
  binPath: string;
  readAbsFile: (absPath: string) => Promise<string | null>;
  writeAbsFileAtomic: (absPath: string, content: string) => Promise<void>;
  safeJoin: (rel: string) => string;
}

export async function ksuDetectBox4(ctx: KsuBox4Context): Promise<Box4ConfigInfo | null> {
  const boxConfigPath = `${ctx.boxRoot}/scripts/box.config`;
  const tproxyConfPath = `${ctx.boxRoot}/scripts/tproxy.conf`;
  const settingsIniPath = `${ctx.boxRoot}/settings.ini`;

  const [boxCfg, tproxyCfg, settingsIni] = await Promise.all([
    ctx.readAbsFile(boxConfigPath),
    ctx.readAbsFile(tproxyConfPath),
    ctx.readAbsFile(settingsIniPath)
  ]);

  if (boxCfg !== null || tproxyCfg !== null) {
    const kv = {
      ...(boxCfg ? parseShellKeyValues(boxCfg) : {}),
      ...(tproxyCfg ? parseShellKeyValues(tproxyCfg) : {})
    };
    const rawMode = kv['PROXY_MODE'] !== undefined ? Number(kv['PROXY_MODE']) : null;
    const method = kv['proxy_method']
      ? kv['proxy_method'].toUpperCase()
      : rawMode === 2 ? 'REDIRECT' : rawMode === 3 ? 'CORE' : 'TPROXY';
    return {
      variant: 'box4magisk',
      configFile: tproxyCfg !== null ? tproxyConfPath : boxConfigPath,
      binName: kv['bin_name'] || 'sing-box',
      proxyMode: kv['APP_PROXY_MODE'] || kv['proxy_mode'] || 'blacklist',
      proxyMethod: method,
      rawProxyModeNum: rawMode,
      tproxyPort: parseNum(kv['tproxy_port'] || kv['PROXY_TCP_PORT']),
      redirPort: parseNum(kv['redir_port'] || kv['REDIR_PORT']),
      tunDevice: kv['tun_device'] || 'tun0',
      ipv6: kv['PROXY_IPV6'] !== undefined ? kv['PROXY_IPV6'] === '1' : parseBool(kv['ipv6']),
      raw: kv
    };
  }

  if (settingsIni !== null) {
    const kv = parseShellKeyValues(settingsIni);
    return {
      variant: 'bfr',
      configFile: settingsIniPath,
      binName: kv['bin_name'] || 'sing-box',
      proxyMode: kv['proxy_mode'] || 'blacklist',
      proxyMethod: (kv['network_mode'] || kv['proxy_method'] || 'tproxy').toUpperCase(),
      tproxyPort: parseNum(kv['tproxy_port']),
      redirPort: parseNum(kv['redir_port']),
      tunDevice: kv['tun_device'] || 'tun0',
      ipv6: parseBool(kv['ipv6']),
      raw: kv
    };
  }
  return null;
}

async function locateBox4Cgnat(ctx: KsuBox4Context): Promise<{ fp: string; txt: string; v4: string } | null> {
  for (const fn of ['tproxy.conf', 'box.config']) {
    const fp = `${ctx.boxRoot}/scripts/${fn}`;
    const txt = await ctx.readAbsFile(fp);
    if (txt !== null) {
      const kv = parseShellKeyValues(txt);
      const mArr = /^\s*intranet=\(([^)]*)\)/m.exec(txt);
      const v4 = kv['BYPASS_IPv4_LIST'] || kv['BYPASS_IPV4'] || (mArr ? mArr[1].trim().replace(/\s+/g, ' ') : '');
      if (v4 || fn === 'tproxy.conf') return { fp, txt, v4 };
    }
  }
  return null;
}

export async function ksuGetBox4Extra(ctx: KsuBox4Context): Promise<Box4ExtraInfo> {
  const loc = await locateBox4Cgnat(ctx);
  if (!loc) return { available: false };
  const kv = parseShellKeyValues(loc.txt);
  return {
    available: true,
    tproxyConf: loc.fp,
    hasTailscaleCgnatIssue: CGNAT8_RE.test(loc.v4),
    bypassIpv4: loc.v4,
    blockQuic: kv['BLOCK_QUIC'] === '1',
    perfMode: kv['PERFORMANCE_MODE'] === '1',
    proxyMode: kv['PROXY_MODE'] !== undefined ? Number(kv['PROXY_MODE']) : 0,
    proxyIpv6: kv['PROXY_IPV6'] !== undefined ? Number(kv['PROXY_IPV6']) : 0,
    appProxyEnable: kv['APP_PROXY_ENABLE'] === '1',
    appProxyMode: kv['APP_PROXY_MODE'] || 'blacklist',
    bypassAppsList: kv['BYPASS_APPS_LIST'] || '',
    proxyAppsList: kv['PROXY_APPS_LIST'] || ''
  };
}

export async function ksuFixBox4Cgnat(ctx: KsuBox4Context): Promise<{ ok: boolean; message?: string; error?: string }> {
  const loc = await locateBox4Cgnat(ctx);
  if (!loc) return { ok: false, error: '未找到 tproxy.conf 或 box.config' };
  const baseName = loc.fp.split('/').pop() || 'tproxy.conf';
  if (!CGNAT8_RE.test(loc.v4)) {
    return { ok: true, message: `${baseName} 已放行 Tailscale 网段，无需修改` };
  }
  await ksuExec(`cp -f ${sq(loc.fp)} ${sq(`${loc.fp}.bak`)}`).catch(() => {});
  await ctx.writeAbsFileAtomic(loc.fp, rewriteBox4CgnatText(loc.txt));
  return { ok: true, message: `已修复 ${baseName}（拆分 100.0.0.0/8 放行 Tailscale 100.64.0.0/10）` };
}

export async function ksuUpdateBox4Settings(
  ctx: KsuBox4Context,
  patch: Record<string, string | number | boolean>
): Promise<{ ok: boolean; message?: string; error?: string }> {
  const loc = await locateBox4Cgnat(ctx);
  if (!loc) return { ok: false, error: '未找到 tproxy.conf 或 box.config' };
  const kv = parseShellKeyValues(loc.txt);
  let next = loc.txt.replace(/\r\n/g, '\n');
  const ALLOWED = new Set(['PROXY_MODE', 'PROXY_IPV6', 'PERFORMANCE_MODE', 'BLOCK_QUIC', 'DNS_HIJACK_ENABLE', 'APP_PROXY_ENABLE', 'APP_PROXY_MODE', 'BYPASS_APPS_LIST', 'PROXY_APPS_LIST']);
  try {
    for (const [k, v] of Object.entries(patch)) {
      if (ALLOWED.has(k)) next = replaceShellKVLine(next, k, v);
    }
  } catch (e: any) {
    return { ok: false, error: e?.message || '参数校验失败' };
  }
  if (patch.PROXY_MODE !== undefined && String(patch.PROXY_MODE) === '3' && kv['PROXY_MODE'] !== '3') {
    const tproxyScript = `${ctx.boxRoot}/scripts/box.tproxy`;
    await ksuExec(`if [ -f ${sq(tproxyScript)} ]; then sh ${sq(tproxyScript)} stop >/dev/null 2>&1 || true; fi`).catch(() => {});
  }
  await ksuExec(`cp -f ${sq(loc.fp)} ${sq(`${loc.fp}.bak`)}`).catch(() => {});
  await ctx.writeAbsFileAtomic(loc.fp, next);
  return { ok: true, message: `已更新 ${loc.fp.split('/').pop()} 设置` };
}

export async function ksuControlService(
  ctx: KsuBox4Context,
  action: 'start' | 'stop' | 'restart' | 'status' | 'recover',
  configFile = 'config.json'
): Promise<ServiceResult> {
  if (action === 'status') {
    const r = await ksuExec(`pidof sing-box >/dev/null 2>&1 && echo 1 || echo 0`);
    const running = r.stdout.trim() === '1';
    return { ok: true, running, message: running ? 'sing-box 运行中' : 'sing-box 未运行' };
  }
  const svc = `${ctx.boxRoot}/scripts/box.service`;
  const tproxy = `${ctx.boxRoot}/scripts/box.tproxy`;
  const ipt = `${ctx.boxRoot}/scripts/box.iptables`;
  const netScript = `if [ -f ${sq(tproxy)} ]; then NET=${sq(tproxy)}; EN=start; DIS=stop; elif [ -f ${sq(ipt)} ]; then NET=${sq(ipt)}; EN=enable; DIS=disable; else NET=""; fi`;
  const targetCfg = ctx.safeJoin(configFile || 'config.json');
  const precheck = `[ ! -x ${sq(ctx.binPath)} ] || ${sq(ctx.binPath)} check -D ${sq(ctx.workDir)} -c ${sq(targetCfg)} --disable-color 2>&1`;

  let cmd = '';
  if (action === 'start') {
    cmd = `${netScript}; (${precheck}) && sh ${sq(svc)} start 2>&1 && { [ -z "$NET" ] || sh "$NET" "$EN" 2>&1; }`;
  } else if (action === 'stop') {
    cmd = `${netScript}; [ -n "$NET" ] && sh "$NET" "$DIS" 2>&1; sh ${sq(svc)} stop 2>&1`;
  } else if (action === 'recover') {
    cmd = `[ -f ${sq(tproxy)} ] && sh ${sq(tproxy)} stop 2>&1; [ -f ${sq(ipt)} ] && sh ${sq(ipt)} disable 2>&1; sh ${sq(svc)} stop 2>&1; killall sing-box 2>/dev/null || true; echo "已撤回透明代理并停止内核"`;
  } else {
    cmd = `${netScript}; (${precheck}) && { [ -n "$NET" ] && sh "$NET" "$DIS" 2>&1; sh ${sq(svc)} stop 2>&1; sleep 1; sh ${sq(svc)} start 2>&1 && { [ -z "$NET" ] || sh "$NET" "$EN" 2>&1; }; }`;
  }
  const r = await ksuExec(cmd, {}, 45000);
  const out = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
  return { ok: r.errno === 0, message: out || (r.errno === 0 ? `box4 ${action} 完成` : `执行失败 (errno=${r.errno})`) };
}

export async function ksuReadLogs(ctx: KsuBox4Context, rel?: string, tail = 150): Promise<LogResult> {
  const candidates = [
    `${ctx.boxRoot}/run/run.log`,
    `${ctx.boxRoot}/run/runs.log`,
    `${ctx.boxRoot}/run/error_sing-box.log`,
    `${ctx.workDir}/sing-box.log`
  ];
  const av = await ksuExec(candidates.map((p) => `[ -f ${sq(p)} ] && echo ${sq(p)}`).join('; '));
  const available = av.stdout.split(/\r?\n/).filter(Boolean);
  const target = rel && available.includes(rel) ? rel : available[0] || null;
  if (!target) return { file: null, available: [], content: '' };
  const r = await ksuExec(`tail -n ${Math.min(tail, 500)} ${sq(target)} | base64`);
  return { file: target, available, content: r.errno === 0 ? base64ToUtf8(r.stdout) : r.stderr };
}
