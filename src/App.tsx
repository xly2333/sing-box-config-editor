import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPlatformBridge } from './adapters/bridge';
import { analyzeConfig, parseProviderFile } from './core/analyzer';
import { parseJsonc } from './core/jsonc';
import { applyAntiCheatShield, fixShadowedRouteFinal, syncBox4Inbound } from './core/presets';
import type {
  BackupEntry,
  CheckResult,
  EnvInfo,
  LintIssue,
  ParsedProviderFile,
  PlatformBridge
} from './core/types';
import { OverviewTab } from './components/OverviewTab';
import { RulesTab } from './components/RulesTab';
import { ProvidersTab } from './components/ProvidersTab';
import { FeaturesTab } from './components/FeaturesTab';
import { CodeTab } from './components/CodeTab';

type TabId = 'overview' | 'rules' | 'providers' | 'features' | 'code';

const TABS: Array<{ id: TabId; label: string; icon: string }> = [
  { id: 'overview', label: '总览', icon: '⚡' },
  { id: 'rules', label: '分流', icon: '🔀' },
  { id: 'providers', label: '订阅', icon: '🌐' },
  { id: 'features', label: '特性', icon: '🛡️' },
  { id: 'code', label: '源码', icon: '{}' }
];

export const App: React.FC = () => {
  const [bridge, setBridge] = useState<PlatformBridge | null>(null);
  const [env, setEnv] = useState<EnvInfo | null>(null);
  const [tab, setTab] = useState<TabId>('overview');
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (localStorage.getItem('sb_theme') === 'light' ? 'light' : 'dark'));

  const [savedConfig, setSavedConfig] = useState('');
  const [rawConfig, setRawConfig] = useState('');
  const [localRuleSets, setLocalRuleSets] = useState<Record<string, any>>({});
  const [providerFiles, setProviderFiles] = useState<Record<string, ParsedProviderFile>>({});
  const [backups, setBackups] = useState<BackupEntry[]>([]);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<CheckResult | null>(null);
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);
  const bridgeRef = useRef<PlatformBridge | null>(null);

  const notify = useCallback((msg: string, ok = true) => {
    setToast({ msg, ok });
    bridgeRef.current?.toast?.(msg);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('sb_theme', theme);
  }, [theme]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3600);
    useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (savedConfig !== rawConfig && !saving && !loading) handleSaveConfig();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return () => clearTimeout(t);
  }, [toast]);

  const loadWorkspace = useCallback(async (b: PlatformBridge, silent = false) => {
    if (!silent) setLoading(true);
    try {
      const envInfo = await b.getEnv();
      setEnv(envInfo);

      let cfgText = '';
      try {
        const res = await b.readFile('config.json');
        cfgText = res.content;
      } catch (e: any) {
        notify(`未读取到 config.json：${e?.message || e}`, false);
      }
      setSavedConfig(cfgText);
      setRawConfig(cfgText);
      setCheckResult(null);

      // Parse and load companion source rule-sets & provider files
      if (cfgText) {
        const ana = analyzeConfig(cfgText, envInfo.box4);
        const localMap: Record<string, any> = {};
        await Promise.all(
          ana.expandedRuleSets
            .filter((rs) => rs.type === 'local' && rs.format === 'source' && rs.path)
            .map(async (rs) => {
              const rel = rs.path!.replace(/^\.\//, '');
              try {
                const f = await b.readFile(rel);
                const parsed = parseJsonc(f.content);
                localMap[rs.tag] = parsed.data || { version: 1, rules: [] };
              } catch {
                localMap[rs.tag] = { version: 1, rules: [] };
              }
            })
        );
        setLocalRuleSets(localMap);

        const provList: any[] = Array.isArray(ana.parsed?.providers) ? ana.parsed.providers : [];
        const provMap: Record<string, ParsedProviderFile> = {};
        await Promise.all(
          provList.map(async (p) => {
            if (!p?.tag || !p?.path) return;
            const rel = String(p.path).replace(/^\.\//, '');
            try {
              const f = await b.readFile(rel);
              provMap[p.tag] = parseProviderFile(f.content);
            } catch {
              provMap[p.tag] = { meta: null, nodes: [] };
            }
          })
        );
        setProviderFiles(provMap);
      }

      const bks = await b.listBackups().catch(() => []);
      setBackups(bks);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    let alive = true;
    createPlatformBridge().then((b) => {
      if (!alive) return;
      bridgeRef.current = b;
      setBridge(b);
      loadWorkspace(b, false);
    });
    return () => { alive = false; };
  }, [loadWorkspace]);

  const analysis = useMemo(() => analyzeConfig(rawConfig, env?.box4), [rawConfig, env?.box4]);
  const isDirty = savedConfig !== rawConfig;
  const errCount = analysis.issues.filter((i) => i.severity === 'error').length;

  const handleRunCheck = async () => {
    if (!bridge) return;
    setChecking(true);
    try {
      const res = await bridge.checkConfig(rawConfig);
      setCheckResult(res);
      notify(res.ok ? 'sing-box check 通过！' : 'sing-box check 发现错误，请查看源码页详情', res.ok);
    } catch (e: any) {
      notify(`预检执行异常: ${e?.message || e}`, false);
    } finally {
      setChecking(false);
    }
  };

  const handleSaveConfig = async () => {
    if (!bridge) return;
    if (analysis.syntaxErrors.length > 0) {
      notify('存在 JSONC 语法错误，已阻止保存', false);
      setTab('code');
      return;
    }
    setSaving(true);
    try {
      const res = await bridge.writeFile('config.json', rawConfig, { backup: true, checkBeforeWrite: true });
      if (res.check) setCheckResult(res.check);
      if (!res.ok) {
        notify(res.error || '保存失败（内核预检未通过）', false);
        setTab('code');
        return;
      }
      setSavedConfig(rawConfig);
      const bks = await bridge.listBackups().catch(() => []);
      setBackups(bks);
      notify(res.backupName ? `保存成功（已自动备份 ${res.backupName}）` : '保存成功');
    } catch (e: any) {
      notify(`保存异常: ${e?.message || e}`, false);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveLocalRuleSet = async (tag: string, data: any) => {
    if (!bridge) return;
    const rs = analysis.expandedRuleSets.find((r) => r.tag === tag);
    const rel = (rs?.path || `./source/${tag}.json`).replace(/^\.\//, '');
    const text = JSON.stringify(data, null, 2) + '\n';
    const res = await bridge.writeFile(rel, text, { backup: true, checkBeforeWrite: false });
    if (res.ok) {
      setLocalRuleSets((prev) => ({ ...prev, [tag]: data }));
      notify(`已保存 ${rel}（本地规则集热生效，无需重启）`);
    } else {
      notify(res.error || `保存 ${rel} 失败`, false);
    }
  };

  const handleSaveLocalProvider = async (relPath: string, outbounds: Record<string, any>[]) => {
    if (!bridge) return;
    const text = JSON.stringify({ outbounds }, null, 2) + '\n';
    const res = await bridge.writeFile(relPath, text, { backup: true, checkBeforeWrite: false });
    if (res.ok) {
      const prov = (analysis.parsed?.providers || []).find((p: any) => String(p?.path || '').replace(/^\.\//, '') === relPath);
      const tag = prov?.tag || 'R2';
      setProviderFiles((prev) => ({ ...prev, [tag]: parseProviderFile(text) }));
      notify(`已保存 ${relPath}（共 ${outbounds.length} 个节点）`);
    } else {
      notify(res.error || `保存 ${relPath} 失败`, false);
    }
  };

  const handleQuickFix = (fix: NonNullable<LintIssue['fixable']>) => {
    if (fix === 'remove-shadow-route') {
      setRawConfig((prev) => fixShadowedRouteFinal(prev));
      notify('已移除遮蔽 route.final 的无条件规则（请检查 Diff 后保存）');
    } else if (fix === 'enable-anticheat') {
      setRawConfig((prev) => applyAntiCheatShield(prev));
      notify('已关闭 strict_route 与 find_process 开启反作弊护盾');
    } else if (fix === 'sync-box4-inbound' && env?.box4) {
      setRawConfig((prev) => syncBox4Inbound(prev, env.box4!));
      notify('已按 box4magisk box.config 对齐入站端口');
    }
  };

  const handleRestoreBackup = async (name: string) => {
    if (!bridge) return;
    try {
      const content = await bridge.readBackup(name);
      setRawConfig(content);
      notify(`已将备份 ${name} 载入草稿，可先查看 Diff 再点保存`);
    } catch (e: any) {
      notify(`读取备份失败: ${e?.message || e}`, false);
    }
  };

  const envLabel = env?.adapter === 'ksu'
    ? 'KernelSU · box4magisk'
    : env?.adapter === 'http'
      ? (env.platform === 'android' || env.box4 ? 'Android · box4 服务' : env.platform === 'windows' ? 'Windows · 本地服务' : `本地服务 (${env.platform})`)
      : '浏览器离线模式';

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-brand">
          <span className="topbar-logo">SB</span>
          <span className="topbar-title">sing-box 配置修改器</span>
          <span className="badge badge-muted mono">v1.2.1</span>
          <span className={`badge ${env?.adapter === 'ksu' ? 'badge-purple' : env?.adapter === 'http' ? 'badge-sky' : 'badge-amber'}`}>
            {envLabel}
          </span>
        </div>
        <div className="topbar-actions">
          <button className="btn btn-sm" title="切换深浅主题" onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}>
            {theme === 'dark' ? '☀️' : '🌙'}
          </button>
          {isDirty && <span className="badge badge-amber">未保存</span>}
          <button className="btn btn-sm" disabled={checking || loading} onClick={handleRunCheck}>
            {checking ? '预检…' : '预检'}
          </button>
          <button className="btn btn-sm btn-primary" disabled={saving || loading || !isDirty} onClick={handleSaveConfig}>
            {saving ? '保存…' : '保存'}
          </button>
        </div>
      </header>

      {toast && (
        <div className={`toast ${toast.ok ? 'toast-ok' : 'toast-err'}`}>
          {toast.ok ? '✅ ' : '❌ '}{toast.msg}
        </div>
      )}

      <div className="layout-body">
        <aside className="sidebar">
          {TABS.map((t) => (
            <button key={t.id} className={`nav-btn ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>
              <span>{t.icon}</span>
              <span>{t.label}</span>
              {t.id === 'overview' && errCount > 0 && <span className="nav-badge">{errCount}</span>}
            </button>
          ))}
        </aside>

        <main className="main-content">
          {loading || !bridge ? (
            <div className="card">
              <div className="muted">正在探测运行环境并读取 sing-box 配置…</div>
            </div>
          ) : (
            <>
              {tab === 'overview' && (
                <OverviewTab
                  bridge={bridge}
                  env={env}
                  rawConfig={rawConfig}
                  analysis={analysis}
                  onRefreshEnv={() => loadWorkspace(bridge, true)}
                  onProfileActivated={(content) => { setSavedConfig(content); setRawConfig(content); loadWorkspace(bridge, true); }}
                  onQuickFix={handleQuickFix}
                  onNotify={notify}
                />
              )}
              {tab === 'rules' && (
                <RulesTab
                  rawConfig={rawConfig}
                  analysis={analysis}
                  localRuleSets={localRuleSets}
                  onSaveLocalRuleSet={handleSaveLocalRuleSet}
                  onUpdateConfig={setRawConfig}
                  onNotify={notify}
                />
              )}
              {tab === 'providers' && (
                <ProvidersTab
                  bridge={bridge}
                  rawConfig={rawConfig}
                  onProviderFetched={(tag, parsed) => setProviderFiles((prev) => ({ ...prev, [tag]: parsed }))}
                  analysis={analysis}
                  providerFiles={providerFiles}
                  onUpdateConfig={setRawConfig}
                  onSaveLocalProvider={handleSaveLocalProvider}
                  onNotify={notify}
                />
              )}
              {tab === 'features' && (
                <FeaturesTab
                  bridge={bridge}
                  rawConfig={rawConfig}
                  env={env}
                  analysis={analysis}
                  onUpdateConfig={setRawConfig}
                  onNotify={notify}
                />
              )}
              {tab === 'code' && (
                <CodeTab
                  savedConfig={savedConfig}
                  rawConfig={rawConfig}
                  analysis={analysis}
                  checkResult={checkResult}
                  checking={checking}
                  backups={backups}
                  onUpdateConfig={setRawConfig}
                  onResetDraft={() => { setRawConfig(savedConfig); notify('已恢复到磁盘已保存版本'); }}
                  onRunCheck={handleRunCheck}
                  onLoadBackups={async () => setBackups(await bridge.listBackups())}
                  onRestoreBackup={handleRestoreBackup}
                  onNotify={notify}
                />
              )}
            </>
          )}
        </main>
      </div>

      <nav className="bottom-nav">
        {TABS.map((t) => (
          <button key={t.id} className={`nav-btn ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>
            <span style={{ fontSize: 17 }}>{t.icon}</span>
            <span>{t.label}</span>
            {t.id === 'overview' && errCount > 0 && <span className="nav-badge">{errCount}</span>}
          </button>
        ))}
      </nav>
    </div>
  );
};
