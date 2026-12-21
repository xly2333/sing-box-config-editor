import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPlatformBridge } from './adapters/bridge';
import { analyzeConfig, parseProviderFile } from './core/analyzer';
import { parseJsonc } from './core/jsonc';
import {
  addEbpfCnipBypass,
  addUrltestExclude,
  applyAntiCheatShield,
  fixDnsProxyFrontOrder,
  fixFakeipRouteOrder,
  fixShadowedRouteFinal,
  hoistAdsRejectRule,
  hoistDirectBeforeAds,
  lockApiToLoopback,
  modernizeConfig114,
  preferAlidnsForCn,
  removeDeadRouteOptions,
  syncBox4Inbound
} from './core/presets';
import { convertExternalConfigToSingBox, extractZipWorkspace } from './core/subConvert';
import type {
  BackupEntry,
  Box4ConfigInfo,
  CheckResult,
  EnvInfo,
  LintIssue,
  ParsedProviderFile,
  PlatformBridge
} from './core/types';
import { useDialog } from './components/DialogProvider';
import { OverviewTab } from './components/OverviewTab';

const RulesTab = lazy(() => import('./components/RulesTab').then((m) => ({ default: m.RulesTab })));
const ProvidersTab = lazy(() => import('./components/ProvidersTab').then((m) => ({ default: m.ProvidersTab })));
const FeaturesTab = lazy(() => import('./components/FeaturesTab').then((m) => ({ default: m.FeaturesTab })));
const CodeTab = lazy(() => import('./components/CodeTab').then((m) => ({ default: m.CodeTab })));

type TabId = 'overview' | 'rules' | 'providers' | 'features' | 'code';

const TABS: Array<{ id: TabId; label: string; labelEn: string; icon: string }> = [
  { id: 'overview', label: '总览', labelEn: 'Overview', icon: '⚡' },
  { id: 'rules', label: '分流', labelEn: 'Routing', icon: '🔀' },
  { id: 'providers', label: '节点/订阅', labelEn: 'Proxies', icon: '🌐' },
  { id: 'features', label: '特性', labelEn: 'Features', icon: '🛡️' },
  { id: 'code', label: '源码', labelEn: 'Code', icon: '{}' }
];

const MAX_HISTORY = 35;

