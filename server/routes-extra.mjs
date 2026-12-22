import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  atomicWrite, backupDir, cleanProfileName, isWindows, profilesDir,
  pruneBackups, readTailLines, resolveSafeFilePath, uniqueBackupStamp
} from './fs-utils.mjs';
import {
  ALLOWED_BOX4_KEYS, CGNAT8_RE, formatValidatedBox4Value,
  locateBox4Cgnat, replaceShellKVLine, resolveBoxRoot, rewriteCgnatInBox4Text
} from './box4.mjs';
import { runSingBoxCheck } from './service.mjs';

const execFileAsync = promisify(execFile);

export async function handleProfilesRoute(req, res, pathname, workDir, boxRoot, readBody, sendJson) {
  const pdir = profilesDir(workDir);
  if (pathname === '/api/profiles' && req.method === 'GET') {
    if (!fs.existsSync(pdir)) return sendJson(res, 200, { profiles: [] });
    const profiles = [];
    for (const fn of fs.readdirSync(pdir)) {
      if (!fn.endsWith('.json')) continue;
      try {
        const st = fs.statSync(path.join(pdir, fn));
        if (!st.isDirectory()) profiles.push({ name: fn.slice(0, -5), bytes: st.size, mtime: Math.trunc(st.mtimeMs) });
      } catch { /* ignore */ }
    }
    profiles.sort((a, b) => b.mtime - a.mtime);
    return sendJson(res, 200, { profiles });
  }
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
  const body = await readBody(req);
  if (pathname === '/api/profiles/save') {
    const nm = cleanProfileName(body.name ?? body.Name);
    if (!nm) return sendJson(res, 400, { error: '方案名称不能为空' });
    atomicWrite(path.join(pdir, `${nm}.json`), String(body.content ?? body.Content ?? ''));
    return sendJson(res, 200, { ok: true, name: nm });
  }
  if (pathname === '/api/profiles/activate') {
    const nm = cleanProfileName(body.name ?? body.Name);
    const targetRel = String(body.targetConfig || 'config.json').trim() || 'config.json';
    const fp = path.join(pdir, `${nm}.json`);
    if (!nm || !fs.existsSync(fp)) return sendJson(res, 404, { error: '方案不存在' });
    const cfgPath = resolveSafeFilePath(workDir, targetRel);
    const content = fs.readFileSync(fp, 'utf8');
    const chk = await runSingBoxCheck(workDir, boxRoot, content);
    if (!chk.ok && !chk.skipped) return sendJson(res, 422, { ok: false, error: '该方案未通过 sing-box check', check: chk });
    if (fs.existsSync(cfgPath)) {
      const bdir = backupDir(workDir);
      fs.mkdirSync(bdir, { recursive: true });
      fs.copyFileSync(cfgPath, path.join(bdir, `${targetRel.replace(/[\\/]/g, '_')}.pre-profile-${uniqueBackupStamp()}.bak`));
      pruneBackups(bdir, 30);
    }
    atomicWrite(cfgPath, content);
    return sendJson(res, 200, { ok: true, name: nm, content, check: chk });
  }
  if (pathname === '/api/profiles/delete') {
    const nm = cleanProfileName(body.name ?? body.Name);
    const fp = path.join(pdir, `${nm}.json`);
    if (!nm || !fs.existsSync(fp)) return sendJson(res, 404, { error: '方案不存在' });
    fs.unlinkSync(fp);
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/profiles/rename') {
    const f = cleanProfileName(body.from ?? body.From), t = cleanProfileName(body.to ?? body.To);
    if (!f || !t) return sendJson(res, 400, { error: '名称不能为空' });
    const src = path.join(pdir, `${f}.json`), dst = path.join(pdir, `${t}.json`);
    if (!fs.existsSync(src)) return sendJson(res, 404, { error: '原方案不存在' });
    if (f !== t) {
      if (fs.existsSync(dst)) return sendJson(res, 409, { error: `目标方案名已存在: ${t}` });
      fs.renameSync(src, dst);
    }
    return sendJson(res, 200, { ok: true, name: t });
  }
  return sendJson(res, 404, { error: 'Profile endpoint not found' });
}

