import fs from 'node:fs';
import path from 'node:path';
import {
  atomicWrite, backupDir, backupExisting, cleanProfileName, httpError, isWindows,
  parseConfig, prepareWrite, profilesDir, pruneBackups, readConfigFile, readTailLines,
  resolveSafeFilePath, resolveSafePath, writeWithBackup
} from './fs-utils.mjs';
import {
  ALLOWED_BOX4_KEYS, CGNAT8_RE, appProxyMode, flagValue, formatValidatedBox4Value, modeValue,
  locateBox4Cgnat, replaceShellKVLine, resolveBoxRoot, rewriteCgnatInBox4Text
} from './box4.mjs';
import { runSingBoxCheck, stopProxy } from './service.mjs';
import { markWritten } from './write-guard.mjs';

// 列表返回的名称即身份。只在创建新名称时剥掉一次可选扩展名。
function profileName(input, creating = false) {
  const name = typeof input === 'string' ? (creating ? cleanProfileName(input) : input.trim()) : '';
  if (!name || /[/\\:\0]/.test(name) || name === '.' || name === '..') throw httpError(400, '方案名称为空或无效');
  return name;
}

export async function handleProfilesRoute(req, res, pathname, workDir, boxRoot, body, send) {
  const sendJson = (response, status, data) => send(response, status, { workDir, ...data });
  const pdir = profilesDir(workDir);
  if (pathname === '/api/profiles' && req.method === 'GET') {
    if (!fs.existsSync(pdir)) return sendJson(res, 200, { profiles: [] });
    const profiles = [];
    for (const fn of fs.readdirSync(pdir)) {
      if (!fn.endsWith('.json')) continue;
      try {
        const st = fs.lstatSync(path.join(pdir, fn));
        if (st.isFile()) profiles.push({ name: fn.slice(0, -5), bytes: st.size, mtime: Math.trunc(st.mtimeMs) });
      } catch { /* ignore */ }
    }
    profiles.sort((a, b) => b.mtime - a.mtime);
    return sendJson(res, 200, { profiles });
  }
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
  if (!['save', 'activate', 'delete', 'rename'].some(op => pathname === '/api/profiles/' + op)) {
    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  }
  if (typeof body === 'function') body = await body(req);
  const rename = pathname.endsWith('/rename'), save = pathname.endsWith('/save');
  const input = rename ? body.from ?? body.From : body.name ?? body.Name;
  const exact = typeof input === 'string' ? input.trim() : '';
  const existing = save && /\.json$/i.test(exact) && !/[/\\:\0]/.test(exact) &&
    fs.existsSync(resolveSafeFilePath(pdir, exact + '.json'));
  const name = profileName(input, save && !existing);
  const fp = resolveSafeFilePath(pdir, name + '.json');
  if (save) {
    if (body.createOnly !== undefined && typeof body.createOnly !== 'boolean') {
      throw httpError(400, 'createOnly 必须是布尔值');
    }
    const content = body.content ?? body.Content;
    parseConfig(content);
    if (body.createOnly === true) {
      atomicWrite(fp, content, { createOnly: true });
      return sendJson(res, 200, { ok: true, name, backupName: null });
    }
    const backupName = writeWithBackup(workDir, fp, content);
    return sendJson(res, 200, { ok: true, name, backupName });
  }
  if (!fs.existsSync(fp)) return sendJson(res, 404, { ok: false, error: '方案不存在' });
  if (pathname.endsWith('/activate')) {
    const rel = String(body.targetConfig || 'config.json').trim() || 'config.json';
    const target = resolveSafeFilePath(workDir, rel);
    let content;
    try { content = readConfigFile(fp).content; }
    catch (err) {
      if (err.statusCode !== 422) throw err;
      return sendJson(res, 422, { ok: false, rel, error: err.message });
    }
    const check = await runSingBoxCheck(workDir, boxRoot, content);
    if (check.skipped && body.forceSkipCheck !== true) {
      return sendJson(res, 409, {
        ok: false, skipped: true, needsConfirm: true, rel, check, error: '未找到内核，需明确确认跳过预检才能激活方案'
      });
    }
    if (!check.ok && !check.skipped) {
      return sendJson(res, 422, { ok: false, rel, error: '该方案未通过 sing-box check', check });
    }
    const backupName = writeWithBackup(workDir, target, content);
    markWritten(target);
    return sendJson(res, 200, { ok: true, name, content, check, backupName });
  }
  if (rename) {
    const to = profileName(body.to ?? body.To, true);
    const dst = resolveSafeFilePath(pdir, to + '.json');
    if (name !== to) {
      if (fs.existsSync(dst)) return sendJson(res, 409, { ok: false, error: '目标方案名已存在' });
      fs.renameSync(fp, dst);
    }
    return sendJson(res, 200, { ok: true, name: to });
  }
  fs.unlinkSync(fp);
  return sendJson(res, 200, { ok: true });
}

