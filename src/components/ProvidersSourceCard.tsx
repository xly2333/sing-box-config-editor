import { isTag, isGroup, providerConflict, providerEntries, removeProviderEntry, uniqueTag } from './providerPaths';
import { RuleInput } from './rulesInputs';
import { Plus } from 'lucide-react';
import React from 'react';
import { isGroupUsingProvider, setProviderGroupBinding } from '../core/configOps';
import { patchJsonc } from '../core/jsonc';
import type { ConfigAnalysis, ParsedProviderFile, PlatformBridge } from '../core/types';
import { useDialog } from './DialogProvider';

interface Props {
  bridge?: PlatformBridge;
  companionsLoading?: boolean;
  configFiles?: string[];
  rawConfig: string;
  analysis: ConfigAnalysis;
  providerFiles: Record<string, ParsedProviderFile>;
  fetchingTag: string | null;
  subProxyMode: string;
  customSubProxy: string;
  onChangeSubProxyMode: (mode: string) => void;
  onChangeCustomSubProxy: (url: string) => void;
  onFetchSub: (prov: any) => Promise<void>;
  onOpenAddProv: () => void;
  onUpdateConfig: (updater: string | ((prev: string) => string)) => void;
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

export const ProvidersSourceCard: React.FC<Props> = ({
  bridge,
  companionsLoading,
  configFiles,
  rawConfig,
  analysis,
  providerFiles,
  fetchingTag,
  subProxyMode,
  customSubProxy,
  onChangeSubProxyMode,
  onChangeCustomSubProxy,
  onFetchSub,
  onOpenAddProv,
  onUpdateConfig,
  onNotify
}) => {
  const { confirm } = useDialog();
  const entries = providerEntries(analysis);
  const fields = [...new Set(entries.map(e => e.key))].join(' / ') || analysis.providerFieldKey;
  const providers: any[] = entries.map(entry => entry.provider);
  const outbounds: any[] = Array.isArray(analysis.parsed?.outbounds) ? analysis.parsed.outbounds : [];
  const groupOutbounds = outbounds.filter(isGroup);

  const updateProviderField = (entry: typeof entries[number], field: string, value: any) =>
    onUpdateConfig(patchJsonc(rawConfig, [entry.key, entry.index, field], value));

  const toggleProviderHealthCheck = (entry: typeof entries[number], p: any, enabled: boolean) => {
    if (p?.health_check && typeof p.health_check === 'object') {
      onUpdateConfig(patchJsonc(rawConfig, [entry.key, entry.index, 'health_check', 'enabled'], enabled));
    } else if (enabled) {
      onUpdateConfig(patchJsonc(rawConfig, [entry.key, entry.index, 'health_check'], {
        enabled: true,
        url: 'https://www.gstatic.com/generate_204',
        interval: '1h0m0s',
        timeout: '10s'
      }));
    }
    onNotify(enabled ? `已开启「${p.tag}」后台定时测速` : `已关闭「${p.tag}」后台定时测速（节省后台探测流量）`);
  };

  const handleRemoveProvider = async (entry: typeof entries[number], tag: string) => {
    const ok = await confirm({
      title: '移除订阅源',
      message: `确定从配置中移除订阅「${tag}」？\n将同时清理所有策略组中的引用。`,
      danger: true,
      confirmLabel: '确认移除'
    });
    if (!ok) return;
    const next = removeProviderEntry(rawConfig, entry);
    if (next === rawConfig) return onNotify('未删除，无法安全清理策略组引用，请先检查成员配置', false);
    onUpdateConfig(next);
    onNotify(`已移除订阅「${tag}」`);
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">
          外部订阅源（{fields}）
          <span className="badge badge-muted">{providers.length} 个</span>
        </h2>
        <div className="row">
          {bridge?.fetchSubscription && (
            <>
              <select aria-label="订阅下载代理"
                className="select mono w-auto input-compact"
                value={subProxyMode}
                onChange={(e) => onChangeSubProxyMode(e.target.value)}
                title="拉取远程订阅使用的网络通道"
              >
                <option value="">拉取通道：直连（失败自动回退本地代理）</option>
                {analysis.localProxyUrl && <option value="local">强制走本地代理 ({analysis.localProxyUrl})</option>}
                <option value="custom">自定义代理 URL…</option>
              </select>
              {subProxyMode === 'custom' && (
                <input aria-label="自定义订阅代理地址"
                  className="input mono w-auto input-compact"
                  placeholder="http://127.0.0.1:7080"
                  value={customSubProxy}
                  onChange={(e) => onChangeCustomSubProxy(e.target.value)}
                />
              )}
            </>
          )}
          <button className="btn btn-sm" onClick={onOpenAddProv}><Plus className="ico-sm" strokeWidth={1.75} />添加订阅</button>
        </div>
      </div>

      {providers.length === 0 ? (
        <div className="muted">
          当前尚无 providers 外部订阅源；点右上角「添加订阅」可选择添加 Provider（xireiki 扩展）或直接拉取转内联节点（官方通用），并自由勾选要挂载的策略组。
        </div>
      ) : (
        entries.map((entry) => {
          const p = entry.provider;
          const idx = entry.index;
          if (!isTag(p?.tag) || typeof p.type !== 'string') {
            return <div key={`${entry.key}-${entry.index}`} role="alert">订阅源 #{idx + 1} 结构无效，请在源码中修复。</div>;
          }
          const duplicate = !uniqueTag(providers, p.tag);
          const conflict = providerConflict(analysis, configFiles ?? [], p.tag, p.path, p);
          const parsed = providerFiles[p.tag], meta = parsed?.meta;
          const used = (meta?.upload || 0) + (meta?.download || 0);
          const pct = meta?.total ? Math.min(100, Math.round((used / meta.total) * 100)) : 0;
          const hcEnabled = Boolean(p.health_check?.enabled);
          return (
            <fieldset disabled={duplicate} key={`${entry.key}-${entry.index}-${p.tag || idx}`} className="sub-card">
              <div className="row-between">
                <div className="row">
                  <strong>{p.tag}</strong>
                  <span className={`badge ${p.type === 'remote' ? 'badge-sky' : 'badge-emerald'}`}>{p.type}</span>
                  <span className="badge badge-muted">{parsed?.nodes?.length ?? 0} 节点</span>
                  <label className="check-pill" title="关闭后不再后台定时对整包节点发起测速请求，大幅节省流量">
                    <input aria-label={p.tag + ' 后台测速'}
                      type="checkbox"
                      checked={hcEnabled}
                      onChange={(e) => toggleProviderHealthCheck(entry, p, e.target.checked)}
                    />
                    后台定时测速 (health_check)
                  </label>
                </div>
                <div className="row">
                  <span className="muted mono">{typeof p.path === 'string' ? p.path : ''}</span>
                  {p.type === 'remote' && bridge?.fetchSubscription && (
                    <button className="btn btn-xs" disabled={!!fetchingTag || companionsLoading || !!conflict} onClick={() => void onFetchSub(p)}>
                      {fetchingTag === p.tag ? '拉取中…' : '立即更新'}
                    </button>
                  )}
                  <button className="btn btn-xs btn-rose" onClick={() => void handleRemoveProvider(entry, p.tag)}>删除</button>
                </div>
              </div>

              {conflict && <div className="muted" role="alert">{conflict}</div>}
              {meta && (
                <div className="col-stack">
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
                    <input aria-label="订阅 URL" className="input mono" value={p.url || ''} onChange={(e) => updateProviderField(entry, 'url', e.target.value)} />
                  </div>
                  <div className="grid-2">
                    <div className="field">
                      <label>更新间隔</label>
                      <RuleInput label="订阅更新间隔" kind="duration" value={p.update_interval} onCommit={v => updateProviderField(entry, 'update_interval', v)} />
                    </div>
                    <div className="field">
                      <label>http_client / download_detour</label>
                      {analysis.httpClientTags.length > 0 ? (
                        <select aria-label="订阅下载通道" className="select" value={p.http_client || ''} onChange={(e) => updateProviderField(entry, 'http_client', e.target.value || undefined)}>
                          <option value="">默认</option>
                          {analysis.httpClientTags.map((hc) => <option key={hc} value={hc}>{hc}</option>)}
                        </select>
                      ) : (
                        <input aria-label="订阅下载出站" className="input mono" placeholder="download_detour" value={p.download_detour || ''} onChange={(e) => updateProviderField(entry, 'download_detour', e.target.value || undefined)} />
                      )}
                    </div>
                  </div>
                </div>
              )}

              {groupOutbounds.length > 0 && p.tag && (
                <div className="field">
                  <label>引用此订阅「{p.tag}」的策略组（勾选挂载 / 取消即解绑，支持自动拆分 use_all_providers）</label>
                  <div className="chip-list">
                    {groupOutbounds.map((o, i) => {
                      const bound = isGroupUsingProvider(o, String(p.tag));
                      return (
                        <label key={i} className="check-pill">
                          <input aria-label={p.tag + ' 挂载到 ' + o.tag}
                            type="checkbox"
                            disabled={!uniqueTag(outbounds, o.tag)}
                            checked={bound}
                            onChange={(e) => {
                              const next = setProviderGroupBinding(rawConfig, p.tag, o.tag, e.target.checked);
                              if (next === rawConfig) return onNotify('未更改，请检查策略组能否保留有效成员', false);
                              onUpdateConfig(next);
                              onNotify(
                                e.target.checked
                                  ? `已将订阅「${p.tag}」挂载到策略组「${o.tag}」`
                                  : `已从策略组「${o.tag}」取消挂载订阅「${p.tag}」`
                              );
                            }}
                          />
                          <span>{o.tag}</span>
                          {o.use_all_providers && <span className="muted mono">(全)</span>}
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </fieldset>
          );
        })
      )}
    </div>
  );
};
