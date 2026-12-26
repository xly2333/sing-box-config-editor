import fs from 'node:fs';
import path from 'node:path';
import {
  httpError, isCandidateConfigName, listWorkspaceConfigFiles, parseConfig, pathKey, readText,
  resolveSafeFilePath, writeWithBackup
} from './fs-utils.mjs';
import { findSingBoxBin, isSingBoxRunning } from './service.mjs';
import { convertSubBody, parseUserinfoHeader } from './sub-convert.mjs';
import { fetchSubWithFallback } from './sub-fetch.mjs';
import { captureWriteGuard } from './write-guard.mjs';

const queues = new Map();
async function serialize(target, job) {
  if (!target) return job();
  const key = pathKey(target);
  const task = (queues.get(key) || Promise.resolve()).then(job, job);
  queues.set(key, task);
  try { return await task; }
  finally { if (queues.get(key) === task) queues.delete(key); }
}

function assertCachePath(root, target, configFile) {
  const rel = path.relative(root, target).replace(/\\/g, '/');
  const conflict = () => { throw httpError(409, '缓存路径与配置、规则集或非订阅文件冲突'); };
  if (/^(?:\.editor-|rulesets?\/)/i.test(rel) || /\.srs$/i.test(rel)) conflict();
  if (/^(?:(?:configs|confdir)\/)?[^/]+$/i.test(rel) && isCandidateConfigName(path.basename(target))) conflict();
  const key = pathKey(target);
  const files = new Set([...listWorkspaceConfigFiles(root), configFile]);
  for (const file of files) {
    const full = resolveSafeFilePath(root, file);
    if (pathKey(full) === key) conflict();
    if (!fs.existsSync(full)) continue;
    let config;
    try { config = parseConfig(readText(full)); }
    catch (err) {
      if (err.statusCode === 413) throw err;
      if (file === configFile || file === 'config.json' || /^(configs|confdir)\//i.test(file)) conflict();
      continue;
    }
    const rules = config.route?.rule_set;
    if (!Array.isArray(rules)) continue;
    for (const rule of rules) {
      if (typeof rule?.path !== 'string') continue;
      const tags = Array.isArray(rule.tag) ? rule.tag : [rule.tag ?? ''];
      for (const tag of tags) {
        const rulePath = rule.path.replaceAll('{tag}', () => String(tag)).replace(/\\/g, '/');
        if (pathKey(path.resolve(root, rulePath)) === key) conflict();
      }
    }
  }
  if (fs.existsSync(target)) {
    const text = readText(target).replace(/^\uFEFF?(?:#[^\n]*\n)*/, '').trim();
    if (text) {
      let doc;
      try { doc = parseConfig(text); } catch { /* 原生节点数组、YAML 和分享链接也可作为缓存 */ }
      if (doc && Array.isArray(doc.outbounds) && Object.keys(doc).every(k => k === 'outbounds')) return;
      if (doc && !Array.isArray(doc.servers) && !Array.isArray(doc.proxies)) conflict();
      const old = convertSubBody(text);
      if (!old.obs.length || old.failed) conflict();
    }
  }
}

export async function handleSubscription(body, res, workDir, boxRoot, mutate, sendJson, epoch) {
  const url = String(body.url || body.URL || '').trim();
  const tag = String(body.tag || body.Tag || '').trim();
  const rel = String(body.savePath || body.SavePath || '').trim() || (tag ? `source/${path.basename(tag)}.json` : '');
  const configFile = body.configFile || 'config.json';
  const target = rel && resolveSafeFilePath(workDir, rel);
  const checkWrite = target && captureWriteGuard(target, epoch);
  return serialize(target, async () => {
    if (target) {
      checkWrite();
      assertCachePath(workDir, target, configFile);
    }
    const response = await fetchSubWithFallback(url, body.proxyUrl || body.ProxyURL, workDir,
      () => isSingBoxRunning(workDir, findSingBoxBin(workDir, boxRoot)), { configFile });
    if (response.status < 200 || response.status >= 300) {
      throw httpError(502, `订阅服务器返回 HTTP ${response.status}`);
    }
    const { format, obs, errors = [], total } = convertSubBody(response.text);
    if (!obs.length || errors.length) {
      return sendJson(res, 422, {
        ok: false, rel, format, total, nodeCount: obs.length, errors,
        error: errors[0] || '未解析出有效节点，已保留原快照'
      });
    }
    const ui = String(response.headers['subscription-userinfo'] || '').trim();
    const content = (ui ? `# ${ui}\n` : '') + JSON.stringify({ outbounds: obs }, null, 2) + '\n';
    const backupName = target ? await mutate(() => {
      const full = resolveSafeFilePath(workDir, rel);
      assertCachePath(workDir, full, configFile);
      return writeWithBackup(workDir, full, content);
    }, checkWrite) : null;
    return sendJson(res, 200, {
      ok: true, format, nodeCount: obs.length, meta: parseUserinfoHeader(ui), savedPath: rel, content, backupName
    });
  });
}
