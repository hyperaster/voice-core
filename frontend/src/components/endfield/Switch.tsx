import type { InputHTMLAttributes } from 'react';

interface SwitchProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  checked: boolean;
  onCheckedChange?: (checked: boolean) => void;
}

export function Switch({ checked, onCheckedChange, onChange, className = '', title, ...rest }: SwitchProps) {
  return (
    <label className={`ef-switch ${className}`} title={title}>
      <input
        type="checkbox"
        checked={checked}
        onChange={e => {
          onCheckedChange?.(e.target.checked);
          onChange?.(e);
        }}
        {...rest}
      />
      <span className="ef-switch-track" />
    </label>
  );
}