async function commitBoxChanges(workDir, changes, cleanup) {
  const prepared = [], committed = [], backups = new Set();
  let restoreProxy;
  try {
    for (const [file, data] of changes) {
      if (data === file.txt) continue;
      prepared.push({ file, write: prepareWrite(file.fp, data) });
      backups.add(backupExisting(workDir, file.fp, 'box4_' + path.basename(file.fp)));
    }
    if (cleanup) restoreProxy = await cleanup();
    for (const { file, write } of prepared) {
      write.commit();
      committed.push(file);
    }
    if (committed.length) pruneBackups(backupDir(workDir), 30, backups);
    for (const file of committed) markWritten(file.fp);
  } catch (err) {
    let failed = false;
    for (const file of committed.reverse()) {
      try { atomicWrite(file.fp, file.original); } catch { failed = true; }
    }
    try { await restoreProxy?.(); } catch { failed = true; }
    if (failed) throw httpError(502, '写入失败，未能完整恢复 box4 配置或透明代理，请检查服务状态');
    throw err;
  } finally {
    for (const { write } of prepared) write.discard();
  }
}

export async function handleBox4Route(req, res, pathname, workDir, explicitBoxRoot, body, sendJson, legacySend) {
  // 兼容原先传入 enqueueMutation、readBody、sendJson 的调用方。新入口已统一读取和排队。
  if (legacySend) {
    const enqueue = body, read = sendJson;
    const dispatch = async () => handleBox4Route(req, res, pathname, workDir, explicitBoxRoot,
      req.method === 'POST' ? await read(req) : {}, legacySend);
    return req.method === 'POST' ? enqueue(dispatch) : dispatch();
  }
  const isPost = pathname !== '/api/box4/extra';
  if (req.method !== (isPost ? 'POST' : 'GET')) return sendJson(res, 405, { workDir, ok: false, error: 'Method not allowed' });
  const root = resolveBoxRoot(workDir, explicitBoxRoot);
  const loc = locateBox4Cgnat(root);
  if (!loc) {
    return sendJson(res, 200, isPost ? { ok: false, available: false, error: '未找到 box4 配置' } : { workDir, available: false });
  }
  const { kv, origins, files } = loc;
  const hasIssue = CGNAT8_RE.test(loc.v4);
  if (!isPost) {
    const ipv6 = flagValue(kv.PROXY_IPV6);
    return sendJson(res, 200, {
      workDir, available: true, tproxyConf: loc.fp, hasTailscaleCgnatIssue: hasIssue, bypassIpv4: loc.v4,
      blockQuic: flagValue(kv.BLOCK_QUIC) ?? undefined, perfMode: flagValue(kv.PERFORMANCE_MODE) ?? undefined,
      proxyMode: modeValue(kv.PROXY_MODE) ?? undefined, proxyIpv6: ipv6 === null ? undefined : Number(ipv6),
      appProxyEnable: flagValue(kv.APP_PROXY_ENABLE) ?? undefined, appProxyMode: appProxyMode(kv),
      bypassAppsList: kv.BYPASS_APPS_LIST || '', proxyAppsList: kv.PROXY_APPS_LIST || ''
    });
  }
  const changes = new Map();
  if (pathname.endsWith('/fix-cgnat')) {
    if (!hasIssue) return sendJson(res, 200, { ok: true, message: '已放行 Tailscale 网段，无需修改' });
    for (const file of files) if (CGNAT8_RE.test(file.v4)) changes.set(file, rewriteCgnatInBox4Text(file.txt));
    await commitBoxChanges(workDir, changes);
    if (CGNAT8_RE.test(locateBox4Cgnat(root).v4)) throw httpError(409, 'CGNAT 修复未生效');
    return sendJson(res, 200, { ok: true, message: '已拆分 100.0.0.0/8 放行 Tailscale 100.64.0.0/10' });
  }
  let cleanup;
  for (const [key, val] of Object.entries(body)) {
    if (!ALLOWED_BOX4_KEYS.has(key)) continue;
    const formatted = formatValidatedBox4Value(key, val);
    const alias = { PROXY_IPV6: 'ipv6', APP_PROXY_MODE: 'proxy_mode' }[key];
    const field = alias && origins.has(alias) && (key === 'APP_PROXY_MODE' || !origins.has(key)) ? alias : key;
    const file = origins.get(field) || files[0];
    changes.set(file, replaceShellKVLine(changes.get(file) ?? file.txt, field, formatted));
    if (!isWindows() && key === 'PROXY_MODE' && formatted === '3' && modeValue(kv.PROXY_MODE) !== 3) {
      cleanup = () => stopProxy(root, true);
    }
  }
  await commitBoxChanges(workDir, changes, cleanup);
  return sendJson(res, 200, { ok: true, message: '已更新 box4 设置' });
}

