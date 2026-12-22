import React, { useEffect, useState } from 'react';
import { updateEbpfBypassExclude, upsertTailscaleInConfig } from '../core/tailscaleOps';
import type { Box4ConfigInfo, Box4ExtraInfo, PlatformBridge } from '../core/types';

interface Props {
  bridge?: PlatformBridge;
  workDir?: string;
  activeBox4?: Box4ConfigInfo | null;
  rawConfig: string;
  parsed: any;
  onUpdateConfig: (nextRaw: string) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

export const TailscaleCard: React.FC<Props> = ({ bridge, workDir, activeBox4, rawConfig, parsed, onUpdateConfig, onNotify }) => {
  const ts = (Array.isArray(parsed?.endpoints) ? parsed.endpoints : []).find((e: any) => e?.type === 'tailscale');
  const ebpf = (Array.isArray(parsed?.inbounds) ? parsed.inbounds : []).find((i: any) => i?.type === 'ebpf');
  const tsDns = (Array.isArray(parsed?.dns?.servers) ? parsed.dns.servers : []).find((s: any) => s?.type === 'tailscale');
  const tsDnsTag = tsDns?.tag || 'ts-dns';
  const dr = (parsed?.dns?.rules || []).find((r: any) => r?.server === tsDnsTag);
  const initDom = Array.isArray(dr?.domain_suffix) ? (dr.domain_suffix.find((d: string) => d !== 'ts.net') || '') : '';
  const ebpfExclStr = Array.isArray(ebpf?.local?.bypass_exclude) ? ebpf.local.bypass_exclude.join(', ') : '100.64.0.0/10, fd7a:115c:a1e0::/48';

  const [tag, setTag] = useState(ts?.tag || 'ts-ep');
  const [hostname, setHostname] = useState(ts?.hostname || 'android-singbox');
  const [stateDir, setStateDir] = useState(ts?.state_directory || '/data/adb/box/sing-box/tailscale');
  const [tdDir, setTdDir] = useState(ts ? (ts.taildrop_directory || '') : '/sdcard/Download/Taildrop');
  const [authKey, setAuthKey] = useState(ts?.auth_key || '');
  const [domain, setDomain] = useState(initDom);
  const [sysIf, setSysIf] = useState(Boolean(ts?.system_interface));
  const [accR, setAccR] = useState(ts?.accept_routes !== false);
  const [excl, setExcl] = useState<string>(ebpfExclStr);
  const [extra, setExtra] = useState<Box4ExtraInfo | null>(null);
  const [fixBusy, setFixBusy] = useState(false);

  useEffect(() => {
    setTag(ts?.tag || 'ts-ep');
    setHostname(ts?.hostname || 'android-singbox');
    setStateDir(ts?.state_directory || '/data/adb/box/sing-box/tailscale');
    setTdDir(ts ? (ts.taildrop_directory || '') : '/sdcard/Download/Taildrop');
    setAuthKey(ts?.auth_key || '');
    setDomain(initDom);
    setSysIf(Boolean(ts?.system_interface));
    setAccR(ts?.accept_routes !== false);
  }, [ts?.tag, ts?.hostname, ts?.state_directory, ts?.taildrop_directory, ts?.auth_key, ts?.system_interface, ts?.accept_routes, initDom]);

  useEffect(() => { setExcl(ebpfExclStr); }, [ebpfExclStr]);

  useEffect(() => { bridge?.getBox4Extra?.().then(setExtra).catch(() => {}); }, [bridge, workDir, activeBox4]);

  const cgnatFileName = extra?.tproxyConf ? extra.tproxyConf.split(/[/\\]/).pop() || 'tproxy.conf' : 'tproxy.conf';

  const applyTs = () => {
    onUpdateConfig(upsertTailscaleInConfig(rawConfig, { tag, hostname, stateDirectory: stateDir, taildropDirectory: tdDir, authKey, systemInterface: sysIf, acceptRoutes: accR, tailnetDomain: domain }));
    onNotify(ts ? '已更新 Tailscale 端点配置' : '已添加 Tailscale 端点 + ts-dns + 路由规则');
  };
  const applyEbpf = () => {
    const list = excl.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
    onUpdateConfig(updateEbpfBypassExclude(rawConfig, list));
    onNotify(`已更新 ebpf-in bypass_exclude（${list.length} 条）`);
  };
  const fixCgnat = async () => {
    if (!bridge?.fixBox4Cgnat) return;
    setFixBusy(true);
    try {
      const r = await bridge.fixBox4Cgnat();
      onNotify(r.message || r.error || '完成', Boolean(r.ok));
      if (r.ok) bridge.getBox4Extra?.().then(setExtra).catch(() => {});
    } catch (e: any) { onNotify(`修复失败: ${e?.message || e}`, false); }
    finally { setFixBusy(false); }
  };
  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">Tailscale 端点与防吞流量</h2>
        <span className={`badge ${ts ? 'badge-emerald' : 'badge-muted'}`}>{ts ? `已配置 (${ts.tag})` : '未配置'}</span>
      </div>
      {extra?.available && extra.hasTailscaleCgnatIssue && (
        <div className="issue-item issue-warning">
          <div className="row-between">
            <strong>检测到 {cgnatFileName} 绕过 100.0.0.0/8（会吞掉 Tailscale 100.64.0.0/10）</strong>
            <button className="btn btn-sm btn-amber" disabled={fixBusy} onClick={fixCgnat}>{fixBusy ? '修复中…' : '一键拆分放行'}</button>
          </div>
          <div className="muted">自动备份 {cgnatFileName} 并将 100.0.0.0/8 拆分为 100.0.0.0/10 + 100.128.0.0/9。</div>
        </div>
      )}
      <div className="grid-2">
        <div className="field"><label>端点 Tag</label><input className="input mono" value={tag} onChange={(e) => setTag(e.target.value)} /></div>
        <div className="field"><label>主机名 (hostname)</label><input className="input mono" value={hostname} onChange={(e) => setHostname(e.target.value)} /></div>
        <div className="field"><label>状态目录 (state_directory)</label><input className="input mono" value={stateDir} onChange={(e) => setStateDir(e.target.value)} /></div>
        <div className="field"><label>Taildrop 目录（留空关闭）</label><input className="input mono" value={tdDir} onChange={(e) => setTdDir(e.target.value)} /></div>
        <div className="field"><label>MagicDNS 后缀（如 tailxxxx.ts.net）</label><input className="input mono" value={domain} onChange={(e) => setDomain(e.target.value)} /></div>
        <div className="field"><label>Auth Key（已登录可留空）</label><input className="input mono" type="password" value={authKey} onChange={(e) => setAuthKey(e.target.value)} /></div>
      </div>
      <div className="grid-2">
        <div className="switch-row"><div><strong>accept_routes</strong><div className="muted">接受子网路由</div></div><label className="toggle"><input type="checkbox" checked={accR} onChange={(e) => setAccR(e.target.checked)} /><span className="toggle-slider" /></label></div>
        <div className="switch-row"><div><strong>system_interface</strong><div className="muted">Android 透明代理建议关闭</div></div><label className="toggle"><input type="checkbox" checked={sysIf} onChange={(e) => setSysIf(e.target.checked)} /><span className="toggle-slider" /></label></div>
      </div>
      <div className="row"><button className="btn btn-primary btn-sm" onClick={applyTs}>{ts ? '应用 Tailscale 修改' : '一键启用 Tailscale'}</button></div>
      {ebpf && (
        <div className="sub-card">
          <div className="row-between"><strong>ebpf-in 绕过排除网段 (bypass_exclude)</strong><span className="badge badge-sky">Android</span></div>
          <div className="row"><input className="input mono" style={{ flex: 1 }} value={excl} onChange={(e) => setExcl(e.target.value)} /><button className="btn btn-sm" onClick={applyEbpf}>更新</button></div>
        </div>
      )}
    </div>
  );
};
