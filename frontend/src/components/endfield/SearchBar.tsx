import type { KeyboardEvent } from 'react';

export interface SearchBarProps {
  value: string;
  onChange: (value: string) => void;
  onClear?: () => void;
  onEnter?: () => void;
  placeholder?: string;
  prefix?: string;
  className?: string;
  clearLabel?: string;
}

/**
 * Unified Endfield SearchBar (36px height, accent SEARCH > prefix, surface-2 + strong border).
 * Stretches with flex-1 by default so it aligns flush against right-side Row-1 controls.
 */
export function SearchBar({
  value,
  onChange,
  onClear,
  onEnter,
  placeholder = '输入关键词搜索...',
  prefix = 'SEARCH >',
  className = '',
  clearLabel = '清空搜索',
}: SearchBarProps) {
  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && onEnter) {
      onEnter();
    }
  };

  return (
    <div
      className={`flex-1 basis-[220px] min-w-0 h-[36px] flex items-center gap-2 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] focus-within:border-[var(--accent-ui)] transition-colors ${className}`}
    >
      <span className="ef-mono text-[11px] font-bold text-[var(--accent-tag-fg)] shrink-0 select-none">
        {prefix}
      </span>
      <input
        type="text"
        value={value}
        onChange={e => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        autoComplete="off"
        data-lpignore="true"
        data-1p-ignore="true"
        data-bwignore="true"
        data-form-type="other"
        className="flex-1 min-w-0 h-full border-0 bg-transparent text-[var(--text)] text-[13px] outline-none"
      />
      {value && (
        <button
          type="button"
          aria-label={clearLabel}
          onClick={() => {
            if (onClear) onClear();
            else onChange('');
          }}
          className="ef-pressable border-0 bg-transparent text-[var(--text-3)] hover:text-[var(--text)] text-[12px] font-bold px-1 h-full inline-flex items-center cursor-pointer shrink-0"
        >
          ✕
        </button>
      )}
    </div>
  );
}
