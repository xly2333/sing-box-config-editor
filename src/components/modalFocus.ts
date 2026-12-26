import { useLayoutEffect, useRef } from 'react';

const focusable = 'input:not(:disabled),textarea:not(:disabled),select:not(:disabled),button:not(:disabled),[tabindex="0"]';

export function useModalFocus(label: string, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useLayoutEffect(() => { close.current = onClose; }, [onClose]);
  useLayoutEffect(() => {
    const box = ref.current!;
    const previous = document.activeElement;
    const hidden: HTMLElement[] = [];
    let layer = box.parentElement;
    while (layer && layer !== document.body) {
      for (const el of Array.from(layer.parentElement?.children ?? [])) {
        if (el !== layer && el instanceof HTMLElement && !el.inert) {
          el.inert = true;
          hidden.push(el);
        }
      }
      layer = layer.parentElement;
    }
    (box.querySelector<HTMLElement>('input:not(:disabled),textarea:not(:disabled),select:not(:disabled)') ?? box).focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close.current();
      } else if (e.key === 'Tab') {
        const items = Array.from(box.querySelectorAll<HTMLElement>(focusable))
          .filter(el => el.tabIndex >= 0 && el.getClientRects().length);
        const idx = items.indexOf(document.activeElement as HTMLElement);
        if (idx < 0 || idx === (e.shiftKey ? 0 : items.length - 1)) {
          e.preventDefault();
          (items[e.shiftKey ? items.length - 1 : 0] ?? box).focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      hidden.forEach(el => { el.inert = false; });
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return { ref, role: 'dialog', 'aria-modal': true, 'aria-label': label, tabIndex: -1 } as const;
}
