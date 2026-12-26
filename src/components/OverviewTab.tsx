import React, { useEffect, useRef, useState } from 'react';
import {
  Activity, AlertCircle, AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, ExternalLink, FolderOpen,
  Info, LifeBuoy, Play, RefreshCw, RotateCw, ShieldCheck, Square, Terminal, Wrench
} from 'lucide-react';

// Most severe first; long lists fold after ISSUE_PREVIEW so the log card stays reachable
const SEVERITY_RANK: Record<string, number> = { error: 0, warning: 1, info: 2 };
const ISSUE_PREVIEW = 5;
import { useDialog } from './DialogProvider';
import { ProfilesCard } from './ProfilesCard';
import { TopologyCard } from './TopologyCard';
import type { Box4ConfigInfo, ConfigAnalysis, EnvInfo, LintIssue, LogResult, PlatformBridge } from '../core/types';

interface Props {
  bridge: PlatformBridge;
  env: EnvInfo | null;
  activeBox4: Box4ConfigInfo | null;
  activeConfigFile: string;
  rawConfig: string;
  analysis: ConfigAnalysis;
  isDirty: boolean;
  saving: boolean;
  onActivateProfile: (name: string) => Promise<void>;
  onSwitchWorkDir: (dir: string) => Promise<void>;
  onRefreshEnv: () => Promise<void>;
  onQuickFix: (fix: NonNullable<LintIssue['fixable']>) => void;
  onNavigateTab?: (tab: 'overview' | 'rules' | 'providers' | 'features' | 'code') => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

export const OverviewTab: React.FC<Props> = ({
  bridge,
  env,
  activeBox4,
  activeConfigFile,
  rawConfig,
  analysis,
  onRefreshEnv,
  onActivateProfile, onSwitchWorkDir, isDirty, saving,
  onQuickFix,
  onNavigateTab,
  onNotify
}) => {
  const { confirm } = useDialog();
  const [workDirInput, setWorkDirInput] = useState(env?.workDir || '');
  const [svcBusy, setSvcBusy] = useState(false);
  const [svcMsg, setSvcMsg] = useState('');
  const [logs, setLogs] = useState<LogResult | null>(null);
  const [logFile, setLogFile] = useState<string>('');
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [logFilter, setLogFilter] = useState('');
  const [showAllIssues, setShowAllIssues] = useState(false);
  const logRequest = useRef(0);
  const [logError, setLogError] = useState('');

  useEffect(() => {
    if (env?.workDir) setWorkDirInput(env.workDir);
  }, [env?.workDir]);

  const fetchLogs = async (rel?: string) => {
    const id = ++logRequest.current;
    const requested = rel || undefined;
    setLoadingLogs(true);
    setLogError('');
    try {
      const res = await bridge.readLogs(requested, 160);
      if (id !== logRequest.current) return;
      setLogs(res);
      setLogFile(res.file || requested || '');
    } catch (e: any) {
      if (id === logRequest.current) setLogError(`读取日志失败：${e?.message || e}`);
    } finally {
      if (id === logRequest.current) setLoadingLogs(false);
    }
  };

  const runService = async (action: 'start' | 'stop' | 'restart' | 'status' | 'recover') => {
    if (action === 'recover') {
      const ok = await confirm({
        title: '紧急恢复直连网络',
        message: '确认执行「紧急恢复网络」？\n将立即撤回透明代理规则（或清理 Windows NRPT）并停止 sing-box 内核以恢复直连。',
        danger: true,
        confirmLabel: '立即恢复直连'
      });
      if (!ok) return;
    }
    setSvcBusy(true);
    try {
      const r = await bridge.controlService(action, activeConfigFile);
      setSvcMsg(r.message);
      onNotify(r.message, r.ok);
      await onRefreshEnv();
    } catch (e: any) {
      onNotify(`操作失败: ${e?.message || e}`, false);
    } finally {
      setSvcBusy(false);
    }
  };


  const errCount = analysis.issues.filter((i) => i.severity === 'error').length;
  const warnCount = analysis.issues.filter((i) => i.severity === 'warning').length;
  const flavorLabel = analysis.schemaFlavor === 'ref1nd-xireiki'
    ? 'reF1nd / xireiki 扩展流派'
    : analysis.schemaFlavor === 'legacy-111'
      ? '1.11 旧版结构（可一键升级）'
      : '官方 1.12–1.15 标准流派';

  return (
    <>
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <Activity className="ico" strokeWidth={1.75} />
            运行状态与控制
            <span className={`badge ${env?.running ? 'badge-emerald' : 'badge-rose'}`}>
              {env?.running ? '运行中' : '未运行'}
            </span>
            <span className="badge badge-muted">{flavorLabel}</span>
          </h2>
          <div className="row">
            <button className="btn btn-sm" onClick={() => void onRefreshEnv()}>
              <RefreshCw className="ico-sm" strokeWidth={1.75} />
              刷新状态
            </button>
            {analysis.dashboards.map((d) => (
              <a key={d.url} className="btn btn-sm" href={d.url} target="_blank" rel="noreferrer">
                <ExternalLink className="ico-sm" strokeWidth={1.75} />
                {d.kind === 'clash' ? '打开 Zashboard' : '原生面板'}
              </a>
            ))}
          </div>
        </div>

        <div className="grid-3">
          <div className="stat-box">
            <span className="stat-label">当前编辑文件 / 平台</span>
            <span className="stat-value">
              <span className="mono">{activeConfigFile}</span> ·{' '}
              {env?.adapter === 'ksu'
                ? 'KernelSU WebUI'
                : env?.adapter === 'http'
                  ? `本地服务 (${env.platform})`
                  : '浏览器离线模式'}
            </span>
          </div>
          <div className="stat-box">
            <span className="stat-label">内核版本</span>
            <span className="stat-value mono">
              {env?.coreVersion || '未检测到 sing-box'}
            </span>
          </div>
          <div className="stat-box">
            <span className="stat-label">配置摘要</span>
            <span className="stat-value">
              {analysis.outboundTags.length} 出站（{analysis.inlineNodes.length} 内联）· {analysis.expandedRuleSets.length} 规则集 · {analysis.providerTags.length} 订阅
            </span>
          </div>
        </div>

        {activeBox4 && (
          <div className="stat-box">
            <div className="row-between">
              <span className="badge badge-purple">
                已检测到 {activeBox4.variant === 'box4magisk' ? 'box4magisk' : 'Box for Root'}
                {!env?.box4 ? '（ZIP 虚拟快照）' : ''}
              </span>
              <span className="muted mono">{activeBox4.configFile}</span>
            </div>
            <div className="row">
              <span className="badge badge-sky">
                方式: {activeBox4.proxyMethod}
                {activeBox4.rawProxyModeNum !== undefined && activeBox4.rawProxyModeNum !== null ? ` (MODE=${activeBox4.rawProxyModeNum})` : ''}
              </span>
              <span className="badge badge-muted">分应用: {activeBox4.proxyMode}</span>
              {activeBox4.tproxyPort && <span className="badge badge-emerald">TPROXY: {activeBox4.tproxyPort}</span>}
              {activeBox4.redirPort && <span className="badge badge-muted">REDIR: {activeBox4.redirPort}</span>}
              <span className="badge badge-muted">TUN: {activeBox4.tunDevice}</span>
              {typeof activeBox4.ipv6 === 'boolean' && (
                <span className={`badge ${activeBox4.ipv6 ? 'badge-emerald' : 'badge-amber'}`}>
                  Box4 IPv6: {activeBox4.ipv6 ? '开' : '关'}
                </span>
              )}
            </div>
          </div>
        )}

        <div className="row">
          <button className="btn" disabled={saving || svcBusy || env?.adapter === 'offline'} onClick={() => void runService('start')}>
            <Play className="ico-sm" strokeWidth={1.75} />
            启动服务
          </button>
          <button className="btn btn-primary" disabled={saving || svcBusy || env?.adapter === 'offline'} onClick={() => void runService('restart')}>
            <RotateCw className="ico-sm" strokeWidth={1.75} />
            重启应用配置
          </button>
          <button className="btn btn-danger-solid" disabled={saving || svcBusy || env?.adapter === 'offline'} onClick={() => void runService('stop')}>
            <Square className="ico-sm" strokeWidth={1.75} />
            停止服务
          </button>
          <button className="btn" disabled={saving || svcBusy || env?.adapter === 'offline'} onClick={() => void runService('recover')} title="撤回透明代理/NRPT规则并停止内核，立即恢复直连网络">
            <LifeBuoy className="ico-sm" strokeWidth={1.75} />
            紧急恢复网络
          </button>
          {env?.hasStartVbs && <span className="badge badge-emerald">已联动 NRPT 防泄漏脚本</span>}
        </div>
        {svcMsg && <div className="muted mono">{svcMsg}</div>}

        {env?.adapter !== 'offline' && (
          <div className="field">
            <label>sing-box 工作目录（包含 config.json 与 source/）</label>
            <div className="row">
              <input aria-label="sing-box 工作目录"
                className="input mono flex-1"
                value={workDirInput}
                onChange={(e) => setWorkDirInput(e.target.value)}
              />
              <button className="btn" disabled={saving || !workDirInput.trim()} onClick={() => void onSwitchWorkDir(workDirInput)}>
                <FolderOpen className="ico-sm" strokeWidth={1.75} />
                切换目录
              </button>
            </div>
          </div>
        )}
      </div>

      {onNavigateTab && <TopologyCard analysis={analysis} onNavigate={onNavigateTab} />}

      <ProfilesCard
        bridge={bridge}
        workDir={env?.workDir}
        activeConfigFile={activeConfigFile}
        rawConfig={rawConfig}
        onActivateProfile={onActivateProfile} isDirty={isDirty} saving={saving}
        onNotify={onNotify}
      />

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <ShieldCheck className="ico" strokeWidth={1.75} />
            配置体检
          </h2>
          <div className="row">
            <span className={`badge ${errCount ? 'badge-rose' : 'badge-emerald'}`}>{errCount} 错误</span>
            <span className={`badge ${warnCount ? 'badge-amber' : 'badge-muted'}`}>{warnCount} 警告</span>
          </div>
        </div>

        {analysis.issues.length === 0 ? (
          <div className="issue-item issue-info">
            <strong className="row">
              <CheckCircle2 className="ico-sm" strokeWidth={1.75} />
              全部体检项通过
            </strong>
            <span className="muted">引用完整性、路由顺序、DNS 跨层防折返、面板安全、反作弊与入站对齐均无异常。</span>
          </div>
        ) : (
          [...analysis.issues]
            .sort((a, b) => (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3))
            .slice(0, showAllIssues ? undefined : ISSUE_PREVIEW)
            .map((issue) => (
            <div key={issue.id} className={`issue-item issue-${issue.severity}`}>
              <div className="row-between">
                <strong className="row issue-title">
                  {issue.severity === 'error'
                    ? <AlertCircle className="ico-sm issue-ico" strokeWidth={1.75} aria-label="错误" />
                    : issue.severity === 'warning'
                      ? <AlertTriangle className="ico-sm issue-ico" strokeWidth={1.75} aria-label="警告" />
                      : <Info className="ico-sm issue-ico" strokeWidth={1.75} aria-label="提示" />}
                  {issue.title}
                </strong>
                {issue.fixable && (
                  <button className="btn btn-sm" onClick={() => onQuickFix(issue.fixable!)}>
                    <Wrench className="ico-sm" strokeWidth={1.75} />
                    一键修复
                  </button>
                )}
              </div>
              <div className="muted">{issue.detail}</div>
            </div>
          ))
        )}
        {analysis.issues.length > ISSUE_PREVIEW && (
          <button className="btn btn-sm issue-more" aria-expanded={showAllIssues} onClick={() => setShowAllIssues((v) => !v)}>
            {showAllIssues ? <ChevronUp className="ico-sm" strokeWidth={1.75} /> : <ChevronDown className="ico-sm" strokeWidth={1.75} />}
            {showAllIssues ? '收起' : `显示其余 ${analysis.issues.length - ISSUE_PREVIEW} 条`}
          </button>
        )}
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <Terminal className="ico" strokeWidth={1.75} />
            运行日志
          </h2>
          <div className="row">
            {logs?.available && logs.available.length > 1 && (
              <select aria-label="日志文件"
                className="select w-auto input-compact"
                value={logFile}
                onChange={(e) => { void fetchLogs(e.target.value); }}
              >
                {logs.available.map((f) => (
                  <option key={f} value={f}>{f}</option>
                ))}
              </select>
            )}
            <button className="btn btn-sm" disabled={loadingLogs} onClick={() => void fetchLogs(logFile)}>
              <RefreshCw className="ico-sm" strokeWidth={1.75} />
              {loadingLogs ? '读取中…' : logs ? '刷新日志' : '加载日志'}
            </button>
          </div>
        </div>
        {logError && <div className="issue-item issue-error" role="alert">{logError}</div>}
        {logs ? (
          <>
            <input aria-label="按关键词过滤日志" className="input mono" placeholder="按关键词过滤日志（如 error / 429 / tailscale / hijack）" value={logFilter} onChange={(e) => setLogFilter(e.target.value)} />
            <div className="terminal">
              {(logFilter.trim()
                ? (logs.content || '').split('\n').filter((l) => l.toLowerCase().includes(logFilter.trim().toLowerCase())).join('\n')
                : logs.content) || '（无匹配日志）'}
            </div>
          </>
        ) : null}
      </div>
    </>
  );
};
