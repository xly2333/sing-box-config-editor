import React, { useMemo, useState } from 'react';
import { filterNodesByPattern, parseProviderFile } from '../core/analyzer';
import {
  addInlineNodesToConfig,
  addOutboundGroupToConfig,
  addProviderToConfig,
  removeInlineNodeFromConfig,
  removeOutboundGroupFromConfig,
  removeProviderFromConfig,
  updateInlineNodeInConfig
} from '../core/configOps';
import { patchJsonc } from '../core/jsonc';
import { convertAnyInputToNodes } from '../core/subConvert';
import type { ConfigAnalysis, ParsedProviderFile, PlatformBridge } from '../core/types';
import { AddGroupModal } from './AddGroupModal';
import { AddProviderModal } from './AddProviderModal';
import { EditNodeModal } from './EditNodeModal';

interface Props {
  bridge?: PlatformBridge;
  rawConfig: string;
  analysis: ConfigAnalysis;
  providerFiles: Record<string, ParsedProviderFile>;
  onUpdateConfig: (nextRaw: string) => void;
  onProviderFetched?: (tag: string, parsed: ParsedProviderFile) => void;
  onSaveLocalProvider: (relPath: string, outbounds: Record<string, any>[]) => Promise<void>;
  onNotify: (msg: string, ok?: boolean) => void;
}

