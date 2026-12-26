import { Check, Plus } from 'lucide-react';
import React, { useState } from 'react';
import { addRouteRuleToConfig } from '../core/configOps';
import { insertJsoncArrayItem, patchJsonc, removeJsoncArrayItem } from '../core/jsonc';
import { switchRuleSetDownloadChannel, switchRuleSetMirror } from '../core/presets';
import { CURATED_REMOTE_RULESETS, type CuratedRuleSetItem } from '../core/ruleImport';
import { RouteDefaults } from './rulesRouteDefaults';
import { RuleInput, validDuration } from './rulesInputs';
import { isRecord } from '../core/analyzerHelpers';
import { type ConfigAnalysis } from '../core/types';

interface Props {
  rawConfig: string;
  analysis: ConfigAnalysis;
  onUpdateConfig: (nextRaw: string) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

export const RuleSetsManagerCard: React.FC<Props> = ({ rawConfig, analysis, onUpdateConfig, onNotify }) => {
  const cfg = analysis.parsed || {};
  const route = cfg.route || {};
  const rawRuleSets: any[] = Array.isArray(route.rule_set) ? route.rule_set : [];
  const usesHttpClients = analysis.httpClientTags.length > 0;
  const channelOptions = usesHttpClients ? analysis.httpClientTags : analysis.outboundTags;

  const [dlChannel, setDlChannel] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [rsType, setRsType] = useState<'remote' | 'local'>('remote');
  const [rsTagInput, setRsTagInput] = useState('');
  const [rsFormat, setRsFormat] = useState<'binary' | 'source'>('binary');
  const [rsLoc, setRsLoc] = useState('');
  const [rsInterval, setRsInterval] = useState('48h0m0s');

  const setRouteField = (subPath: (string | number)[], val: unknown) => {
    onUpdateConfig(patchJsonc(rawConfig, ['route', ...subPath], val));
  };

  const applyMirror = (mirror: 'jsdelivr' | 'gh-proxy' | 'raw') => {
    const next = switchRuleSetMirror(rawConfig, mirror);
    if (next === rawConfig) {
      onNotify('远程规则集已是该镜像源或无匹配 GitHub 规则集');
      return;
    }
    onUpdateConfig(next);
    onNotify(`已批量切换远程规则集镜像源为 ${mirror}`);
  };

  const applyDownloadChannel = () => {
    if (!dlChannel) return;
    const next = switchRuleSetDownloadChannel(rawConfig, dlChannel === '__clear__' ? '' : dlChannel);
    if (next === rawConfig) {
      onNotify('远程规则集下载通道无变化');
      return;
    }
    onUpdateConfig(next);
    onNotify(`已批量更新远程规则集 ${usesHttpClients ? 'http_client' : 'download_detour'}`);
  };

  const [bindPresetRoute, setBindPresetRoute] = useState(true);

  const handleInstallCuratedPreset = (item: CuratedRuleSetItem) => {
    const exists = analysis.expandedRuleSets.some((r) => r.tag === item.tag);
    let next = rawConfig;
    if (!exists) {
      const rsObj: Record<string, any> = {
        type: 'remote',
        tag: item.tag,
        format: 'binary',
        url: item.url,
        update_interval: '48h0m0s'
      };
      if (usesHttpClients) {
        const proxyHc = analysis.httpClientTags.find((t) => /proxy|download/i.test(t)) || analysis.httpClientTags[0];
        if (proxyHc) rsObj.http_client = proxyHc;
      } else if (analysis.primaryProxyTag) {
        rsObj.download_detour = analysis.primaryProxyTag;
      }
      next = Array.isArray(route.rule_set)
        ? insertJsoncArrayItem(next, ['route', 'rule_set'], rawRuleSets.length, rsObj)
        : patchJsonc(next, ['route', 'rule_set'], [rsObj]);
    }
    if (bindPresetRoute) {
      const routeRules: any[] = Array.isArray(route.rules) ? route.rules : [];
      const alreadyRouted = routeRules.some((r) => JSON.stringify(r?.rule_set || '').includes(`"${item.tag}"`));
      if (!alreadyRouted) {
        const ruleObj: Record<string, any> = { rule_set: [item.tag] };
        if (item.recommendedAction === 'reject') ruleObj.action = 'reject';
        else if (item.recommendedAction === 'direct') ruleObj.outbound = analysis.directTags[0] || 'direct';
        else ruleObj.outbound = analysis.primaryProxyTag || analysis.outboundTags[0] || 'direct';
        const di = routeRules.findIndex((r) => r?.clash_mode === 'Direct');
        let pos = Math.min(di >= 0 ? di + 1 : 2, routeRules.length);
        if (item.recommendedAction === 'reject') {
          const directRuleIdx = routeRules.findIndex((r) => {
            const rs = Array.isArray(r?.rule_set) ? r.rule_set : typeof r?.rule_set === 'string' ? [r.rule_set] : [];
            return rs.includes('direct') && !rs.some((x: string) => /^(cn|cnip|geosite-cn|geoip-cn)$/i.test(x));
          });
          if (directRuleIdx >= pos) pos = Math.min(directRuleIdx + 1, routeRules.length);
        }
        next = addRouteRuleToConfig(next, ruleObj, pos);
      }
    }
    onUpdateConfig(next);
    onNotify(`已一键载入预设规则集「${item.tag}」${bindPresetRoute ? '并自动挂载到主路由' : ''}`);
  };

  const handleAddRuleSet = () => {
    const tags = rsTagInput.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
    if (tags.length === 0 || !rsLoc.trim()) {
      onNotify('请填写规则集 tag 与 URL / 本地路径', false);
      return;
    }
    if (new Set(tags).size !== tags.length || analysis.expandedRuleSets.some(rs => tags.includes(rs.tag))) {
      return onNotify('规则集 tag 重复，请使用不同名称', false);
    }
    if (rsType === 'remote' && rsInterval.trim() && !validDuration(rsInterval.trim())) {
      return onNotify('请输入有效的更新间隔，如 48h', false);
    }
    const tagField = tags.length === 1 ? tags[0] : tags;
    const item: Record<string, any> = {
      type: rsType,
      tag: tagField,
      format: rsFormat
    };
    if (rsType === 'remote') {
      item.url = rsLoc.trim();
      item.update_interval = rsInterval.trim() || '48h0m0s';
      if (usesHttpClients && analysis.httpClientTags[0]) item.http_client = analysis.httpClientTags[0];
    } else {
      item.path = rsLoc.trim();
    }
    const next = Array.isArray(route.rule_set)
      ? insertJsoncArrayItem(rawConfig, ['route', 'rule_set'], rawRuleSets.length, item)
      : patchJsonc(rawConfig, ['route', 'rule_set'], [item]);
    onUpdateConfig(next);
    setRsTagInput('');
    setRsLoc('');
    setShowAdd(false);
    onNotify(`已添加规则集「${tags.join(', ')}」`);
  };

  if ((cfg.route !== undefined && !isRecord(cfg.route)) || (route.rule_set !== undefined && !Array.isArray(route.rule_set))) {
    return <div className="card" role="alert">路由结构无效，请在源码中检查 route 和 rule_set。</div>;
  }

  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">
          全局路由与规则集
          <span className="badge badge-muted">{analysis.expandedRuleSets.length} 个规则集</span>
        </h2>
        <div className="row">
          <span className="muted">镜像：</span>
          <button className="btn btn-sm" onClick={() => applyMirror('jsdelivr')}>jsDelivr</button>
          <button className="btn btn-sm" onClick={() => applyMirror('gh-proxy')}>gh-proxy</button>
          <button className="btn btn-sm" onClick={() => applyMirror('raw')}>Raw</button>
          <button className="btn btn-sm" aria-expanded={showAdd} onClick={() => setShowAdd((v) => !v)}>
            {!showAdd && <Plus className="ico-sm" strokeWidth={1.75} />}{showAdd ? '收起添加' : '新增规则集'}
          </button>
        </div>
      </div>

      <div className="sub-card">
        <div className="grid-3">
          <div className="field">
            <label>兜底路由出站 (route.final)</label>
            <select aria-label="兜底路由出站" className="select mono" value={route.final || ''} onChange={(e) => setRouteField(['final'], e.target.value || undefined)}>
              <option value="">（默认首个出站）</option>
              {analysis.outboundTags.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <RouteDefaults route={route} servers={analysis.dnsServerTags} setRouteField={setRouteField} />
        </div>

        <div className="grid-3">
          <div className="switch-row">
            <div><strong>auto_detect_interface</strong><div className="muted">自动绑定物理出站网卡防回环</div></div>
            <label className="toggle">
              <input aria-label="自动检测网络接口" type="checkbox" checked={Boolean(route.auto_detect_interface)} onChange={(e) => setRouteField(['auto_detect_interface'], e.target.checked)} />
              <span className="toggle-slider" />
            </label>
          </div>
          <div className="switch-row">
            <div><strong>override_android_vpn</strong><div className="muted">Android 覆盖系统 VPN 路由</div></div>
            <label className="toggle">
              <input aria-label="覆盖 Android VPN" type="checkbox" checked={Boolean(route.override_android_vpn)} onChange={(e) => setRouteField(['override_android_vpn'], e.target.checked || undefined)} />
              <span className="toggle-slider" />
            </label>
          </div>
          <div className="field">
            <label>批量切换远程规则集下载通道</label>
            <div className="row">
              <select aria-label="批量切换规则集下载通道" className="select mono" style={{ flex: 1 }} value={dlChannel} onChange={(e) => setDlChannel(e.target.value)}>
                <option value="">选择 {usesHttpClients ? 'http_client' : 'download_detour'}…</option>
                {channelOptions.map((c) => <option key={c} value={c}>{c}</option>)}
                <option value="__clear__">（清空恢复默认）</option>
              </select>
              <button className="btn btn-sm" disabled={!dlChannel} onClick={applyDownloadChannel}>应用</button>
            </div>
          </div>
        </div>
      </div>

      {showAdd && (
        <div className="sub-card">
          <div className="row-between">
            <strong>添加新规则集（支持 1.14 逗号批量 tag + {'{tag}'} 模板）</strong>
            <div className="segmented">
              <button aria-pressed={rsType === 'remote'} className={rsType === 'remote' ? 'active' : ''} onClick={() => { setRsType('remote'); setRsFormat('binary'); }}>remote 远程</button>
              <button aria-pressed={rsType === 'local'} className={rsType === 'local' ? 'active' : ''} onClick={() => { setRsType('local'); setRsFormat('source'); }}>local 本地</button>
            </div>
          </div>
          <div className="grid-3">
            <div className="field">
              <label>Tag（多个用逗号分隔）</label>
              <input aria-label="新规则集标签" className="input mono" placeholder="如 geosite-google 或 cn, cnip" value={rsTagInput} onChange={(e) => setRsTagInput(e.target.value)} />
            </div>
            <div className="field">
              <label>格式 (format)</label>
              <select aria-label="新规则集格式" className="select mono" value={rsFormat} onChange={(e) => setRsFormat(e.target.value as any)}>
                <option value="binary">binary (.srs)</option>
                <option value="source">source (.json)</option>
              </select>
            </div>
            {rsType === 'remote' && (
              <div className="field">
                <label>更新间隔 (update_interval)</label>
                <input aria-label="新规则集更新间隔" className="input mono" value={rsInterval} onChange={(e) => setRsInterval(e.target.value)} />
              </div>
            )}
          </div>
          <div className="row">
            <input aria-label="规则集 URL 或文件路径"
              className="input mono"
              style={{ flex: 1 }}
              placeholder={rsType === 'remote' ? 'https://.../geosite-google.srs（支持 {tag} 占位符）' : './source/custom.json'}
              value={rsLoc}
              onChange={(e) => setRsLoc(e.target.value)}
            />
            <button className="btn btn-sm" onClick={handleAddRuleSet}>确认添加</button>
          </div>
        </div>
      )}

      <div className="sub-card">
        <div className="row-between">
          <strong>常用远程规则集预设库（SagerNet / MetaCubeX 自动更新 .srs）</strong>
          <label className="check-pill">
            <input type="checkbox" checked={bindPresetRoute} onChange={(e) => setBindPresetRoute(e.target.checked)} />
            添加时同步插入主路由规则
          </label>
        </div>
        <div className="chip-list">
          {CURATED_REMOTE_RULESETS.map((it) => {
            const installed = analysis.expandedRuleSets.some((r) => r.tag === it.tag);
            return (
              <button
                key={it.tag}
                type="button"
                className={`btn btn-xs ${installed ? 'btn-emerald' : ''}`}
                onClick={() => handleInstallCuratedPreset(it)}
                title={`${it.tag}: ${it.url}`}
              >
                {installed ? <Check className="ico-sm" strokeWidth={1.75} /> : <Plus className="ico-sm" strokeWidth={1.75} />}{it.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid-2">
        {rawRuleSets.map((rs, idx) => {
          if (!isRecord(rs) || typeof rs.type !== 'string') {
            return <div key={idx} role="alert">规则集 #{idx + 1} 结构无效，请在源码中修复。</div>;
          }
          const tagLabel = Array.isArray(rs?.tag) ? rs.tag.join(', ') : String(rs?.tag || `#${idx + 1}`);
          const chField = usesHttpClients ? 'http_client' : 'download_detour';
          return (
            <div key={`${tagLabel}-${idx}`} className="sub-card">
              <div className="row-between">
                <div className="row">
                  <strong className="mono">{tagLabel}</strong>
                  <span className={`badge ${rs?.type === 'local' ? 'badge-emerald' : rs?.type === 'inline' ? 'badge-amber' : 'badge-sky'}`}>{rs?.type}</span>
                  {Array.isArray(rs?.tag) && <span className="badge badge-muted">批量模板</span>}
                </div>
                <button
                  className="btn btn-xs btn-rose"
                  onClick={() => {
                    onUpdateConfig(removeJsoncArrayItem(rawConfig, ['route', 'rule_set'], idx));
                    onNotify(`已移除规则集定义「${tagLabel}」`);
                  }}
                >
                  删除
                </button>
              </div>

              {rs?.type === 'remote' ? (
                <>
                  <input aria-label="规则集 URL"
                    className="input mono"
                    value={rs.url || ''}
                    onChange={(e) => setRouteField(['rule_set', idx, 'url'], e.target.value)}
                  />
                  <div className="grid-2">
                    <select aria-label="规则集下载通道"
                      className="select mono"
                      value={rs[chField] || ''}
                      onChange={(e) => setRouteField(['rule_set', idx, chField], e.target.value || undefined)}
                    >
                      <option value="">{chField}: 默认</option>
                      {channelOptions.map((c) => <option key={c} value={c}>{chField}: {c}</option>)}
                    </select>
                    <RuleInput label="规则集更新间隔" kind="duration" placeholder="更新间隔 (如 48h)" value={rs.update_interval}
                      onCommit={v => setRouteField(['rule_set', idx, 'update_interval'], v)} />
                  </div>
                </>
              ) : rs?.type === 'local' ? (
                <div className="grid-2">
                  <input aria-label="本地规则集路径"
                    className="input mono"
                    value={rs.path || ''}
                    onChange={(e) => setRouteField(['rule_set', idx, 'path'], e.target.value)}
                  />
                  <select aria-label="本地规则集格式"
                    className="select mono"
                    value={rs.format || ''}
                    onChange={(e) => setRouteField(['rule_set', idx, 'format'], e.target.value)}
                  >
                    <option value="" disabled>未指定格式</option>
                    <option value="source">format: source (.json)</option>
                    <option value="binary">format: binary (.srs)</option>
                  </select>
                </div>
              ) : (
                <div className="muted">内联规则集（共 {Array.isArray(rs?.rules) ? rs.rules.length : 0} 条规则）</div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
