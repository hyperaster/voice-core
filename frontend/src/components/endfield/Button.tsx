import type { ButtonHTMLAttributes, ReactNode } from 'react';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'accent' | 'outline' | 'danger' | 'topbar';
  size?: 'md' | 'sm';
  children: ReactNode;
}

export function Button({
  variant = 'default',
  size = 'md',
  className = '',
  type = 'button',
  children,
  ...rest
}: ButtonProps) {
  if (variant === 'topbar') {
    return (
      <button type={type} className={`ef-btn-topbar ef-pressable whitespace-nowrap ${className}`} {...rest}>
        {children}
      </button>
    );
  }

  const sizeCls = size === 'sm' ? 'h-[32px] px-3 text-[12px]' : 'h-[36px] px-4 text-[13px]';
  const variantCls = {
    default: 'bg-[var(--surface-2)] border-[var(--border-strong)] text-[var(--text)] hover:bg-[var(--surface-3)] hover:border-[var(--text)]',
    accent: 'ef-btn-accent ef-chamfer-btn bg-[var(--accent-ui)] border-[var(--accent-ui)] text-[var(--accent-ui-ink)] hover:bg-[var(--accent-ui-hover)] hover:border-[var(--accent-ui-hover)]',
    outline: 'bg-[var(--surface)] border-[var(--border-strong)] text-[var(--text)] hover:bg-[var(--surface-2)] hover:border-[var(--accent-ui)]',
    danger: 'bg-transparent border-[color-mix(in_srgb,var(--danger)_55%,transparent)] text-[var(--danger)] hover:bg-[var(--danger-bg)] hover:border-[var(--danger)]',
  }[variant];

  return (
    <button
      type={type}
      className={`ef-pressable inline-flex items-center justify-center gap-1.5 border font-bold tracking-[0.02em] whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${sizeCls} ${variantCls} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}
