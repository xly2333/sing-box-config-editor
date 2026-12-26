import { isRecord } from '../core/analyzerHelpers';
import { unsigned, validPort, validRange } from './rulesInputs';
import { X } from 'lucide-react';
import { useModalFocus } from './modalFocus';
import React, { useState } from 'react';

interface NodeProps {
  node: Record<string, any>;
  onClose: () => void;
  reservedTags?: string[];
  saving?: boolean;
  onSave: (updated: Record<string, any>) => void;
}

const NO_TLS_TYPES = new Set(['shadowsocks', 'wireguard', 'socks', 'ssh']);

export const EditNodeModal: React.FC<NodeProps> = ({ node, onClose, onSave, reservedTags = [], saving }) => {
  const typ = String(node.type || '').toLowerCase();
  const isWg = typ === 'wireguard';
  const isSS = typ === 'shadowsocks';
  const isVless = typ === 'vless';
  const isHy2 = typ === 'hysteria2';
  const isHy1 = typ === 'hysteria';
  const isTuic = typ === 'tuic';
  const isSocks = typ === 'socks';
  const isSsh = typ === 'ssh';
  const supportsTls = !NO_TLS_TYPES.has(typ);

  const [tag, setTag] = useState(String(node.tag || ''));
  const [server, setServer] = useState(String(node.server || ''));
  const [error, setError] = useState('');
  const defaultPort = isSsh ? 22 : isSocks ? 1080 : isSS ? 8388 : isWg ? 51820 : 443;
  const [port, setPort] = useState<string>(node.server_port !== undefined ? String(node.server_port) : String(defaultPort));

  const usesUuid = isVless || typ === 'vmess' || isTuic || node.uuid !== undefined;
  const [uuid, setUuid] = useState(String(node.uuid || ''));
  const [username, setUsername] = useState(String(isSsh ? (node.user || '') : (node.username || '')));
  const [password, setPassword] = useState(String(isHy1 ? (node.auth_str || '') : (node.password || '')));
  const [method, setMethod] = useState(String(node.method || '2022-blake3-aes-128-gcm'));
  const [flow, setFlow] = useState(String(node.flow || ''));
  const [congestion, setCongestion] = useState(String(node.congestion_control || 'bbr'));
  const trKey = node.transport?.type === 'grpc' ? 'service_name' : 'path';
  const [wsPath, setWsPath] = useState(String(node.transport?.[trKey] ?? ''));

  const [tlsEnabled, setTlsEnabled] = useState(Boolean(node.tls?.enabled));
  const [sni, setSni] = useState(String(node.tls?.server_name || ''));
  const [insec, setInsec] = useState(Boolean(node.tls?.insecure));
  const [utlsFp, setUtlsFp] = useState(String(node.tls?.utls?.fingerprint || ''));
  const [realityPub, setRealityPub] = useState(String(node.tls?.reality?.public_key || ''));
  const [realitySid, setRealitySid] = useState(String(node.tls?.reality?.short_id || ''));

  // Hysteria / Hysteria2 extras
  const [mports, setMports] = useState(Array.isArray(node.server_ports) ? node.server_ports.join(', ') : '');
  const [obfsPw, setObfsPw] = useState(String(typeof node.obfs === 'string' ? node.obfs : (node.obfs?.password || '')));
  const [upMbps, setUpMbps] = useState<string>(node.up_mbps !== undefined ? String(node.up_mbps) : '');
  const [downMbps, setDownMbps] = useState<string>(node.down_mbps !== undefined ? String(node.down_mbps) : '');

  // WireGuard extras
  const [wgPriv, setWgPriv] = useState(String(node.private_key || ''));
  const [wgPub, setWgPub] = useState(String(node.peer_public_key || ''));
  const [wgAddr, setWgAddr] = useState(Array.isArray(node.local_address) ? node.local_address.join(', ') : String(node.local_address || ''));

  const trType = String(node.transport?.type || '');

  const close = () => { if (!saving) onClose(); };
  const dialog = useModalFocus('编辑节点', close);

  const save = () => {
    if (saving) return;
    if (!tag.trim()) return setError('请输入节点名');
    if (reservedTags.includes(tag.trim())) return setError('名称与现有出站、端点或节点重复，请换一个名称');
    if (!validPort(port.trim())) return setError('端口须为 1–65535 的整数');
    const ranges = mports.trim() ? mports.trim().split(/,\s*|\s+/).map(v => v.replace('-', ':')) : [];
    if (isHy2 && ranges.some(v => !validRange(v, true))) return setError('跳跃端口无效，请填写端口或递增范围，如 20000:30000');
    if ((isHy1 || isHy2) && [upMbps, downMbps].some(v => v && !unsigned(v, 0xffffffff, 1))) {
      return setError('带宽须为正整数');
    }

    const next = { ...node };
    const put = (key: string, value: string, initial = String(node[key] ?? ''), literal = false) => {
      if (value === initial) return;
      const text = literal ? value : value.trim();
      if (text) next[key] = text;
      else delete next[key];
    };
    put('tag', tag);
    put('server', server);
    if (!(isHy2 && ranges.length && node.server_port === undefined && port === String(defaultPort))) {
      next.server_port = Number(port);
    }
    if (isWg) {
      put('private_key', wgPriv);
      put('peer_public_key', wgPub);
      const original = Array.isArray(node.local_address) ? node.local_address.join(', ') : String(node.local_address || '');
      if (wgAddr !== original) {
        if (wgAddr.trim()) next.local_address = wgAddr.trim().split(/[,\s]+/);
        else delete next.local_address;
      }
    } else {
      if (isSsh || isSocks) put(isSsh ? 'user' : 'username', username);
      if (usesUuid) put('uuid', uuid);
      if (!usesUuid || isTuic || isSsh || isSocks) put(isHy1 ? 'auth_str' : 'password', password, undefined, true);
      if (isSS) put('method', method, String(node.method || '2022-blake3-aes-128-gcm'));
      if (isTuic) put('congestion_control', congestion, String(node.congestion_control || 'bbr'));
      if (isVless) put('flow', flow);
    }
    if (isHy1 || isHy2) {
      if (isHy2 && mports !== (Array.isArray(node.server_ports) ? node.server_ports.join(', ') : '')) {
        if (ranges.length) next.server_ports = ranges;
        else delete next.server_ports;
      }
      if (obfsPw !== String(typeof node.obfs === 'string' ? node.obfs : node.obfs?.password || '')) {
        if (!obfsPw) delete next.obfs;
        else next.obfs = isHy1 ? obfsPw : { type: 'salamander', ...(isRecord(node.obfs) ? node.obfs : {}), password: obfsPw };
      }
      for (const [key, value] of [['up_mbps', upMbps], ['down_mbps', downMbps]]) {
        if (value === String(node[key] ?? '')) continue;
        if (value) next[key] = Number(value);
        else delete next[key];
      }
    }
    if (wsPath !== String(node.transport?.[trKey] ?? '')) {
      next.transport = { ...node.transport, [trKey]: wsPath.trim() };
    }
    if (supportsTls) {
      const tls = { ...node.tls };
      if (tlsEnabled !== Boolean(tls.enabled)) tls.enabled = tlsEnabled;
      if (insec !== Boolean(tls.insecure)) tls.insecure = insec;
      if (sni !== String(tls.server_name || '')) {
        if (sni.trim()) tls.server_name = sni.trim();
        else delete tls.server_name;
      }
      if (utlsFp !== String(tls.utls?.fingerprint || '')) {
        tls.utls = { enabled: true, ...tls.utls, fingerprint: utlsFp.trim() };
        if (!utlsFp.trim()) { delete tls.utls.fingerprint; tls.utls.enabled = false; }
      }
      if (realityPub !== String(tls.reality?.public_key || '') || realitySid !== String(tls.reality?.short_id || '')) {
        const reality = { enabled: true, ...tls.reality };
        if (realityPub.trim()) reality.public_key = realityPub.trim();
        else { delete reality.public_key; reality.enabled = false; }
        if (realitySid !== String(reality.short_id || '')) reality.short_id = realitySid.trim();
        tls.reality = reality;
      }
      if (Object.keys(tls).length && (isRecord(node.tls) || tlsEnabled)) next.tls = tls;
    }
    setError('');
    onSave(next);
  };

  return (
    <div className="modal-mask" onClick={close}>
      <div {...dialog} className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="row-between"><h3 className="card-title">编辑节点 ({typ})</h3><button className="btn btn-xs" aria-label="关闭" disabled={saving} onClick={close}><X className="ico-sm" strokeWidth={1.75} /></button></div>
        <fieldset disabled={saving} className="node-edit-fields">
        <div className="grid-2">
          <div className="field"><label>节点名 (tag)</label><input aria-label="节点名" className="input" value={tag} onChange={(e) => setTag(e.target.value)} /></div>
          <div className="field"><label>服务器 (server)</label><input aria-label="服务器" className="input mono" value={server} onChange={(e) => setServer(e.target.value)} /></div>
          <div className="field"><label>端口 (server_port)</label><input aria-label="端口" inputMode="numeric" className="input mono" value={port} onChange={(e) => setPort(e.target.value)} /></div>
          {isWg ? (
            <>
              <div className="field"><label>本地隧道地址 (local_address)</label><input aria-label="本地隧道地址" className="input mono" value={wgAddr} onChange={(e) => setWgAddr(e.target.value)} /></div>
              <div className="field"><label>私钥 (private_key)</label><input aria-label="私钥" className="input mono" value={wgPriv} onChange={(e) => setWgPriv(e.target.value)} /></div>
              <div className="field"><label>对端公钥 (peer_public_key)</label><input aria-label="对端公钥" className="input mono" value={wgPub} onChange={(e) => setWgPub(e.target.value)} /></div>
            </>
          ) : isSocks || isSsh ? (
            <>
              <div className="field"><label>{isSsh ? '用户名 (user)' : '用户名 (username，可选)'}</label><input aria-label="用户名" className="input mono" value={username} onChange={(e) => setUsername(e.target.value)} /></div>
              <div className="field"><label>密码 (password，可选)</label><input aria-label="密码" className="input mono" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
            </>
          ) : (
            <>
              {usesUuid && (
                <div className="field"><label>UUID</label><input aria-label="UUID" className="input mono" value={uuid} onChange={(e) => setUuid(e.target.value)} /></div>
              )}
              {(!usesUuid || isTuic) && (
                <div className="field"><label>{isHy1 ? '认证口令 (auth_str)' : '密码 (password)'}</label><input aria-label={isHy1 ? '认证口令' : '密码'} className="input mono" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
              )}
              {isSS && (
                <div className="field"><label>加密方式 (method)</label><input aria-label="加密方式" className="input mono" value={method} onChange={(e) => setMethod(e.target.value)} /></div>
              )}
              {isVless && (
                <div className="field"><label>Flow（如 xtls-rprx-vision）</label><input aria-label="Flow" className="input mono" value={flow} placeholder="留空不启用" onChange={(e) => setFlow(e.target.value)} /></div>
              )}
              {isTuic && (
                <div className="field"><label>拥塞控制 (congestion_control)</label><input aria-label="拥塞控制" className="input mono" value={congestion} placeholder="bbr / cubic" onChange={(e) => setCongestion(e.target.value)} /></div>
              )}
              {(isHy2 || isHy1) && (
                <>
                  {isHy2 && <div className="field"><label>端口跳跃 (server_ports)</label><input aria-label="端口跳跃" className="input mono" placeholder="如 20000:30000" value={mports} onChange={(e) => setMports(e.target.value)} /></div>}
                  <div className="field"><label>{isHy2 ? 'Salamander 混淆密码' : '混淆参数 (obfs)'}</label><input aria-label={isHy2 ? 'Salamander 混淆密码' : '混淆参数'} className="input mono" placeholder="留空不启用" value={obfsPw} onChange={(e) => setObfsPw(e.target.value)} /></div>
                  <div className="field"><label>上行带宽 Mbps (可选)</label><input aria-label="上行带宽 Mbps" inputMode="numeric" className="input mono" value={upMbps} onChange={(e) => setUpMbps(e.target.value)} /></div>
                  <div className="field"><label>下行带宽 Mbps (可选)</label><input aria-label="下行带宽 Mbps" inputMode="numeric" className="input mono" value={downMbps} onChange={(e) => setDownMbps(e.target.value)} /></div>
                </>
              )}
              {['grpc', 'ws', 'http', 'httpupgrade'].includes(trType) && (
                <div className="field"><label>{trType === 'grpc' ? 'gRPC ServiceName' : `${trType.toUpperCase()} Path`}</label><input aria-label={trType === 'grpc' ? 'gRPC ServiceName' : trType.toUpperCase() + ' Path'} className="input mono" value={wsPath} onChange={(e) => setWsPath(e.target.value)} /></div>
              )}
              {supportsTls && (
                <>
                  <div className="field">
                    <label>TLS 开关</label>
                    <label className="check-pill">
                      <input type="checkbox" checked={tlsEnabled} onChange={(e) => setTlsEnabled(e.target.checked)} />
                      启用 TLS (tls.enabled)
                    </label>
                  </div>
                  {(tlsEnabled) && (
                    <>
                      <div className="field"><label>TLS SNI</label><input aria-label="TLS SNI" className="input mono" value={sni} onChange={(e) => setSni(e.target.value)} /></div>
                      <div className="field"><label>uTLS 指纹 (fingerprint)</label><input aria-label="uTLS 指纹" className="input mono" placeholder="chrome / firefox / safari" value={utlsFp} onChange={(e) => setUtlsFp(e.target.value)} /></div>
                      <div className="field"><label>Reality Public Key</label><input aria-label="Reality Public Key" className="input mono" placeholder="留空不启用 Reality" value={realityPub} onChange={(e) => setRealityPub(e.target.value)} /></div>
                      <div className="field"><label>Reality Short ID</label><input aria-label="Reality Short ID" className="input mono" placeholder="如 01ab" value={realitySid} onChange={(e) => setRealitySid(e.target.value)} /></div>
                      <div className="field"><label>证书校验</label><label className="check-pill"><input type="checkbox" checked={insec} onChange={(e) => setInsec(e.target.checked)} />跳过证书校验 (insecure)</label></div>
                    </>
                  )}
                </>
              )}
            </>
          )}
        </div>
        </fieldset>
        {error && <div className="muted" role="alert">{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn btn-sm" disabled={saving} onClick={close}>取消</button>
          <button className="btn btn-primary btn-sm" disabled={saving} onClick={save}>保存节点</button>
        </div>
      </div>
    </div>
  );
};
