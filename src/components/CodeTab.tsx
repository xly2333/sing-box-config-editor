import React, { useMemo, useRef, useState } from 'react';
import { computeLineDiff } from '../core/diff';
import type { BackupEntry, CheckResult, ConfigAnalysis } from '../core/types';

interface Props {
  activeConfigFile: string;
  savedConfig: string;
  rawConfig: string;
  analysis: ConfigAnalysis;
  checkResult: CheckResult | null;
  checking: boolean;
  backups: BackupEntry[];
  onUpdateConfig: (nextRaw: string) => void;
  onResetDraft: () => void;
  onRunCheck: () => Promise<void>;
  onImportFile: (file: File) => Promise<void>;
  onLoadBackups: () => Promise<void>;
  onRestoreBackup: (name: string) => Promise<void>;
  onNotify: (msg: string, ok?: boolean) => void;
}

export const CodeTab: React.FC<Props> = ({
  activeConfigFile,
  savedConfig,
  rawConfig,
  analysis,
  checkResult,
  checking,
  backups,
  onUpdateConfig,
  onResetDraft,
  onRunCheck,
  onImportFile,
  onLoadBackups,
  onRestoreBackup,
  onNotify
}) => {
  const [view, setView] = useState<'edit' | 'diff'>('edit');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isDirty = savedConfig !== rawConfig;
  const diffLines = useMemo(() => (view === 'diff' ? computeLineDiff(savedConfig, rawConfig, 3) : []), [view, savedConfig, rawConfig]);
  const lineCount = useMemo(() => rawConfig.split('\n').length, [rawConfig]);

  const handleExport = () => {
    const blob = new Blob([rawConfig], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeConfigFile.split(/[/\\]/).pop() || 'config.json';
    a.click();
    URL.revokeObjectURL(url);
    onNotify(`已导出带注释的 ${activeConfigFile}`);
  };

  const handleImportChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) void onImportFile(f);
    e.target.value = '';
  };

  return (
    <>
      <div className="card">
        <div className="card-header">
          <div className="row">
            <h2 className="card-title mono">{activeConfigFile}（无损 JSONC）</h2>
            {analysis.syntaxErrors.length === 0 ? (
              <span className="badge badge-emerald">语法正常 · {lineCount} 行</span>
            ) : (
              <span className="badge badge-rose">{analysis.syntaxErrors.length} 处语法错误</span>
            )}
            {isDirty && <span className="badge badge-amber">有未保存修改</span>}
          </div>
          <div className="segmented">
            <button className={view === 'edit' ? 'active' : ''} onClick={() => setView('edit')}>编辑源码</button>
            <button className={view === 'diff' ? 'active' : ''} onClick={() => setView('diff')}>变更 Diff</button>
          </div>
        </div>

        <div className="row">
          <button className="btn btn-sm btn-primary" disabled={checking} onClick={() => void onRunCheck()}>
            {checking ? '预检中…' : '运行 sing-box check'}
          </button>
          <button className="btn btn-sm" disabled={!isDirty} onClick={onResetDraft}>撤销未保存改动</button>
          <button className="btn btn-sm" onClick={() => fileInputRef.current?.click()}>
            导入配置 / Clash / Xray / box.zip
          </button>
          <button className="btn btn-sm" onClick={handleExport}>导出 {activeConfigFile}</button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.jsonc,.yaml,.yml,.txt,.conf,.zip"
            style={{ display: 'none' }}
            onChange={handleImportChange}
          />
        </div>

        {analysis.syntaxErrors.length > 0 && (
          <div className="issue-item issue-error">
            {analysis.syntaxErrors.map((e, i) => (
              <div key={i} className="mono">第 {e.line} 行 第 {e.col} 列：{e.message}</div>
            ))}
          </div>
        )}

        {checkResult && (
          <div className={`issue-item ${checkResult.ok ? 'issue-info' : 'issue-error'}`}>
            <strong>{checkResult.ok ? '✅ sing-box check 结果' : '❌ sing-box check 报错'}</strong>
            <div className="terminal" style={{ maxHeight: 160 }}>{checkResult.output}</div>
          </div>
        )}

        {view === 'edit' ? (
          <textarea
            className="textarea code-editor"
            spellCheck={false}
            value={rawConfig}
            onChange={(e) => onUpdateConfig(e.target.value)}
          />
        ) : (
          <div className="diff-view">
            {diffLines.length === 0 ? (
              <div style={{ padding: 14 }} className="muted">当前草稿与磁盘已保存版本完全一致。</div>
            ) : (
              diffLines.map((line, i) => (
                <div key={i} className={`diff-row diff-${line.kind}`}>
                  <span className="diff-num">{line.oldLine ?? ''}</span>
                  <span className="diff-num">{line.newLine ?? ''}</span>
                  <span>{line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}</span>
                  <span>{line.text}</span>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">自动备份快照（.editor-backups）</h2>
          <button className="btn btn-sm" onClick={() => void onLoadBackups()}>刷新备份列表</button>
        </div>
        {backups.length === 0 ? (
          <div className="muted">每次保存配置前都会自动在此创建备份；点击右上角可刷新列表。</div>
        ) : (
          <div className="grid-2">
            {backups.map((b) => (
              <div key={b.name} className="stat-box">
                <div className="row-between">
                  <span className="mono" style={{ fontSize: 12.5 }}>{b.name}</span>
                  <button className="btn btn-sm btn-amber" onClick={() => void onRestoreBackup(b.name)}>载入草稿</button>
                </div>
                <span className="muted">{(b.bytes / 1024).toFixed(1)} KB</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
};
