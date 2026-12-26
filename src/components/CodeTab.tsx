import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown, ChevronUp, Download, FileCode2, GitCompare, History,
  RefreshCw, RotateCcw, ShieldCheck, Upload
} from 'lucide-react';
import { normalizeUtf8Lf } from '../core/jsonc';
import { editorKeyAction, indentSelection, parseLine } from './codeEditorOps';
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
  isMainBackup: (name: string) => boolean;
  onUpdateConfig: (nextRaw: string) => void;
  onResetDraft: () => void;
  onRunCheck: () => Promise<void>;
  onImportFile: (file: File) => Promise<void>;
  onLoadBackups: () => Promise<void>;
  onRestoreBackup: (name: string) => Promise<void>;
  onNotify: (msg: string, ok?: boolean) => void;
}

const LINE_HEIGHT_PX = 19;

export const CodeTab: React.FC<Props> = ({
  activeConfigFile,
  savedConfig,
  rawConfig,
  analysis,
  checkResult,
  checking,
  backups,
  isMainBackup,
  onUpdateConfig,
  onResetDraft,
  onRunCheck,
  onImportFile,
  onLoadBackups,
  onRestoreBackup,
  onNotify
}) => {
  const [view, setView] = useState<'edit' | 'diff'>('edit');
  const [searchQuery, setSearchQuery] = useState('');
  const [matchCursor, setMatchCursor] = useState(-1);
  const [jumpLineInput, setJumpLineInput] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const pendingSelection = useRef<[number, number] | null>(null);
  const allowNativeTab = useRef(false);

  const text = useMemo(() => normalizeUtf8Lf(rawConfig), [rawConfig]);
  const jumpLine = parseLine(jumpLineInput);
  const isDirty = savedConfig !== rawConfig;
  const diffLines = useMemo(() => (view === 'diff' ? computeLineDiff(savedConfig, rawConfig, 3) : []), [view, savedConfig, rawConfig]);
  const lineCount = useMemo(() => text.split('\n').length, [text]);
  const gutterText = useMemo(() => Array.from({ length: lineCount }, (_, i) => i + 1).join('\n'), [lineCount]);

  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [] as number[];
    const low = text.toLowerCase();
    const out: number[] = [];
    let pos = 0;
    while (pos < low.length) {
      const hit = low.indexOf(q, pos);
      if (hit === -1) break;
      out.push(hit);
      pos = hit + Math.max(1, q.length);
      if (out.length >= 500) break;
    }
    return out;
  }, [text, searchQuery]);

  const selectRange = (start: number, end: number) => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(start, end);
    const lineNum = text.slice(0, start).split('\n').length;
    el.scrollTop = Math.max(0, (lineNum - 5) * LINE_HEIGHT_PX);
    if (gutterRef.current) gutterRef.current.scrollTop = el.scrollTop;
  };

  // Only a jump from the diff view needs to wait for the textarea to mount.
  useLayoutEffect(() => {
    if (view !== 'edit' || !pendingSelection.current) return;
    const range = pendingSelection.current;
    pendingSelection.current = null;
    selectRange(...range);
  }, [view]);

  const focusOffsetRange = (start: number, end: number) => {
    if (editorRef.current) return selectRange(start, end);
    pendingSelection.current = [start, end];
    setView('edit');
  };

  const jumpToLine = (targetLine: number) => {
    if (!Number.isSafeInteger(targetLine) || targetLine <= 0) return;
    const lines = text.split('\n');
    const clamped = Math.max(1, Math.min(targetLine, lines.length));
    let offset = 0;
    for (let i = 0; i < clamped - 1; i++) {
      offset += lines[i].length + 1;
    }
    focusOffsetRange(offset, offset + lines[clamped - 1].length);
  };

  const stepSearch = (delta: number) => {
    if (searchMatches.length === 0) return;
    const nextIdx = matchCursor < 0
      ? (delta > 0 ? 0 : searchMatches.length - 1)
      : (matchCursor + delta + searchMatches.length) % searchMatches.length;
    setMatchCursor(nextIdx);
    const start = searchMatches[nextIdx];
    focusOffsetRange(start, start + searchQuery.trim().length);
  };

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const action = editorKeyAction(e.key, allowNativeTab.current);
    if (action === 'release') allowNativeTab.current = true;
    if (action === 'leave') allowNativeTab.current = false;
    if (action !== 'indent') return;
    e.preventDefault();
    const el = e.currentTarget;
    const next = indentSelection(el.value, el.selectionStart, el.selectionEnd, e.shiftKey);
    if (next.text === el.value) return;
    const direction = el.selectionDirection;
    onUpdateConfig(next.text);
    queueMicrotask(() => {
      if (el.isConnected && el.value === next.text) el.setSelectionRange(next.start, next.end, direction);
    });
  };

  const handleExport = () => {
    const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeConfigFile.split(/[/\\]/).pop() || 'config.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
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
            <h2 className="card-title mono">
              <FileCode2 className="ico" strokeWidth={1.75} />
              {activeConfigFile}（无损 JSONC）
            </h2>
            {!analysis.parsed && !analysis.syntaxErrors.length ? (
              <span className="badge badge-rose">需要有效的 JSONC 对象</span>
            ) : analysis.syntaxErrors.length === 0 ? (
              <span className="badge badge-emerald">语法正常 · {lineCount} 行</span>
            ) : (
              <span className="badge badge-rose">{analysis.syntaxErrors.length} 处语法错误</span>
            )}
          </div>
          <div className="segmented">
            <button className={view === 'edit' ? 'active' : ''} aria-pressed={view === 'edit'} onClick={() => setView('edit')}>
              <FileCode2 className="ico-sm" strokeWidth={1.75} />
              编辑源码
            </button>
            <button className={view === 'diff' ? 'active' : ''} aria-pressed={view === 'diff'} onClick={() => setView('diff')}>
              <GitCompare className="ico-sm" strokeWidth={1.75} />
              变更 Diff
            </button>
          </div>
        </div>

        <div className="row-between">
          <div className="row">
            <button className="btn btn-sm btn-primary" disabled={checking} onClick={() => void onRunCheck()}>
              <ShieldCheck className="ico-sm" strokeWidth={1.75} />
              {checking ? '预检中…' : '运行 sing-box check'}
            </button>
            <button className="btn btn-sm" disabled={!isDirty} onClick={onResetDraft}>
              <RotateCcw className="ico-sm" strokeWidth={1.75} />
              撤销未保存改动
            </button>
            <button className="btn btn-sm" title="支持 sing-box JSONC / Clash / Xray / SIP008 / Base64 / 分享链接 / box.zip" onClick={() => fileInputRef.current?.click()}>
              <Upload className="ico-sm" strokeWidth={1.75} />
              导入配置
            </button>
            <button className="btn btn-sm" onClick={handleExport}>
              <Download className="ico-sm" strokeWidth={1.75} />
              导出 {activeConfigFile}
            </button>
            <input aria-label="导入配置文件"
              ref={fileInputRef}
              type="file"
              accept=".json,.jsonc,.yaml,.yml,.txt,.conf,.zip"
              style={{ display: 'none' }}
              onChange={handleImportChange}
            />
          </div>

          {view === 'edit' && (
            <div className="row">
              <input aria-label="搜索源码关键词"
                className="input mono"
                style={{ width: 165, padding: '4px 9px' }}
                placeholder="搜索源码关键词…"
                value={searchQuery}
                onChange={(e) => { setSearchQuery(e.target.value); setMatchCursor(-1); }}
                onKeyDown={(e) => { if (e.key === 'Enter') stepSearch(e.shiftKey ? -1 : 1); }}
              />
              {searchQuery.trim() && (
                <>
                  <span className="badge badge-muted mono">
                    {searchMatches.length ? `${Math.min(matchCursor + 1, searchMatches.length)}/${searchMatches.length}` : '0'}
                  </span>
                  <button className="btn btn-xs" aria-label="↑" disabled={!searchMatches.length} onClick={() => stepSearch(-1)}>
                    <ChevronUp className="ico-sm" strokeWidth={1.75} />
                  </button>
                  <button className="btn btn-xs" aria-label="↓" disabled={!searchMatches.length} onClick={() => stepSearch(1)}>
                    <ChevronDown className="ico-sm" strokeWidth={1.75} />
                  </button>
                </>
              )}
              <input aria-label="跳转行号"
                type="text" inputMode="numeric" aria-invalid={!!jumpLineInput && !jumpLine}
                className="input mono"
                style={{ width: 84, padding: '4px 8px' }}
                placeholder="行号"
                value={jumpLineInput}
                onChange={(e) => setJumpLineInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && jumpLine) jumpToLine(jumpLine);
                }}
              />
              <button
                className="btn btn-xs"
                disabled={!jumpLine}
                onClick={() => jumpLine && jumpToLine(jumpLine)}
              >
                跳行
              </button>
            </div>
          )}
        </div>

        {analysis.syntaxErrors.length > 0 && (
          <div className="issue-item issue-error">
            {analysis.syntaxErrors.map((e, i) => (
              <div key={i} className="row-between">
                <span className="mono">第 {e.line} 行 第 {e.col} 列：{e.message}</span>
                <button className="btn btn-xs" onClick={() => jumpToLine(e.line)}>点击定位</button>
              </div>
            ))}
          </div>
        )}

        {checkResult && (
          <div className={`issue-item ${checkResult.skipped || checkResult.ok ? 'issue-info' : 'issue-error'}`}>
            <strong>{checkResult.skipped ? '已跳过 sing-box check' : checkResult.ok ? 'sing-box check 通过' : 'sing-box check 报错'}</strong>
            <div className="terminal" style={{ maxHeight: 160 }}>{checkResult.output}</div>
          </div>
        )}

        {view === 'edit' ? (
          <div className="code-editor-wrap">
            <div ref={gutterRef} className="code-gutter" aria-hidden="true">
              {gutterText}
            </div>
            <span id="code-editor-keyboard-hint" className="sr-only">按 Escape 后，再按 Tab 或 Shift+Tab 可离开编辑器。</span>
            <textarea aria-label="配置源码"
              ref={editorRef}
              aria-describedby="code-editor-keyboard-hint"
              className="code-editor-area"
              spellCheck={false}
              value={text}
              onKeyDown={handleEditorKeyDown}
              onBlur={() => { allowNativeTab.current = false; }}
              onScroll={(e) => {
                if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop;
              }}
              onChange={(e) => onUpdateConfig(e.target.value)}
            />
          </div>
        ) : (
          <div className="diff-view">
            {diffLines.length === 0 ? (
              <div style={{ padding: 14 }} className="muted">当前草稿与磁盘已保存版本完全一致。</div>
            ) : (
              diffLines.map((line, i) => (
                line.kind === 'hunk' ? (
                  <div key={i} className="diff-row diff-hunk">
                    <span className="diff-num" />
                    <span className="diff-num" />
                    <span />
                    <span>{line.text}</span>
                  </div>
                ) : (
                  <div key={i} className={`diff-row diff-${line.kind}`}>
                    <span className="diff-num">{line.oldLine ?? ''}</span>
                    <span className="diff-num">{line.newLine ?? ''}</span>
                    <span>{line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}</span>
                    <span>{line.text}</span>
                  </div>
                )
              ))
            )}
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <History className="ico" strokeWidth={1.75} />
            自动备份快照（.editor-backups）
          </h2>
          <button className="btn btn-sm" onClick={() => void onLoadBackups()}>
            <RefreshCw className="ico-sm" strokeWidth={1.75} />
            刷新备份列表
          </button>
        </div>
        {backups.length === 0 ? (
          <div className="muted">每次保存配置前都会自动在此创建备份；点击右上角可刷新列表。</div>
        ) : (
          <div className="grid-2">
            {backups.map((b) => {
              const isCompanion = !isMainBackup(b.name);
              return (
                <div key={b.name} className="stat-box">
                  <div className="row-between">
                    <div className="row" style={{ minWidth: 0 }}>
                      <span className="mono" style={{ wordBreak: 'break-all' }}>{b.name}</span>
                      <span className={`badge ${isCompanion ? 'badge-muted' : 'badge-sky'}`}>
                        {isCompanion ? '伴生规则备份或未知来源' : '主配置备份'}
                      </span>
                    </div>
                    <button className="btn btn-sm" onClick={() => void onRestoreBackup(b.name)}>载入草稿</button>
                  </div>
                  <span className="muted">{(b.bytes / 1024).toFixed(1)} KB</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
};