export async function handleBox4Route(req, res, pathname, workDir, explicitBoxRoot, enqueueMutation, readBody, sendJson) {
  const isPost = pathname !== '/api/box4/extra';
  if ((isPost && req.method !== 'POST') || (!isPost && req.method !== 'GET')) {
    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  }
  const runBox4 = async () => {
    const boxRoot = resolveBoxRoot(workDir, explicitBoxRoot);
    const loc = locateBox4Cgnat(boxRoot);
    if (!loc) {
      return sendJson(res, 200, isPost ? { ok: false, available: false, error: '未找到 tproxy.conf 或 box.config' } : { available: false });
    }
    const hasIssue = CGNAT8_RE.test(loc.v4);
    const baseName = path.basename(loc.fp);
    if (pathname === '/api/box4/fix-cgnat') {
      if (!hasIssue) return sendJson(res, 200, { ok: true, message: `${baseName} 已放行 Tailscale 网段，无需修改` });
      fs.writeFileSync(`${loc.fp}.bak`, loc.txt, 'utf8');
      atomicWrite(loc.fp, rewriteCgnatInBox4Text(loc.txt));
      return sendJson(res, 200, { ok: true, message: `已修复 ${baseName}（拆分 100.0.0.0/8 放行 Tailscale 100.64.0.0/10）` });
    }
    if (pathname === '/api/box4/update') {
      const patch = await readBody(req);
      const validated = {};
      for (const [k, val] of Object.entries(patch || {})) {
        if (ALLOWED_BOX4_KEYS.has(k)) validated[k] = formatValidatedBox4Value(k, val);
      }
      if (!isWindows() && validated.PROXY_MODE === '3' && loc.kv.PROXY_MODE !== '3') {
        const tpScript = path.join(boxRoot, 'scripts', 'box.tproxy');
        const shBin = fs.existsSync('/system/bin/sh') ? '/system/bin/sh' : 'sh';
        if (fs.existsSync(tpScript)) await execFileAsync(shBin, [tpScript, 'stop'], { timeout: 15000 }).catch(() => {});
      }
      fs.writeFileSync(`${loc.fp}.bak`, loc.txt, 'utf8');
      let next = loc.txt;
      for (const [k, formatted] of Object.entries(validated)) next = replaceShellKVLine(next, k, formatted);
      atomicWrite(loc.fp, next);
      return sendJson(res, 200, { ok: true, message: `已更新 ${baseName} 设置` });
    }
    const isTruthy = (v) => ['1', 'true'].includes(String(v || '').trim().toLowerCase());
    return sendJson(res, 200, {
      available: true, tproxyConf: loc.fp, hasTailscaleCgnatIssue: hasIssue, bypassIpv4: loc.v4,
      blockQuic: isTruthy(loc.kv.BLOCK_QUIC), perfMode: isTruthy(loc.kv.PERFORMANCE_MODE),
      proxyMode: Number(loc.kv.PROXY_MODE) || 0, proxyIpv6: Number(loc.kv.PROXY_IPV6) || 0,
      appProxyEnable: isTruthy(loc.kv.APP_PROXY_ENABLE), appProxyMode: loc.kv.APP_PROXY_MODE || 'blacklist',
      bypassAppsList: loc.kv.BYPASS_APPS_LIST || '', proxyAppsList: loc.kv.PROXY_APPS_LIST || ''
    });
  };
  return isPost ? await enqueueMutation(runBox4) : await runBox4();
}

export function handleLogsRoute(url, res, workDir, explicitBoxRoot, sendJson) {
  const rawTail = Number.parseInt(url.searchParams.get('tail') || '150', 10);
  const tail = Number.isFinite(rawTail) && rawTail > 0 ? Math.min(rawTail, 1000) : 150;
  const reqRel = (url.searchParams.get('rel') || '').trim();
  const available = [];
  const pathMap = new Map();
  const addCand = (label, absPath) => {
    if (pathMap.has(label)) return;
    try {
      const st = fs.statSync(absPath);
      if (!st.isDirectory()) { available.push(label); pathMap.set(label, absPath); }
    } catch { /* ignore */ }
  };
  addCand('sing-box.log', path.join(workDir, 'sing-box.log'));
  const logDir = path.join(workDir, 'log');
  if (fs.existsSync(logDir)) {
    const sub = [];
    for (const f of fs.readdirSync(logDir)) {
      if (!f.endsWith('.log')) continue;
      try {
        const st = fs.statSync(path.join(logDir, f));
        if (!st.isDirectory()) sub.push({ f, m: st.mtimeMs });
      } catch { /* ignore */ }
    }
    sub.sort((a, b) => b.m - a.m);
    for (const item of sub.slice(0, 8)) addCand(`log/${item.f}`, path.join(logDir, item.f));
  }
  if (!isWindows()) {
    const br = resolveBoxRoot(workDir, explicitBoxRoot);
    if (br) {
      for (const r of ['run/run.log', 'run/runs.log', 'run/error_sing-box.log', 'run/check.log', 'sbedit/sb-edit.log']) {
        addCand(`box/${r}`, path.join(br, r));
      }
    }
  }
  let chosen = null;
  if (reqRel) {
    if (pathMap.has(reqRel)) chosen = reqRel;
    else {
      try {
        const safe = resolveSafeFilePath(workDir, reqRel);
        if (fs.existsSync(safe) && !fs.statSync(safe).isDirectory()) { chosen = reqRel; pathMap.set(reqRel, safe); }
      } catch { /* fallback */ }
    }
  }
  if (!chosen && available.length > 0) chosen = available[0];
  const content = chosen ? readTailLines(pathMap.get(chosen), tail) : '';
  return sendJson(res, 200, { file: chosen, available, content });
}
