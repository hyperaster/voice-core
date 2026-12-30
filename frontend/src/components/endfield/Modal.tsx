import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useScrollLock } from '../../hooks/useScrollLock';
import { CloseRedButton } from './CloseRedButton';

/** Open modal stack: ESC only dismisses the top-most modal (e.g. a confirm dialog above a config form). */
const modalStack: symbol[] = [];

interface ModalProps {
  open: boolean;
  onClose: () => void;
  kicker?: string;
  title: ReactNode;
  sub?: ReactNode;
  headRight?: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  hideClose?: boolean;
  /** Set false for forms with unsaved edits so an accidental backdrop tap never discards them. */
  dismissOnBackdrop?: boolean;
  /** Override overlay stacking level when mounting dialogs above another modal. */
  zIndexClass?: string;
  children: ReactNode;
}

export function Modal({
  open,
  onClose,
  kicker,
  title,
  sub,
  headRight,
  footer,
  size = 'md',
  hideClose = false,
  dismissOnBackdrop = true,
  zIndexClass = 'z-[280]',
  children,
}: ModalProps) {
  const idRef = useRef<symbol>(Symbol('modal'));
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useScrollLock(open);

  useEffect(() => {
    if (!open) return;
    const id = idRef.current;
    modalStack.push(id);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || hideClose) return;
      if (modalStack[modalStack.length - 1] !== id) return;
      onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      const i = modalStack.indexOf(id);
      if (i >= 0) modalStack.splice(i, 1);
    };
  }, [open, hideClose]);

  if (!open) return null;

  const maxW = {
    sm: 'max-w-[420px]',
    md: 'max-w-[680px]',
    lg: 'max-w-[880px]',
  }[size];

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      data-fp-keep="1"
      onClick={e => {
        if (!hideClose && dismissOnBackdrop && e.target === e.currentTarget) onClose();
      }}
      className={`ef-anim-fade fixed inset-0 ${zIndexClass} bg-[rgba(10,11,14,0.72)] backdrop-blur-[5px] grid place-items-end sm:place-items-center sm:p-5 overscroll-none`}
    >
      <div
        className={`ef-anim-modal w-full ${maxW} max-h-[92dvh] sm:max-h-[88vh] bg-[var(--surface)] border border-[var(--border-strong)] border-t-4 border-t-[var(--accent-ui)] flex flex-col overflow-hidden shadow-[0_20px_56px_rgba(0,0,0,0.45)]`}
      >
        <div className="flex items-center justify-between gap-3 px-4 py-3.5 sm:px-5 sm:py-4 bg-[var(--surface)] border-b border-[var(--border-strong)] shrink-0">
          <div className="min-w-0">
            {kicker && (
              <div className="ef-mono text-[10.5px] font-bold tracking-[0.12em] text-[var(--text-3)] mb-0.5">
                {kicker}
              </div>
            )}
            <h2 className="m-0 text-[16px] sm:text-[18px] font-extrabold text-[var(--text)] truncate">
              {title}
            </h2>
            {sub && <div className="ef-mono text-[11px] text-[var(--text-3)] mt-0.5 break-all">{sub}</div>}
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            {headRight}
            {!hideClose && <CloseRedButton onClick={onClose} />}
          </div>
        </div>

        <div className={`${footer ? 'p-4 sm:p-5' : 'p-4 pb-[calc(16px+env(safe-area-inset-bottom))] sm:p-5'} bg-[var(--bg)] overflow-y-auto overscroll-contain flex-1 flex flex-col gap-4`}>
          {children}
        </div>

        {footer && (
          <div className="flex items-center gap-2.5 px-4 pt-3 pb-[calc(12px+env(safe-area-inset-bottom))] sm:px-5 sm:py-3.5 border-t border-[var(--border-strong)] bg-[var(--surface)] shrink-0">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
