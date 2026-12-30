import { useState, type CSSProperties, type InputHTMLAttributes, type ReactNode } from 'react';

const SUPPORTS_TEXT_SECURITY =
  typeof document !== 'undefined' &&
  ('webkitTextSecurity' in document.documentElement.style || 'textSecurity' in document.documentElement.style);

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: ReactNode;
  hint?: ReactNode;
  passwordToggle?: boolean;
  optional?: boolean;
  /** Only enable on dedicated login / first-boot forms so Chrome never hijacks internal credentials. */
  allowAutofill?: boolean;
}

export function Field({
  label,
  hint,
  passwordToggle = false,
  optional = false,
  allowAutofill = false,
  type = 'text',
  className = '',
  style,
  autoComplete,
  ...rest
}: FieldProps) {
  const [revealed, setRevealed] = useState(false);
  const isSecret = passwordToggle || type === 'password';
  const useMaskedText = isSecret && !allowAutofill && SUPPORTS_TEXT_SECURITY;
  const actualType = useMaskedText
    ? 'text'
    : passwordToggle
      ? revealed
        ? 'text'
        : 'password'
      : type;

  const maskedStyle: CSSProperties | undefined =
    useMaskedText && !revealed
      ? ({ ...style, WebkitTextSecurity: 'disc' } as CSSProperties)
      : style;

  const antiAutofillProps = allowAutofill
    ? { autoComplete }
    : {
        autoComplete: isSecret && !useMaskedText ? 'new-password' : 'off',
        spellCheck: isSecret ? false : rest.spellCheck,
        autoCorrect: isSecret ? 'off' : undefined,
        autoCapitalize: isSecret ? 'off' : undefined,
        'data-lpignore': 'true',
        'data-1p-ignore': 'true',
        'data-bwignore': 'true',
        'data-form-type': 'other',
      };

  return (
    <div className="flex flex-col gap-1.5 min-w-0">
      {label && (
        <label className="text-[12.5px] font-bold text-[var(--text)] flex items-center gap-2 flex-wrap">
          <span>{label}</span>
          {optional && (
            <span className="px-1.5 py-[2px] ef-mono text-[9.5px] leading-none font-bold bg-[var(--surface-3)] text-[var(--text-3)] border border-[var(--border-strong)]">
              可选
            </span>
          )}
        </label>
      )}
      <div className={passwordToggle ? 'flex gap-1.5 min-w-0' : 'min-w-0'}>
        <input
          type={actualType}
          style={maskedStyle}
          className={`w-full min-w-0 h-[36px] px-3 border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] text-[13px] outline-none transition-colors focus:border-[var(--accent-ui)] focus:bg-[var(--surface)] disabled:opacity-50 disabled:cursor-not-allowed ${className}`}
          {...rest}
          {...antiAutofillProps}
        />
        {passwordToggle && (
          <button
            type="button"
            onClick={() => setRevealed(r => !r)}
            className="ef-pressable h-[36px] px-3 border border-[var(--border-strong)] bg-[var(--surface-3)] text-[var(--text-2)] text-[12px] font-bold cursor-pointer hover:text-[var(--text)] hover:border-[var(--accent-ui)] shrink-0"
          >
            {revealed ? '隐藏' : '显示'}
          </button>
        )}
      </div>
      {hint && <div className="text-[11.5px] text-[var(--text-2)] leading-snug">{hint}</div>}
    </div>
  );
}
