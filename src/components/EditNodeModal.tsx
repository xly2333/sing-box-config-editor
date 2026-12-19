import React, { useState } from 'react';

interface NodeProps {
  node: Record<string, any>;
  onClose: () => void;
  onSave: (updated: Record<string, any>) => void;
}

export const EditNodeModal: React.FC<NodeProps> = ({ node, onClose, onSave }) => {
  const [tag, setTag] = useState(String(node.tag || ''));
  const [server, setServer] = useState(String(node.server || ''));
  const [port, setPort] = useState(Number(node.server_port) || 443);
  const secretKey = node.uuid !== undefined ? 'uuid' : 'password';
  const [secret, setSecret] = useState(String(node[secretKey] || ''));
  const [method, setMethod] = useState(String(node.method || '2022-blake3-aes-128-gcm'));
  const [flow, setFlow] = useState(String(node.flow || ''));
  const [wsPath, setWsPath] = useState(String(node.transport?.path || node.transport?.service_name || ''));
  const [sni, setSni] = useState(String(node.tls?.server_name || ''));
  const [insec, setInsec] = useState(Boolean(node.tls?.insecure));

  const isSS = node.type === 'shadowsocks';
  const isVless = node.type === 'vless';
  const trType = node.transport?.type as string | undefined;

  const save = () => {
    const next: Record<string, any> = {
      ...node,
      tag: tag.trim() || node.tag,
      server: server.trim(),
      server_port: Number(port) || 443,
      [secretKey]: secret
    };
    if (isSS) next.method = method.trim() || 'aes-256-gcm';
    if (isVless) {
      if (flow.trim()) next.flow = flow.trim();
      else delete next.flow;
    }
    if (trType === 'ws' || trType === 'httpupgrade') {
      next.transport = { ...node.transport, path: wsPath.trim() || '/' };
    } else if (trType === 'grpc') {
      next.transport = { ...node.transport, service_name: wsPath.trim() };
    }
    if (!isSS && (next.tls || sni.trim())) {
      next.tls = { ...(next.tls || { enabled: true }), server_name: sni.trim() || server.trim(), insecure: insec };
    }
    onSave(next);
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="row-between"><h3 className="card-title">编辑本地节点 ({node.type})</h3><button className="btn btn-xs" onClick={onClose}>✕</button></div>
        <div className="grid-2">
          <div className="field"><label>节点名 (tag)</label><input className="input" value={tag} onChange={(e) => setTag(e.target.value)} /></div>
          <div className="field"><label>服务器 (server)</label><input className="input mono" value={server} onChange={(e) => setServer(e.target.value)} /></div>
          <div className="field"><label>端口 (server_port)</label><input type="number" className="input mono" value={port} onChange={(e) => setPort(Number(e.target.value))} /></div>
          <div className="field"><label>{secretKey.toUpperCase()}</label><input className="input mono" value={secret} onChange={(e) => setSecret(e.target.value)} /></div>
          {isSS && (
            <div className="field"><label>加密方式 (method)</label><input className="input mono" value={method} onChange={(e) => setMethod(e.target.value)} /></div>
          )}
          {isVless && (
            <div className="field"><label>Flow（如 xtls-rprx-vision）</label><input className="input mono" value={flow} placeholder="留空不启用" onChange={(e) => setFlow(e.target.value)} /></div>
          )}
          {trType && (
            <div className="field"><label>{trType === 'grpc' ? 'gRPC ServiceName' : `${trType.toUpperCase()} Path`}</label><input className="input mono" value={wsPath} onChange={(e) => setWsPath(e.target.value)} /></div>
          )}
          {!isSS && (
            <>
              <div className="field"><label>TLS SNI</label><input className="input mono" value={sni} onChange={(e) => setSni(e.target.value)} /></div>
              <div className="field"><label>证书校验</label><label className="check-pill"><input type="checkbox" checked={insec} onChange={(e) => setInsec(e.target.checked)} />跳过证书校验 (insecure)</label></div>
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
