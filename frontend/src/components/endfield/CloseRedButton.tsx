import type { ButtonHTMLAttributes } from 'react';

interface CloseRedButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  size?: 'md' | 'sm';
}

export function CloseRedButton({
  size = 'md',
  className = '',
  title = '关闭 (ESC)',
  ...rest
}: CloseRedButtonProps) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      className={`ef-close-red ${size === 'sm' ? 'sm' : ''} ${className}`}
      {...rest}
    >
      ✕
    </button>
  );
}
