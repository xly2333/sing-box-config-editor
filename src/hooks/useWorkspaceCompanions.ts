import { useEffect, useRef, useState } from 'react';
import { parseProviderFile } from '../core/analyzer';
import { normalizeUtf8Lf, parseJsonc, patchJsonc } from '../core/jsonc';
import type { ConfigAnalysis, ParsedProviderFile, PlatformBridge, CompanionFileStatus } from '../core/types';
import { readCompanionFiles } from '../core/workspaceLoader';
import { WorkspaceMismatch } from '../core/workspaceRead';
import { providerList } from '../core/providerPaths';

interface Props {
  bridge: PlatformBridge | null;
  workspaceEpoch: number;
  revision: number;
  loading: boolean;
  analysis: ConfigAnalysis;
  rawConfig: string;
  overrides?: Record<string, string>;
  configFiles: string[];
  current: () => boolean;
  notify: (message: string, ok?: boolean) => void;
  onProviders: (files: ParsedProviderFile[]) => void;
  onMismatch: (message: string) => void;
}

type Cache = {
  key: string;
  localRuleSets: Record<string, any>;
  localRuleSetMeta: Record<string, CompanionFileStatus>;
  providerFiles: Record<string, ParsedProviderFile>;
};

function path(value: unknown): string {
  if (typeof value !== 'string') return '';
  const rel = value.replace(/\\/g, '/').replace(/^(\.\/)+/, '');
  if (rel.includes(':') || rel.split('/').some(p => !p || p === '.' || p === '..')) return '';
  return rel;
}

