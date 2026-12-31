import {
  backupFile, bypassRanges, CGNAT8_RE,
  base64ToUtf8,
  ksuExec,
  parseBool,
  parseNum,
  parseShellKeyValues,
  replaceShellKVLine,
  rewriteBox4CgnatText,
  sq
} from './ksuShell';
import { buildBox4Extra, buildBox4Info } from '../core/box4Info';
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
  if (!ctx.boxRoot) return null;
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
      ...(settingsIni ? parseShellKeyValues(settingsIni) : {}),
      ...(boxCfg ? parseShellKeyValues(boxCfg) : {}),
      ...(tproxyCfg ? parseShellKeyValues(tproxyCfg) : {})
    };
    return buildBox4Info({
      variant: 'box4magisk',
      configFile: tproxyCfg !== null ? tproxyConfPath : boxConfigPath,
      kv,
      parseBool,
      parseNum,
      includeRawProxyModeNum: true
    });
  }

  if (settingsIni !== null) {
    const kv = parseShellKeyValues(settingsIni);
    return buildBox4Info({
      variant: 'bfr',
      configFile: settingsIniPath,
      kv,
      parseBool,
      parseNum
    });
  }
  return null;
}

async function boxFiles(ctx: KsuBox4Context) {
  if (!ctx.boxRoot) return [];
  const files = [];
  for (const name of ['tproxy.conf', 'box.config']) {
    const fp = `${ctx.boxRoot}/scripts/${name}`;
    const txt = await ctx.readAbsFile(fp);
    if (txt !== null) files.push({ fp, txt, kv: parseShellKeyValues(txt), v4: bypassRanges(txt) });
  }
  return files;
}

export async function ksuGetBox4Extra(ctx: KsuBox4Context): Promise<Box4ExtraInfo> {
  const files = await boxFiles(ctx);
  if (!files.length) return { available: false };
  const kv = { ...files[1]?.kv, ...files[0].kv };
  const v4 = files.map(f => f.v4).filter(Boolean).join(' ');
  return buildBox4Extra({
    tproxyConf: files[0].fp,
    kv,
    bypassIpv4: v4,
    cgnatRe: CGNAT8_RE,
    parseBool
  });
}

type BoxResult = { ok: boolean; message?: string; error?: string };
const queues = new Map<string, Promise<BoxResult>>();

function editBox(ctx: KsuBox4Context, edit: () => Promise<BoxResult>) {
  const root = ctx.boxRoot;
  const next = (queues.get(root) ?? Promise.resolve()).then(edit)
    .catch((e: Error) => ({ ok: false, error: e.message || 'box4 操作失败' }))
    .finally(() => { if (queues.get(root) === next) queues.delete(root); });
  queues.set(root, next);
  return next;
}

function backupBox(ctx: KsuBox4Context, fp: string) {
  return backupFile(fp, `${ctx.boxRoot}/.editor-backups`, fp.split('/').pop()!, true);
}

export function ksuFixBox4Cgnat(ctx: KsuBox4Context) {
  return editBox(ctx, async () => {
    const files = await boxFiles(ctx);
    if (!files.length) return { ok: false, error: '未找到 tproxy.conf 或 box.config' };
    const changes = files.filter(f => CGNAT8_RE.test(f.v4))
      .map(f => ({ ...f, next: rewriteBox4CgnatText(f.txt) }));
    if (!changes.length) return { ok: true, message: '未检测到需要拆分的网段' };
    for (const f of changes) await backupBox(ctx, f.fp);
    for (const f of changes) await ctx.writeAbsFileAtomic(f.fp, f.next);
    return { ok: true, message: '已拆分 100.0.0.0/8 放行 Tailscale 100.64.0.0/10' };
  });
}

export function ksuUpdateBox4Settings(ctx: KsuBox4Context, patch: Record<string, string | number | boolean>) {
  return editBox(ctx, async () => {
    const files = await boxFiles(ctx);
    const loc = files[0];
    if (!loc) return { ok: false, error: '未找到 tproxy.conf 或 box.config' };
    let next = loc.txt;
    for (const [k, v] of Object.entries(patch)) next = replaceShellKVLine(next, k, v);
    if (next === loc.txt) return { ok: true, message: '配置未变化' };
    await backupBox(ctx, loc.fp);
    if (parseShellKeyValues(next).PROXY_MODE === '3' && (loc.kv.PROXY_MODE ?? files[1]?.kv.PROXY_MODE) !== '3') {
      const script = sq(`${ctx.boxRoot}/scripts/box.tproxy`);
      const r = await ksuExec(`sh ${script} stop`);
      if (r.errno !== 0) return { ok: false, error: `清理透明代理规则失败（${r.errno}）${r.stderr}` };
    }
    await ctx.writeAbsFileAtomic(loc.fp, next);
    return { ok: true, message: `已更新 ${loc.fp.split('/').pop()} 设置` };
  });
}

