import React, { useMemo, useState } from 'react';
import { filterNodesByPattern } from '../core/analyzer';
import { patchJsonc } from '../core/jsonc';
import { parseShareLink } from '../core/presets';
import type { ConfigAnalysis, ParsedProviderFile } from '../core/types';

interface Props {
  rawConfig: string;
  analysis: ConfigAnalysis;
  providerFiles: Record<string, ParsedProviderFile>;
  onUpdateConfig: (nextRaw: string) => void;
  onSaveLocalProvider: (relPath: string, outbounds: Record<string, any>[]) => Promise<void>;
  onNotify: (msg: string, ok?: boolean) => void;
}

function fmtBytes(n?: number): string {
  if (n === undefined || !Number.isFinite(n)) return '-';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(2)} ${units[i]}`;
}

function fmtExpire(ts?: number): string {
  if (!ts) return '未标明';
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const ProvidersTab: React.FC<Props> = ({
  rawConfig,
  analysis,
  providerFiles,
  onUpdateConfig,
  onSaveLocalProvider,
  onNotify
}) => {
  const providers: any[] = Array.isArray(analysis.parsed?.providers) ? analysis.parsed.providers : [];
  const outbounds: any[] = Array.isArray(analysis.parsed?.outbounds) ? analysis.parsed.outbounds : [];

  const [shareUri, setShareUri] = useState('');
  const [selectedGroupIdx, setSelectedGroupIdx] = useState<number>(() => {
    const idx = outbounds.findIndex((o) => o?.type === 'urltest' && o?.include);
    return idx !== -1 ? idx : 0;
  });

  const localProvider = providers.find((p) => p?.type === 'local');
  const localProvTag = localProvider?.tag || 'R2';
  const localProvPath = (localProvider?.path || './source/R2.json').replace(/^\.\//, '');
  const localNodes = providerFiles[localProvTag]?.nodes || [];

  const allProviderNodes = useMemo(() => {
    const map: Record<string, typeof localNodes> = {};
    for (const [tag, pf] of Object.entries(providerFiles)) map[tag] = pf.nodes || [];
    return map;
  }, [providerFiles]);

  const updateProviderField = (idx: number, field: string, value: any) => {
    onUpdateConfig(patchJsonc(rawConfig, ['providers', idx, field], value));
  };

  const handleImportShareLink = async () => {
    const res = parseShareLink(shareUri);
    if (res.error || !res.outbound) {
      onNotify(res.error || '解析失败', false);
      return;
    }
    const nextList = [...localNodes.map((n) => n.raw), res.outbound];
    await onSaveLocalProvider(localProvPath, nextList);
    setShareUri('');
  };

  const handleDeleteLocalNode = async (tag: string) => {
    const nextList = localNodes.filter((n) => n.tag !== tag).map((n) => n.raw);
    await onSaveLocalProvider(localProvPath, nextList);
  };

  const groupOutbounds = outbounds
    .map((o, idx) => ({ o, idx }))
    .filter(({ o }) => o?.type === 'urltest' || o?.type === 'selector');

  const activeGroup = outbounds[selectedGroupIdx] || groupOutbounds[0]?.o;
  const activeGroupIdx = outbounds[selectedGroupIdx] ? selectedGroupIdx : (groupOutbounds[0]?.idx ?? -1);

  const activePool = useMemo(() => {
    if (!activeGroup) return [];
    const provTags: string[] = activeGroup.use_all_providers
      ? Object.keys(allProviderNodes)
      : Array.isArray(activeGroup.providers)
        ? activeGroup.providers
        : [];
    return provTags.flatMap((t) => allProviderNodes[t] || []);
  }, [activeGroup, allProviderNodes]);

  const regexPreview = useMemo(() => {
    if (!activeGroup) return { matched: [] };
    return filterNodesByPattern(activePool, activeGroup.include, activeGroup.exclude);
  }, [activeGroup, activePool]);

  return (
    <>
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">订阅源管理（reF1nd providers）</h2>
          <span className="badge badge-purple">{providers.length} 个订阅源</span>
        </div>

        {providers.map((p, idx) => {
          const parsed = providerFiles[p.tag];
          const meta = parsed?.meta;
          const used = (meta?.upload || 0) + (meta?.download || 0);
          const pct = meta?.total ? Math.min(100, Math.round((used / meta.total) * 100)) : 0;
          return (
            <div key={p.tag || idx} className="stat-box" style={{ gap: 10 }}>
              <div className="row-between">
                <div className="row">
                  <strong style={{ fontSize: 15 }}>{p.tag}</strong>
                  <span className={`badge ${p.type === 'remote' ? 'badge-sky' : 'badge-emerald'}`}>{p.type}</span>
                  <span className="badge badge-muted">{parsed?.nodes.length ?? 0} 节点</span>
                </div>
                <span className="muted mono">{p.path}</span>
              </div>

              {meta && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <div className="row-between muted">
                    <span>已用 {fmtBytes(used)} / 总量 {fmtBytes(meta.total)} ({pct}%)</span>
                    <span>到期：{fmtExpire(meta.expire)}</span>
                  </div>
                  <div className="progress-track">
                    <div className="progress-fill" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              )}

              {p.type === 'remote' && (
                <div className="grid-2">
                  <div className="field">
                    <label>订阅 URL</label>
                    <input
                      className="input mono"
                      value={p.url || ''}
                      onChange={(e) => updateProviderField(idx, 'url', e.target.value)}
                    />
                  </div>
                  <div className="grid-2">
                    <div className="field">
                      <label>更新间隔 (update_interval)</label>
                      <input
                        className="input mono"
                        value={p.update_interval || ''}
                        onChange={(e) => updateProviderField(idx, 'update_interval', e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label>下载 http_client</label>
                      <select
                        className="select"
                        value={p.http_client || ''}
                        onChange={(e) => updateProviderField(idx, 'http_client', e.target.value || undefined)}
                      >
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
          <h2 className="card-title">本地自建节点 ({localProvPath})</h2>
          <span className="badge badge-emerald">{localNodes.length} 个自建节点</span>
        </div>
        <div className="field">
          <label>粘贴分享链接一键导入（支持 hysteria2:// · vless:// · anytls:// · trojan://）</label>
          <div className="row">
            <input
              className="input mono"
              style={{ flex: 1 }}
              placeholder="hysteria2://password@host:port/?sni=example.com&obfs=salamander&obfs-password=xxx#MyNode"
              value={shareUri}
              onChange={(e) => setShareUri(e.target.value)}
            />
            <button className="btn btn-primary" onClick={handleImportShareLink}>导入并保存</button>
          </div>
        </div>
        <div className="grid-2">
          {localNodes.map((n) => (
            <div key={n.tag} className="stat-box">
              <div className="row-between">
                <strong>{n.tag}</strong>
                <button className="btn btn-sm btn-rose" onClick={() => handleDeleteLocalNode(n.tag)}>删除</button>
              </div>
              <div className="muted mono">
                {n.type} · {n.server}:{n.server_port}
              </div>
            </div>
          ))}
          {localNodes.length === 0 && <div className="muted">暂无本地自建节点</div>}
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">策略组 & 地区正则实时命中预览</h2>
          <span className="badge badge-sky">兼容 Go (?i) 正则语法</span>
        </div>

        <div className="chip-list">
          {groupOutbounds.map(({ o, idx }) => (
            <button
              key={o.tag}
              className={`btn btn-sm ${idx === activeGroupIdx ? 'btn-primary' : ''}`}
              onClick={() => setSelectedGroupIdx(idx)}
            >
              {o.tag}
              <span className="muted" style={{ color: 'inherit', opacity: 0.8 }}>({o.type})</span>
            </button>
          ))}
        </div>

        {activeGroup && activeGroupIdx !== -1 && (
          <div className="stat-box" style={{ gap: 10 }}>
            <div className="row-between">
              <strong>{activeGroup.tag}</strong>
              <span className="badge badge-emerald">
                实时命中 {regexPreview.matched.length} / {activePool.length} 节点
              </span>
            </div>

            <div className="grid-2">
              <div className="field">
                <label>包含正则 (include)</label>
                <input
                  className="input mono"
                  value={activeGroup.include || ''}
                  placeholder="例如 (?i)香港|HK|Hong Kong"
                  onChange={(e) =>
                    onUpdateConfig(
                      patchJsonc(rawConfig, ['outbounds', activeGroupIdx, 'include'], e.target.value || undefined)
                    )
                  }
                />
              </div>
              <div className="field">
                <label>排除正则 (exclude)</label>
                <input
                  className="input mono"
                  value={activeGroup.exclude || ''}
                  placeholder="例如 (?i)官网|到期|剩余"
                  onChange={(e) =>
                    onUpdateConfig(
                      patchJsonc(rawConfig, ['outbounds', activeGroupIdx, 'exclude'], e.target.value || undefined)
                    )
                  }
                />
              </div>
            </div>

            {activeGroup.type === 'urltest' && (
              <div className="grid-3">
                <div className="field">
                  <label>测速间隔 (interval)</label>
                  <input
                    className="input mono"
                    value={activeGroup.interval || ''}
                    onChange={(e) =>
                      onUpdateConfig(patchJsonc(rawConfig, ['outbounds', activeGroupIdx, 'interval'], e.target.value))
                    }
                  />
                </div>
                <div className="field">
                  <label>容差 ms (tolerance)</label>
                  <input
                    type="number"
                    className="input mono"
                    value={activeGroup.tolerance ?? 50}
                    onChange={(e) =>
                      onUpdateConfig(patchJsonc(rawConfig, ['outbounds', activeGroupIdx, 'tolerance'], Number(e.target.value)))
                    }
                  />
                </div>
                <div className="field">
                  <label>测速 URL</label>
                  <input
                    className="input mono"
                    value={activeGroup.url || ''}
                    onChange={(e) =>
                      onUpdateConfig(patchJsonc(rawConfig, ['outbounds', activeGroupIdx, 'url'], e.target.value))
                    }
                  />
                </div>
              </div>
            )}

            {regexPreview.error ? (
              <div className="badge badge-rose">{regexPreview.error}</div>
            ) : (
              <div className="chip-list">
                {regexPreview.matched.slice(0, 24).map((n) => (
                  <span key={n.tag} className="chip">
                    <span>{n.tag}</span>
                    <span className="muted mono">{n.type}</span>
                  </span>
                ))}
                {regexPreview.matched.length > 24 && (
                  <span className="badge badge-muted">… 还有 {regexPreview.matched.length - 24} 个节点</span>
                )}
                {regexPreview.matched.length === 0 && (
                  <span className="muted">当前 provider 节点池中无匹配项（静态子出站仍正常生效）</span>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
};