export const App: React.FC = () => {
  const { confirm, prompt } = useDialog();
  const [bridge, setBridge] = useState<PlatformBridge | null>(null);
  const [env, setEnv] = useState<EnvInfo | null>(null);
  const [importedBox4, setImportedBox4] = useState<Box4ConfigInfo | null>(null);
  const [tab, setTab] = useState<TabId>('overview');
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (localStorage.getItem('sb_theme') === 'light' ? 'light' : 'dark'));
  const [lang, setLang] = useState<'zh' | 'en'>(() => (localStorage.getItem('sb_lang') === 'en' ? 'en' : 'zh'));

  const [activeConfigFile, setActiveConfigFile] = useState('config.json');
  const [configFiles, setConfigFiles] = useState<string[]>(['config.json']);
  const [savedConfig, setSavedConfig] = useState('');
  const [rawConfig, setRawConfigState] = useState('');
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [redoStack, setRedoStack] = useState<string[]>([]);

  const [localRuleSets, setLocalRuleSets] = useState<Record<string, any>>({});
  const [providerFiles, setProviderFiles] = useState<Record<string, ParsedProviderFile>>({});
  const [backups, setBackups] = useState<BackupEntry[]>([]);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [draggingFile, setDraggingFile] = useState(false);
  const [checkResult, setCheckResult] = useState<CheckResult | null>(null);
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);

  const bridgeRef = useRef<PlatformBridge | null>(null);
  const activeConfigRef = useRef(activeConfigFile);
  activeConfigRef.current = activeConfigFile;
  const topImportRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);

  const updateConfig = useCallback((updater: string | ((prev: string) => string)) => {
    setRawConfigState((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      if (next === prev) return prev;
      setUndoStack((u) => [...u.slice(-(MAX_HISTORY - 1)), prev]);
      setRedoStack([]);
      return next;
    });
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack((u) => {
      if (u.length === 0) return u;
      const prevVal = u[u.length - 1];
      setRawConfigState((cur) => {
        setRedoStack((r) => [...r.slice(-(MAX_HISTORY - 1)), cur]);
        return prevVal;
      });
      return u.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setRedoStack((r) => {
      if (r.length === 0) return r;
      const nextVal = r[r.length - 1];
      setRawConfigState((cur) => {
        setUndoStack((u) => [...u.slice(-(MAX_HISTORY - 1)), cur]);
        return nextVal;
      });
      return r.slice(0, -1);
    });
  }, []);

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
    return () => clearTimeout(t);
  }, [toast]);

  const loadCompanionFiles = useCallback(async (
    b: PlatformBridge,
    cfgText: string,
    b4: Box4ConfigInfo | null | undefined,
    overrideFiles?: Record<string, string>
  ) => {
    if (!cfgText) {
      setLocalRuleSets({});
      setProviderFiles({});
      return;
    }
    const ana = analyzeConfig(cfgText, b4);
    const localMap: Record<string, any> = {};
    await Promise.all(
      ana.expandedRuleSets
        .filter((rs) => rs.type === 'local' && rs.format === 'source' && rs.path)
        .map(async (rs) => {
          const rel = rs.path!.replace(/^\.\//, '');
          try {
            const content = overrideFiles && rel in overrideFiles
              ? overrideFiles[rel]
              : (await b.readFile(rel)).content;
            const parsed = parseJsonc(content);
            localMap[rs.tag] = parsed.data || { version: 1, rules: [] };
          } catch {
            localMap[rs.tag] = { version: 1, rules: [] };
          }
        })
    );
    setLocalRuleSets(localMap);

    const pKey = ana.providerFieldKey;
    const provList: any[] = Array.isArray(ana.parsed?.[pKey]) ? ana.parsed[pKey] : [];
    const provMap: Record<string, ParsedProviderFile> = {};
    await Promise.all(
      provList.map(async (p) => {
        if (!p?.tag || !p?.path) return;
        const rel = String(p.path).replace(/^\.\//, '');
        try {
          const content = overrideFiles && rel in overrideFiles
            ? overrideFiles[rel]
            : (await b.readFile(rel)).content;
          provMap[p.tag] = parseProviderFile(content);
        } catch {
          provMap[p.tag] = { meta: null, nodes: [] };
        }
      })
    );
    setProviderFiles(provMap);
  }, []);

  const loadWorkspace = useCallback(async (b: PlatformBridge, silent = false, targetFile?: string) => {
    if (!silent) setLoading(true);
    try {
      const envInfo = await b.getEnv();
      setEnv(envInfo);
      if (envInfo.box4) setImportedBox4(null);

      const discovered = envInfo.configFiles && envInfo.configFiles.length > 0
        ? envInfo.configFiles
        : (await b.listConfigFiles?.().catch(() => ['config.json'])) || ['config.json'];
      setConfigFiles(discovered);

      const desired = targetFile || activeConfigRef.current || 'config.json';
      const chosen = discovered.includes(desired) ? desired : (discovered[0] || 'config.json');
      setActiveConfigFile(chosen);

      let cfgText = '';
      try {
        const res = await b.readFile(chosen);
        cfgText = res.content;
      } catch (e: any) {
        notify(`未读取到 ${chosen}：${e?.message || e}`, false);
      }
      setSavedConfig(cfgText);
      setRawConfigState(cfgText);
      setUndoStack([]);
      setRedoStack([]);
      setCheckResult(null);

      await loadCompanionFiles(b, cfgText, envInfo.box4);

      const bks = await b.listBackups().catch(() => []);
      setBackups(bks);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [loadCompanionFiles, notify]);

  useEffect(() => {
    let alive = true;
    createPlatformBridge().then((b) => {
      if (!alive) return;
      bridgeRef.current = b;
      setBridge(b);
      void loadWorkspace(b, false, 'config.json');
    });
    return () => { alive = false; };
  }, [loadWorkspace]);

  const activeBox4 = env?.box4 ?? importedBox4;
  const analysis = useMemo(() => analyzeConfig(rawConfig, activeBox4), [rawConfig, activeBox4]);
  const isDirty = savedConfig !== rawConfig;
  const errCount = analysis.issues.filter((i) => i.severity === 'error').length;

  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty]);

  const handleRunCheck = useCallback(async () => {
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
  }, [bridge, rawConfig, notify]);

  const handleSaveConfig = useCallback(async () => {
    if (!bridge) return;
    if (analysis.syntaxErrors.length > 0) {
      notify('存在 JSONC 语法错误，已阻止保存', false);
      setTab('code');
      return;
    }
    setSaving(true);
    try {
      const res = await bridge.writeFile(activeConfigFile, rawConfig, { backup: true, checkBeforeWrite: true });
      if (res.check) setCheckResult(res.check);
      if (!res.ok) {
        notify(res.error || '保存失败（内核预检未通过）', false);
        setTab('code');
        return;
      }
      setSavedConfig(rawConfig);
      if (!configFiles.includes(activeConfigFile)) {
        setConfigFiles((prev) => [...prev, activeConfigFile]);
      }
      const bks = await bridge.listBackups().catch(() => []);
      setBackups(bks);
      notify(res.backupName ? `已保存 ${activeConfigFile}（自动备份 ${res.backupName}）` : `已保存 ${activeConfigFile}`);
    } catch (e: any) {
      notify(`保存异常: ${e?.message || e}`, false);
    } finally {
      setSaving(false);
    }
  }, [bridge, analysis.syntaxErrors.length, activeConfigFile, rawConfig, configFiles, notify]);

  const keyActionsRef = useRef({
    save: () => {},
    undo: () => {},
    redo: () => {}
  });
  keyActionsRef.current = {
    save: () => { if (isDirty && !saving && !loading) void handleSaveConfig(); },
    undo: handleUndo,
    redo: handleRedo
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA';
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        keyActionsRef.current.save();
      } else if (!inInput && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        keyActionsRef.current.undo();
      } else if (!inInput && (e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
        e.preventDefault();
        keyActionsRef.current.redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleSwitchConfigFile = async (nextFile: string) => {
    if (!bridge || nextFile === activeConfigFile) return;
    if (isDirty) {
      const ok = await confirm({
        title: '放弃未保存草稿',
        message: `当前 ${activeConfigFile} 有未保存修改，确定切换至 ${nextFile} 并放弃未保存草稿？`,
        danger: true,
        confirmLabel: '确认切换'
      });
      if (!ok) return;
    }
    await loadWorkspace(bridge, false, nextFile);
    notify(`已切换当前配置文件为 ${nextFile}`);
  };

  const handleSaveAsNewConfig = async () => {
    if (!bridge) return;
    const input = await prompt({
      title: '另存为新配置文件',
      message: '请输入新配置文件名（保存在当前工作目录）：',
      defaultValue: 'config.custom.json'
    });
    if (!input || !input.trim()) return;
    let clean = input.trim().replace(/[/\\]/g, '_').replace(/\.\./g, '');
    if (!/\.(json|jsonc)$/i.test(clean) && !/^config\.json/i.test(clean)) {
      clean += '.json';
    }
    if (analysis.syntaxErrors.length > 0) {
      notify('当前草稿存在 JSONC 语法错误，请先修复后再另存', false);
      setTab('code');
      return;
    }
    setSaving(true);
    try {
      const res = await bridge.writeFile(clean, rawConfig, { backup: true, checkBeforeWrite: true });
      if (res.check) setCheckResult(res.check);
      if (!res.ok) {
        notify(res.error || `另存 ${clean} 失败`, false);
        return;
      }
      setActiveConfigFile(clean);
      setSavedConfig(rawConfig);
      setConfigFiles((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
      notify(`已另存并切换至 ${clean}`);
    } catch (e: any) {
      notify(`另存失败: ${e?.message || e}`, false);
    } finally {
      setSaving(false);
    }
  };

  const handleUniversalImport = useCallback(async (file: File) => {
    if (!bridge) return;
    try {
      if (file.name.toLowerCase().endsWith('.zip')) {
        const buf = await file.arrayBuffer();
        const bundle = await extractZipWorkspace(buf);
        if (bridge.importWorkspaceBundle) {
          bridge.importWorkspaceBundle(bundle.files, bundle.box4);
          await loadWorkspace(bridge, false, bundle.primaryConfig);
          notify(`已解包载入 ${file.name}（主配置 ${bundle.primaryConfig}，共 ${Object.keys(bundle.files).length} 个关联文件）`);
        } else {
          const rawPrimary = bundle.files[bundle.primaryConfig] || '';
          const conv = convertExternalConfigToSingBox(rawPrimary, bundle.primaryConfig);
          const nextContent = conv.kind === 'invalid' ? rawPrimary : conv.content;
          setImportedBox4(bundle.box4);
          updateConfig(nextContent);
          await loadCompanionFiles(bridge, nextContent, bundle.box4, bundle.files);
          notify(`已从 ${file.name} 提取 ${bundle.primaryConfig} 到草稿区（含伴生规则集/订阅快照预览，确认无误再点保存）`);
        }
        return;
      }

      const text = await file.text();
      const conv = convertExternalConfigToSingBox(text, file.name);
      if (conv.kind === 'invalid') {
        notify(conv.error || `无法识别 ${file.name} 的配置格式`, false);
        return;
      }
      updateConfig(conv.content);
      if (conv.kind === 'converted') {
        notify(`已将 ${file.name}（${conv.format}，共 ${conv.nodeCount} 个节点）自动转换为 sing-box 标准配置草稿`);
      } else {
        notify(`已载入 ${file.name} 到草稿区（可检查 Diff 后保存）`);
      }
    } catch (e: any) {
      notify(`导入失败: ${e?.message || e}`, false);
    }
  }, [bridge, loadCompanionFiles, loadWorkspace, notify, updateConfig]);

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
      const pKey = analysis.providerFieldKey;
      const prov = (analysis.parsed?.[pKey] || []).find((p: any) => String(p?.path || '').replace(/^\.\//, '') === relPath);
      const tag = prov?.tag || 'R2';
      setProviderFiles((prev) => ({ ...prev, [tag]: parseProviderFile(text) }));
      notify(`已保存 ${relPath}（共 ${outbounds.length} 个节点）`);
    } else {
      notify(res.error || `保存 ${relPath} 失败`, false);
    }
  };

  const handleQuickFix = async (fix: NonNullable<LintIssue['fixable']>) => {
    switch (fix) {
      case 'remove-shadow-route':
        updateConfig((prev) => fixShadowedRouteFinal(prev));
        notify('已移除遮蔽 route.final 的无条件规则（请检查 Diff 后保存）');
        break;
      case 'enable-anticheat':
        updateConfig((prev) => applyAntiCheatShield(prev));
        notify('已关闭 strict_route 与 find_process 开启反作弊护盾');
        break;
      case 'sync-box4-inbound':
        if (activeBox4) {
          updateConfig((prev) => syncBox4Inbound(prev, activeBox4));
          notify('已按 box4 配置对齐入站与端口');
        }
        break;
      case 'fix-fakeip-order':
        updateConfig((prev) => fixFakeipRouteOrder(prev));
        notify('已将 FakeIP 路由规则下移至国内直连规则之后，避免抢跑截胡国内嗅探流量');
        break;
      case 'hoist-ads-reject':
        updateConfig((prev) => hoistAdsRejectRule(prev));
        notify('已将广告拦截规则上移至主分流规则前方');
        break;
      case 'add-urltest-exclude':
        updateConfig((prev) => addUrltestExclude(prev));
        notify('已为全局自动测速组补齐官网/到期/剩余流量节点排除正则');
        break;
      case 'lock-api-loopback':
        updateConfig((prev) => lockApiToLoopback(prev));
        notify('已将免密 Clash API / 原生控制面板收敛绑定至本机 127.0.0.1');
        break;
      case 'prefer-alidns-cn':
        updateConfig((prev) => preferAlidnsForCn(prev));
        notify('已将国内 cn 规则集 DNS 切换至 alidns-quic 规避 doh.pub 429 限流');
        break;
      case 'modernize-114':
        updateConfig((prev) => modernizeConfig114(prev));
        notify('已自动迁移 1.11–1.14 废弃字段（sniff action / store_dns 等）');
        break;
      case 'fix-dns-proxy-front':
        updateConfig((prev) => fixDnsProxyFrontOrder(prev));
        notify('已在国内 cn DNS 规则前前置代理规则集 FakeIP/远端解析，消除双栖域名跨国折返死锁');
        break;
      case 'remove-dead-route-options':
        updateConfig((prev) => removeDeadRouteOptions(prev));
        notify('已移除路由表末尾无效的 route-options 规则');
        break;
      case 'add-ebpf-cnip-bypass':
        updateConfig((prev) => addEbpfCnipBypass(prev));
        notify('已为 ebpf-in 开启 local.bypass_rule_set: ["cnip"] 内核级国内双栈直通');
        break;
      case 'hoist-direct-before-ads':
        updateConfig((prev) => hoistDirectBeforeAds(prev));
        notify('已将本地 direct 强制直连白名单移至广告拦截规则之前，防止误杀微信/QQ HTTPDNS');
        break;
      case 'set-box4-core-mode':
        if (env?.box4 && bridge?.updateBox4Settings) {
          const r = await bridge.updateBox4Settings({ PROXY_MODE: 3 });
          if (r.ok) {
            await loadWorkspace(bridge, true);
            notify(r.message || '已停用残余 TPROXY 链并将 tproxy.conf 切换为 PROXY_MODE=3 (Core 模式)');
          } else {
            notify(r.error || '更新 tproxy.conf 失败', false);
          }
        } else if (importedBox4) {
          setImportedBox4({
            ...importedBox4,
            proxyMethod: 'CORE',
            rawProxyModeNum: 3,
            raw: { ...importedBox4.raw, PROXY_MODE: '3' }
          });
          notify('已在导入的虚拟 box4 上下文中切换为 PROXY_MODE=3 (Core 模式)');
        }
        break;
    }
  };

  const handleRestoreBackup = async (name: string) => {
    if (!bridge) return;
    try {
      const content = await bridge.readBackup(name);
      updateConfig(content);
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
    <div
      className="app-shell"
      onDragEnter={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          dragDepthRef.current++;
          setDraggingFile(true);
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setDraggingFile(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepthRef.current = 0;
        setDraggingFile(false);
        const f = e.dataTransfer.files?.[0];
        if (f) void handleUniversalImport(f);
      }}
    >
      {draggingFile && (
        <div className="dropzone-overlay">
          <div>📂 松开鼠标即可导入配置或压缩包</div>
          <div className="muted">支持 sing-box JSONC / Clash·Mihomo YAML / Xray / SIP008 / Base64 / 分享链接 / box.zip</div>
        </div>
      )}

      <header className="topbar">
        <div className="topbar-brand">
          <span className="topbar-logo">SB</span>
          <span className="topbar-title">{lang === 'en' ? 'sing-box Config Editor' : 'sing-box 配置修改器'}</span>
          <span className="badge badge-muted mono">v1.7.1</span>
          <span className={`badge ${env?.adapter === 'ksu' ? 'badge-purple' : env?.adapter === 'http' ? 'badge-sky' : 'badge-amber'}`}>
            {envLabel}
          </span>
        </div>
        <div className="topbar-actions">
          <select
            className="select mono topbar-select"
            title="切换当前工作目录下的配置文件"
            value={activeConfigFile}
            disabled={loading}
            onChange={(e) => void handleSwitchConfigFile(e.target.value)}
          >
            {configFiles.map((cf) => (
              <option key={cf} value={cf}>{cf}</option>
            ))}
          </select>
          <button className="btn btn-sm" title="Undo (Ctrl+Z)" disabled={undoStack.length === 0} onClick={handleUndo}>
            ↶
          </button>
          <button className="btn btn-sm" title="Redo (Ctrl+Y)" disabled={redoStack.length === 0} onClick={handleRedo}>
            ↷
          </button>
          <button className="btn btn-sm" title="Save As" disabled={loading || saving} onClick={() => void handleSaveAsNewConfig()}>
            {lang === 'en' ? 'Save As' : '另存'}
          </button>
          <button className="btn btn-sm" title="Import JSONC / Clash / Xray / SIP008 / Base64 / URI / box.zip" disabled={loading} onClick={() => topImportRef.current?.click()}>
            {lang === 'en' ? 'Import' : '导入'}
          </button>
          <input
            ref={topImportRef}
            type="file"
            accept=".json,.jsonc,.yaml,.yml,.txt,.conf,.zip"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleUniversalImport(f);
              e.target.value = '';
            }}
          />
          <button
            className="btn btn-sm mono"
            title="切换中英导航 / Switch Language"
            onClick={() => setLang((l) => { const nx = l === 'zh' ? 'en' : 'zh'; localStorage.setItem('sb_lang', nx); return nx; })}
          >
            {lang === 'zh' ? 'EN' : '中'}
          </button>
          <button className="btn btn-sm" title="切换深浅主题" onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}>
            {theme === 'dark' ? '☀️' : '🌙'}
          </button>
          {isDirty && <span className="badge badge-amber">{lang === 'en' ? 'Unsaved' : '未保存'}</span>}
          <button className="btn btn-sm" disabled={checking || loading} onClick={() => void handleRunCheck()}>
            {checking ? (lang === 'en' ? 'Checking…' : '预检…') : (lang === 'en' ? 'Check' : '预检')}
          </button>
          <button className="btn btn-sm btn-primary" disabled={saving || loading || !isDirty} onClick={() => void handleSaveConfig()}>
            {saving ? (lang === 'en' ? 'Saving…' : '保存…') : (lang === 'en' ? 'Save' : '保存')}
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
              <span className="nav-icon">{t.icon}</span>
              <span>{lang === 'en' ? t.labelEn : t.label}</span>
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
            <Suspense fallback={<div className="card"><div className="muted">正在加载模块视图…</div></div>}>
              {tab === 'overview' && (
                <OverviewTab
                  bridge={bridge}
                  env={env}
                  activeBox4={activeBox4}
                  activeConfigFile={activeConfigFile}
                  rawConfig={rawConfig}
                  analysis={analysis}
                  onRefreshEnv={() => loadWorkspace(bridge, true)}
                  onProfileActivated={(content) => {
                    setSavedConfig(content);
                    setRawConfigState(content);
                    setUndoStack([]);
                    setRedoStack([]);
                    void loadWorkspace(bridge, true);
                  }}
                  onQuickFix={(f) => void handleQuickFix(f)}
                  onImportFile={handleUniversalImport}
                  onNavigateTab={setTab}
                  onNotify={notify}
                />
              )}
              {tab === 'rules' && (
                <RulesTab
                  rawConfig={rawConfig}
                  analysis={analysis}
                  localRuleSets={localRuleSets}
                  onSaveLocalRuleSet={handleSaveLocalRuleSet}
                  onUpdateConfig={updateConfig}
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
                  onUpdateConfig={updateConfig}
                  onSaveLocalProvider={handleSaveLocalProvider}
                  onNotify={notify}
                />
              )}
              {tab === 'features' && (
                <FeaturesTab
                  bridge={bridge}
                  rawConfig={rawConfig}
                  env={env}
                  activeBox4={activeBox4}
                  analysis={analysis}
                  onRefreshEnv={() => loadWorkspace(bridge, true)}
                  onUpdateConfig={updateConfig}
                  onNotify={notify}
                />
              )}
              {tab === 'code' && (
                <CodeTab
                  activeConfigFile={activeConfigFile}
                  savedConfig={savedConfig}
                  rawConfig={rawConfig}
                  analysis={analysis}
                  checkResult={checkResult}
                  checking={checking}
                  backups={backups}
                  onUpdateConfig={updateConfig}
                  onResetDraft={() => { updateConfig(savedConfig); notify('已恢复到磁盘已保存版本'); }}
                  onRunCheck={handleRunCheck}
                  onImportFile={handleUniversalImport}
                  onLoadBackups={async () => setBackups(await bridge.listBackups())}
                  onRestoreBackup={handleRestoreBackup}
                  onNotify={notify}
                />
              )}
            </Suspense>
          )}
        </main>
      </div>

      <nav className="bottom-nav">
        {TABS.map((t) => (
          <button key={t.id} className={`nav-btn ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>
            <span className="nav-icon">{t.icon}</span>
            <span>{lang === 'en' ? t.labelEn : t.label}</span>
            {t.id === 'overview' && errCount > 0 && <span className="nav-badge">{errCount}</span>}
          </button>
        ))}
      </nav>
    </div>
  );
};
