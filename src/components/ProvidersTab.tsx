import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CloudDownload, Layers, LayoutGrid, Server } from 'lucide-react';
import { parseProviderFile } from '../core/analyzer';
import { addInlineNodesToConfig, addOutboundGroupToConfig, addProviderToConfig } from '../core/configOps';
import { convertAnyInputToNodes } from '../core/subConvert';
import { legacyWriter, type ProviderFiles } from './providerLocal';
import { isGroup, isTag, providerConflict, allProviders, uniqueTag, relativeFile } from './providerPaths';
import { outboundTags } from '../core/outboundTypes';
import type { ConfigAnalysis, ParsedProviderFile, PlatformBridge } from '../core/types';
import { AddGroupModal } from './AddGroupModal';
import { AddProviderModal, type AddSubMode, type GroupOptionMeta } from './AddProviderModal';
import { NodesWorkspaceCard } from './NodesWorkspaceCard';
import { ProvidersSourceCard } from './ProvidersSourceCard';
import { StrategyGroupsCard } from './StrategyGroupsCard';

type SubView = 'all' | 'groups' | 'providers' | 'nodes';

interface Props extends ProviderFiles {
  bridge?: PlatformBridge;
  activeConfigFile?: string;
  rawConfig: string;
  analysis: ConfigAnalysis;
  onUpdateConfig: (updater: string | ((prev: string) => string)) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

export const ProvidersTab: React.FC<Props> = props =>
  <ProviderWorkspace key={JSON.stringify([props.workspaceEpoch, props.expectedWorkDir])} {...props} />;

const ProviderWorkspace: React.FC<Props> = (props) => {
  const {
    bridge, rawConfig, analysis, providerFiles, onUpdateConfig, onProviderFetched, onSaveLocalProvider,
    onNotify, configFiles, companionsLoading, workspaceEpoch, expectedWorkDir, activeConfigFile
  } = props;
  const latest = useRef<Props | null>(props);
  const busy = useRef(false);
  useLayoutEffect(() => {
    latest.current = props;
    return () => { latest.current = null; };
  }, [props]);
  const validateTarget = (tag: string, path: string) =>
    !analysis.parsed || ['providers', 'outbound_providers'].some(k =>
      analysis.parsed?.[k] !== undefined && !Array.isArray(analysis.parsed[k]))
      ? '订阅源列表结构无效，请先在源码中修复'
      : companionsLoading ? '伴生文件加载中，请稍后再试' : providerConflict(analysis, configFiles ?? [], tag, path);
  const legacy = workspaceEpoch === undefined && companionsLoading === undefined && !configFiles && expectedWorkDir === undefined;
  const saveProvider = legacy && bridge?.writeFile && onProviderFetched
    ? legacyWriter(bridge, props, () => latest.current?.rawConfig === rawConfig)
    : onSaveLocalProvider;
  const pKey = analysis.providerFieldKey;
  const providers: any[] = allProviders(analysis);
  const outbounds: any[] = Array.isArray(analysis.parsed?.outbounds) ? analysis.parsed.outbounds : [];

  const [subView, setSubView] = useState<SubView>('all');
  const [fetchingTag, setFetchingTag] = useState<string | null>(null);
  const [fetched, setFetched] = useState<{ tag: string; url: string; parsed: ParsedProviderFile } | null>(null);
  // A newly added provider changes the companion binding. Publish only to the
  // committed workspace callback, after its initial cache read has settled.
  useEffect(() => {
    if (!fetched || companionsLoading) return;
    setFetched(null);
    const { tag, url, parsed } = fetched;
    const p = providers.find(p => p?.tag === tag);
    if (p?.type !== 'remote' || p.url !== url || relativeFile(p.path) !== parsed.relPath ||
      providerConflict(analysis, configFiles ?? [], tag, p.path, p)) return;
    onProviderFetched?.(tag, parsed, workspaceEpoch);
    onNotify(`已更新「${tag}」，共 ${parsed.nodes.length} 个节点`);
  }, [fetched, companionsLoading, analysis, configFiles, providers, onProviderFetched, workspaceEpoch, onNotify]);

  const [showAddProv, setShowAddProv] = useState(false);
  const [showAddGroup, setShowAddGroup] = useState(false);
  const [subProxyMode, setSubProxyMode] = useState('');
  const [customSubProxy, setCustomSubProxy] = useState(analysis.localProxyUrl || 'http://127.0.0.1:7080');

  const groupOutbounds = useMemo(
    () => outbounds.filter(isGroup),
    [outbounds]
  );

  const groupMetas: GroupOptionMeta[] = useMemo(
    () =>
      groupOutbounds.filter(o => uniqueTag(outbounds, o.tag)).map((o) => ({
        tag: String(o.tag),
        type: String(o.type),
        useAllProviders: Boolean(o.use_all_providers),
        usesAnyProvider: Boolean(
          o.use_all_providers ||
            (Array.isArray(o.providers) && o.providers.length > 0) ||
            (Array.isArray(o.outbound_providers) && o.outbound_providers.length > 0)
        )
      })),
    [groupOutbounds]
  );

  const candidateOutbounds = useMemo(
    () => Array.from(new Set(outbounds.map((o) => o?.tag).filter(isTag))),
    [outbounds]
  );

  const resolveEffectiveProxyUrl = (): string | undefined => {
    if (subProxyMode === 'local') return analysis.localProxyUrl || 'auto';
    if (subProxyMode === 'custom') return customSubProxy.trim() || undefined;
    return undefined;
  };

  const fetchError = (error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error || '订阅内容为空或格式无效');
    const safe = detail.replace(/https?:\/\/[^\s]+/gi, '（地址已隐藏）');
    onNotify(`更新失败，保留原缓存。${safe}`, false);
  };

