import { Plus } from 'lucide-react';
import React, { useState } from 'react';
import { insertJsoncArrayItem, patchJsonc, removeJsoncArrayItem } from '../core/jsonc';
import { isRecord, toStringArray } from '../core/analyzerHelpers';
import { CheckedInput, fieldText } from './featuresInputs';
import type { ConfigAnalysis } from '../core/types';

interface Props {
  rawConfig: string;
  analysis: ConfigAnalysis;
  onUpdateConfig: (nextRaw: string) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

export const SystemServicesCard: React.FC<Props> = ({ rawConfig, analysis, onUpdateConfig, onNotify }) => {
  const cfg = analysis.parsed || {};
  const services: any[] = Array.isArray(cfg.services) ? cfg.services : [];
  const nativeApiIdx = services.findIndex((s) => s?.type === 'api');
  const httpClients: any[] = Array.isArray(cfg.http_clients) ? cfg.http_clients : [];

  const tags = toStringArray(analysis.outboundTags);
  const cacheKey = cfg.dns?.memory_cache_capacity !== undefined ? 'memory_cache_capacity' : 'cache_capacity';
  const [newHcTag, setNewHcTag] = useState('');
  const [newHcDetour, setNewHcDetour] = useState(analysis.primaryProxyTag || 'direct');
  const effectiveHcDetour = tags.includes(newHcDetour)
    ? newHcDetour
    : (analysis.primaryProxyTag || tags[0] || 'direct');

  const setPath = (path: (string | number)[], val: unknown) => {
    onUpdateConfig(patchJsonc(rawConfig, path, val));
  };

  const handleToggleNativeApi = (enable: boolean) => {
    if (enable && nativeApiIdx === -1) {
      const apiObj = {
        type: 'api',
        listen: '127.0.0.1',
        listen_port: 9999,
        secret: '',
        dashboard: { enabled: true }
      };
      const next = Array.isArray(cfg.services)
        ? insertJsoncArrayItem(rawConfig, ['services'], services.length, apiObj)
        : patchJsonc(rawConfig, ['services'], [apiObj]);
      onUpdateConfig(next);
      onNotify('已启用 1.14+ 原生 API 面板服务 (:9999)');
    } else if (!enable && nativeApiIdx !== -1) {
      onUpdateConfig(removeJsoncArrayItem(rawConfig, ['services'], nativeApiIdx));
      onNotify('已移除原生 API 面板服务');
    }
  };

  const handleToggleNtp = (enable: boolean) => {
    if (enable && !cfg.ntp) {
      setPath(['ntp'], {
        enabled: true,
        server: 'ntp.aliyun.com',
        server_port: 123,
        interval: '30m0s',
        detour: 'direct'
      });
      onNotify('已启用内置 NTP 时间同步');
    } else {
      setPath(['ntp', 'enabled'], enable);
    }
  };

  const handleAddHttpClient = () => {
    const tag = newHcTag.trim();
    if (!tag) {
      onNotify('请填写 http_client 标识名称', false);
      return;
    }
    if (httpClients.some((h) => h?.tag === tag)) {
      onNotify('该 http_client tag 已存在', false);
      return;
    }
    const obj: Record<string, any> = { tag, version: 2, detour: effectiveHcDetour || 'direct' };
    if (analysis.dnsServerTags[0]) {
      obj.domain_resolver = { server: analysis.dnsServerTags[0], strategy: 'prefer_ipv4' };
    }
    const next = Array.isArray(cfg.http_clients)
      ? insertJsoncArrayItem(rawConfig, ['http_clients'], httpClients.length, obj)
      : patchJsonc(rawConfig, ['http_clients'], [obj]);
    onUpdateConfig(next);
    setNewHcTag('');
    onNotify(`已新增 http_client「${tag}」`);
  };

  const badSections = ['services', 'http_clients'].filter(key => cfg[key] !== undefined && !Array.isArray(cfg[key]));
  return (
    <>
      {badSections.length > 0 && <span className="field-error">{badSections.join('、')} 应为数组，请先修正。</span>}
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">核心特性、日志与面板</h2>
        </div>

        <div className="grid-2">
          <div className="switch-row">
            <div>
              <strong>urltest_unified_delay</strong>
              <div className="muted">xireiki 统一测速延迟算法</div>
            </div>
            <label className="toggle">
              <input aria-label="统一测速延迟" type="checkbox" checked={Boolean(cfg.experimental?.urltest_unified_delay)} onChange={(e) => setPath(['experimental', 'urltest_unified_delay'], e.target.checked)} />
              <span className="toggle-slider" />
            </label>
          </div>
          <div className="switch-row">
            <div>
              <strong>DNS 乐观缓存 (dns.optimistic)</strong>
              <div className="muted">命中过期记录立即返回并后台刷新</div>
            </div>
            <label className="toggle">
              <input aria-label="DNS 乐观缓存" type="checkbox" checked={Boolean(cfg.dns?.optimistic?.enabled)} onChange={(e) => setPath(['dns', 'optimistic', 'enabled'], e.target.checked)} />
              <span className="toggle-slider" />
            </label>
          </div>
          <div className="switch-row">
            <div>
              <strong>cache_file.enabled</strong>
              <div className="muted">启用 cache.db 记忆策略组选择与缓存</div>
            </div>
            <label className="toggle">
              <input aria-label="启用缓存文件" type="checkbox" checked={Boolean(cfg.experimental?.cache_file?.enabled)} onChange={(e) => setPath(['experimental', 'cache_file', 'enabled'], e.target.checked)} />
              <span className="toggle-slider" />
            </label>
          </div>
          <div className="switch-row">
            <div>
              <strong>store_dns & store_fakeip</strong>
              <div className="muted">持久化 DNS 与 FakeIP 映射表至磁盘</div>
            </div>
            <div className="row">
              <label className="check-pill">
                <input type="checkbox" checked={Boolean(cfg.experimental?.cache_file?.store_dns)} onChange={(e) => setPath(['experimental', 'cache_file', 'store_dns'], e.target.checked)} />
                DNS
              </label>
              <label className="check-pill">
                <input type="checkbox" checked={Boolean(cfg.experimental?.cache_file?.store_fakeip)} onChange={(e) => setPath(['experimental', 'cache_file', 'store_fakeip'], e.target.checked)} />
                FakeIP
              </label>
            </div>
          </div>
        </div>

        <div className="sub-card">
          <strong>日志系统 (log) & 内存管理 (experimental.debug)</strong>
          <div className="grid-3">
            <div className="field">
              <label>日志级别 (log.level)</label>
              <select aria-label="日志级别" className="select" value={fieldText(cfg.log?.level) || 'error'} onChange={(e) => setPath(['log', 'level'], e.target.value)}>
                {['trace', 'debug', 'info', 'warn', 'error', 'fatal'].map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
            </div>
            <div className="field">
              <label>输出日志文件 (log.output，留空输出到终端)</label>
              <input aria-label="日志输出路径" className="input mono" placeholder="sing-box.log" value={fieldText(cfg.log?.output)} onChange={(e) => setPath(['log', 'output'], e.target.value.trim() || undefined)} />
            </div>
            <div className="field">
              <label>内存上限 (debug.memory_limit) & DNS 缓存容量</label>
              <div className="row">
                <CheckedInput label="内存上限" kind="memory" optional placeholder="400MB" value={cfg.experimental?.debug?.memory_limit}
                  onCommit={v => setPath(['experimental', 'debug', 'memory_limit'], v)} />
                <CheckedInput label="DNS 缓存容量" kind="capacity" optional placeholder="16384" value={cfg.dns?.[cacheKey]}
                  onCommit={v => setPath(['dns', cacheKey], v)} />
              </div>
            </div>
          </div>
          <div className="row">
            <label className="check-pill">
              <input type="checkbox" checked={!cfg.log?.disabled} onChange={(e) => setPath(['log', 'disabled'], !e.target.checked)} />
              启用日志输出
            </label>
            <label className="check-pill">
              <input type="checkbox" checked={cfg.log?.timestamp !== false} onChange={(e) => setPath(['log', 'timestamp'], e.target.checked)} />
              包含时间戳 (log.timestamp)
            </label>
            <label className="check-pill">
              <input type="checkbox" checked={Boolean(cfg.experimental?.debug?.oom_killer)} onChange={(e) => setPath(['experimental', 'debug', 'oom_killer'], e.target.checked || undefined)} />
              超内存保护断连 (oom_killer)
            </label>
          </div>
        </div>

        <div className="sub-card">
          <div className="row-between">
            <strong>Clash API 面板 (Zashboard) & 1.14+ 原生 API 服务</strong>
            <label className="check-pill">
              <input type="checkbox" disabled={badSections.includes('services')} checked={nativeApiIdx !== -1} onChange={(e) => handleToggleNativeApi(e.target.checked)} />
              启用 1.14 原生 API 服务 (services[api])
            </label>
          </div>
          <div className="grid-3">
            <div className="field">
              <label>Clash API 监听地址</label>
              <CheckedInput label="Clash API 监听地址" kind="controller" optional placeholder="127.0.0.1:9090"
                value={cfg.experimental?.clash_api?.external_controller}
                onCommit={v => setPath(['experimental', 'clash_api', 'external_controller'], v)} />
            </div>
            <div className="field">
              <label>Clash API 密钥 (secret，本机回环可留空)</label>
              <input aria-label="Clash API 密码" type="password" className="input mono" placeholder="留空免密" value={fieldText(cfg.experimental?.clash_api?.secret)} onChange={(e) => setPath(['experimental', 'clash_api', 'secret'], e.target.value)} />
            </div>
            <div className="field">
              <label>默认模式 (default_mode)</label>
              <select aria-label="Clash 默认模式" className="select" value={fieldText(cfg.experimental?.clash_api?.default_mode) || 'Rule'} onChange={(e) => setPath(['experimental', 'clash_api', 'default_mode'], e.target.value)}>
                {toStringArray(analysis.clashModes).map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </div>
            <div className="field">
              <label>面板目录 (external_ui)</label>
              <input aria-label="外部界面目录" className="input mono" placeholder="zashboard" value={fieldText(cfg.experimental?.clash_api?.external_ui)} onChange={(e) => setPath(['experimental', 'clash_api', 'external_ui'], e.target.value || undefined)} />
            </div>
            <div className="field">
              <label>面板下载 URL (external_ui_download_url)</label>
              <input aria-label="外部界面下载地址" className="input mono" placeholder="https://..." value={fieldText(cfg.experimental?.clash_api?.external_ui_download_url)} onChange={(e) => setPath(['experimental', 'clash_api', 'external_ui_download_url'], e.target.value || undefined)} />
            </div>
            <div className="field">
              <label>缓存文件路径 (cache_file.path)</label>
              <input aria-label="缓存文件路径" className="input mono" placeholder="cache.db" value={fieldText(cfg.experimental?.cache_file?.path)} onChange={(e) => setPath(['experimental', 'cache_file', 'path'], e.target.value || undefined)} />
            </div>
          </div>
          {nativeApiIdx !== -1 && (
            <div className="grid-3">
              <div className="field">
                <label>原生 API 监听地址 (services.listen)</label>
                <input aria-label="原生 API 监听地址" className="input mono" placeholder="127.0.0.1" value={fieldText(services[nativeApiIdx]?.listen)} onChange={(e) => setPath(['services', nativeApiIdx, 'listen'], e.target.value)} />
              </div>
              <div className="field">
                <label>原生 API 端口 (listen_port)</label>
                <CheckedInput label="原生 API 端口" kind="port" placeholder="9999" value={services[nativeApiIdx]?.listen_port}
                  onCommit={v => setPath(['services', nativeApiIdx, 'listen_port'], v)} />
              </div>
              <div className="field">
                <label>原生 API 密钥 (secret)</label>
                <input aria-label="原生 API 密码" type="password" className="input mono" placeholder="留空免密" value={fieldText(services[nativeApiIdx]?.secret)} onChange={(e) => setPath(['services', nativeApiIdx, 'secret'], e.target.value)} />
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">NTP 校时与 HTTP 客户端</h2>
          <label className="check-pill">
            <input type="checkbox" checked={Boolean(cfg.ntp?.enabled)} onChange={(e) => handleToggleNtp(e.target.checked)} />
            启用内置 NTP 校时
          </label>
        </div>

        {isRecord(cfg.ntp) && (
          <div className="grid-3">
            <div className="field">
              <label>NTP 服务器 (ntp.server)</label>
              <input aria-label="NTP 服务器" className="input mono" placeholder="ntp.aliyun.com" value={fieldText(cfg.ntp.server)} onChange={(e) => setPath(['ntp', 'server'], e.target.value)} />
            </div>
            <div className="field">
              <label>同步间隔 (ntp.interval) & 端口</label>
              <div className="row">
                <CheckedInput label="NTP 同步间隔" kind="interval" optional placeholder="30m0s" value={cfg.ntp.interval}
                  onCommit={v => setPath(['ntp', 'interval'], v)} />
                <CheckedInput label="NTP 端口" kind="port" optional placeholder="123" value={cfg.ntp.server_port}
                  onCommit={v => setPath(['ntp', 'server_port'], v)} />
              </div>
            </div>
            <div className="field">
              <label>出站通道 (ntp.detour)</label>
              <select aria-label="NTP 出站" className="select mono" value={fieldText(cfg.ntp.detour) || 'direct'} onChange={(e) => setPath(['ntp', 'detour'], e.target.value || undefined)}>
                {tags.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
          </div>
        )}

        <div className="sub-card">
          <div className="row-between">
            <strong>HTTP 下载客户端池（http_clients，用于订阅与规则集更新）</strong>
            <div className="row">
              <input aria-label="新 HTTP 客户端标签" className="input mono" style={{ width: 135, padding: '4px 8px' }} placeholder="新 tag (如 proxy)" value={newHcTag} onChange={(e) => setNewHcTag(e.target.value)} />
              <select aria-label="新 HTTP 客户端出站" className="select mono" style={{ width: 140, padding: '4px 8px' }} value={effectiveHcDetour} onChange={(e) => setNewHcDetour(e.target.value)}>
                {tags.map((t) => <option key={t} value={t}>→ {t}</option>)}
              </select>
              <button className="btn btn-xs" disabled={badSections.includes('http_clients')} onClick={handleAddHttpClient}><Plus className="ico-sm" strokeWidth={1.75} />新增客户端</button>
            </div>
          </div>

          {httpClients.length === 0 ? (
            <div className="muted">当前未定义 http_clients（官方内核使用 download_detour；reF1nd/xireiki 内核可在此添加独立下载通道）。</div>
          ) : (
            <div className="grid-2">
              {httpClients.map((hc, idx) => !isRecord(hc) || typeof hc.tag !== 'string' ? (
                <div className="field-error" key={idx}>HTTP 客户端 #{idx + 1} 格式无效，请在 JSONC 树或源码中修正。</div>
              ) : (
                <div key={`${hc?.tag || idx}-${idx}`} className="stat-box">
                  <div className="row-between">
                    <strong className="mono">{hc?.tag}</strong>
                    <button
                      className="btn btn-xs btn-rose"
                      onClick={() => {
                        onUpdateConfig(removeJsoncArrayItem(rawConfig, ['http_clients'], idx));
                        onNotify(`已移除 http_client「${hc?.tag}」`);
                      }}
                    >
                      删除
                    </button>
                  </div>
                  <div className="grid-2">
                    <select aria-label="HTTP 客户端出站" className="select mono" value={fieldText(hc?.detour) || 'direct'} onChange={(e) => setPath(['http_clients', idx, 'detour'], e.target.value)}>
                      {tags.map((t) => <option key={t} value={t}>detour → {t}</option>)}
                    </select>
                    <select aria-label="HTTP 版本" className="select mono" value={fieldText(hc?.version) || 2} onChange={(e) => setPath(['http_clients', idx, 'version'], Number(e.target.value))}>
                      <option value={1}>HTTP/1.1</option>
                      <option value={2}>HTTP/2</option>
                    </select>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
};