const fmtBytes = (n?: number) => {
  if (n === undefined || !Number.isFinite(n)) return '-';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(2)} ${u[i]}`;
};

const fmtExpire = (ts?: number) => {
  if (!ts) return '未标明';
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const ProvidersTab: React.FC<Props> = ({
  bridge, rawConfig, analysis, providerFiles, onUpdateConfig, onProviderFetched, onSaveLocalProvider, onNotify
}) => {
  const pKey = analysis.providerFieldKey;
  const providers: any[] = Array.isArray(analysis.parsed?.[pKey]) ? analysis.parsed[pKey] : [];
  const outbounds: any[] = Array.isArray(analysis.parsed?.outbounds) ? analysis.parsed.outbounds : [];
  const inlineNodes = analysis.inlineNodes;

  const groupOutbounds = useMemo(
    () => outbounds.map((o, idx) => ({ o, idx })).filter(({ o }) => o?.type === 'urltest' || o?.type === 'selector'),
    [outbounds]
  );

  const [shareText, setShareText] = useState('');
  const [importTarget, setImportTarget] = useState<'inline' | 'local-provider'>(() =>
    providers.some((p) => p?.type === 'local') ? 'local-provider' : 'inline'
  );
  const [attachGroupTags, setAttachGroupTags] = useState<string[]>(() =>
    analysis.primaryProxyTag ? [analysis.primaryProxyTag] : groupOutbounds.slice(0, 1).map(({ o }) => o.tag)
  );
  const [inlineFilter, setInlineFilter] = useState('');

  const [fetchingTag, setFetchingTag] = useState<string | null>(null);
  const [showAddProv, setShowAddProv] = useState(false);
  const [showAddGroup, setShowAddGroup] = useState(false);
  const [editLocalIdx, setEditLocalIdx] = useState<number | null>(null);
  const [editInlineTag, setEditInlineTag] = useState<string | null>(null);
  const [localChoice, setLocalChoice] = useState('');
  const [selectedGroupIdx, setSelectedGroupIdx] = useState<number>(() => {
    const i = outbounds.findIndex((o) => o?.type === 'urltest' && o?.include);
    return i !== -1 ? i : 0;
  });

  const localProviders = providers.filter((p) => p?.type === 'local');
  const localProvider = localProviders.find((p) => p.tag === localChoice) || localProviders[0];
  const localProvTag = localProvider?.tag || 'R2';
  const localProvPath = (localProvider?.path || './source/R2.json').replace(/^\.\//, '');
  const localNodes = providerFiles[localProvTag]?.nodes || [];

  const allProviderNodes = useMemo(() => {
    const map: Record<string, typeof localNodes> = {};
    for (const [tag, pf] of Object.entries(providerFiles)) map[tag] = pf.nodes || [];
    return map;
  }, [providerFiles]);

  const activeGroup = outbounds[selectedGroupIdx] || groupOutbounds[0]?.o;
  const activeGroupIdx = outbounds[selectedGroupIdx] ? selectedGroupIdx : (groupOutbounds[0]?.idx ?? -1);
  const activePool = useMemo(() => {
    if (!activeGroup) return [];
    const grpProvs = Array.isArray(activeGroup.providers)
      ? activeGroup.providers
      : Array.isArray(activeGroup.outbound_providers)
        ? activeGroup.outbound_providers
        : [];
    const tags: string[] = activeGroup.use_all_providers ? Object.keys(allProviderNodes) : grpProvs;
    const fromProvs = tags.flatMap((t) => allProviderNodes[t] || []);
    if (fromProvs.length > 0) return fromProvs;
    const staticObs: string[] = Array.isArray(activeGroup.outbounds) ? activeGroup.outbounds : [];
    const fromInline = inlineNodes.filter((n) => staticObs.includes(n.tag));
    return fromInline.length > 0 ? fromInline : inlineNodes;
  }, [activeGroup, allProviderNodes, inlineNodes]);

  const regexPreview = useMemo(
    () => (activeGroup ? filterNodesByPattern(activePool, activeGroup.include, activeGroup.exclude) : { matched: [] }),
    [activeGroup, activePool]
  );

  const filteredInlineNodes = useMemo(() => {
    const kw = inlineFilter.trim().toLowerCase();
    if (!kw) return inlineNodes;
    return inlineNodes.filter(
      (n) =>
        n.tag.toLowerCase().includes(kw) ||
        n.type.toLowerCase().includes(kw) ||
        String(n.server || '').toLowerCase().includes(kw)
    );
  }, [inlineNodes, inlineFilter]);

  const updateProviderField = (idx: number, field: string, value: any) =>
    onUpdateConfig(patchJsonc(rawConfig, [pKey, idx, field], value));

  const handleFetchSub = async (p: any) => {
    if (!bridge?.fetchSubscription || !p?.url) return;
    setFetchingTag(p.tag);
    try {
      const r = await bridge.fetchSubscription({
        url: p.url,
        savePath: String(p.path || `./source/${p.tag}.json`).replace(/^\.\//, ''),
        tag: p.tag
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

  const handleAddProvider = async (prov: Record<string, any>, attachGroups: string[], fetchNow: boolean) => {
    setShowAddProv(false);
    onUpdateConfig(addProviderToConfig(rawConfig, prov, attachGroups));
    onNotify(`已添加订阅「${prov.tag}」${attachGroups.length ? `并挂载到 ${attachGroups.join(', ')}` : ''}`);
    if (fetchNow && prov.type === 'remote') await handleFetchSub(prov);
  };

  const handleRemoveProvider = (idx: number, tag: string) => {
    if (!window.confirm(`确定从配置中移除订阅「${tag}」？（同时清理策略组引用）`)) return;
    onUpdateConfig(removeProviderFromConfig(rawConfig, idx, tag));
    onNotify(`已移除订阅「${tag}」`);
  };

  const toggleAttachGroup = (g: string) => {
    setAttachGroupTags((prev) => (prev.includes(g) ? prev.filter((x) => x !== g) : [...prev, g]));
  };

  const handleBulkImport = async () => {
    const res = convertAnyInputToNodes(shareText);
    if (res.outbounds.length === 0) {
      onNotify('未解析出有效节点（支持分享链接 / Base64 / Clash YAML / Xray JSON / sing-box 节点 JSON）', false);
      return;
    }
    if (importTarget === 'inline') {
      const targetGroups = attachGroupTags.length > 0
        ? attachGroupTags
        : analysis.primaryProxyTag
          ? [analysis.primaryProxyTag]
          : [];
      onUpdateConfig(addInlineNodesToConfig(rawConfig, res.outbounds, targetGroups));
      setShareText('');
      onNotify(`已向 outbounds 导入 ${res.outbounds.length} 个内联节点 (${res.format})${targetGroups.length ? `，并挂载到 ${targetGroups.join(', ')}` : ''}（记得点右上角保存）`);
    } else {
      await onSaveLocalProvider(localProvPath, [...localNodes.map((n) => n.raw), ...res.outbounds]);
      setShareText('');
      onNotify(`已向 ${localProvPath} 导入并保存 ${res.outbounds.length} 个节点 (${res.format})`);
    }
  };

  const handleSaveEditedLocalNode = async (updated: Record<string, any>) => {
    if (editLocalIdx === null) return;
    const next = localNodes.map((n, i) => (i === editLocalIdx ? updated : n.raw));
    setEditLocalIdx(null);
    await onSaveLocalProvider(localProvPath, next);
  };

  const handleDeleteLocalNode = async (idx: number) => {
    await onSaveLocalProvider(localProvPath, localNodes.filter((_, i) => i !== idx).map((n) => n.raw));
  };

  const editingInlineNode = useMemo(
    () => (editInlineTag ? inlineNodes.find((n) => n.tag === editInlineTag) || null : null),
    [editInlineTag, inlineNodes]
  );

  const handleSaveEditedInlineNode = (updated: Record<string, any>) => {
    if (!editInlineTag) return;
    onUpdateConfig(updateInlineNodeInConfig(rawConfig, editInlineTag, updated));
    setEditInlineTag(null);
    onNotify(`已更新内联节点「${updated.tag}」（记得点右上角保存）`);
  };

  const handleDeleteInlineNode = (tag: string) => {
    if (!window.confirm(`确定删除内联节点「${tag}」？（自动清理所有策略组中的引用）`)) return;
    onUpdateConfig(removeInlineNodeFromConfig(rawConfig, tag));
    onNotify(`已移除内联节点「${tag}」`);
  };

  const candidateOutbounds = useMemo(() => {
    const tags = outbounds.map((o) => o?.tag).filter((t): t is string => Boolean(t));
    return Array.from(new Set(tags));
  }, [outbounds]);

  return (
    <>
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            多格式节点批量导入（URI / Base64 / Clash YAML / Xray JSON）
          </h2>
          <div className="segmented">
            <button className={importTarget === 'inline' ? 'active' : ''} onClick={() => setImportTarget('inline')}>
              写入内联 outbounds（官方通用）
            </button>
            <button className={importTarget === 'local-provider' ? 'active' : ''} onClick={() => setImportTarget('local-provider')}>
              写入本地 Provider ({localProvPath})
            </button>
          </div>
        </div>
        <div className="field">
          <label>粘贴节点分享链接（hy2 / vless / vmess / ss / trojan / anytls / tuic / wg / socks）、Base64、Clash YAML 或 Xray outbounds</label>
          <textarea
            className="textarea mono"
            style={{ minHeight: 74 }}
            placeholder="每行一条分享链接，或直接粘贴整段 Base64 / Clash proxies YAML…"
            value={shareText}
            onChange={(e) => setShareText(e.target.value)}
          />
        </div>
        {importTarget === 'inline' && groupOutbounds.length > 0 && (
          <div className="row">
            <span className="muted">自动加入策略组：</span>
            {groupOutbounds.map(({ o }) => (
              <label key={o.tag} className="check-pill">
                <input type="checkbox" checked={attachGroupTags.includes(o.tag)} onChange={() => toggleAttachGroup(o.tag)} />
                {o.tag}
              </label>
            ))}
          </div>
        )}
        <div className="row">
          <button className="btn btn-primary btn-sm" disabled={!shareText.trim()} onClick={() => void handleBulkImport()}>
            解析并导入节点
          </button>
        </div>
      </div>

      {(inlineNodes.length > 0 || providers.length === 0) && (
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              内联出站节点（outbounds 直写节点）
              <span className="badge badge-sky">{inlineNodes.length} 个</span>
            </h2>
            {inlineNodes.length > 4 && (
              <input
                className="input mono"
                style={{ width: 220 }}
                placeholder="搜索节点名 / 协议 / 服务器…"
                value={inlineFilter}
                onChange={(e) => setInlineFilter(e.target.value)}
              />
            )}
          </div>
          {filteredInlineNodes.length === 0 ? (
            <div className="muted">当前配置暂无内联代理节点（可通过上方批量导入，或使用下方 providers 外部订阅源）。</div>
          ) : (
            <div className="grid-2">
              {filteredInlineNodes.slice(0, 80).map((n) => (
                <div key={n.tag} className="sub-card">
                  <div className="row-between">
                    <div className="row">
                      <strong>{n.tag}</strong>
                      <span className="badge badge-muted mono">{n.type}</span>
                    </div>
                    <div className="row">
                      <button className="btn btn-xs" onClick={() => setEditInlineTag(n.tag)}>编辑</button>
                      <button className="btn btn-xs btn-rose" onClick={() => handleDeleteInlineNode(n.tag)}>删除</button>
                    </div>
                  </div>
                  <div className="muted mono">{n.server || '-'}{n.server_port ? `:${n.server_port}` : ''}</div>
                </div>
              ))}
              {filteredInlineNodes.length > 80 && (
                <div className="muted">已展示前 80 / {filteredInlineNodes.length} 个匹配节点，请输入关键词筛选。</div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">订阅源管理（{pKey}）<span className="badge badge-purple">{providers.length} 个</span></h2>
          <button className="btn btn-primary btn-sm" onClick={() => setShowAddProv(true)}>+ 添加订阅</button>
        </div>
        {providers.length === 0 ? (
          <div className="muted">当前为官方无 providers 配置流派；如使用 reF1nd / xireiki 扩展内核，可点击右上角「+ 添加订阅」。</div>
        ) : (
          providers.map((p, idx) => {
            const parsed = providerFiles[p.tag], meta = parsed?.meta;
            const used = (meta?.upload || 0) + (meta?.download || 0);
            const pct = meta?.total ? Math.min(100, Math.round((used / meta.total) * 100)) : 0;
            return (
              <div key={`${p.tag || idx}-${idx}`} className="sub-card" style={{ gap: 10 }}>
                <div className="row-between">
                  <div className="row">
                    <strong style={{ fontSize: 15 }}>{p.tag}</strong>
                    <span className={`badge ${p.type === 'remote' ? 'badge-sky' : 'badge-emerald'}`}>{p.type}</span>
                    <span className="badge badge-muted">{parsed?.nodes.length ?? 0} 节点</span>
                  </div>
                  <div className="row">
                    <span className="muted mono">{p.path}</span>
                    {p.type === 'remote' && bridge?.fetchSubscription && (
                      <button className="btn btn-emerald btn-xs" disabled={fetchingTag === p.tag} onClick={() => void handleFetchSub(p)}>
                        {fetchingTag === p.tag ? '拉取中…' : '立即更新'}
                      </button>
                    )}
                    <button className="btn btn-xs" onClick={() => handleRemoveProvider(idx, p.tag)}>删除</button>
                  </div>
                </div>
                {meta && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <div className="row-between muted"><span>已用 {fmtBytes(used)} / 总量 {fmtBytes(meta.total)} ({pct}%)</span><span>到期：{fmtExpire(meta.expire)}</span></div>
                    <div className="progress-track"><div className="progress-fill" style={{ width: `${pct}%` }} /></div>
                  </div>
                )}
                {p.type === 'remote' && (
                  <div className="grid-2">
                    <div className="field"><label>订阅 URL</label><input className="input mono" value={p.url || ''} onChange={(e) => updateProviderField(idx, 'url', e.target.value)} /></div>
                    <div className="grid-2">
                      <div className="field"><label>更新间隔</label><input className="input mono" value={p.update_interval || ''} onChange={(e) => updateProviderField(idx, 'update_interval', e.target.value)} /></div>
                      <div className="field"><label>http_client / download_detour</label>
                        {analysis.httpClientTags.length > 0 ? (
                          <select className="select" value={p.http_client || ''} onChange={(e) => updateProviderField(idx, 'http_client', e.target.value || undefined)}>
                            <option value="">默认</option>
                            {analysis.httpClientTags.map((hc) => <option key={hc} value={hc}>{hc}</option>)}
                          </select>
                        ) : (
                          <input className="input mono" placeholder="download_detour" value={p.download_detour || ''} onChange={(e) => updateProviderField(idx, 'download_detour', e.target.value || undefined)} />
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {localProviders.length > 0 && (
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">本地 Provider 自建节点 ({localProvPath})<span className="badge badge-emerald">{localNodes.length} 个</span></h2>
            {localProviders.length > 1 && (
              <select className="select" style={{ width: 'auto' }} value={localProvTag} onChange={(e) => setLocalChoice(e.target.value)}>
                {localProviders.map((lp) => <option key={lp.tag} value={lp.tag}>{lp.tag}</option>)}
              </select>
            )}
          </div>
          <div className="grid-2">
            {localNodes.map((n, idx) => (
              <div key={`${n.tag}-${idx}`} className="sub-card">
                <div className="row-between">
                  <strong>{n.tag}</strong>
                  <div className="row">
                    <button className="btn btn-xs" onClick={() => setEditLocalIdx(idx)}>编辑</button>
                    <button className="btn btn-xs btn-rose" onClick={() => void handleDeleteLocalNode(idx)}>删除</button>
                  </div>
                </div>
                <div className="muted mono">{n.type} · {n.server}:{n.server_port}</div>
              </div>
            ))}
            {localNodes.length === 0 && <div className="muted">暂无本地自建节点</div>}
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">策略组 & 地区正则实时命中预览</h2>
          <div className="row">
            <span className="badge badge-sky">兼容 Go (?i)</span>
            <button className="btn btn-primary btn-sm" onClick={() => setShowAddGroup(true)}>+ 新建策略组</button>
          </div>
        </div>
        <div className="chip-list">
          {groupOutbounds.map(({ o, idx }) => (
            <button key={o.tag} className={`btn btn-sm ${idx === activeGroupIdx ? 'btn-primary' : ''}`} onClick={() => setSelectedGroupIdx(idx)}>
              {o.tag} <span style={{ opacity: 0.75 }}>({o.type})</span>
            </button>
          ))}
        </div>
        {activeGroup && activeGroupIdx !== -1 && (
          <div className="sub-card" style={{ gap: 10 }}>
            <div className="row-between">
              <div className="row">
                <strong>{activeGroup.tag}</strong>
                <span className="badge badge-emerald">命中 {regexPreview.matched.length} / {activePool.length}</span>
                {activeGroup.use_all_providers && <span className="badge badge-purple">use_all_providers</span>}
              </div>
              <div className="row">
                {providers.length > 0 && (
                  <label className="check-pill">
                    <input
                      type="checkbox"
                      checked={Boolean(activeGroup.use_all_providers)}
                      onChange={(e) => {
                        let next = patchJsonc(rawConfig, ['outbounds', activeGroupIdx, 'use_all_providers'], e.target.checked ? true : undefined);
                        if (e.target.checked && activeGroup.providers) {
                          next = patchJsonc(next, ['outbounds', activeGroupIdx, 'providers'], undefined);
                        }
                        onUpdateConfig(next);
                      }}
                    />
                    引用全部订阅
                  </label>
                )}
                <button className="btn btn-xs" onClick={() => { if (window.confirm(`确定删除策略组「${activeGroup.tag}」？`)) { onUpdateConfig(removeOutboundGroupFromConfig(rawConfig, activeGroupIdx)); setSelectedGroupIdx(0); } }}>删除此组</button>
              </div>
            </div>
            <div className="grid-2">
              <div className="field"><label>包含正则 (include)</label><input className="input mono" value={activeGroup.include || ''} placeholder="(?i)香港|HK" onChange={(e) => onUpdateConfig(patchJsonc(rawConfig, ['outbounds', activeGroupIdx, 'include'], e.target.value || undefined))} /></div>
              <div className="field"><label>排除正则 (exclude)</label><input className="input mono" value={activeGroup.exclude || ''} placeholder="(?i)官网|到期|剩余" onChange={(e) => onUpdateConfig(patchJsonc(rawConfig, ['outbounds', activeGroupIdx, 'exclude'], e.target.value || undefined))} /></div>
            </div>
            {activeGroup.type === 'urltest' && (
              <div className="grid-3">
                <div className="field"><label>测速间隔</label><input className="input mono" value={activeGroup.interval || ''} onChange={(e) => onUpdateConfig(patchJsonc(rawConfig, ['outbounds', activeGroupIdx, 'interval'], e.target.value))} /></div>
                <div className="field"><label>容差 ms</label><input type="number" className="input mono" value={activeGroup.tolerance ?? 50} onChange={(e) => onUpdateConfig(patchJsonc(rawConfig, ['outbounds', activeGroupIdx, 'tolerance'], Number(e.target.value)))} /></div>
                <div className="field"><label>测速 URL</label><input className="input mono" value={activeGroup.url || ''} onChange={(e) => onUpdateConfig(patchJsonc(rawConfig, ['outbounds', activeGroupIdx, 'url'], e.target.value))} /></div>
              </div>
            )}
            {regexPreview.error ? <div className="badge badge-rose">{regexPreview.error}</div> : (
              <div className="chip-list">
                {regexPreview.matched.slice(0, 28).map((n) => <span key={n.tag} className="chip"><span>{n.tag}</span><span className="muted mono">{n.type}</span></span>)}
                {regexPreview.matched.length > 28 && <span className="badge badge-muted">… +{regexPreview.matched.length - 28}</span>}
                {regexPreview.matched.length === 0 && <span className="muted">当前节点池无匹配项（静态子出站 {Array.isArray(activeGroup.outbounds) ? activeGroup.outbounds.join(', ') : '无'} 仍生效）</span>}
              </div>
            )}
          </div>
        )}
      </div>

      {showAddProv && (
        <AddProviderModal
          groupTags={groupOutbounds.map(({ o }) => o.tag)}
          httpClients={analysis.httpClientTags}
          onClose={() => setShowAddProv(false)}
          onSubmit={(p, g, f) => void handleAddProvider(p, g, f)}
        />
      )}
      {showAddGroup && (
        <AddGroupModal
          providerTags={providers.map((p) => p.tag).filter(Boolean)}
          candidateOutbounds={candidateOutbounds}
          onClose={() => setShowAddGroup(false)}
          onSubmit={(g) => { setShowAddGroup(false); onUpdateConfig(addOutboundGroupToConfig(rawConfig, g)); onNotify(`已新建策略组「${g.tag}」`); }}
        />
      )}
      {editLocalIdx !== null && localNodes[editLocalIdx] && (
        <EditNodeModal node={localNodes[editLocalIdx].raw} onClose={() => setEditLocalIdx(null)} onSave={(u) => void handleSaveEditedLocalNode(u)} />
      )}
      {editingInlineNode && (
        <EditNodeModal node={editingInlineNode.raw} onClose={() => setEditInlineTag(null)} onSave={handleSaveEditedInlineNode} />
      )}
    </>
  );
};
