import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { parseProviderFile } from '../core/analyzerHelpers';
import { insertJsoncArrayItems, normalizeUtf8Lf, parseJsonc, patchJsonc, removeJsoncArrayItem } from '../core/jsonc';
import type { ConfigAnalysis, ParsedProviderFile, PlatformBridge, ProviderNode, SubscriptionMeta } from '../core/types';
import { isTag, providerConflict, relativeFile } from './providerPaths';

export interface ProviderFiles {
  providerFiles: Record<string, ParsedProviderFile>;
  companionsLoading?: boolean;
  workspaceEpoch?: number;
  configFiles?: string[];
  expectedWorkDir?: string;
  onSaveLocalProvider: (tag: string, nodes: ProviderNode[], relPath?: string, meta?: SubscriptionMeta | null) => Promise<void | boolean>;
  onProviderFetched?: (tag: string, parsed: ParsedProviderFile, epoch?: number) => void;
}

type RawNode = Record<string, any>;

// W2-A's writer patches raw outbounds and verifies the original file snapshot.
// Keep the tab's public ProviderNode[] / SubscriptionMeta API independent of it.
export function workspaceProviderWriter(workspace: {
  providerFiles: ProviderFiles['providerFiles'];
  handleSaveLocalProvider: (tag: string, nodes: RawNode[], path?: string, file?: ParsedProviderFile) => Promise<boolean | void>;
}): ProviderFiles['onSaveLocalProvider'] {
  return async (tag, nodes, path, meta) => {
    const file = workspace.providerFiles[tag];
    if (!path || !file || file.meta !== meta || localError(file, path)) return false;
    return workspace.handleSaveLocalProvider(tag, nodes.map(n => n.raw), path, file);
  };
}

function sourceParts(raw: string) {
  const text = normalizeUtf8Lf(raw);
  const header = text.match(/^\s*#[^\n]*\n/)?.[0] ?? '';
  const body = text.slice(header.length);
  const { data } = parseJsonc(body);
  return { header, body, list: Array.isArray(data) ? data : data?.outbounds, array: Array.isArray(data) };
}

export function localError(file: ParsedProviderFile | undefined, path: string) {
  if (!file) return '尚未加载节点文件，请保存配置后重新加载';
  if (file.relPath !== undefined && relativeFile(file.relPath) !== path) return '文件路径已变更，请重新加载';
  if (file.loadError !== undefined) return file.notFound ? '未找到节点文件，请确认并创建后重新加载' : '节点文件读取失败，请重新加载';
  if (file.parseError !== undefined || !Array.isArray(file.nodes) ||
    file.nodes.some(n => !isTag(n?.tag) || n.raw?.tag !== n.tag)) return '节点文件解析失败，请修复后重新加载';
  if (file.raw !== undefined) {
    const { list } = sourceParts(file.raw);
    if (!Array.isArray(list) || list.length !== file.nodes.length ||
      list.some((n, i) => !isTag(n?.tag) || JSON.stringify(n) !== JSON.stringify(file.nodes[i]?.raw))) {
      return '原文件含无法安全映射的条目，请先检查节点数组';
    }
  }
  return '';
}

export function toProviderNodes(nodes: RawNode[]): ProviderNode[] {
  return nodes.map(raw => ({
    tag: raw.tag, type: String(raw.type || 'unknown'), raw,
    server: typeof raw.server === 'string' ? raw.server : undefined,
    server_port: typeof raw.server_port === 'number' ? raw.server_port : undefined
  }));
}

// The pre-epoch App callback accepts a path and rebuilds { outbounds }, losing
// the header and siblings. Only that shell needs this temporary bridge adapter.
export function legacyWriter(bridge: PlatformBridge, files: ProviderFiles, active: () => boolean): ProviderFiles['onSaveLocalProvider'] {
  return async (tag, nodes, rel) => {
    const file = files.providerFiles[tag];
    if (!rel || !file?.raw || localError(file, rel) || !files.onProviderFetched) return false;
    const { header, body, array, list } = sourceParts(file.raw);
    const base = array ? [] : ['outbounds'];
    const rawNodes = nodes.map(n => n.raw);
    // Appending or editing one item should not reformat neighboring entries.
    let text = body;
    const common = Math.min(list.length, rawNodes.length);
    const changed = rawNodes.slice(0, common).flatMap((n, i) => n === file.nodes[i].raw ? [] : [i]);
    if (changed.length <= 1 && list.length <= rawNodes.length) {
      if (changed.length) text = patchJsonc(text, [...base, changed[0]], rawNodes[changed[0]]);
      text = insertJsoncArrayItems(text, base, common, rawNodes.slice(common));
    } else if (list.length === rawNodes.length + 1 &&
      rawNodes.every((n, i) => n === file.nodes[i + (i >= (changed[0] ?? common) ? 1 : 0)].raw)) {
      text = removeJsoncArrayItem(text, base, changed[0] ?? common);
    } else {
      text = patchJsonc(text, base, rawNodes);
    }
    const updated = header + text;
    const parsed = parseProviderFile(updated);
    if (parsed.parseError || JSON.stringify(parsed.nodes.map(n => n.raw)) !== JSON.stringify(rawNodes)) return false;
    const before = await bridge.readFile(rel);
    if (!active() || before.content !== file.raw) return false;
    const res = await bridge.writeFile(rel, updated, { backup: true, checkBeforeWrite: false, expectedWorkDir: files.expectedWorkDir });
    if (!res.ok || !active()) return false;
    files.onProviderFetched(tag, { ...parsed, raw: updated, relPath: rel }, files.workspaceEpoch);
    return true;
  };
}

export function useLocalProvider(props: ProviderFiles & {
  analysis: ConfigAnalysis;
  onNotify: (message: string, ok?: boolean) => void;
}, provider: any) {
  const { analysis, providerFiles, configFiles, companionsLoading, workspaceEpoch, onSaveLocalProvider, onNotify } = props;
  const tag = isTag(provider?.tag) ? provider.tag : '';
  const path = relativeFile(provider?.path);
  const file = Object.hasOwn(providerFiles, tag) ? providerFiles[tag] : undefined;
  const reason = useMemo(() => companionsLoading ? '伴生文件加载中'
    : providerConflict(analysis, configFiles ?? [], tag, path, provider) || localError(file, path),
    [analysis, configFiles, provider, file, tag, path, companionsLoading]);
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const current = useRef<object | null>(null);
  const target = useMemo(() => ({}), [tag, path, workspaceEpoch, reason, file]);
  useLayoutEffect(() => {
    current.current = target;
    return () => { current.current = null; };
  }, [target]);

  const saveLocal = async (next: RawNode[]) => {
    if (reason || lock.current || current.current !== target || !file) return false;
    if (next.some(n => !isTag(n.tag))) {
      onNotify('存在缺少名称的节点，未写入文件', false);
      return false;
    }
    lock.current = true;
    setSaving(true);
    try {
      const saved = await onSaveLocalProvider(tag, toProviderNodes(next), path, file.meta);
      if (saved === false) throw new Error();
      return true;
    } catch {
      if (current.current === target) onNotify('节点文件保存失败，请检查文件状态并重试', false);
      return false;
    } finally {
      lock.current = false;
      setSaving(false);
    }
  };
  return { localProvTag: tag, localProvPath: path, localNodes: reason ? [] : file!.nodes, reason, saving, saveLocal };
}