  const handleFetchSub = async (p: any, addedConfig?: string) => {
    if (busy.current || companionsLoading) return;
    if (!bridge?.fetchSubscription || typeof p?.url !== 'string' || !p.url.trim()) {
      return onNotify('无法拉取，请检查订阅地址和当前平台支持', false);
    }
    const conflict = providerConflict(analysis, configFiles ?? [], p.tag, p.path, addedConfig ? undefined : p);
    if (conflict) return onNotify(conflict, false);
    busy.current = true;
    setFetchingTag(p.tag);
    const savePath = relativeFile(p.path);
    const current = () => {
      const view = latest.current;
      if (!view) return false;
      if (view.rawConfig === rawConfig || view.rawConfig === addedConfig) return true;
      const list = allProviders(view.analysis);
      return uniqueTag(list, p.tag) && list.some(v => v?.tag === p.tag && v.type === 'remote'
        && v.url === p.url && relativeFile(v.path) === savePath);
    };
    try {
      const request = {
        url: p.url, savePath, tag: p.tag, expectedWorkDir, workspaceEpoch, configFile: activeConfigFile,
        proxyUrl: resolveEffectiveProxyUrl()
      };
      const r = await bridge.fetchSubscription(request);
      if (!current()) return;
      if (!r.ok || !r.content) return fetchError(r.error);
      const parsed = parseProviderFile(r.content);
      if (parsed.parseError || !parsed.nodes.length) return fetchError('订阅解析失败或没有可用节点');
      if (r.savedPath && relativeFile(r.savedPath) !== savePath) return fetchError('返回的缓存路径与请求不一致');
      setFetched({
        tag: p.tag, url: p.url,
        parsed: { ...parsed, raw: r.content, relPath: savePath, meta: parsed.meta ?? r.meta ?? null }
      });
    } catch (e) {
      if (current()) fetchError(e);
    } finally {
      busy.current = false;
      if (latest.current) setFetchingTag(null);
    }
  };

  const handleAddProviderSubmit = async (opts: {
    mode: AddSubMode;
    prov: Record<string, any>;
    attachGroups: string[];
    fetchNow: boolean;
    tagPrefix: string;
  }) => {
    if (busy.current || companionsLoading) return onNotify('正在加载，请稍后再试', false);
    if (groupOutbounds.some(group => !uniqueTag(outbounds, group.tag))) {
      return onNotify('策略组标签重复，请先在源码中修复', false);
    }
    if (opts.mode !== 'remote-inline') {
      const error = validateTarget(opts.prov.tag, opts.prov.path);
      if (error) return onNotify(error, false);
    }
    setShowAddProv(false);
    if (opts.mode === 'remote-inline') {
      busy.current = true;
      setFetchingTag('__inline__');
      try {
        let nodes: Record<string, any>[] = [];
        let fmt = '';
        if (bridge?.fetchSubscription) {
          const request = {
            url: opts.prov.url, expectedWorkDir, workspaceEpoch, configFile: activeConfigFile,
            savePath: '',
            proxyUrl: resolveEffectiveProxyUrl()
          };
          const r = await bridge.fetchSubscription(request);
          if (latest.current?.rawConfig !== rawConfig) return;
          if (!r.ok || !r.content) return fetchError(r.error);
          nodes = parseProviderFile(r.content).nodes.map((n) => n.raw as Record<string, any>);
          fmt = r.format || 'subscription';
        } else {
          const resp = await fetch(opts.prov.url);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const conv = convertAnyInputToNodes(await resp.text());
          if (latest.current?.rawConfig !== rawConfig) return;
          nodes = conv.outbounds;
          fmt = conv.format;
        }
        if (!nodes.length) { onNotify('未从该 URL 解析出有效代理节点', false); return; }
        if (opts.tagPrefix) {
          nodes = nodes.map((n) => ({ ...n, tag: `${opts.tagPrefix}${n.tag || n.type}` }));
        }
        onUpdateConfig((prev) => addInlineNodesToConfig(prev, nodes, opts.attachGroups));
        onNotify(`已从远程订阅 (${fmt}) 拉取 ${nodes.length} 个内联节点${opts.attachGroups.length ? `并挂载到 ${opts.attachGroups.join('、')}` : ''}`);
      } catch (e: any) {
        if (latest.current?.rawConfig === rawConfig) fetchError(e);
      } finally {
        busy.current = false;
        if (latest.current) setFetchingTag(null);
      }
      return;
    }

    const updated = addProviderToConfig(rawConfig, opts.prov, opts.attachGroups, true);
    if (updated === rawConfig) return onNotify('无法添加订阅，请检查当前配置', false);
    onUpdateConfig(updated);
    onNotify(`已添加订阅「${opts.prov.tag}」${opts.attachGroups.length ? `（绑定 ${opts.attachGroups.length} 个策略组）` : ''}`);
    if (opts.fetchNow && opts.prov.type === 'remote') {
      await handleFetchSub(opts.prov, updated);
    }
  };

