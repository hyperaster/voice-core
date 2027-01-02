import { useEffect, useState } from 'react';
import { coverUrl, fmtDur } from '../../api/client';
import type { UserPrefs, WorkSummary } from '../../api/types';
import { Button } from '../../components/endfield';

export function StarIcon({ filled, size = 12 }: { filled: boolean; size?: number }) {
  return filled ? (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" className="block">
      <path d="M12 2l3.09 6.26L22 9.27l-5 4.87L18.18 22 12 18.56 5.82 22 7 14.14l-5-4.87 6.91-1.01L12 2z" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" className="block">
      <path d="M12 2l3.09 6.26L22 9.27l-5 4.87L18.18 22 12 18.56 5.82 22 7 14.14l-5-4.87 6.91-1.01L12 2z" />
    </svg>
  );
}

function AudioIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width={11}
      height={11}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="square"
      strokeLinejoin="miter"
      className="w-[10px] h-[10px] sm:w-[11px] sm:h-[11px] shrink-0"
      aria-hidden="true"
    >
      <path d="M6 12V3.5L13 2v8.5" />
      <rect x="3" y="10.5" width="3" height="3" fill="currentColor" stroke="none" />
      <rect x="10" y="9" width="3" height="3" fill="currentColor" stroke="none" />
    </svg>
  );
}

function ImageIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width={11}
      height={11}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="square"
      strokeLinejoin="miter"
      className="w-[10px] h-[10px] sm:w-[11px] sm:h-[11px] shrink-0"
      aria-hidden="true"
    >
      <rect x="1.75" y="2.25" width="12.5" height="11.5" />
      <path d="M2.25 12L6 8l2.5 2.5L10.75 8.5 13.75 12" />
      <rect x="9.5" y="4.5" width="1.75" height="1.75" fill="currentColor" stroke="none" />
    </svg>
  );
}

function VideoIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width={11}
      height={11}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="square"
      strokeLinejoin="miter"
      className="w-[10px] h-[10px] sm:w-[11px] sm:h-[11px] shrink-0"
      aria-hidden="true"
    >
      <rect x="1.75" y="2.5" width="12.5" height="11" />
      <path d="M6.5 5.75L10.75 8 6.5 10.25Z" fill="currentColor" stroke="none" />
    </svg>
  );
}

interface WorkCardProps {
  work: WorkSummary;
  prefs: UserPrefs;
  batchMode?: boolean;
  batchSelected?: boolean;
  canRemoveCustom?: boolean;
  onOpen: (workId: number) => void;
  onToggleBatch?: (workId: number) => void;
  onToggleFavorite: (work: WorkSummary) => void;
  onRemoveCustom?: (workId: number) => void;
}

