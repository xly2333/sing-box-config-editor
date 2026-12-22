import React, { useEffect, useState } from 'react';

interface NodeProps {
  node: Record<string, any>;
  onClose: () => void;
  onSave: (updated: Record<string, any>) => void;
}

const NO_TLS_TYPES = new Set(['shadowsocks', 'wireguard', 'socks', 'ssh']);

export const EditNodeModal: React.FC<NodeProps> = ({ node, onClose, onSave }) => {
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
  const [port, setPort] = useState<string>(node.server_port !== undefined ? String(node.server_port) : '443');

  const usesUuid = isVless || typ === 'vmess' || isTuic || node.uuid !== undefined;
  const [uuid, setUuid] = useState(String(node.uuid || ''));
  const [username, setUsername] = useState(String(isSsh ? (node.user || '') : (node.username || '')));
  const [password, setPassword] = useState(String(isHy1 ? (node.auth_str || '') : (node.password || '')));
  const [method, setMethod] = useState(String(node.method || '2022-blake3-aes-128-gcm'));
  const [flow, setFlow] = useState(String(node.flow || ''));
  const [congestion, setCongestion] = useState(String(node.congestion_control || 'bbr'));
  const [wsPath, setWsPath] = useState(String(node.transport?.path || node.transport?.service_name || ''));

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

  const trType = node.transport?.type as string | undefined;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const save = () => {
    const defaultPort = isSsh ? 22 : isSocks ? 1080 : 443;
    const next: Record<string, any> = {
      ...node,
      tag: tag.trim() || node.tag,
      server: server.trim(),
      server_port: Number(port) || defaultPort
    };

    if (isWg) {
      next.private_key = wgPriv.trim();
      next.peer_public_key = wgPub.trim();
      const addrs = wgAddr.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
      if (addrs.length) next.local_address = addrs;
      onSave(next);
      return;
    }

    if (isSocks) {
      if (username.trim()) next.username = username.trim(); else delete next.username;
      if (password) next.password = password; else delete next.password;
      delete next.tls;
      onSave(next);
      return;
    }

    if (isSsh) {
      next.user = username.trim() || 'root';
      if (password) next.password = password; else delete next.password;
      delete next.tls;
      onSave(next);
      return;
    }

    if (usesUuid) next.uuid = uuid.trim();
    if (isTuic) {
      next.password = password;
      if (congestion.trim()) next.congestion_control = congestion.trim();
    } else if (isHy1) {
      next.auth_str = password;
      if (obfsPw.trim()) next.obfs = obfsPw.trim(); else delete next.obfs;
      if (upMbps.trim() && Number(upMbps) > 0) next.up_mbps = Number(upMbps); else delete next.up_mbps;
      if (downMbps.trim() && Number(downMbps) > 0) next.down_mbps = Number(downMbps); else delete next.down_mbps;
    } else if (!usesUuid) {
      next.password = password;
    }

    if (isSS) next.method = method.trim() || 'aes-256-gcm';
    if (isVless) {
      if (flow.trim()) next.flow = flow.trim();
      else delete next.flow;
    }
    if (isHy2) {
      const mp = mports.split(/[,\s]+/).map((s) => s.trim().replace('-', ':')).filter(Boolean);
      if (mp.length) next.server_ports = mp;
      else delete next.server_ports;
      if (obfsPw.trim()) next.obfs = { type: node.obfs?.type || 'salamander', password: obfsPw.trim() };
      else delete next.obfs;
      if (upMbps.trim() && Number(upMbps) > 0) next.up_mbps = Number(upMbps); else delete next.up_mbps;
      if (downMbps.trim() && Number(downMbps) > 0) next.down_mbps = Number(downMbps); else delete next.down_mbps;
    }
    if (trType === 'ws' || trType === 'httpupgrade') {
      next.transport = { ...node.transport, path: wsPath.trim() || '/' };
    } else if (trType === 'grpc') {
      next.transport = { ...node.transport, service_name: wsPath.trim() };
    }

    if (supportsTls) {
      const wantTls = tlsEnabled || Boolean(realityPub.trim());
      if (wantTls) {
        const tlsObj: Record<string, any> = {
          ...(next.tls || {}),
          enabled: true,
          server_name: sni.trim() || server.trim(),
          insecure: insec
        };
        if (utlsFp.trim()) tlsObj.utls = { enabled: true, fingerprint: utlsFp.trim() };
        else delete tlsObj.utls;
        if (realityPub.trim()) {
          if (!tlsObj.utls) tlsObj.utls = { enabled: true, fingerprint: 'chrome' };
          tlsObj.reality = { enabled: true, public_key: realityPub.trim(), short_id: realitySid.trim() };
        } else {
          delete tlsObj.reality;
        }
        next.tls = tlsObj;
      } else {
        delete next.tls;
      }
    }
    onSave(next);
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="row-between"><h3 className="card-title">编辑节点 ({node.type})</h3><button className="btn btn-xs" onClick={onClose}>✕</button></div>
        <div className="grid-2">
          <div className="field"><label>节点名 (tag)</label><input className="input" value={tag} onChange={(e) => setTag(e.target.value)} /></div>
          <div className="field"><label>服务器 (server)</label><input className="input mono" value={server} onChange={(e) => setServer(e.target.value)} /></div>
          <div className="field"><label>端口 (server_port)</label><input type="number" className="input mono" value={port} onChange={(e) => setPort(e.target.value)} /></div>
          {isWg ? (
            <>
              <div className="field"><label>本地隧道地址 (local_address)</label><input className="input mono" value={wgAddr} onChange={(e) => setWgAddr(e.target.value)} /></div>
              <div className="field"><label>私钥 (private_key)</label><input className="input mono" value={wgPriv} onChange={(e) => setWgPriv(e.target.value)} /></div>
              <div className="field"><label>对端公钥 (peer_public_key)</label><input className="input mono" value={wgPub} onChange={(e) => setWgPub(e.target.value)} /></div>
            </>
          ) : isSocks || isSsh ? (
            <>
              <div className="field"><label>{isSsh ? '用户名 (user)' : '用户名 (username，可选)'}</label><input className="input mono" value={username} onChange={(e) => setUsername(e.target.value)} /></div>
              <div className="field"><label>密码 (password，可选)</label><input className="input mono" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
            </>
          ) : (
            <>
              {usesUuid && (
                <div className="field"><label>UUID</label><input className="input mono" value={uuid} onChange={(e) => setUuid(e.target.value)} /></div>
              )}
              {(!usesUuid || isTuic) && (
                <div className="field"><label>{isHy1 ? '认证口令 (auth_str)' : '密码 (password)'}</label><input className="input mono" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
              )}
              {isSS && (
                <div className="field"><label>加密方式 (method)</label><input className="input mono" value={method} onChange={(e) => setMethod(e.target.value)} /></div>
              )}
              {isVless && (
                <div className="field"><label>Flow（如 xtls-rprx-vision）</label><input className="input mono" value={flow} placeholder="留空不启用" onChange={(e) => setFlow(e.target.value)} /></div>
              )}
              {isTuic && (
                <div className="field"><label>拥塞控制 (congestion_control)</label><input className="input mono" value={congestion} placeholder="bbr / cubic" onChange={(e) => setCongestion(e.target.value)} /></div>
              )}
              {(isHy2 || isHy1) && (
                <>
                  {isHy2 && <div className="field"><label>端口跳跃 (server_ports)</label><input className="input mono" placeholder="如 20000:30000" value={mports} onChange={(e) => setMports(e.target.value)} /></div>}
                  <div className="field"><label>{isHy2 ? 'Salamander 混淆密码' : '混淆参数 (obfs)'}</label><input className="input mono" placeholder="留空不启用" value={obfsPw} onChange={(e) => setObfsPw(e.target.value)} /></div>
                  <div className="field"><label>上行带宽 Mbps (可选)</label><input type="number" className="input mono" value={upMbps} onChange={(e) => setUpMbps(e.target.value)} /></div>
                  <div className="field"><label>下行带宽 Mbps (可选)</label><input type="number" className="input mono" value={downMbps} onChange={(e) => setDownMbps(e.target.value)} /></div>
                </>
              )}
              {trType && (
                <div className="field"><label>{trType === 'grpc' ? 'gRPC ServiceName' : `${trType.toUpperCase()} Path`}</label><input className="input mono" value={wsPath} onChange={(e) => setWsPath(e.target.value)} /></div>
              )}
              {supportsTls && (
                <>
                  <div className="field">
                    <label>TLS 开关</label>
                    <label className="check-pill">
                      <input type="checkbox" checked={tlsEnabled || Boolean(realityPub.trim())} onChange={(e) => setTlsEnabled(e.target.checked)} />
                      启用 TLS (tls.enabled)
                    </label>
                  </div>
                  {(tlsEnabled || Boolean(realityPub.trim())) && (
                    <>
                      <div className="field"><label>TLS SNI</label><input className="input mono" value={sni} onChange={(e) => setSni(e.target.value)} /></div>
                      <div className="field"><label>uTLS 指纹 (fingerprint)</label><input className="input mono" placeholder="chrome / firefox / safari" value={utlsFp} onChange={(e) => setUtlsFp(e.target.value)} /></div>
                      <div className="field"><label>Reality Public Key</label><input className="input mono" placeholder="留空不启用 Reality" value={realityPub} onChange={(e) => setRealityPub(e.target.value)} /></div>
                      <div className="field"><label>Reality Short ID</label><input className="input mono" placeholder="如 01ab" value={realitySid} onChange={(e) => setRealitySid(e.target.value)} /></div>
                      <div className="field"><label>证书校验</label><label className="check-pill"><input type="checkbox" checked={insec} onChange={(e) => setInsec(e.target.checked)} />跳过证书校验 (insecure)</label></div>
                    </>
                  )}
                </>
              )}
            </>
          )}
        </div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn btn-sm" onClick={onClose}>取消</button>
          <button className="btn btn-primary btn-sm" onClick={save}>保存节点</button>
        </div>
      </div>
    </div>
  );
};
