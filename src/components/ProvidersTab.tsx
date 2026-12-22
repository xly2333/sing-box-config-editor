import React, { useMemo, useState } from 'react';
import { CloudDownload, Layers, LayoutGrid, Server } from 'lucide-react';
import { parseProviderFile } from '../core/analyzer';
import { addInlineNodesToConfig, addOutboundGroupToConfig, addProviderToConfig } from '../core/configOps';
import { convertAnyInputToNodes } from '../core/subConvert';
import type { ConfigAnalysis, ParsedProviderFile, PlatformBridge } from '../core/types';
import { AddGroupModal } from './AddGroupModal';
import { AddProviderModal, type AddSubMode, type GroupOptionMeta } from './AddProviderModal';
import { NodesWorkspaceCard } from './NodesWorkspaceCard';
import { ProvidersSourceCard } from './ProvidersSourceCard';
import { StrategyGroupsCard } from './StrategyGroupsCard';

type SubView = 'all' | 'groups' | 'providers' | 'nodes';

interface Props {
  bridge?: PlatformBridge;
  rawConfig: string;
  analysis: ConfigAnalysis;
  providerFiles: Record<string, ParsedProviderFile>;
  onUpdateConfig: (updater: string | ((prev: string) => string)) => void;
  onProviderFetched?: (tag: string, parsed: ParsedProviderFile) => void;
  onSaveLocalProvider: (relPath: string, outbounds: Record<string, any>[]) => Promise<boolean>;
  onNotify: (msg: string, ok?: boolean) => void;
}

export const ProvidersTab: React.FC<Props> = ({
  bridge,
  rawConfig,
  analysis,
  providerFiles,
  onUpdateConfig,
  onProviderFetched,
  onSaveLocalProvider,
  onNotify
}) => {
  const pKey = analysis.providerFieldKey;
  const providers: any[] = Array.isArray(analysis.parsed?.[pKey]) ? analysis.parsed[pKey] : [];
  const outbounds: any[] = Array.isArray(analysis.parsed?.outbounds) ? analysis.parsed.outbounds : [];

  const [subView, setSubView] = useState<SubView>('all');
  const [fetchingTag, setFetchingTag] = useState<string | null>(null);
  const [showAddProv, setShowAddProv] = useState(false);
  const [showAddGroup, setShowAddGroup] = useState(false);
  const [subProxyMode, setSubProxyMode] = useState('');
  const [customSubProxy, setCustomSubProxy] = useState(analysis.localProxyUrl || 'http://127.0.0.1:7080');

  const groupOutbounds = useMemo(
    () => outbounds.filter((o) => o?.type === 'urltest' || o?.type === 'selector'),
    [outbounds]
  );

  const groupMetas: GroupOptionMeta[] = useMemo(
    () =>
      groupOutbounds.map((o) => ({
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
    () => Array.from(new Set(outbounds.map((o) => o?.tag).filter((t): t is string => Boolean(t)))),
    [outbounds]
  );

  const resolveEffectiveProxyUrl = (): string | undefined => {
    if (subProxyMode === 'local') return analysis.localProxyUrl || 'auto';
    if (subProxyMode === 'custom') return customSubProxy.trim() || undefined;
    return undefined;
  };

  const handleFetchSub = async (p: any) => {
    if (!bridge?.fetchSubscription || !p?.url) return;
    setFetchingTag(p.tag);
    try {
      const r = await bridge.fetchSubscription({
        url: p.url,
        savePath: String(p.path || `./source/${p.tag}.json`).replace(/^\.\//, ''),
        tag: p.tag,
        proxyUrl: resolveEffectiveProxyUrl()
      });
      if (!r.ok || !r.content) { onNotify(r.error || '拉取失败', false); return; }
      onProviderFetched?.(p.tag, parseProviderFile(r.content));
      onNotify(`已更新「${p.tag}」：${r.format}，共 ${r.nodeCount} 个节点`);
    } catch (e: any) {
      onNotify(`拉取异常: ${e?.message || e}`, false);
    } finally {
      setFetchingTag(null);
    }
  };

  const handleAddProviderSubmit = async (opts: {
    mode: AddSubMode;
    prov: Record<string, any>;
    attachGroups: string[];
    fetchNow: boolean;
    tagPrefix: string;
  }) => {
    setShowAddProv(false);
    if (opts.mode === 'remote-inline') {
      setFetchingTag('__inline__');
      try {
        let nodes: Record<string, any>[] = [];
        let fmt = '';
        if (bridge?.fetchSubscription) {
          const r = await bridge.fetchSubscription({
            url: opts.prov.url,
            savePath: '',
            proxyUrl: resolveEffectiveProxyUrl()
          });
          if (!r.ok || !r.content) { onNotify(r.error || '远程订阅拉取失败', false); return; }
          nodes = parseProviderFile(r.content).nodes.map((n) => n.raw as Record<string, any>);
          fmt = r.format || 'subscription';
        } else {
          const resp = await fetch(opts.prov.url);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const conv = convertAnyInputToNodes(await resp.text());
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
        onNotify(`远程拉取失败: ${e?.message || e}`, false);
      } finally {
        setFetchingTag(null);
      }
      return;
    }

    onUpdateConfig((prev) => addProviderToConfig(prev, opts.prov, opts.attachGroups, true));
    onNotify(`已添加订阅「${opts.prov.tag}」${opts.attachGroups.length ? `（绑定 ${opts.attachGroups.length} 个策略组）` : ''}`);
    if (opts.fetchNow && opts.prov.type === 'remote') {
      await handleFetchSub(opts.prov);
    }
  };

  return (
    <>
      <div className="subnav-bar">
        <button className={`subnav-pill ${subView === 'all' ? 'active' : ''}`} onClick={() => setSubView('all')}>
          <LayoutGrid className="ico-sm" strokeWidth={1.75} />
          全部
        </button>
        <button className={`subnav-pill ${subView === 'groups' ? 'active' : ''}`} onClick={() => setSubView('groups')}>
          <Layers className="ico-sm" strokeWidth={1.75} />
          策略组 ({groupOutbounds.length})
        </button>
        <button className={`subnav-pill ${subView === 'providers' ? 'active' : ''}`} onClick={() => setSubView('providers')}>
          <CloudDownload className="ico-sm" strokeWidth={1.75} />
          订阅源 ({providers.length})
        </button>
        <button className={`subnav-pill ${subView === 'nodes' ? 'active' : ''}`} onClick={() => setSubView('nodes')}>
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
          onSaveLocalProvider={onSaveLocalProvider}
          onUpdateConfig={onUpdateConfig}
          onNotify={onNotify}
        />
      )}

      {showAddProv && (
        <AddProviderModal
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
          providerTags={providers.map((p) => p.tag).filter(Boolean)}
          providerFieldKey={pKey}
          candidateOutbounds={candidateOutbounds}
          inlineNodeTags={analysis.inlineNodes.map((n) => n.tag)}
          directTag={analysis.directTags[0] || 'direct'}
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
