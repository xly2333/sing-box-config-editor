import { validDuration } from './rulesInputs';
import { X } from 'lucide-react';
import { useModalFocus } from './modalFocus';
import React, { useState } from 'react';

export interface GroupOptionMeta {
  tag: string;
  type: string;
  useAllProviders: boolean;
  usesAnyProvider: boolean;
}

export type AddSubMode = 'remote' | 'remote-inline' | 'local';

interface Props {
  groups: GroupOptionMeta[];
  primaryProxyTag: string | null;
  schemaFlavor: 'modern-114' | 'ref1nd-xireiki' | 'legacy-111';
  httpClients: string[];
  outboundTags?: string[];
  validateTarget?: (tag: string, path: string) => string;
  onClose: () => void;
  onSubmit: (opts: {
    mode: AddSubMode;
    prov: Record<string, any>;
    attachGroups: string[];
    fetchNow: boolean;
    tagPrefix: string;
  }) => void;
}

export const AddProviderModal: React.FC<Props> = ({
  groups,
  primaryProxyTag,
  schemaFlavor,
  httpClients,
  outboundTags = [],
  validateTarget,
  onClose,
  onSubmit
}) => {
  const [mode, setMode] = useState<AddSubMode>(() =>
    schemaFlavor === 'ref1nd-xireiki' ? 'remote' : 'remote-inline'
  );
  const [tag, setTag] = useState('');
  const [url, setUrl] = useState('');
  const [interval, setInterval] = useState('24h');
  const [hc, setHc] = useState(httpClients[0] || '');
  const [dlDetour, setDlDetour] = useState('');
  const [healthCheck, setHealthCheck] = useState(false);
  const [fetchNow, setFetchNow] = useState(true);
  const [tagPrefix, setTagPrefix] = useState('');

  const defaultSelected = (): string[] => {
    const provGroups = groups.filter((g) => g.usesAnyProvider).map((g) => g.tag);
    if (provGroups.length > 0) return provGroups;
    if (primaryProxyTag && groups.some((g) => g.tag === primaryProxyTag)) return [primaryProxyTag];
    return groups.slice(0, 1).map((g) => g.tag);
  };

  const [attached, setAttached] = useState<string[]>(defaultSelected);
  const toggleG = (g: string) => setAttached((p) => (p.includes(g) ? p.filter((x) => x !== g) : [...p, g]));

  const dialog = useModalFocus('添加订阅', onClose);

  const cleanTag = tag.trim().replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]/g, '_');
  const needUrl = mode === 'remote' || mode === 'remote-inline';
  const needTag = mode === 'remote' || mode === 'local';
  const cachePath = `./source/${cleanTag}.json`;
  const error = needTag && cleanTag && validateTarget?.(cleanTag, cachePath)
    || (mode === 'remote' && interval.trim() && !validDuration(interval.trim()) ? '请输入有效的更新间隔，如 24h' : '')
    || (needUrl && url.trim() && !/^https?:\/\/[^\s/]+/i.test(url.trim()) ? '请填写有效的 HTTP 或 HTTPS 地址' : '');
  const canSubmit = !error && (!needTag || Boolean(cleanTag)) && (!needUrl || Boolean(url.trim()));

  const uncheckedUseAllGroups = groups.filter((g) => g.useAllProviders && !attached.includes(g.tag));

  const submit = () => {
    if (!canSubmit) return;
    const effTag = cleanTag || 'sub';
    const prov: Record<string, any> =
      mode === 'local'
        ? { type: 'local', tag: effTag, path: cachePath }
        : {
            type: 'remote',
            tag: effTag,
            url: url.trim(),
            path: cachePath,
            update_interval: interval.trim() || '24h',
            ...(httpClients.length > 0 ? (hc ? { http_client: hc } : {}) : (dlDetour ? { download_detour: dlDetour } : {})),
            ...(healthCheck
              ? {
                  health_check: {
                    enabled: true,
                    url: 'https://www.gstatic.com/generate_204',
                    interval: '1h0m0s',
                    timeout: '10s'
                  }
                }
              : {})
          };

    onSubmit({
      mode,
      prov,
      attachGroups: attached,
      fetchNow: mode === 'remote-inline' ? true : mode === 'remote' && fetchNow,
      tagPrefix: tagPrefix.trim()
    });
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div {...dialog} className="modal-box modal-box-wide" onClick={(e) => e.stopPropagation()}>
        <div className="row-between">
          <h3 className="card-title">添加订阅 & 选择引用策略组</h3>
          <button className="btn btn-xs" aria-label="关闭" onClick={onClose}><X className="ico-sm" strokeWidth={1.75} /></button>
        </div>

        <div className="segmented">
          <button aria-pressed={mode === 'remote'} className={mode === 'remote' ? 'active' : ''} onClick={() => setMode('remote')}>
            远程 Provider（xireiki 推荐）
          </button>
          <button aria-pressed={mode === 'remote-inline'} className={mode === 'remote-inline' ? 'active' : ''} onClick={() => setMode('remote-inline')}>
            远程拉取转内联节点（官方通用）
          </button>
          <button aria-pressed={mode === 'local'} className={mode === 'local' ? 'active' : ''} onClick={() => setMode('local')}>
            本地 Provider 文件
          </button>
        </div>

        {mode !== 'remote-inline' ? (
          <div className="grid-2">
            <div className="field">
              <label>订阅标识 (tag)</label>
              <input aria-label="订阅标识" className="input mono" placeholder="如 AirportB" value={tag} onChange={(e) => setTag(e.target.value)} />
            </div>
            <div className="field">
              <label>本地缓存路径</label>
              <input aria-label="本地缓存路径" className="input mono" readOnly value={`./source/${cleanTag || 'name'}.json`} />
            </div>
          </div>
        ) : (
          <div className="grid-2">
            <div className="field">
              <label>节点名称前缀（可选，便于区分不同机场）</label>
              <input aria-label="节点名称前缀" className="input mono" placeholder="如 [备用] " value={tagPrefix} onChange={(e) => setTagPrefix(e.target.value)} />
            </div>
            <div className="field">
              <label>目标写入模式</label>
              <input aria-label="目标写入模式" className="input" readOnly value="拉取转换后直写 outbounds[] 内联节点" />
            </div>
          </div>
        )}

        {needUrl && (
          <div className="field">
            <label>订阅 URL（自动兼容 sing-box JSON / Clash·Mihomo YAML / Xray / Base64 / 分享链接）</label>
            <input aria-label="订阅 URL" className="input mono" placeholder="https://..." value={url} onChange={(e) => setUrl(e.target.value)} />
          </div>
        )}

        {mode === 'remote' && (
          <>
            <div className="grid-2">
              <div className="field">
                <label>自动更新间隔 (update_interval)</label>
                <input aria-label="自动更新间隔" className="input mono" value={interval} onChange={(e) => setInterval(e.target.value)} />
              </div>
              <div className="field">
                <label>{httpClients.length > 0 ? '下载通道 (http_client)' : '下载出站 (download_detour)'}</label>
                {httpClients.length > 0 ? (
                  <select aria-label="下载通道" className="select" value={hc} onChange={(e) => setHc(e.target.value)}>
                    <option value="">默认</option>
                    {httpClients.map((h) => <option key={h} value={h}>{h}</option>)}
                  </select>
                ) : (
                  <select aria-label="下载出站" className="select mono" value={dlDetour} onChange={(e) => setDlDetour(e.target.value)}>
                    <option value="">默认直连</option>
                    {outboundTags.map((o) => <option key={o} value={o}>{o}</option>)}
                  </select>
                )}
              </div>
            </div>
            <div className="row">
              <label className="check-pill">
                <input type="checkbox" checked={fetchNow} onChange={(e) => setFetchNow(e.target.checked)} />
                添加后立即拉取并缓存节点
              </label>
              <label className="check-pill">
                <input type="checkbox" checked={healthCheck} onChange={(e) => setHealthCheck(e.target.checked)} />
                开启后台定时测速 (health_check)
              </label>
            </div>
          </>
        )}

        {groups.length > 0 && (
          <div className="field">
            <div className="row-between">
              <label>选择引用此订阅的策略组（已选 {attached.length} / {groups.length}）</label>
              <div className="row">
                <button type="button" className="btn btn-xs" onClick={() => setAttached(groups.map((g) => g.tag))}>全选</button>
                {primaryProxyTag && (
                  <button type="button" className="btn btn-xs" onClick={() => setAttached([primaryProxyTag])}>仅主策略组</button>
                )}
                <button type="button" className="btn btn-xs" onClick={() => setAttached([])}>全部不挂</button>
              </div>
            </div>
            <div className="chip-list" style={{ maxHeight: 165, overflowY: 'auto', padding: '4px 0' }}>
              {groups.map((g) => (
                <label key={g.tag} className="check-pill">
                  <input type="checkbox" checked={attached.includes(g.tag)} onChange={() => toggleG(g.tag)} />
                  <span>{g.tag}</span>
                  <span className="muted mono">
                    ({g.type}{g.useAllProviders ? '·全订阅' : ''})
                  </span>
                </label>
              ))}
            </div>
            {mode !== 'remote-inline' && uncheckedUseAllGroups.length > 0 && (
              <div className="muted" style={{ color: 'var(--amber)' }}>
                提示：未勾选的「{uncheckedUseAllGroups.map((g) => g.tag).join('、')}」原开启了 use_all_providers，提交时将自动拆分为显式 providers 列表以排除此新订阅。
              </div>
            )}
          </div>
        )}

        {error && <div role="alert" className="muted">{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn btn-sm" onClick={onClose}>取消</button>
          <button className="btn btn-primary btn-sm" disabled={!canSubmit} onClick={submit}>
            {mode === 'remote-inline' ? '立即拉取并写入所选策略组' : '确认添加订阅'}
          </button>
        </div>
      </div>
    </div>
  );
};
