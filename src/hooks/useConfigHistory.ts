import { useCallback, useEffect, useRef, useState } from 'react';

const MAX_HISTORY = 35;

export function useConfigHistory(opts: {
  saving: boolean;
  loading: boolean;
  onSaveShortcut: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
}) {
  const [history, setHistory] = useState({
    savedConfig: '', raw: '', undo: [] as string[], redo: [] as string[], revision: 0
  });
  const { savedConfig, raw: rawConfig, revision } = history;
  const isDirty = savedConfig !== rawConfig;
  const isDirtyRef = useRef(false);
  isDirtyRef.current = isDirty;

  const setSavedConfig = useCallback((next: string | ((prev: string) => string), expectedRevision?: number) => {
    setHistory(h => {
      if (expectedRevision !== undefined && h.revision !== expectedRevision) return h;
      const savedConfig = typeof next === 'function' ? next(h.savedConfig) : next;
      return savedConfig === h.savedConfig ? h : { ...h, savedConfig, revision: h.revision + 1 };
    });
  }, []);

  // Capture revision before awaiting a refresh. A guarded reset commits the baseline
  // and the draft together, even if an edit was queued in the same React batch.
  const resetHistory = useCallback((nextRaw: string, expectedRevision?: number) => {
    setHistory(h => {
      if (expectedRevision !== undefined && h.revision !== expectedRevision) return h;
      return {
        raw: nextRaw, savedConfig: expectedRevision === undefined ? h.savedConfig : nextRaw,
        undo: [], redo: [], revision: h.revision + 1
      };
    });
  }, []);

  const updateConfig = useCallback((updater: string | ((prev: string) => string)) => {
    setHistory((h) => {
      const next = typeof updater === 'function' ? updater(h.raw) : updater;
      if (next === h.raw) return h;
      return {
        ...h, revision: h.revision + 1,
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
        ...h, revision: h.revision + 1,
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
        ...h, revision: h.revision + 1,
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
    undo: opts.onUndo ?? handleUndo,
    redo: opts.onRedo ?? handleRedo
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
    revision,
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
