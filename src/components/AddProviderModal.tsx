import React, { useState } from 'react';

interface Props {
  groupTags: string[];
  httpClients: string[];
  onClose: () => void;
  onSubmit: (prov: Record<string, any>, attachGroups: string[], fetchNow: boolean) => void;
}

export const AddProviderModal: React.FC<Props> = ({ groupTags, httpClients, onClose, onSubmit }) => {
  const [type, setType] = useState<'remote' | 'local'>('remote');
  const [tag, setTag] = useState('');
  const [url, setUrl] = useState('');
  const [interval, setInterval] = useState('12h');
  const [hc, setHc] = useState(httpClients[0] || '');
  const [fetchNow, setFetchNow] = useState(true);
  const [attached, setAttached] = useState<string[]>(groupTags.slice(0, 1));
  const toggleG = (g: string) => setAttached((p) => p.includes(g) ? p.filter((x) => x !== g) : [...p, g]);

  const submit = () => {
    const clean = tag.trim().replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]/g, '_');
    if (!clean || (type === 'remote' && !url.trim())) return;
    const prov: Record<string, any> = type === 'remote'
      ? { type: 'remote', tag: clean, url: url.trim(), path: `./source/${clean}.json`, update_interval: interval.trim() || '12h', ...(hc ? { http_client: hc } : {}) }
      : { type: 'local', tag: clean, path: `./source/${clean}.json` };
    onSubmit(prov, attached, type === 'remote' && fetchNow);
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="row-between"><h3 className="card-title">添加订阅源（Provider）</h3><button className="btn btn-xs" onClick={onClose}>✕</button></div>
        <div className="segmented">
          <button className={type === 'remote' ? 'active' : ''} onClick={() => setType('remote')}>远程机场订阅</button>
          <button className={type === 'local' ? 'active' : ''} onClick={() => setType('local')}>本地节点文件</button>
        </div>
        <div className="grid-2">
          <div className="field"><label>订阅标识 (tag)</label><input className="input mono" placeholder="如 AirportB" value={tag} onChange={(e) => setTag(e.target.value)} /></div>
          <div className="field"><label>缓存路径</label><input className="input mono" readOnly value={`./source/${tag.trim() || 'name'}.json`} /></div>
        </div>
        {type === 'remote' && (<>
          <div className="field"><label>订阅 URL（兼容 sing-box / Clash / Base64 / 链接）</label><input className="input mono" placeholder="https://..." value={url} onChange={(e) => setUrl(e.target.value)} /></div>
          <div className="grid-2">
            <div className="field"><label>更新间隔</label><input className="input mono" value={interval} onChange={(e) => setInterval(e.target.value)} /></div>
            <div className="field"><label>http_client</label><select className="select" value={hc} onChange={(e) => setHc(e.target.value)}><option value="">默认</option>{httpClients.map((h) => <option key={h} value={h}>{h}</option>)}</select></div>
          </div>
          <label className="check-pill"><input type="checkbox" checked={fetchNow} onChange={(e) => setFetchNow(e.target.checked)} />添加后立即拉取并转换缓存</label>
        </>)}
        {groupTags.length > 0 && (
          <div className="field"><label>自动挂载到策略组</label><div className="row">{groupTags.map((g) => <label key={g} className="check-pill"><input type="checkbox" checked={attached.includes(g)} onChange={() => toggleG(g)} />{g}</label>)}</div></div>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn btn-sm" onClick={onClose}>取消</button>
          <button className="btn btn-primary btn-sm" disabled={!tag.trim() || (type === 'remote' && !url.trim())} onClick={submit}>确认添加</button>
        </div>
      </div>
    </div>
  );
};
