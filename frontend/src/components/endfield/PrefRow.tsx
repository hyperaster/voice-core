import type { ReactNode } from 'react';

interface PrefRowProps {
  title: ReactNode;
  desc?: ReactNode;
  control: ReactNode;
  className?: string;
}

export function PrefRow({ title, desc, control, className = '' }: PrefRowProps) {
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-3.5 py-2.5 min-w-0 bg-[var(--surface-2)] border border-[var(--border)] border-l-[3px] border-l-[var(--accent-ui)] ${className}`}
    >
      <div className="flex-1 min-w-[200px] max-w-full">
        <div className="text-[13.5px] font-extrabold text-[var(--text)] flex items-center gap-2 flex-wrap break-words">
          {title}
        </div>
        {desc && (
          <div className="text-[12px] text-[var(--text-2)] mt-0.5 leading-snug break-words">
            {desc}
          </div>
        )}
      </div>
      <div className="flex items-center gap-2 flex-wrap max-w-full min-w-0">{control}</div>
    </div>
  );
}
