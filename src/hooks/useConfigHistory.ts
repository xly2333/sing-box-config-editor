import { useCallback, useEffect, useRef, useState } from 'react';

const MAX_HISTORY = 35;

export function useConfigHistory(opts: {
  saving: boolean;
  loading: boolean;
  onSaveShortcut: () => void;
}) {
  const [savedConfig, setSavedConfig] = useState('');
  const [history, setHistory] = useState<{ raw: string; undo: string[]; redo: string[] }>({
    raw: '',
    undo: [],
    redo: []
  });

  const rawConfig = history.raw;
  const isDirty = savedConfig !== rawConfig;
  const isDirtyRef = useRef(false);
  isDirtyRef.current = isDirty;

  const resetHistory = useCallback((nextRaw: string) => {
    setHistory({ raw: nextRaw, undo: [], redo: [] });
  }, []);

  const updateConfig = useCallback((updater: string | ((prev: string) => string)) => {
    setHistory((h) => {
      const next = typeof updater === 'function' ? updater(h.raw) : updater;
      if (next === h.raw) return h;
      return {
        raw: next,
        undo: [...h.undo.slice(-(MAX_HISTORY - 1)), h.raw],
        redo: []
      };
    });
  }, []);

  const handleUndo = useCallback(() => {
    setHistory((h) => {
      if (h.undo.length === 0) return h;
      return {
        raw: h.undo[h.undo.length - 1],
        undo: h.undo.slice(0, -1),
        redo: [...h.redo.slice(-(MAX_HISTORY - 1)), h.raw]
      };
    });
  }, []);

  const handleRedo = useCallback(() => {
    setHistory((h) => {
      if (h.redo.length === 0) return h;
      return {
        raw: h.redo[h.redo.length - 1],
        undo: [...h.undo.slice(-(MAX_HISTORY - 1)), h.raw],
        redo: h.redo.slice(0, -1)
      };
    });
  }, []);

  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty]);

  const actionsRef = useRef({ save: () => {}, undo: () => {}, redo: () => {} });
  actionsRef.current = {
    save: () => { if (isDirty && !opts.saving && !opts.loading) opts.onSaveShortcut(); },
    undo: handleUndo,
    redo: handleRedo
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('.modal-mask')) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA';
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        actionsRef.current.save();
      } else if (!inInput && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        actionsRef.current.undo();
      } else if (!inInput && (e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
        e.preventDefault();
        actionsRef.current.redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return {
    savedConfig,
    setSavedConfig,
    rawConfig,
    undoCount: history.undo.length,
    redoCount: history.redo.length,
    isDirty,
    isDirtyRef,
    resetHistory,
    updateConfig,
    handleUndo,
    handleRedo
  };
}
