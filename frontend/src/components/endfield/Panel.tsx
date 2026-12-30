import type { ReactNode } from 'react';

interface PanelProps {
  idx?: string;
  title: ReactNode;
  tag?: ReactNode;
  tagTone?: '' | 'ok' | 'warn' | 'err';
  headRight?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}

export function Panel({
  idx,
  title,
  tag,
  tagTone = '',
  headRight,
  children,
  className = '',
  bodyClassName = 'p-4',
}: PanelProps) {
  const tagCls = {
    '': 'border-white/20 bg-white/8 text-white/85',
    ok: 'border-[rgba(0,255,162,0.55)] bg-[rgba(0,255,162,0.16)] text-[#00ffa2]',
    warn: 'border-[rgba(255,184,0,0.55)] bg-[rgba(255,184,0,0.16)] text-[#ffcc33]',
    err: 'border-[rgba(255,71,105,0.6)] bg-[rgba(255,71,105,0.18)] text-[#ff6b86]',
  }[tagTone];

  return (
    <div className={`bg-[var(--surface)] border border-[var(--border-strong)] shadow-[var(--card-shadow)] min-w-0 max-w-full ${className}`}>
      <div className="min-h-[48px] flex flex-wrap sm:flex-nowrap items-center justify-between gap-x-3 gap-y-2 px-3 sm:px-4 py-2 bg-[var(--panel-head-bg)] text-[var(--panel-head-fg)] border-b border-[var(--panel-head-border)]">
        <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1">
          {idx && (
            <span className="ef-mono inline-flex items-center justify-center min-w-[28px] h-[22px] px-1.5 bg-[#f3c704] text-[#181a1f] text-[11px] font-extrabold tracking-[0.04em] shrink-0">
              {idx}
            </span>
          )}
          <h2 className="m-0 text-[14px] font-extrabold tracking-[0.02em] text-[var(--panel-head-fg)] truncate">
            {title}
          </h2>
        </div>
        <div className="flex items-center gap-2 flex-wrap justify-end max-w-full sm:shrink-0">
          {!headRight && tag && (
            <span className={`ef-mono inline-flex items-center px-2 py-0.5 border text-[10.5px] font-bold whitespace-nowrap ${tagCls}`}>
              {tag}
            </span>
          )}
          {headRight}
        </div>
      </div>
      <div className={`min-w-0 ${bodyClassName}`}>{children}</div>
    </div>
  );
}