export function handleLogsRoute(url, res, workDir, explicitBoxRoot, sendJson) {
  const rawTail = Number.parseInt(url.searchParams.get('tail') || '150', 10);
  const tail = Number.isFinite(rawTail) && rawTail > 0 ? Math.min(rawTail, 1000) : 150;
  const reqRel = (url.searchParams.get('rel') || '').trim();
  const available = [];
  const pathMap = new Map();
  const addCand = (label, root = workDir, rel = label) => {
    if (pathMap.has(label)) return;
    try {
      const absPath = resolveSafeFilePath(root, rel);
      const st = fs.statSync(absPath);
      if (st.isFile()) { available.push(label); pathMap.set(label, absPath); }
    } catch { /* ignore */ }
  };
  addCand('sing-box.log');
  try {
    const logDir = resolveSafePath(workDir, 'log');
    const sub = [];
    for (const f of fs.readdirSync(logDir)) {
      if (!f.endsWith('.log')) continue;
      try {
        const st = fs.statSync(resolveSafeFilePath(workDir, `log/${f}`));
        if (st.isFile()) sub.push({ f, m: st.mtimeMs });
      } catch { /* ignore */ }
    }
    sub.sort((a, b) => b.m - a.m);
    for (const item of sub.slice(0, 8)) addCand(`log/${item.f}`);
  } catch { /* No readable, link-free log directory. */ }
  if (!isWindows()) {
    const br = resolveBoxRoot(workDir, explicitBoxRoot);
    if (br) {
      for (const r of ['run/run.log', 'run/runs.log', 'run/error_sing-box.log', 'run/check.log', 'sbedit/sb-edit.log']) {
        addCand(`box/${r}`, br, r);
      }
    }
  }
  let chosen = null;
  if (reqRel) {
    if (pathMap.has(reqRel)) chosen = reqRel;
    else {
      const safe = resolveSafeFilePath(workDir, reqRel);
      if (fs.statSync(safe, { throwIfNoEntry: false })?.isFile()) { chosen = reqRel; pathMap.set(reqRel, safe); }
    }
  }
  if (!chosen && available.length > 0) chosen = available[0];
  const content = chosen ? readTailLines(pathMap.get(chosen), tail) : '';
  return sendJson(res, 200, { file: chosen, available, content });
}