  return (
    <>
      <div className="subnav-bar">
        <button aria-pressed={subView === 'all'} className={`subnav-pill ${subView === 'all' ? 'active' : ''}`} onClick={() => setSubView('all')}>
          <LayoutGrid className="ico-sm" strokeWidth={1.75} />
          全部
        </button>
        <button aria-pressed={subView === 'groups'} className={`subnav-pill ${subView === 'groups' ? 'active' : ''}`} onClick={() => setSubView('groups')}>
          <Layers className="ico-sm" strokeWidth={1.75} />
          策略组 ({groupOutbounds.length})
        </button>
        <button aria-pressed={subView === 'providers'} className={`subnav-pill ${subView === 'providers' ? 'active' : ''}`} onClick={() => setSubView('providers')}>
          <CloudDownload className="ico-sm" strokeWidth={1.75} />
          订阅源 ({providers.length})
        </button>
        <button aria-pressed={subView === 'nodes'} className={`subnav-pill ${subView === 'nodes' ? 'active' : ''}`} onClick={() => setSubView('nodes')}>
          <Server className="ico-sm" strokeWidth={1.75} />
          节点池 ({analysis.inlineNodes.length})
        </button>
      </div>

      {(subView === 'all' || subView === 'groups') && (
        <StrategyGroupsCard
          rawConfig={rawConfig}
          analysis={analysis}
          providerFiles={providerFiles}
          onOpenAddGroup={() => setShowAddGroup(true)}
          onUpdateConfig={onUpdateConfig}
          onNotify={onNotify}
        />
      )}

      {(subView === 'all' || subView === 'providers') && (
        <ProvidersSourceCard
          bridge={bridge}
          configFiles={configFiles}
          companionsLoading={companionsLoading}
          rawConfig={rawConfig}
          analysis={analysis}
          providerFiles={providerFiles}
          fetchingTag={fetchingTag}
          subProxyMode={subProxyMode}
          customSubProxy={customSubProxy}
          onChangeSubProxyMode={setSubProxyMode}
          onChangeCustomSubProxy={setCustomSubProxy}
          onFetchSub={(p) => handleFetchSub(p)}
          onOpenAddProv={() => setShowAddProv(true)}
          onUpdateConfig={onUpdateConfig}
          onNotify={onNotify}
        />
      )}

      {(subView === 'all' || subView === 'nodes') && (
        <NodesWorkspaceCard
          rawConfig={rawConfig}
          analysis={analysis}
          providerFiles={providerFiles}
          fetchingInline={fetchingTag === '__inline__'}
          onOpenAddProv={() => setShowAddProv(true)}
          configFiles={configFiles}
          companionsLoading={companionsLoading}
          workspaceEpoch={workspaceEpoch}
          onSaveLocalProvider={saveProvider}
          onUpdateConfig={onUpdateConfig}
          onNotify={onNotify}
        />
      )}

      {showAddProv && (
        <AddProviderModal
          validateTarget={validateTarget}
          groups={groupMetas}
          primaryProxyTag={analysis.primaryProxyTag}
          schemaFlavor={analysis.schemaFlavor}
          httpClients={analysis.httpClientTags}
          outboundTags={candidateOutbounds}
          onClose={() => setShowAddProv(false)}
          onSubmit={(opts) => void handleAddProviderSubmit(opts)}
        />
      )}
      {showAddGroup && (
        <AddGroupModal
          providerTags={providers.map(p => p?.tag).filter(t => uniqueTag(providers, t))}
          providerFieldKey={pKey}
          candidateOutbounds={[...outboundTags(analysis.parsed)]}
          inlineNodeTags={analysis.inlineNodes.map((n) => n.tag)}
          directTag={analysis.directTags[0]}
          onClose={() => setShowAddGroup(false)}
          onSubmit={(g) => {
            setShowAddGroup(false);
            onUpdateConfig((prev) => addOutboundGroupToConfig(prev, g));
            onNotify(`已新建策略组「${g.tag}」`);
          }}
        />
      )}
    </>
  );
};
