import React, { useMemo, useState } from 'react';
import { filterNodesByPattern, parseProviderFile } from '../core/analyzer';
import { addOutboundGroupToConfig, addProviderToConfig, removeOutboundGroupFromConfig, removeProviderFromConfig } from '../core/configOps';
import { parseBulkShareLinks } from '../core/guiHelpers';
import { patchJsonc } from '../core/jsonc';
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
  const providers: any[] = Array.isArray(analysis.parsed?.providers) ? analysis.parsed.providers : [];
  const outbounds: any[] = Array.isArray(analysis.parsed?.outbounds) ? analysis.parsed.outbounds : [];
  const [shareText, setShareText] = useState('');
  const [fetchingTag, setFetchingTag] = useState<string | null>(null);
  const [showAddProv, setShowAddProv] = useState(false);
  const [showAddGroup, setShowAddGroup] = useState(false);
  const [editIdx, setEditIdx] = useState<number | null>(null);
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

  const groupOutbounds = outbounds.map((o, idx) => ({ o, idx })).filter(({ o }) => o?.type === 'urltest' || o?.type === 'selector');
  const activeGroup = outbounds[selectedGroupIdx] || groupOutbounds[0]?.o;
  const activeGroupIdx = outbounds[selectedGroupIdx] ? selectedGroupIdx : (groupOutbounds[0]?.idx ?? -1);
  const activePool = useMemo(() => {
    if (!activeGroup) return [];
    const tags: string[] = activeGroup.use_all_providers ? Object.keys(allProviderNodes) : Array.isArray(activeGroup.providers) ? activeGroup.providers : [];
    return tags.flatMap((t) => allProviderNodes[t] || []);
  }, [activeGroup, allProviderNodes]);

  const regexPreview = useMemo(() => activeGroup ? filterNodesByPattern(activePool, activeGroup.include, activeGroup.exclude) : { matched: [] }, [activeGroup, activePool]);

  const updateProviderField = (idx: number, field: string, value: any) => onUpdateConfig(patchJsonc(rawConfig, ['providers', idx, field], value));

  const handleFetchSub = async (p: any) => {
    if (!bridge?.fetchSubscription || !p?.url) return;
    setFetchingTag(p.tag);
    try {
      const r = await bridge.fetchSubscription({ url: p.url, savePath: String(p.path || `./source/${p.tag}.json`).replace(/^\.\//, ''), tag: p.tag });
      if (!r.ok || !r.content) { onNotify(r.error || '拉取失败', false); return; }
      onProviderFetched?.(p.tag, parseProviderFile(r.content));
      onNotify(`已更新「${p.tag}」：${r.format}，共 ${r.nodeCount} 个节点`);
    } catch (e: any) { onNotify(`拉取异常: ${e?.message || e}`, false); }
    finally { setFetchingTag(null); }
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

  const handleBulkImport = async () => {
    const res = parseBulkShareLinks(shareText);
    if (res.outbounds.length === 0) { onNotify('未解析出有效分享链接（支持 hy2/vless/vmess/ss/trojan/anytls/tuic 及 Base64）', false); return; }
    await onSaveLocalProvider(localProvPath, [...localNodes.map((n) => n.raw), ...res.outbounds]);
    setShareText('');
    onNotify(`已导入 ${res.outbounds.length} 个节点${res.failed ? `（跳过 ${res.failed} 条无效行）` : ''}`);
  };

  const handleSaveEditedNode = async (updated: Record<string, any>) => {
    if (editIdx === null) return;
    const next = localNodes.map((n, i) => (i === editIdx ? updated : n.raw));
    setEditIdx(null);
    await onSaveLocalProvider(localProvPath, next);
  };

  const handleDeleteLocalNode = async (idx: number) => {
    await onSaveLocalProvider(localProvPath, localNodes.filter((_, i) => i !== idx).map((n) => n.raw));
  };
  return (
    <>
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">订阅源管理（reF1nd providers）<span className="badge badge-purple">{providers.length} 个</span></h2>
          <button className="btn btn-primary btn-sm" onClick={() => setShowAddProv(true)}>+ 添加订阅</button>
        </div>
        {providers.map((p, idx) => {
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
                    <button className="btn btn-emerald btn-xs" disabled={fetchingTag === p.tag} onClick={() => handleFetchSub(p)}>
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
                    <div className="field"><label>http_client</label>
                      <select className="select" value={p.http_client || ''} onChange={(e) => updateProviderField(idx, 'http_client', e.target.value || undefined)}>
                        <option value="">默认</option>
                        {analysis.httpClientTags.map((hc) => <option key={hc} value={hc}>{hc}</option>)}
                      </select>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">本地自建节点 ({localProvPath})<span className="badge badge-emerald">{localNodes.length} 个</span></h2>
          {localProviders.length > 1 && (
            <select className="select" style={{ width: 'auto' }} value={localProvTag} onChange={(e) => setLocalChoice(e.target.value)}>
              {localProviders.map((lp) => <option key={lp.tag} value={lp.tag}>{lp.tag}</option>)}
            </select>
          )}
        </div>
        <div className="field">
          <label>批量导入分享链接或 Base64（支持多行 hy2 / vless / vmess / ss / trojan / anytls / tuic）</label>
          <textarea className="textarea" style={{ minHeight: 70 }} placeholder="每行一条分享链接，或直接粘贴 Base64…" value={shareText} onChange={(e) => setShareText(e.target.value)} />
          <div className="row"><button className="btn btn-primary btn-sm" disabled={!shareText.trim()} onClick={handleBulkImport}>解析并导入保存</button></div>
        </div>
        <div className="grid-2">
          {localNodes.map((n, idx) => (
            <div key={`${n.tag}-${idx}`} className="sub-card">
              <div className="row-between">
                <strong>{n.tag}</strong>
                <div className="row">
                  <button className="btn btn-xs" onClick={() => setEditIdx(idx)}>编辑</button>
                  <button className="btn btn-xs btn-rose" onClick={() => handleDeleteLocalNode(idx)}>删除</button>
                </div>
              </div>
              <div className="muted mono">{n.type} · {n.server}:{n.server_port}</div>
            </div>
          ))}
          {localNodes.length === 0 && <div className="muted">暂无本地自建节点</div>}
        </div>
      </div>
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
              </div>
              <button className="btn btn-xs" onClick={() => { if (window.confirm(`确定删除策略组「${activeGroup.tag}」？`)) { onUpdateConfig(removeOutboundGroupFromConfig(rawConfig, activeGroupIdx)); setSelectedGroupIdx(0); } }}>删除此组</button>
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
                {regexPreview.matched.slice(0, 24).map((n) => <span key={n.tag} className="chip"><span>{n.tag}</span><span className="muted mono">{n.type}</span></span>)}
                {regexPreview.matched.length > 24 && <span className="badge badge-muted">… +{regexPreview.matched.length - 24}</span>}
                {regexPreview.matched.length === 0 && <span className="muted">当前节点池无匹配项（静态子出站仍生效）</span>}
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
          onSubmit={handleAddProvider}
        />
      )}
      {showAddGroup && (
        <AddGroupModal
          providerTags={providers.map((p) => p.tag).filter(Boolean)}
          onClose={() => setShowAddGroup(false)}
          onSubmit={(g) => { setShowAddGroup(false); onUpdateConfig(addOutboundGroupToConfig(rawConfig, g)); onNotify(`已新建策略组「${g.tag}」`); }}
        />
      )}
      {editIdx !== null && localNodes[editIdx] && (
        <EditNodeModal node={localNodes[editIdx].raw} onClose={() => setEditIdx(null)} onSave={handleSaveEditedNode} />
      )}
    </>
  );
};
