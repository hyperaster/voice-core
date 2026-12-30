import type { CSSProperties } from 'react';

export type KpiTone = 'default' | 'ok' | 'danger';

interface KpiCardProps {
  label: string;
  value: string | number;
  sub?: string;
  /** Semantic color: 'default' (white/neutral info & normal counts), 'ok' (green/pass/online), 'danger' (red/error/alert) */
  tone?: KpiTone;
  /** @deprecated Prefer tone="ok" */
  accentGreen?: boolean;
  valueStyle?: CSSProperties;
}

/**
 * Unified Endfield KPI Card (v0.4.0 semantic 3-color spec: White info / Green pass / Red error).
 * Label format: "EN // 中文" (11px mono)
 * Value: 22px/24px mono tabular-nums
 * Sub: 12px concise formal Chinese phrase (no trailing period)
 */
export function KpiCard({
  label,
  value,
  sub,
  tone,
  accentGreen = false,
  valueStyle,
}: KpiCardProps) {
  const resolvedTone: KpiTone = tone ?? (accentGreen ? 'ok' : 'default');
  const color =
    resolvedTone === 'ok'
      ? 'var(--ok)'
      : resolvedTone === 'danger'
        ? 'var(--danger)'
        : 'var(--text)';

  return (
    <div className="ef-kpi min-w-0 px-3.5 py-3 sm:px-4 sm:py-3.5">
      <div className="ef-mono text-[11px] font-bold tracking-[0.04em] text-[var(--text-3)] truncate">
        {label}
      </div>
      <div
        className="ef-mono tabular-nums font-extrabold tracking-[-0.02em] text-[22px] sm:text-[24px] mt-1 leading-tight transition-colors"
        style={{ color, ...valueStyle }}
      >
        {value}
      </div>
      {sub && (
        <div className="text-[12px] text-[var(--text-2)] mt-1 truncate">{sub}</div>
      )}
    </div>
  );
}
