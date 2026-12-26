import { expandRuleSets, parseProviderFile } from './analyzerHelpers';
import { parseJsonc } from './jsonc';
import { WorkspaceMismatch } from './workspaceRead';
import { providerList } from './providerPaths';
import type { CompanionFileStatus, Box4ConfigInfo, ParsedProviderFile, PlatformBridge } from './types';

// Converters / zip reader are only needed on import, so they load on demand
const loadConverters = () => import('./subConvert');

export async function readCompanionFiles(
  b: PlatformBridge,
  cfgText: string,
  _b4: Box4ConfigInfo | null | undefined,
  overrideFiles?: Record<string, string>
): Promise<{
  localRuleSets: Record<string, any>;
  localRuleSetMeta?: Record<string, CompanionFileStatus>;
  providerFiles: Record<string, ParsedProviderFile>;
}> {
  const cfg = cfgText ? parseJsonc(cfgText).data : null;
  const localRuleSets: Record<string, any> = Object.create(null);
  const localRuleSetMeta: Record<string, CompanionFileStatus> = Object.create(null);
  const providerFiles: Record<string, ParsedProviderFile> = Object.create(null);
  const providers = providerList(cfg);
  const ruleSets = expandRuleSets(cfg?.route?.rule_set);
  const providerCounts = countTags(providers);
  const ruleSetCounts = countTags(ruleSets);

  async function read(relPath: string): Promise<{ raw: string } | { missing: boolean; error: string }> {
    try {
      const raw = overrideFiles && Object.hasOwn(overrideFiles, relPath)
        ? overrideFiles[relPath] : (await b.readFile(relPath)).content;
      if (typeof raw !== 'string') throw new Error('文件响应缺少内容');
      return { raw };
    } catch (e: any) {
      if (e instanceof WorkspaceMismatch) throw e;
      const error = String(e?.message || e);
      // A numeric file name or an error detail must not override HTTP/OS status.
      const missing = e?.status != null ? Number(e.status) === 404
        : e?.name === 'NotFoundError' || (e?.code != null ? e.code === 'ENOENT'
          : /文件不存在|找不到文件|no such file|\b(?:ENOENT|not found)\b|^(?:HTTP\s+)?404\b/i.test(error));
      return { missing, error };
    }
  }

  await Promise.all([
    ...ruleSets.map(async rs => {
      if (rs.type !== 'local' || rs.format !== 'source' || !rs.path) return;
      if (ruleSetCounts.get(rs.tag) !== 1) {
        localRuleSetMeta[rs.tag] = { relPath: '', status: 'read_error', error: '规则集标签重复，无法确定伴生文件' };
        return;
      }
      const relPath = rs.path.replace(/^\.\//, '');
      const file = await read(relPath);
      if ('error' in file) {
        localRuleSetMeta[rs.tag] = { relPath, status: file.missing ? 'missing' : 'read_error', error: file.error };
        return;
      }
      const { data, errors } = parseJsonc(file.raw.replace(/^\uFEFF/, ''));
      if (!Array.isArray(data?.rules)) {
        localRuleSetMeta[rs.tag] = { relPath, status: 'parse_error', error: errors[0]?.message || '缺少 rules 数组' };
        return;
      }
      localRuleSets[rs.tag] = data;
      localRuleSetMeta[rs.tag] = { relPath, status: 'ok' };
    }),
    ...providers.map(async p => {
      if (typeof p?.tag !== 'string' || !p.tag || !p.path) return;
      if (providerCounts.get(p.tag) !== 1) {
        providerFiles[p.tag] = { meta: null, nodes: [], loadError: 'Provider 标签重复，无法确定伴生文件' };
        return;
      }
      const relPath = String(p.path).replace(/^\.\//, '');
      const file = await read(relPath);
      if ('error' in file) {
        providerFiles[p.tag] = { relPath, meta: null, nodes: [], loadError: file.error, notFound: file.missing };
        return;
      }
      const { raw } = file;
      const parsed = parseProviderFile(raw);
      if (!parsed.nodes.length && !parsed.parseError) {
        const body = raw.trimStart().replace(/^#[^\n]*(?:\n|$)/, '');
        const obj = body.trim() ? parseJsonc(body).data : null;
        const list = Array.isArray(obj) ? obj : obj?.outbounds;
        if (!Array.isArray(list)) parsed.parseError = '缺少节点数组';
        else if (list.length) parsed.parseError = '节点数组中没有可识别的带标签节点';
      }
      providerFiles[p.tag] = { ...parsed, relPath, raw };
    })
  ]);
  return { localRuleSets, localRuleSetMeta, providerFiles };
}

function countTags(items: { tag?: unknown }[]) {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (typeof item?.tag === 'string') counts.set(item.tag, (counts.get(item.tag) ?? 0) + 1);
  }
  return counts;
}

export async function importExternalFile(
  bridge: PlatformBridge,
  file: File,
  callbacks: {
    loadWorkspace: (b: PlatformBridge, silent?: boolean, targetFile?: string) => Promise<void>;
    setImportedBox4: (b4: Box4ConfigInfo | null) => void;
    updateConfig: (next: string) => void;
    applyCompanions: (cfgText: string, b4: Box4ConfigInfo | null, files: Record<string, string>) => Promise<void>;
    notify: (msg: string, ok?: boolean) => void;
  }
): Promise<void> {
  try {
    const { convertExternalConfigToSingBox, extractZipWorkspace } = await loadConverters();
    if (file.name.toLowerCase().endsWith('.zip')) {
      const { ZIP_LIMIT } = await import('./zipWorkspace');
      if (file.size > ZIP_LIMIT) throw new Error('ZIP 超过 128 MiB');
      const buf = await file.arrayBuffer();
      const bundle = await extractZipWorkspace(buf);
      if (bridge.importWorkspaceBundle) {
        bridge.importWorkspaceBundle(bundle.files, bundle.box4, bundle.primaryConfig);
        await callbacks.loadWorkspace(bridge, false, bundle.primaryConfig);
        callbacks.notify(`已解包载入 ${file.name}（主配置 ${bundle.primaryConfig}，共 ${Object.keys(bundle.files).length} 个关联文件）`);
      } else {
        const nextContent = bundle.files[bundle.primaryConfig];
        callbacks.setImportedBox4(bundle.box4);
        callbacks.updateConfig(nextContent);
        await callbacks.applyCompanions(nextContent, bundle.box4, bundle.files);
        callbacks.notify(`已从 ${file.name} 提取 ${bundle.primaryConfig} 到草稿区（确认无误再点保存）`);
      }
      return;
    }

    const text = await file.text();
    const conv = convertExternalConfigToSingBox(text, file.name);
    if (conv.kind === 'invalid') {
      callbacks.notify(conv.error || `无法识别 ${file.name} 的配置格式`, false);
      return;
    }
    callbacks.setImportedBox4(null);
    callbacks.updateConfig(conv.content);
    await callbacks.applyCompanions(conv.content, null, {});
    if (conv.kind === 'converted') {
      callbacks.notify(`已将 ${file.name}（${conv.format}，${conv.nodeCount} 个节点）转换为 sing-box 草稿`);
    } else {
      callbacks.notify(`已载入 ${file.name} 到草稿区`);
    }
  } catch (e: any) {
    callbacks.notify(`导入失败: ${e?.message || e}`, false);
  }
}
