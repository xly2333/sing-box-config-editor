import React, { useEffect, useState } from 'react';
import { ProfilesCard } from './ProfilesCard';
import type { ConfigAnalysis, EnvInfo, LintIssue, LogResult, PlatformBridge } from '../core/types';

interface Props {
  bridge: PlatformBridge;
  env: EnvInfo | null;
  rawConfig: string;
  analysis: ConfigAnalysis;
  onProfileActivated: (content: string, name: string) => void;
  onRefreshEnv: () => Promise<void>;
  onQuickFix: (fix: NonNullable<LintIssue['fixable']>) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

export const OverviewTab: React.FC<Props> = ({ bridge, env, rawConfig, analysis, onRefreshEnv, onProfileActivated, onQuickFix, onNotify }) => {
  const [workDirInput, setWorkDirInput] = useState(env?.workDir || '');
  const [svcBusy, setSvcBusy] = useState(false);
  const [svcMsg, setSvcMsg] = useState('');
  const [logs, setLogs] = useState<LogResult | null>(null);
  const [logFile, setLogFile] = useState<string>('');
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [logFilter, setLogFilter] = useState('');

  useEffect(() => {
    if (env?.workDir) setWorkDirInput(env.workDir);
  }, [env?.workDir]);

  const fetchLogs = async (rel?: string) => {
    setLoadingLogs(true);
    try {
      const res = await bridge.readLogs(rel || undefined, 160);
      setLogs(res);
      if (res.file) setLogFile(res.file);
    } catch (e: any) {
      onNotify(`读取日志失败: ${e?.message || e}`, false);
    } finally {
      setLoadingLogs(false);
    }
  };

  const runService = async (action: 'start' | 'stop' | 'restart' | 'status' | 'recover') => {
    if (action === 'recover' && !window.confirm('确认执行「紧急恢复网络」？\n将立即撤回透明代理规则（或清理 Windows NRPT）并停止 sing-box 内核以恢复直连。')) return;
    setSvcBusy(true);
    try {
      const r = await bridge.controlService(action);
      setSvcMsg(r.message);
      onNotify(r.message, r.ok);
      await onRefreshEnv();
    } catch (e: any) {
      onNotify(`操作失败: ${e?.message || e}`, false);
    } finally {
      setSvcBusy(false);
    }
  };

  const applyWorkDir = async () => {
    if (!workDirInput.trim()) return;
    try {
      await bridge.setWorkDir(workDirInput.trim());
      onNotify('工作目录已切换，正在重新加载配置');
      await onRefreshEnv();
    } catch (e: any) {
      onNotify(`切换失败: ${e?.message || e}`, false);
    }
  };

  const errCount = analysis.issues.filter((i) => i.severity === 'error').length;
  const warnCount = analysis.issues.filter((i) => i.severity === 'warning').length;

  return (
    <>
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            运行环境与服务控制
            <span className={`badge ${env?.running ? 'badge-emerald' : 'badge-rose'}`}>
              {env?.running ? '● 运行中' : '○ 未运行'}
            </span>
          </h2>
          <div className="row">
            <button className="btn btn-sm" onClick={onRefreshEnv}>刷新状态</button>
            {analysis.dashboards.map((d) => (
              <a key={d.url} className="btn btn-sm" href={d.url} target="_blank" rel="noreferrer">
                {d.kind === 'clash' ? '打开 Zashboard' : '原生面板'}
              </a>
            ))}
          </div>
        </div>

        <div className="grid-3">
          <div className="stat-box">
            <span className="stat-label">运行模式 / 平台</span>
            <span className="stat-value">
              {env?.adapter === 'ksu'
                ? 'KernelSU WebUI (Root)'
                : env?.adapter === 'http'
                  ? `本地服务 (${env.platform})`
                  : '浏览器离线模式'}
            </span>
          </div>
          <div className="stat-box">
            <span className="stat-label">内核版本</span>
            <span className="stat-value mono" style={{ fontSize: 13 }}>
              {env?.coreVersion || '未检测到 sing-box'}
            </span>
          </div>
          <div className="stat-box">
            <span className="stat-label">配置摘要</span>
            <span className="stat-value" style={{ fontSize: 13 }}>
              {analysis.outboundTags.length} 出站 · {analysis.expandedRuleSets.length} 规则集 · {analysis.providerTags.length} 订阅
            </span>
          </div>
        </div>

        {env?.box4 && (
          <div className="stat-box" style={{ borderColor: 'rgba(167,139,250,0.4)' }}>
            <div className="row-between">
              <span className="badge badge-purple">
                已检测到 {env.box4.variant === 'box4magisk' ? 'box4magisk' : 'Box for Root'}
              </span>
              <span className="muted mono">{env.box4.configFile}</span>
            </div>
            <div className="row" style={{ marginTop: 6 }}>
              <span className="badge badge-sky">方式: {env.box4.proxyMethod}</span>
              <span className="badge badge-muted">黑白名单: {env.box4.proxyMode}</span>
              {env.box4.tproxyPort && <span className="badge badge-emerald">TPROXY: {env.box4.tproxyPort}</span>}
              {env.box4.redirPort && <span className="badge badge-muted">REDIR: {env.box4.redirPort}</span>}
              <span className="badge badge-muted">TUN: {env.box4.tunDevice}</span>
              {env.box4.ipv6 !== null && (
                <span className={`badge ${env.box4.ipv6 ? 'badge-emerald' : 'badge-amber'}`}>
                  Box4 IPv6: {env.box4.ipv6 ? '开' : '关'}
                </span>
              )}
            </div>
          </div>
        )}

        <div className="row">
          <button className="btn btn-emerald" disabled={svcBusy || env?.adapter === 'offline'} onClick={() => runService('start')}>
            启动服务
          </button>
          <button className="btn btn-primary" disabled={svcBusy || env?.adapter === 'offline'} onClick={() => runService('restart')}>
            重启应用配置
          </button>
          <button className="btn btn-rose" disabled={svcBusy || env?.adapter === 'offline'} onClick={() => runService('stop')}>
            停止服务
          </button>
          <button className="btn btn-amber" disabled={svcBusy || env?.adapter === 'offline'} onClick={() => runService('recover')} title="撤回透明代理/NRPT规则并停止内核，立即恢复直连网络">
            紧急恢复网络
          </button>
          {env?.hasStartVbs && <span className="badge badge-emerald">已联动 NRPT 防泄漏脚本</span>}
        </div>
        {svcMsg && <div className="muted mono">{svcMsg}</div>}

        {env?.adapter !== 'offline' && (
          <div className="field">
            <label>sing-box 工作目录（包含 config.json 与 source/）</label>
            <div className="row">
              <input
                className="input mono"
                style={{ flex: 1, minWidth: 200 }}
                value={workDirInput}
                onChange={(e) => setWorkDirInput(e.target.value)}
              />
              <button className="btn" onClick={applyWorkDir}>切换目录</button>
            </div>
          </div>
        )}
      </div>

      <ProfilesCard bridge={bridge} rawConfig={rawConfig} onProfileActivated={onProfileActivated} onNotify={onNotify} />

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">配置深度体检（1.14 / 1.15-xireiki & Box4）</h2>
          <div className="row">
            <span className={`badge ${errCount ? 'badge-rose' : 'badge-emerald'}`}>{errCount} 错误</span>
            <span className={`badge ${warnCount ? 'badge-amber' : 'badge-muted'}`}>{warnCount} 警告</span>
          </div>
        </div>

        {analysis.issues.length === 0 ? (
          <div className="stat-box" style={{ borderColor: 'rgba(52,211,153,0.4)' }}>
            <span style={{ color: 'var(--emerald)', fontWeight: 600 }}>全部体检项通过</span>
            <span className="muted">引用完整性、规则集模板展开、反作弊保护、入站端口均无异常。</span>
          </div>
        ) : (
          analysis.issues.map((issue) => (
            <div key={issue.id} className={`issue-item issue-${issue.severity}`}>
              <div className="row-between">
                <strong style={{ fontSize: 13.5 }}>
                  {issue.severity === 'error' ? '❌ ' : issue.severity === 'warning' ? '⚠️ ' : 'ℹ️ '}
                  {issue.title}
                </strong>
                {issue.fixable && (
                  <button className="btn btn-sm btn-amber" onClick={() => onQuickFix(issue.fixable!)}>
                    一键修复
                  </button>
                )}
              </div>
              <div className="muted">{issue.detail}</div>
            </div>
          ))
        )}
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">运行日志</h2>
          <div className="row">
            {logs?.available && logs.available.length > 1 && (
              <select
                className="select"
                style={{ width: 'auto' }}
                value={logFile}
                onChange={(e) => { setLogFile(e.target.value); fetchLogs(e.target.value); }}
              >
                {logs.available.map((f) => (
                  <option key={f} value={f}>{f}</option>
                ))}
              </select>
            )}
            <button className="btn btn-sm" disabled={loadingLogs} onClick={() => fetchLogs(logFile)}>
              {loadingLogs ? '读取中…' : logs ? '刷新日志' : '加载日志'}
            </button>
          </div>
        </div>
        {logs ? (
          <>
            <input className="input mono" placeholder="按关键词过滤日志（如 error / tailscale / hijack）" value={logFilter} onChange={(e) => setLogFilter(e.target.value)} />
            <div className="terminal">
              {(logFilter.trim()
                ? (logs.content || '').split('\n').filter((l) => l.toLowerCase().includes(logFilter.trim().toLowerCase())).join('\n')
                : logs.content) || '（无匹配日志）'}
            </div>
          </>
        ) : (
          <div className="muted">点击右上角「加载日志」查看最近 160 行运行输出。</div>
        )}
      </div>
    </>
  );
};