export async function ksuControlService(
  ctx: KsuBox4Context,
  action: 'start' | 'stop' | 'restart' | 'status' | 'recover',
  configFile = 'config.json'
): Promise<ServiceResult> {
  const binName = ctx.binPath.split('/').pop() || 'sing-box';
  if (action === 'status') {
    const r = await ksuExec(`pidof ${sq(binName)} >/dev/null 2>&1 && echo 1 || echo 0`);
    const running = r.stdout.trim() === '1';
    return { ok: true, running, message: running ? 'sing-box 运行中' : 'sing-box 未运行' };
  }
  if (!ctx.boxRoot) return { ok: false, message: '当前目录未检测到 box4' };
  const svc = `${ctx.boxRoot}/scripts/box.service`;
  const tproxy = `${ctx.boxRoot}/scripts/box.tproxy`;
  const ipt = `${ctx.boxRoot}/scripts/box.iptables`;
  const commands = ['rc=0'];
  const cleanup = action === 'stop' || action === 'recover';
  // Cleanup is best-effort. Startup and restart must stop at the first failure.
  function step(label: string, command: string, exists?: string) {
    const lines = [
      `${command} 2>&1`,
      'step_rc=$?',
      'if [ "$step_rc" -ne 0 ]; then',
      `  echo "${label} failed (rc=$step_rc)"`,
      cleanup ? '  if [ "$rc" -eq 0 ]; then rc=$step_rc; fi' : '  exit "$step_rc"',
      'fi'
    ];
    if (exists) lines.unshift(`if [ -f ${sq(exists)} ]; then`);
    if (exists) lines.push('fi');
    commands.push(...lines);
  }
  if (!cleanup) {
    const target = ctx.safeJoin(configFile || 'config.json');
    if (target !== ctx.safeJoin('config.json')) {
      return { ok: false, message: 'box.service 仅支持 config.json，请先激活所选配置' };
    }
    commands.push(`if [ ! -f ${sq(ctx.binPath)} ] || [ ! -x ${sq(ctx.binPath)} ]; then`,
      `  echo ${sq('内核不存在或不可执行：' + ctx.binPath)}`, '  exit 127', 'fi');
    step('kernel check', `${sq(ctx.binPath)} check -D ${sq(ctx.workDir)} -c ${sq(target)} --disable-color`);
  }
  function proxy(start: boolean) {
    commands.push(`if [ -f ${sq(tproxy)} ]; then`);
    const op = start ? 'start' : 'stop';
    step('tproxy ' + op, `sh ${sq(tproxy)} ${op}`);
    commands.push(`elif [ -f ${sq(ipt)} ]; then`);
    const legacy = start ? 'enable' : 'disable';
    step('iptables ' + legacy, `sh ${sq(ipt)} ${legacy}`);
    commands.push('fi');
  }
  if (action !== 'start') {
    if (action === 'recover') {
      step('tproxy stop', `sh ${sq(tproxy)} stop`, tproxy);
      step('iptables disable', `sh ${sq(ipt)} disable`, ipt);
    } else proxy(false);
    step('service stop', `sh ${sq(svc)} stop`);
  }
  if (!cleanup) {
    if (action === 'restart') commands.push('sleep 1');
    step('service start', `sh ${sq(svc)} start`);
    proxy(true);
  }
  commands.push('exit "$rc"');
  const cmd = commands.join('\n');
  const r = await ksuExec(cmd, {}, 45000);
  const out = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
  return { ok: r.errno === 0, message: out || (r.errno === 0 ? `box4 ${action} 完成` : `执行失败 (errno=${r.errno})`) };
}

export async function ksuReadLogs(ctx: KsuBox4Context, rel?: string, tail = 150): Promise<LogResult> {
  const candidates = [
    ...(ctx.boxRoot ? [
      `${ctx.boxRoot}/run/run.log`,
      `${ctx.boxRoot}/run/runs.log`,
      `${ctx.boxRoot}/run/error_sing-box.log`
    ] : []),
    `${ctx.workDir}/sing-box.log`
  ];
  const av = await ksuExec(candidates.map((p) => `[ -f ${sq(p)} ] && echo ${sq(p)}`).join('; '));
  const available = av.stdout.split(/\r?\n/).filter(Boolean);
  const target = rel && available.includes(rel) ? rel : available[0] || null;
  if (!target) return { file: null, available: [], content: '' };
  const r = await ksuExec(`tail -n ${Math.min(tail, 500)} ${sq(target)} | base64`);
  return { file: target, available, content: r.errno === 0 ? base64ToUtf8(r.stdout) : r.stderr };
}
