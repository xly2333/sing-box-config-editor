import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

interface ConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface PromptOptions {
  title: string;
  message?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

interface DialogContextValue {
  confirm: (opts: ConfirmOptions | string) => Promise<boolean>;
  prompt: (opts: PromptOptions | string, defaultValue?: string) => Promise<string | null>;
}

const DialogContext = createContext<DialogContextValue | null>(null);

export function useDialog(): DialogContextValue {
  const ctx = useContext(DialogContext);
  if (!ctx) {
    return {
      confirm: async (opts) => window.confirm(typeof opts === 'string' ? opts : opts.message),
      prompt: async (opts, def) => window.prompt(typeof opts === 'string' ? opts : opts.title, typeof opts === 'string' ? def : opts.defaultValue)
    };
  }
  return ctx;
}

type ActiveModal =
  | { kind: 'confirm'; opts: ConfirmOptions; resolve: (val: boolean) => void }
  | { kind: 'prompt'; opts: PromptOptions; resolve: (val: string | null) => void };

export const DialogProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [modal, setModal] = useState<ActiveModal | null>(null);
  const [inputVal, setInputVal] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  const confirm = useCallback((raw: ConfirmOptions | string): Promise<boolean> => {
    const opts: ConfirmOptions = typeof raw === 'string' ? { message: raw } : raw;
    return new Promise<boolean>((resolve) => {
      setModal((prev) => {
        if (prev) {
          if (prev.kind === 'confirm') prev.resolve(false);
          else prev.resolve(null);
        }
        return { kind: 'confirm', opts, resolve };
      });
    });
  }, []);

  const prompt = useCallback((raw: PromptOptions | string, defaultValue = ''): Promise<string | null> => {
    const opts: PromptOptions = typeof raw === 'string' ? { title: raw, defaultValue } : raw;
    setInputVal(opts.defaultValue ?? '');
    return new Promise<string | null>((resolve) => {
      setModal((prev) => {
        if (prev) {
          if (prev.kind === 'confirm') prev.resolve(false);
          else prev.resolve(null);
        }
        return { kind: 'prompt', opts, resolve };
      });
    });
  }, []);

  useEffect(() => {
    if (!modal) return;
    if (modal.kind === 'prompt') {
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (modal.kind === 'confirm') modal.resolve(false);
        else modal.resolve(null);
        setModal(null);
      } else if (e.key === 'Enter' && modal.kind === 'confirm' && !modal.opts.danger) {
        const activeTag = (document.activeElement as HTMLElement | null)?.tagName;
        if (activeTag === 'BUTTON') return;
        e.preventDefault();
        modal.resolve(true);
        setModal(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal]);

  const ctxValue = useMemo(() => ({ confirm, prompt }), [confirm, prompt]);

  const closeConfirm = (result: boolean) => {
    if (modal?.kind === 'confirm') modal.resolve(result);
    setModal(null);
  };

  const closePrompt = (submit: boolean) => {
    if (modal?.kind === 'prompt') {
      modal.resolve(submit ? inputVal : null);
    }
    setModal(null);
  };

  return (
    <DialogContext.Provider value={ctxValue}>
      {children}
      {modal && (
        <div
          className="modal-mask"
          onClick={() => (modal.kind === 'confirm' ? closeConfirm(false) : closePrompt(false))}
        >
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="row-between">
              <h3 className="card-title">
                {modal.kind === 'confirm' ? (modal.opts.title || '操作确认') : modal.opts.title}
              </h3>
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => (modal.kind === 'confirm' ? closeConfirm(false) : closePrompt(false))}
              >
                ✕
              </button>
            </div>

            {modal.kind === 'confirm' ? (
              <div style={{ whiteSpace: 'pre-line', color: 'var(--text)' }}>
                {modal.opts.message}
              </div>
            ) : (
              <div className="field">
                {modal.opts.message && <label>{modal.opts.message}</label>}
                <input
                  ref={inputRef}
                  className="input mono"
                  placeholder={modal.opts.placeholder || ''}
                  value={inputVal}
                  onChange={(e) => setInputVal(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      closePrompt(true);
                    }
                  }}
                />
              </div>
            )}

            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => (modal.kind === 'confirm' ? closeConfirm(false) : closePrompt(false))}
              >
                {modal.opts.cancelLabel || '取消'}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${modal.kind === 'confirm' && modal.opts.danger ? 'btn-danger-solid' : 'btn-primary'}`}
                onClick={() => (modal.kind === 'confirm' ? closeConfirm(true) : closePrompt(true))}
              >
                {modal.opts.confirmLabel || '确定'}
              </button>
            </div>
          </div>
        </div>
      )}
    </DialogContext.Provider>
  );
};
