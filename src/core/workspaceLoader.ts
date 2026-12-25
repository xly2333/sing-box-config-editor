import { analyzeConfig, parseProviderFile } from './analyzer';
import { parseJsonc } from './jsonc';
import type { Box4ConfigInfo, ParsedProviderFile, PlatformBridge } from './types';

// Converters / zip reader are only needed on import, so they load on demand
const loadConverters = () => import('./subConvert');

export async function readCompanionFiles(
  b: PlatformBridge,
  cfgText: string,
  b4: Box4ConfigInfo | null | undefined,
  overrideFiles?: Record<string, string>
): Promise<{ localRuleSets: Record<string, any>; providerFiles: Record<string, ParsedProviderFile> }> {
  if (!cfgText) return { localRuleSets: {}, providerFiles: {} };
  const ana = analyzeConfig(cfgText, b4);
  const localMap: Record<string, any> = {};
  const localJobs = ana.expandedRuleSets
      .filter((rs) => rs.type === 'local' && rs.format === 'source' && rs.path)
      .map(async (rs) => {
        const rel = rs.path!.replace(/^\.\//, '');
        try {
          const content = overrideFiles && rel in overrideFiles
            ? overrideFiles[rel]
            : (await b.readFile(rel)).content;
          const parsed = parseJsonc(content);
          localMap[rs.tag] = parsed.data || { version: 1, rules: [] };
        } catch {
          localMap[rs.tag] = { version: 1, rules: [] };
        }
      });

  const pKey = ana.providerFieldKey;
  const provList: any[] = Array.isArray(ana.parsed?.[pKey]) ? ana.parsed[pKey] : [];
  const provMap: Record<string, ParsedProviderFile> = {};
  // Rule sets and providers are independent: fetch them in one parallel batch
  await Promise.all([
    ...localJobs,
    ...provList.map(async (p) => {
      if (!p?.tag || !p?.path) return;
      const rel = String(p.path).replace(/^\.\//, '');
      try {
        const content = overrideFiles && rel in overrideFiles
          ? overrideFiles[rel]
          : (await b.readFile(rel)).content;
        provMap[p.tag] = parseProviderFile(content);
      } catch {
        provMap[p.tag] = { meta: null, nodes: [] };
      }
    })
  ]);

  return { localRuleSets: localMap, providerFiles: provMap };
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
      const buf = await file.arrayBuffer();
      const bundle = await extractZipWorkspace(buf);
      if (bridge.importWorkspaceBundle) {
        bridge.importWorkspaceBundle(bundle.files, bundle.box4);
        await callbacks.loadWorkspace(bridge, false, bundle.primaryConfig);
        callbacks.notify(`已解包载入 ${file.name}（主配置 ${bundle.primaryConfig}，共 ${Object.keys(bundle.files).length} 个关联文件）`);
      } else {
        const rawPrimary = bundle.files[bundle.primaryConfig] || '';
        const conv = convertExternalConfigToSingBox(rawPrimary, bundle.primaryConfig);
        const nextContent = conv.kind === 'invalid' ? rawPrimary : conv.content;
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
    callbacks.updateConfig(conv.content);
    if (conv.kind === 'converted') {
      callbacks.notify(`已将 ${file.name}（${conv.format}，${conv.nodeCount} 个节点）转换为 sing-box 草稿`);
    } else {
      callbacks.notify(`已载入 ${file.name} 到草稿区`);
    }
  } catch (e: any) {
    callbacks.notify(`导入失败: ${e?.message || e}`, false);
  }
}
