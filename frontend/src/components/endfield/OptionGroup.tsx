export interface OptionItem<T extends string | number> {
  value: T;
  label: string;
}

interface OptionGroupProps<T extends string | number> {
  options: OptionItem<T>[];
  value: T;
  onChange: (value: T) => void;
  size?: 'sm' | 'md';
}

export function OptionGroup<T extends string | number>({
  options,
  value,
  onChange,
  size = 'sm',
}: OptionGroupProps<T>) {
  const sizeCls = size === 'md' ? 'h-[36px] px-3 text-[12.5px]' : 'h-[32px] px-2.5 text-[12px]';
  return (
    <div className="flex flex-wrap gap-1 min-w-0 max-w-full">
      {options.map(opt => {
        const active = opt.value === value;
        return (
          <button
            key={String(opt.value)}
            type="button"
            onClick={() => onChange(opt.value)}
            className={`ef-pressable inline-flex items-center justify-center font-bold border whitespace-nowrap cursor-pointer ${sizeCls} ${
              active
                ? 'ef-active-accent bg-[var(--accent-ui)] border-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                : 'bg-[var(--surface)] border-[var(--border-strong)] text-[var(--text-2)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