export function WorkCard({
  work: w,
  prefs,
  batchMode = false,
  batchSelected = false,
  canRemoveCustom = false,
  onOpen,
  onToggleBatch,
  onToggleFavorite,
  onRemoveCustom,
}: WorkCardProps) {
  const cov = coverUrl(w, true);
  const [imgErr, setImgErr] = useState(false);
  useEffect(() => {
    setImgErr(false);
  }, [cov]);
  const circleTxt = w.circle || '未分类社团';
  const vaTxt = w.vas?.length ? `CV: ${w.vas.slice(0, 3).join(' / ')}` : 'CV: —';
  const primaryTags = (w.tags || []).map(t => String(t || '').trim()).filter(Boolean).slice(0, 3);
  const progPct =
    w.play_status === 'listened'
      ? 100
      : (w.position_sec || 0) > 0 && w.duration_sec > 0
        ? Math.min(100, Math.max(4, Math.round(((w.position_sec || 0) / w.duration_sec) * 100)))
        : 0;

  return (
    <article
      onClick={() => {
        if (batchMode) onToggleBatch?.(w.id);
        else onOpen(w.id);
      }}
      className={`bg-[var(--surface)] border shadow-[var(--card-shadow)] flex flex-col cursor-pointer overflow-hidden min-w-0 transition-[transform,border-color] duration-150 hover:-translate-y-0.5 hover:border-[var(--accent-ui)] ${
        batchSelected ? 'border-[var(--accent-ui)] ring-1 ring-[var(--accent-ui)]' : 'border-[var(--border)]'
      }`}
    >
      {/* Cover */}
      <div className="relative bg-[var(--surface-3)] overflow-hidden aspect-[4/3] w-full">
        {cov && !imgErr ? (
          <img
            src={cov}
            loading="lazy"
            alt={w.title}
            onError={() => setImgErr(true)}
            className="w-full h-full object-cover block"
          />
        ) : (
          <div className="w-full h-full grid place-items-center ef-mono text-[13px] font-bold text-[var(--text-3)]">
            {w.rj_code}
          </div>
        )}

        {/* Exact 22px RJ Badge */}
        <span className="absolute top-[6px] left-[6px] h-[22px] px-1.5 inline-flex items-center ef-mono text-[10.5px] leading-none font-bold bg-[rgba(24,26,31,0.86)] text-[#f3c704] border border-[rgba(243,199,4,0.45)]">
          {w.rj_code}
        </span>

        {/* Exact 22x22 Square Star Favorite Button or Batch Check */}
        {batchMode ? (
          <span
            className={`absolute top-[6px] right-[6px] w-[22px] h-[22px] grid place-items-center ef-mono text-[12px] font-black z-[3] border-2 ${
              batchSelected
                ? 'bg-[#f3c704] border-[#f3c704] text-[#181a1f]'
                : 'bg-[rgba(16,16,16,0.85)] border-white/55 text-transparent'
            }`}
          >
            {batchSelected ? '✓' : ''}
          </span>
        ) : (
          <button
            type="button"
            title="收藏/取消收藏专辑"
            onClick={e => {
              e.stopPropagation();
              onToggleFavorite(w);
            }}
            className={`ef-pressable absolute top-[6px] right-[6px] w-[22px] h-[22px] grid place-items-center p-0 border cursor-pointer ${
              w.favorite
                ? 'bg-[#f3c704] border-[#f3c704] text-[#181a1f]'
                : 'bg-[rgba(24,26,31,0.8)] border-white/30 text-white/80 hover:border-[#f3c704] hover:text-[#f3c704]'
            }`}
          >
            <StarIcon filled={Boolean(w.favorite)} size={12} />
          </button>
        )}

        {/* Bottom-right Badges */}
        {prefs.showBadges && (
          <div className="absolute bottom-[8px] right-[6px] flex gap-1">
            {w.age_rating === 'r18' && (
              <span className="px-1.5 py-[1px] ef-mono text-[10px] font-bold bg-[#2a2e37] text-[#f3c704] border border-[rgba(243,199,4,0.45)]">
                R-18
              </span>
            )}
            {w.age_rating === 'r15' && (
              <span className="px-1.5 py-[1px] ef-mono text-[10px] font-bold bg-[#23252d] text-[#00ffa2] border border-[rgba(0,255,162,0.45)]">
                R-15
              </span>
            )}
            {w.age_rating === 'all_ages' && (
              <span className="px-1.5 py-[1px] ef-mono text-[10px] font-bold bg-[#23252d] text-[#00ffa2] border border-[rgba(0,255,162,0.45)]">
                全年龄
              </span>
            )}
            {w.has_subtitle && (
              <span className="px-1.5 py-[1px] ef-mono text-[10px] font-bold bg-[#00ffa2] text-[#181a1f]">
                SUB
              </span>
            )}
            {w.duration_sec > 0 && (
              <span className="px-1.5 py-[1px] ef-mono text-[10px] font-bold bg-[rgba(16,16,16,0.86)] text-[#f3f4f6]">
                {fmtDur(w.duration_sec)}
              </span>
            )}
          </div>
        )}

        {/* Thin progress strip along bottom edge */}
        <div
          title={
            progPct > 0
              ? w.play_status === 'listened'
                ? '已听完'
                : `已播进度 ${fmtDur(w.position_sec || 0)}`
              : undefined
          }
          className="absolute left-0 right-0 bottom-0 h-[3px] bg-[rgba(0,0,0,0.5)]"
        >
          {progPct > 0 && <div className="h-full bg-[var(--accent-ui)]" style={{ width: `${progPct}%` }} />}
        </div>
      </div>

      {/* Card Body */}
      <div className="flex flex-col gap-1 flex-1 min-w-0 px-2.5 py-2">
        <div
          title={w.title}
          className="text-[13px] font-bold leading-[1.35] min-h-[35px] text-[var(--text)] break-words overflow-hidden line-clamp-2"
        >
          {w.title}
        </div>

        {prefs.showMeta && (
          <>
            <div title={circleTxt} className="text-[11.5px] font-semibold text-[var(--text-2)] truncate">
              {circleTxt}
            </div>
            <div title={vaTxt} className="text-[11.5px] text-[var(--text-3)] truncate">
              {vaTxt}
            </div>
            <div className="flex items-center gap-1 min-w-0 h-[18px] overflow-hidden">
              {primaryTags.length > 0 ? (
                primaryTags.map(tag => (
                  <span
                    key={tag}
                    title={tag}
                    className="px-1.5 py-[1px] text-[10px] font-medium leading-[14px] bg-[var(--surface-3)] text-[var(--text-2)] border border-[var(--border)] whitespace-nowrap truncate"
                  >
                    {tag}
                  </span>
                ))
              ) : (
                <span className="text-[10px] text-[var(--text-3)] opacity-60 truncate">—</span>
              )}
            </div>
          </>
        )}

        {(prefs.showBadges || (canRemoveCustom && !batchMode)) && (
          <div className="mt-auto pt-1.5 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1 ef-mono text-[10px] sm:text-[10.5px] leading-tight text-[var(--text-3)]">
            {prefs.showBadges && (
              <span className="inline-flex items-center gap-x-1.5 sm:gap-x-2 shrink-0 tabular-nums">
                <span className="inline-flex items-center gap-0.5 sm:gap-1 shrink-0" title={`音轨 ${w.track_count}`}>
                  <AudioIcon />
                  <span>{w.track_count}</span>
                </span>
                <span className="inline-flex items-center gap-0.5 sm:gap-1 shrink-0" title={`图片 ${w.image_count}`}>
                  <ImageIcon />
                  <span>{w.image_count}</span>
                </span>
                {w.video_count > 0 && (
                  <span className="inline-flex items-center gap-0.5 sm:gap-1 shrink-0" title={`视频 ${w.video_count}`}>
                    <VideoIcon />
                    <span>{w.video_count}</span>
                  </span>
                )}
              </span>
            )}
            {canRemoveCustom && !batchMode ? (
              <Button
                variant="danger"
                size="sm"
                className="ml-auto !px-2 !py-0.5 !text-[11px]"
                onClick={e => {
                  e.stopPropagation();
                  onRemoveCustom?.(w.id);
                }}
              >
                移出
              </Button>
            ) : (
              prefs.showBadges && w.release_date && <span className="ml-auto shrink-0 tabular-nums">{w.release_date}</span>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
