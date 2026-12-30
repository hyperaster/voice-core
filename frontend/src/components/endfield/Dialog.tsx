import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { Button } from './Button';
import { Field } from './Field';
import { Modal } from './Modal';

export interface ConfirmOptions {
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

export interface PromptOptions {
  title: string;
  message?: ReactNode;
  label?: string;
  initial?: string;
  password?: boolean;
  confirmLabel?: string;
  /** Return an error message to block submit, or null when valid. */
  validate?: (value: string) => string | null;
}

interface DialogApi {
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  prompt: (opts: PromptOptions) => Promise<string | null>;
}

type Pending =
  | { kind: 'confirm'; opts: ConfirmOptions; resolve: (v: boolean) => void }
  | { kind: 'prompt'; opts: PromptOptions; resolve: (v: string | null) => void };

const DialogContext = createContext<DialogApi>({
  confirm: async () => false,
  prompt: async () => null,
});

export function useDialog(): DialogApi {
  return useContext(DialogContext);
}

/** Endfield-styled replacement for window.confirm / window.prompt (promise-based, mobile friendly). */
export function DialogProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const pendingRef = useRef<Pending | null>(null);
  pendingRef.current = pending;

  const cancelPending = useCallback(() => {
    const prev = pendingRef.current;
    if (!prev) return;
    pendingRef.current = null;
    if (prev.kind === 'confirm') prev.resolve(false);
    else prev.resolve(null);
  }, []);

  const confirm = useCallback(
    (opts: ConfirmOptions) =>
      new Promise<boolean>(resolve => {
        cancelPending();
        const next: Pending = { kind: 'confirm', opts, resolve };
        pendingRef.current = next;
        setPending(next);
      }),
    [cancelPending],
  );

  const prompt = useCallback(
    (opts: PromptOptions) =>
      new Promise<string | null>(resolve => {
        cancelPending();
        setValue(opts.initial ?? '');
        setError('');
        const next: Pending = { kind: 'prompt', opts, resolve };
        pendingRef.current = next;
        setPending(next);
      }),
    [cancelPending],
  );

  const api = useMemo<DialogApi>(() => ({ confirm, prompt }), [confirm, prompt]);

  const finish = (result: boolean | string | null) => {
    const cur = pendingRef.current;
    if (!cur) return;
    setPending(null);
    if (cur.kind === 'confirm') cur.resolve(Boolean(result));
    else cur.resolve(typeof result === 'string' ? result : null);
  };

  const cancel = () => finish(cur2cancel(pendingRef.current));

  const submitPrompt = (e: FormEvent) => {
    e.preventDefault();
    const cur = pendingRef.current;
    if (!cur || cur.kind !== 'prompt') return;
    const v = value.trim();
    if (!v) {
      setError('内容不能为空。');
      return;
    }
    const msg = cur.opts.validate?.(v);
    if (msg) {
      setError(msg);
      return;
    }
    finish(v);
  };

  return (
    <DialogContext.Provider value={api}>
      {children}
      <Modal
        open={pending !== null}
        onClose={cancel}
        size="sm"
        zIndexClass="z-[290]"
        kicker={pending?.kind === 'prompt' ? 'INPUT // 输入确认' : 'CONFIRM // 操作确认'}
        title={pending?.opts.title ?? ''}
        footer={
          pending?.kind === 'confirm' ? (
            <>
              <div className="flex-1" />
              <Button variant="outline" onClick={cancel}>
                {pending.opts.cancelLabel || '取消'}
              </Button>
              <Button variant={pending.opts.danger ? 'danger' : 'accent'} onClick={() => finish(true)}>
                {pending.opts.confirmLabel || '确认'}
              </Button>
            </>
          ) : pending?.kind === 'prompt' ? (
            <>
              <div className="flex-1" />
              <Button variant="outline" onClick={cancel}>
                取消
              </Button>
              <Button variant="accent" type="submit" form="ef-dialog-prompt-form">
                {pending.opts.confirmLabel || '确认'}
              </Button>
            </>
          ) : null
        }
      >
        {pending?.opts.message && (
          <div className="text-[13px] text-[var(--text-2)] leading-relaxed whitespace-pre-line break-words">
            {pending.opts.message}
          </div>
        )}
        {pending?.kind === 'prompt' && (
          <form id="ef-dialog-prompt-form" onSubmit={submitPrompt} className="flex flex-col gap-2">
            <Field
              label={pending.opts.label}
              value={value}
              onChange={e => {
                setValue(e.target.value);
                setError('');
              }}
              passwordToggle={pending.opts.password}
              autoComplete={pending.opts.password ? 'new-password' : 'off'}
              autoFocus
            />
            {error && <div className="ef-telemetry err">{error}</div>}
          </form>
        )}
      </Modal>
    </DialogContext.Provider>
  );
}

function cur2cancel(cur: Pending | null): boolean | null {
  return cur?.kind === 'confirm' ? false : null;
}
