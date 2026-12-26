import { expandRuleSets } from '../core/analyzerHelpers';
import type { PlatformBridge, SubscriptionOptions, SubscriptionMeta, SubFetchResult } from '../core/types';
import { base64ToUtf8, ksuExec, sq } from './ksuShell';
import { configObject, isConfigPath } from './workspaceConfig';

export function relativePath(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(p => p && p !== '.');
  if (!parts.length || /^(?:\/|[A-Za-z]:)|[\r\n\0]/.test(normalized) || parts.includes('..')) {
    throw new Error('非法相对路径');
  }
  return parts.join('/');
}

async function ensureCacheTarget(bridge: PlatformBridge, rel: string) {
  for (const name of await bridge.listConfigFiles!()) {
    const cfg = configObject((await bridge.readFile(name)).content);
    for (const rs of expandRuleSets(cfg.route?.rule_set)) {
      if (!rs.path) continue;
      const path = rs.path.replace(/\\/g, '/');
      if (path.startsWith('/') ? path.endsWith('/' + rel) : relativePath(path) === rel) {
        throw new Error('订阅缓存与规则集路径冲突');
      }
    }
  }
  // Never repurpose an existing unrecognized file, even if the draft that
  // refers to it has not yet been saved to disk.
  let raw: string;
  try { raw = (await bridge.readFile(rel)).content; }
  catch (e: any) {
    if (e.code === 'ENOENT') return;
    throw e;
  }
  const cache = configObject(raw.trimStart().replace(/^#[^\n]*\n/, ''));
  if (!Array.isArray(cache.outbounds) || Object.keys(cache).some(k => k !== 'outbounds')) {
    throw new Error('目标不是订阅缓存，已阻止覆盖');
  }
}

export async function fetchKsuSubscription(
  bridge: PlatformBridge, opts: SubscriptionOptions, workDir: string, boxRoot: string,
  readAbsFile: (abs: string) => Promise<string | null>
): Promise<SubFetchResult> {
  const u = String(opts.url || '').trim();
  if (!u.startsWith('http://') && !u.startsWith('https://')) {
    return { ok: false, error: '订阅链接须以 http:// 或 https:// 开头' };
  }
  let rel = String(opts.savePath || '').trim();
  if (!rel && opts.tag) rel = `source/${opts.tag.replace(/[/\\]/g, '_')}.json`;
  if (rel) {
    try {
      rel = relativePath(rel);
      if (isConfigPath(rel) || rel.split('/').some(p => p.startsWith('.')) ||
          /^(?:ruleset|rulesets|scripts|bin)\//i.test(rel) || /\.(?:srs|bak)$/i.test(rel)) {
        throw new Error('订阅缓存不能覆盖配置、规则或管理文件');
      }
    } catch (e: any) { return { ok: false, error: e.message }; }
  }
  const stamp = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const tmpHdr = `/data/local/tmp/.sbe_hdr_${stamp}`;
  const tmpBody = `/data/local/tmp/.sbe_body_${stamp}`;
  const curlFind = `if [ -n ${sq(boxRoot)} ] && [ -x ${sq(boxRoot + '/bin/curl')} ]; then CURL=${sq(boxRoot + '/bin/curl')}; elif command -v curl >/dev/null 2>&1; then CURL=curl; else CURL=""; fi`;
  const explicitProxy = opts.proxyUrl && opts.proxyUrl !== 'auto' ? opts.proxyUrl : '';
  const autoProxyCheck = opts.proxyUrl === 'auto'
    ? `PROXY_OPT=""; for p in 7080 7890 10808; do if "$CURL" -s --max-time 1 -x "http://127.0.0.1:$p" http://127.0.0.1:1 >/dev/null 2>&1 || [ $? -eq 52 ] || [ $? -eq 56 ]; then PROXY_OPT="-x http://127.0.0.1:$p"; break; fi; done`
    : '';
  const fetchCmd = explicitProxy
    ? `"$CURL" -fsSL -m 25 -A 'sing-box/1.15.0 (sb-edit)' -x ${sq(explicitProxy)} -D ${sq(tmpHdr)} -o ${sq(tmpBody)} ${sq(u)}`
    : opts.proxyUrl === 'auto'
      ? `${autoProxyCheck}; "$CURL" -fsSL -m 25 -A 'sing-box/1.15.0 (sb-edit)' -D ${sq(tmpHdr)} -o ${sq(tmpBody)} ${sq(u)} || { [ -n "$PROXY_OPT" ] && "$CURL" -fsSL -m 25 -A 'sing-box/1.15.0 (sb-edit)' $PROXY_OPT -D ${sq(tmpHdr)} -o ${sq(tmpBody)} ${sq(u)}; }`
      : `"$CURL" -fsSL -m 25 -A 'sing-box/1.15.0 (sb-edit)' -D ${sq(tmpHdr)} -o ${sq(tmpBody)} ${sq(u)}`;
  try {
    const r = await ksuExec(`${curlFind}; if [ -z "$CURL" ]; then echo "NO_CURL" >&2; exit 45; fi; ${fetchCmd} && base64 ${sq(tmpBody)}`, {}, 40000);
    if (r.errno !== 0) return { ok: false, error: `拉取失败: ${r.stderr.trim() || ('curl exit ' + r.errno)}` };
    const rawBody = base64ToUtf8(r.stdout);
    const hdrTxt = (await readAbsFile(tmpHdr)) || '';
    let uiLine = '';
    for (const ln of hdrTxt.split(/\r?\n/)) {
      if (/^subscription-userinfo\s*:/i.test(ln)) uiLine = ln.slice(ln.indexOf(':') + 1).trim();
    }
    const { convertAnyInputToNodes } = await import('../core/subConvert');
    const conv = convertAnyInputToNodes(rawBody);
    if (conv.error || !conv.outbounds.length) return { ok: false, error: conv.error || '未解析出有效节点' };
    let meta: SubscriptionMeta | null = null;
    if (uiLine) {
      const m: SubscriptionMeta = {};
      for (const k of ['upload', 'download', 'total', 'expire'] as const) {
        const hit = new RegExp(`${k}\\s*=\\s*(\\d+)`, 'i').exec(uiLine);
        if (hit) m[k] = Number(hit[1]);
      }
      if (Object.keys(m).length > 0) meta = m;
    }
    const out = (uiLine ? `# ${uiLine}\n` : '') + JSON.stringify({ outbounds: conv.outbounds }, null, 2) + '\n';
    if (rel) {
      await ensureCacheTarget(bridge, rel);
      const result = await bridge.writeFile(rel, out, { backup: true, expectedWorkDir: workDir });
      if (!result.ok) return { ok: false, error: result.error || '订阅缓存写入失败' };
    }
    return { ok: true, format: conv.format, nodeCount: conv.outbounds.length, meta, savedPath: rel, content: out };
  } catch (e: any) {
    return { ok: false, error: e.message || '更新订阅失败' };
  } finally {
    await ksuExec(`rm -f ${sq(tmpHdr)} ${sq(tmpBody)}`).catch(() => {});
  }
}