function providerText(file: ParsedProviderFile, nodes: Record<string, any>[]) {
  if (file.notFound) return JSON.stringify({ outbounds: nodes }, null, 2) + '\n';
  if (!file.raw) throw new Error('缺少原始节点文件，请刷新后重试');
  const raw = normalizeUtf8Lf(file.raw);
  const header = raw.match(/^\s*#[^\n]*\n/)?.[0] ?? '';
  const body = raw.slice(header.length);
  const doc = parseJsonc(body).data;
  const list = Array.isArray(doc) ? doc : doc?.outbounds;
  if (!Array.isArray(list) || list.length !== file.nodes.length) throw new Error('节点文件含未识别内容，已阻止覆盖');
  const next = patchJsonc(body, Array.isArray(doc) ? [] : ['outbounds'], nodes);
  return header + next;
}

export function useWorkspaceCompanions({
  bridge, workspaceEpoch, revision, loading, analysis, rawConfig, overrides, configFiles, current, notify, onProviders, onMismatch
}: Props) {
  const [cache, setCache] = useState<Cache>();
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  function reloadCompanions() {
    generation.current++;
    setRetry(n => n + 1);
  }
  const latest = useRef<Cache | undefined>(undefined);
  const queues = useRef(new Map<string, Promise<boolean>>());
  const rules = analysis.expandedRuleSets;
  const providers = providerList(analysis.parsed);
  // Include binding identity, not the entire draft. Undo/redo and path edits
  // invalidate the visible data in the render that changed the binding.
  const key = JSON.stringify([workspaceEpoch, retry, !!analysis.parsed,
    rules.map(r => [r.tag, r.path, r.type, r.format]),
    providers.map(p => [p?.tag, p?.path, p?.type, p?.url])]);
  const ready = !!cache && cache.key === key && !loading;
  const companionsLoading = !ready && !!analysis.parsed;
  const localRuleSetMeta: Cache['localRuleSetMeta'] = ready ? cache.localRuleSetMeta : Object.create(null);
  const localRuleSets: Cache['localRuleSets'] = ready ? cache.localRuleSets : Object.create(null);
  const providerFiles: Cache['providerFiles'] = ready ? cache.providerFiles : Object.create(null);

  function publish(next: Cache) {
    latest.current = next;
    setCache(next);
    onProviders(Object.values(next.providerFiles));
  }

  useEffect(() => {
    if (ready) return;
    latest.current = undefined;
    setCache(undefined);
    if (!bridge || loading || !analysis.parsed) return;
    const id = ++generation.current;
    const active = () => generation.current === id && current();
    const pendingWrites = [...queues.current.values()];
    void (async () => {
      if (pendingWrites.length) await Promise.allSettled(pendingWrites);
      if (!active()) return;
      const result = await readCompanionFiles(bridge, rawConfig, null, overrides);
      if (active()) publish({ ...result, key, localRuleSetMeta: result.localRuleSetMeta ?? Object.create(null) });
    })().catch(e => {
      if (!active()) return;
      if (e instanceof WorkspaceMismatch) return onMismatch(e.message);
      publish({ key, localRuleSets: {}, localRuleSetMeta: {}, providerFiles: {} });
      notify('伴生文件读取失败，已暂停写入：' + e.message, false);
    });
    return () => { generation.current++; };
  }, [key, ready, loading, revision, bridge]);

  function reject(message: string) {
    notify(message, false);
    return false;
  }

  function unique(rel: string) {
    if (!rel || /\.srs$/i.test(rel) || configFiles.some(f => path(f).toLowerCase() === rel.toLowerCase())) return false;
    return [...rules, ...providers].filter(item => path(item?.path).toLowerCase() === rel.toLowerCase()).length === 1;
  }

  function enqueue(rel: string, unchanged: (state: Cache) => boolean, content: () => string,
    apply: (state: Cache, text: string) => Cache): Promise<boolean> {
    if (!bridge || !ready || !current()) return Promise.resolve(reject('伴生文件尚未就绪，请稍后重试'));
    if (overrides && Object.hasOwn(overrides, rel)) return Promise.resolve(reject('ZIP 预览与磁盘文件可能不同，请先重新加载磁盘配置'));
    const jobs = queues.current;
    const id = rel.toLowerCase();
    const run = async () => {
      if (!current()) return false;
      const base = latest.current;
      // The forms submit full snapshots. A queued edit based on an obsolete
      // snapshot must be retried against the first write's result.
      if (!base || base.key !== key || !unchanged(base)) return reject('伴生文件已更新，请基于最新内容重试');
      const text = content();
      const result = await bridge.writeFile(rel, text, { backup: true, checkBeforeWrite: false });
      if (!current() || latest.current?.key !== key) {
        if (result.ok && latest.current === base) reloadCompanions();
        return false;
      }
      if (!result.ok) return reject(result.error || '保存伴生文件失败');
      publish(apply(latest.current, text));
      notify('已保存 ' + rel);
      return true;
    };
    const job = (jobs.get(id) ?? Promise.resolve()).then(run).catch(e => {
      if (current()) reject('保存伴生文件失败：' + e.message);
      return false;
    }).finally(() => {
      if (jobs.get(id) === job) jobs.delete(id);
    });
    jobs.set(id, job);
    return job;
  }

  async function handleSaveLocalRuleSet(tag: string, nextData: any, relPath?: string) {
    if (!current()) return false;
    if (!ready) return reject('规则集尚未加载完成');
    const matches = rules.filter(r => r.tag === tag);
    const rs = matches[0];
    const rel = path(rs?.path);
    const meta = localRuleSetMeta[tag];
    if (matches.length !== 1 || rs.type !== 'local' || rs.format !== 'source' || !unique(rel) ||
      (relPath !== undefined && path(relPath) !== rel)) return reject('只能写入路径唯一的本地 source 规则集');
    if (path(meta?.relPath) !== rel || !['ok', 'missing'].includes(meta.status) || !Array.isArray(nextData?.rules)) {
      return reject('规则集读取或解析失败，已阻止覆盖');
    }
    return enqueue(rel, c => c.localRuleSetMeta[tag] === meta, () => JSON.stringify(nextData, null, 2) + '\n',
      c => ({ ...c, localRuleSets: { ...c.localRuleSets, [tag]: nextData },
        localRuleSetMeta: { ...c.localRuleSetMeta, [tag]: { status: 'ok', relPath: rel } } }));
  }

  async function handleSaveLocalProvider(tag: string, nodes: Record<string, any>[], relPath?: string, meta?: ParsedProviderFile) {
    if (!current()) return false;
    if (!ready) return reject('节点文件尚未加载完成');
    const matches = providers.filter(p => p?.tag === tag);
    const rel = path(matches[0]?.path);
    const file = providerFiles[tag];
    if (matches.length !== 1 || matches[0].type !== 'local' || !unique(rel) ||
      (relPath !== undefined && path(relPath) !== rel)) return reject('本地 Provider 路径或标签不明确');
    if (!file || path(file.relPath) !== rel || file.parseError || (file.loadError && !file.notFound) ||
      (meta && (meta.raw !== file.raw || path(meta.relPath) !== rel))) return reject('节点文件读取失败或已变更，已阻止覆盖');
    return enqueue(rel, c => c.providerFiles[tag] === file, () => providerText(file, nodes),
      (c, raw) => ({ ...c, providerFiles: { ...c.providerFiles, [tag]: { ...parseProviderFile(raw), raw, relPath: rel } } }));
  }

  function saveProviderByPath(rel: string, nodes: Record<string, any>[]) {
    const local = providers.filter(p => p?.type === 'local');
    const match = local.find(p => path(p.path) === path(rel));
    if (!match?.tag || (path(rel) === 'source/R2.json' && local.some(p => !p.path))) {
      return Promise.resolve(reject('无法确认本地 Provider 目标，请检查路径'));
    }
    return handleSaveLocalProvider(match.tag, nodes, rel);
  }

  function handleProviderFetched(tag: string, parsed: ParsedProviderFile, epoch = workspaceEpoch) {
    const state = latest.current;
    if (!current() || epoch !== workspaceEpoch || !state || state.key !== key) return;
    const p = providers.find(item => item?.tag === tag);
    if (p?.type !== 'remote' || (parsed.relPath && path(parsed.relPath) !== path(p.path))) return;
    publish({ ...state, providerFiles: { ...state.providerFiles, [tag]: { ...parsed, relPath: path(p.path) } } });
  }

  return { localRuleSets, localRuleSetMeta, providerFiles, companionsLoading, handleSaveLocalRuleSet,
    handleSaveLocalProvider, saveProviderByPath, handleProviderFetched, reloadCompanions };
}
