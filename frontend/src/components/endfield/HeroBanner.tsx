import type { ReactNode } from 'react';

interface HeroBannerProps {
  kicker: string;
  title: string;
  desc: string;
  actions?: ReactNode;
  compact?: boolean;
}

export function HeroBanner({ kicker, title, desc, actions, compact = false }: HeroBannerProps) {
  return (
    <div
      className={`ef-hero shrink-0 flex flex-col sm:flex-row sm:items-end justify-between gap-3.5 ${
        compact ? 'px-4 py-3 sm:px-5 sm:py-3' : 'px-4 py-4 sm:px-6 sm:py-5'
      }`}
    >
      <div className="relative z-[1] min-w-0 flex-1">
        <div className="ef-mono text-[11px] font-bold tracking-[0.12em] text-[var(--text-3)] mb-1">
          {kicker}
        </div>
        <h1 className="m-0 text-[19px] sm:text-[22px] font-extrabold tracking-[0.01em] text-[var(--text)] leading-tight">
          {title}
        </h1>
        <p className="mt-1 mb-0 text-[13px] text-[var(--text-2)] leading-relaxed">{desc}</p>
      </div>
      {actions && (
        <div className="relative z-[1] flex items-center gap-2.5 flex-wrap shrink-0 max-w-full">
          {actions}
        </div>
      )}
    </div>
  );
}
