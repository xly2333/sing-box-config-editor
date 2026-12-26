import React, { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { X } from 'lucide-react';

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
  return useContext(DialogContext) ?? { confirm: async () => false, prompt: async () => null };
}

type ActiveModal =
  | { kind: 'confirm'; opts: ConfirmOptions; resolve: (val: boolean) => void }
  | { kind: 'prompt'; opts: PromptOptions; resolve: (val: string | null) => void };

export const DialogProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [modal, setModal] = useState<ActiveModal | null>(null);
  const [inputVal, setInputVal] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  const pending = useRef<ActiveModal | null>(null);
  const mounted = useRef(true);
  const previous = useRef<HTMLElement | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const title = useId();

  const settle = useCallback((value: string | boolean | null) => {
    const active = pending.current;
    pending.current = null;
    if (active?.kind === 'confirm') active.resolve(value === true);
    else active?.resolve(typeof value === 'string' ? value : null);
  }, []);

  const open = useCallback((next: ActiveModal) => {
    if (!pending.current && !previous.current && document.activeElement instanceof HTMLElement) {
      previous.current = document.activeElement;
    }
    settle(null);
    pending.current = next;
    if (!mounted.current) return settle(null);
    setInputVal(next.kind === 'prompt' ? next.opts.defaultValue ?? '' : '');
    setModal(next);
  }, [settle]);

  const ctxValue = useMemo<DialogContextValue>(() => ({
    confirm: raw => new Promise(resolve => open({
      kind: 'confirm', opts: typeof raw === 'string' ? { message: raw } : raw, resolve
    })),
    prompt: (raw, defaultValue) => new Promise(resolve => open({
      kind: 'prompt', opts: typeof raw === 'string' ? { title: raw, defaultValue } : raw, resolve
    }))
  }), [open]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      settle(null);
      previous.current?.focus();
      previous.current = null;
    };
  }, [settle]);

  const danger = modal?.kind === 'confirm' && modal.opts.danger;
  useLayoutEffect(() => {
    const panel = box.current;
    if (!modal || !panel) {
      if (!pending.current) {
        previous.current?.focus();
        previous.current = null;
      }
      return;
    }
    const first = inputRef.current ?? panel.querySelector<HTMLElement>(danger ? '.cancel' : '.btn-primary')!;
    first.focus();
    inputRef.current?.select();
    const contain = (e: FocusEvent) => {
      if (!panel.contains(e.target as Node)) first.focus();
    };
    document.addEventListener('focusin', contain);
    return () => document.removeEventListener('focusin', contain);
  }, [modal, danger]);

  const close = (submit = false) => {
    if (pending.current !== modal) return;
    settle(submit ? modal?.kind === 'prompt' ? inputVal : true : null);
    setModal(null);
  };

  const capture = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Enter' && (danger || e.target === inputRef.current)) {
      e.preventDefault();
      e.stopPropagation();
      if (!danger) close(true);
    } else if (e.key === 'Tab') {
      const controls = Array.from(box.current!.querySelectorAll<HTMLElement>('button,input'));
      const i = controls.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      controls[(i + (e.shiftKey ? -1 : 1) + controls.length) % controls.length].focus();
    }
  };

  return (
    <DialogContext.Provider value={ctxValue}>
      {children}
      {modal && (
        <div className="modal-mask" onClick={() => close()} onKeyDownCapture={capture}>
          <div className="modal-box" ref={box} role="dialog" aria-modal="true" aria-labelledby={title}
            onClick={e => e.stopPropagation()}>
            <div className="row-between">
              <h3 id={title} className="card-title">{modal.opts.title || '操作确认'}</h3>
              <button type="button" className="btn btn-xs" aria-label="关闭" onClick={() => close()}>
                <X className="ico-sm" strokeWidth={1.75} />
              </button>
            </div>
            {modal.opts.message && <div style={{ whiteSpace: 'pre-line' }}>{modal.opts.message}</div>}
            {modal.kind === 'prompt' && (
              <input ref={inputRef} className="input mono" aria-labelledby={title}
                placeholder={modal.opts.placeholder} value={inputVal} onChange={e => setInputVal(e.target.value)} />
            )}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-sm cancel" onClick={() => close()}>
                {modal.opts.cancelLabel || '取消'}
              </button>
              <button type="button" className={`btn btn-sm ${danger ? 'btn-danger-solid' : 'btn-primary'}`}
                onClick={() => close(true)}>
                {modal.opts.confirmLabel || '确定'}
              </button>
            </div>
          </div>
        </div>
      )}
    </DialogContext.Provider>
  );
};
