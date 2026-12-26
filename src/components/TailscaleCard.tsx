import React, { useEffect, useState } from 'react';
import { isRecord, toStringArray } from '../core/analyzerHelpers';
import { patchJsonc } from '../core/jsonc';
import { parseCsvList } from './featuresInputs';
import { applyTailscale, tailscaleFields } from './featuresTailscale';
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
  const { index, fields, domains } = tailscaleFields(parsed);
  const inbounds = Array.isArray(parsed?.inbounds) ? parsed.inbounds : [];
  const ebpfIndex = inbounds.findIndex((i: any) => i?.type === 'ebpf');
  const ebpf = inbounds[ebpfIndex];
  const ebpfExclStr = ebpf?.local?.bypass_exclude === undefined
    ? '100.64.0.0/10, fd7a:115c:a1e0::/48' : toStringArray(ebpf.local.bypass_exclude).join(', ');
  const [changes, setChanges] = useState<Partial<typeof fields>>({});
  const form = { ...fields, ...changes };
  const [domain, setDomain] = useState('');
  const [excl, setExcl] = useState(ebpfExclStr);
  const [extra, setExtra] = useState<Box4ExtraInfo | null>(null);
  const [fixBusy, setFixBusy] = useState(false);

  useEffect(() => { setChanges({}); setDomain(''); }, [index, fields.tag]);
  useEffect(() => { setExcl(ebpfExclStr); }, [ebpfExclStr]);
  useEffect(() => {
    let active = true;
    bridge?.getBox4Extra?.().then(ex => { if (active) setExtra(ex); }).catch(() => {});
    return () => { active = false; };
  }, [bridge, workDir, activeBox4]);

  const cgnatFileName = typeof extra?.tproxyConf === 'string' ? extra.tproxyConf.split(/[/\\]/).pop() : 'tproxy.conf';

  const applyTs = () => {
    try {
      const next = applyTailscale(rawConfig, form, parseCsvList(domain));
      if (next !== rawConfig) onUpdateConfig(next);
      setChanges({});
      setDomain('');
      onNotify(next === rawConfig ? 'Tailscale 设置无变化' : index >= 0 ? '已更新 Tailscale 端点配置' : '已添加 Tailscale 端点及配套规则');
    } catch (error) {
      onNotify(error instanceof Error ? error.message : '无法应用端点设置', false);
    }
  };
  const applyEbpf = () => {
    if (ebpf?.local !== undefined && !isRecord(ebpf.local)) {
      onNotify('请先修正 eBPF local 配置', false);
      return;
    }
    const list = parseCsvList(excl);
    onUpdateConfig(patchJsonc(rawConfig, ['inbounds', ebpfIndex, 'local', 'bypass_exclude'], list));
    onNotify('已更新 ebpf-in bypass_exclude（' + list.length + ' 条）');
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
        <span className={`badge ${index >= 0 ? 'badge-emerald' : 'badge-muted'}`}>{index >= 0 ? `已配置 (${fields.tag || '未命名'})` : '未配置'}</span>
      </div>
      {extra?.available && extra.hasTailscaleCgnatIssue && (
        <div className="issue-item issue-warning">
          <div className="row-between">
            <strong>检测到 {cgnatFileName} 绕过 100.0.0.0/8（会吞掉 Tailscale 100.64.0.0/10）</strong>
            <button className="btn btn-sm" disabled={fixBusy} onClick={fixCgnat}>{fixBusy ? '修复中…' : '一键拆分放行'}</button>
          </div>
          <div className="muted">自动备份 {cgnatFileName} 并将 100.0.0.0/8 拆分为 100.0.0.0/10 + 100.128.0.0/9。</div>
        </div>
      )}
      <div className="grid-2">
        <div className="field"><label>端点 Tag</label><input aria-label="Tailscale 标签" className="input mono" value={form.tag} onChange={e => setChanges({ ...changes, tag: e.target.value })} /></div>
        <div className="field"><label>主机名 (hostname)</label><input aria-label="Tailscale 主机名" className="input mono" value={form.hostname} onChange={e => setChanges({ ...changes, hostname: e.target.value })} /></div>
        <div className="field"><label>状态目录 (state_directory)</label><input aria-label="状态目录" className="input mono" value={form.state_directory} onChange={e => setChanges({ ...changes, state_directory: e.target.value })} /></div>
        <div className="field"><label>Taildrop 目录（留空关闭）</label><input aria-label="Taildrop 目录" className="input mono" value={form.taildrop_directory} onChange={e => setChanges({ ...changes, taildrop_directory: e.target.value })} /></div>
        <div className="field"><label>追加 MagicDNS 后缀（逗号分隔）</label><input aria-label="MagicDNS 域名" className="input mono" value={domain} onChange={(e) => setDomain(e.target.value)} /></div>
        <div className="field"><label>Auth Key（已登录可留空）</label><input aria-label="Tailscale 授权密钥" className="input mono" type="password" value={form.auth_key} onChange={e => setChanges({ ...changes, auth_key: e.target.value })} /></div>
      </div>
      {domains.length > 0 && <div className="muted">已配置的 DNS 和路由后缀：{domains.join('、')}</div>}
      <div className="grid-2">
        <div className="switch-row"><div><strong>accept_routes</strong><div className="muted">接受子网路由</div></div><label className="toggle"><input type="checkbox" aria-label="accept_routes" checked={form.accept_routes} onChange={e => setChanges({ ...changes, accept_routes: e.target.checked })} /><span className="toggle-slider" /></label></div>
        <div className="switch-row"><div><strong>system_interface</strong><div className="muted">Android 透明代理建议关闭</div></div><label className="toggle"><input type="checkbox" aria-label="system_interface" checked={form.system_interface} onChange={e => setChanges({ ...changes, system_interface: e.target.checked })} /><span className="toggle-slider" /></label></div>
      </div>
      <div className="row"><button className="btn btn-sm" onClick={applyTs}>{index >= 0 ? '应用 Tailscale 修改' : '一键启用 Tailscale'}</button></div>
      {ebpf && (
        <div className="sub-card">
          <div className="row-between"><strong>ebpf-in 绕过排除网段 (bypass_exclude)</strong><span className="badge badge-sky">Android</span></div>
          <div className="row"><input aria-label="绕过网段" className="input mono" style={{ flex: 1 }} value={excl} onChange={(e) => setExcl(e.target.value)} /><button className="btn btn-sm" onClick={applyEbpf}>更新</button></div>
        </div>
      )}
    </div>
  );
};
