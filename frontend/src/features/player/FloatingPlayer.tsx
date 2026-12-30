import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { coverUrl, fmtDur } from '../../api/client';
import type { WorkSummary } from '../../api/types';
import { CloseRedButton } from '../../components/endfield';
import { usePlayer, usePlayerTime, type LoopMode } from '../../context/PlayerContext';
import { StarIcon } from '../library/WorkCard';

interface FloatingPlayerProps {
  onOpenWork: (workId: number) => void;
  onOpenCollect: (work: WorkSummary) => void;
}

const LOOP_META: Record<LoopMode, { ico: string; lbl: string; menuLabel: string }> = {
  seq: { ico: 'SEQ', lbl: '顺序', menuLabel: '顺序' },
  list: { ico: 'ALL', lbl: '列表', menuLabel: '列表循环' },
  one: { ico: 'ONE', lbl: '单曲', menuLabel: '单曲循环' },
  rand: { ico: 'RND', lbl: '随机', menuLabel: '随机' },
};

const LOOP_OPTIONS: LoopMode[] = ['seq', 'list', 'one', 'rand'];

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
const SLEEPS: { key: string; label: string; mode: 'off' | 'mins' | 'track_end'; mins?: number }[] = [
  { key: 'off', label: '关闭', mode: 'off' },
  { key: '15', label: '15分', mode: 'mins', mins: 15 },
  { key: '30', label: '30分', mode: 'mins', mins: 30 },
  { key: '45', label: '45分', mode: 'mins', mins: 45 },
  { key: '60', label: '60分', mode: 'mins', mins: 60 },
  { key: 'track_end', label: '本轨', mode: 'track_end' },
];

export function FloatingPlayer({ onOpenWork, onOpenCollect }: FloatingPlayerProps) {
  const player = usePlayer();
  const time = usePlayerTime();
  const [openMenu, setOpenMenu] = useState<'none' | 'loop' | 'sleep' | 'speed'>('none');
  const [scrubPct, setScrubPct] = useState<number | null>(null);
  const [volDragging, setVolDragging] = useState(false);
  const winRef = useRef<HTMLDivElement>(null);
  const fabRef = useRef<HTMLButtonElement>(null);
  const seekRef = useRef<HTMLDivElement>(null);
  const volRef = useRef<HTMLDivElement>(null);
  const lyricsBoxRef = useRef<HTMLDivElement>(null);

  // PC outside-click auto-collapse + close upward menus
  const { windowOpen, setWindowOpen } = player;
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('[data-fp-menu]')) setOpenMenu('none');
      if (
        windowOpen &&
        !winRef.current?.contains(target) &&
        !fabRef.current?.contains(target) &&
        !target.closest('[data-fp-keep], .vh-track-row')
      ) {
        setWindowOpen(false);
      }
    };
    document.addEventListener('click', onDocClick);
    return () => document.removeEventListener('click', onDocClick);
  }, [windowOpen, setWindowOpen]);

  // Keep active lyric centered inside lyrics container only (never scroll outer window)
  useEffect(() => {
    if (!player.windowOpen || player.viewMode !== 'lyrics' || time.activeSubIdx < 0) return;
    const box = lyricsBoxRef.current;
    if (!box) return;
    const el = box.querySelector<HTMLElement>(`[data-cidx="${time.activeSubIdx}"]`);
    if (!el) return;
    const targetTop = Math.max(0, el.offsetTop - box.clientHeight / 2 + el.clientHeight / 2);
    box.scrollTo({ top: targetTop, behavior: 'smooth' });
  }, [player.windowOpen, player.viewMode, time.activeSubIdx]);

  // Global desktop keyboard shortcuts when an audio track is loaded
  const { work: activeWork, togglePlay, skipBy, toggleMute } = player;
  useEffect(() => {
    if (!activeWork) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      // Yield keyboard shortcuts to full-screen media/document/lightbox viewers
      if (
        document.querySelector(
          'video, [aria-label="PDF 查看器"], [aria-label="图片灯箱"], [data-vh-fullscreen-viewer]',
        )
      ) {
        return;
      }
      if (e.code === 'Space') {
        if (target?.closest('button, a, [role="button"]')) return;
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        skipBy(-15);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        skipBy(15);
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        toggleMute();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeWork, togglePlay, skipBy, toggleMute]);

  if (!player.work) return null;

  const w = player.work;
  const curTrack = player.tracks[player.idx];
  const cov = coverUrl(w, false);
  const covThumb = coverUrl(w, true);
  const dur = time.duration || 0;
  const displayTime = scrubPct !== null ? scrubPct * dur : time.currentTime;
  const pct = scrubPct !== null ? scrubPct * 100 : dur > 0 ? Math.min(100, Math.max(0, (time.currentTime / dur) * 100)) : 0;
  const loopInfo = LOOP_META[player.loop];

  const calcRatio = (clientX: number) => {
    const rect = seekRef.current?.getBoundingClientRect();
    if (!rect || !rect.width) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };

  const calcVolRatio = (clientX: number) => {
    const rect = volRef.current?.getBoundingClientRect();
    if (!rect || !rect.width) return player.volume;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };

  const effectiveVolPct = player.muted ? 0 : Math.round(player.volume * 100);

  return createPortal(
    <>
      {/* Mobile Backdrop */}
      <div
        onClick={() => player.setWindowOpen(false)}
        className={`vh-fp-backdrop ${player.windowOpen ? 'open' : ''}`}
      />

      {/* Square Floating Action Button */}
      <button
        ref={fabRef}
        type="button"
        title="展开 / 收起浮窗播放器"
        aria-label="展开播放器"
        onClick={e => {
          e.stopPropagation();
          player.setWindowOpen(!player.windowOpen);
        }}
        className={`vh-fp-fab ef-pressable ${player.playing ? 'playing' : ''} ${player.windowOpen ? 'win-open' : ''}`}
      >
        {covThumb ? (
          <img src={covThumb} alt="" className="w-full h-full object-cover block" />
        ) : (
          <span className="ef-mono text-[10px] font-bold text-[var(--text-2)]">{w.rj_code.slice(-4)}</span>
        )}
        <span className="vh-fp-fab-badge" />
      </button>

      {/* Floating Player Window */}
      <div
        ref={winRef}
        role="dialog"
        aria-label="音频播放器"
        aria-hidden={!player.windowOpen}
        className={`vh-fp-window ${player.windowOpen ? 'open' : ''}`}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-3 py-2 bg-[var(--panel-head-bg)] text-[var(--panel-head-fg)] border-b border-[var(--panel-head-border)]">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="ef-mono text-[11px] font-extrabold px-1.5 py-0.5 bg-[#f3c704] text-[#181a1f]">
              {w.rj_code}
            </span>
            <span className="ef-mono text-[10px] font-bold px-1.5 py-0.5 bg-white/10 border border-white/25 text-white">
              {player.transcoding ? `${player.bitrate}K ${player.transcodeFormat.toUpperCase()}` : 'HI-RES'}
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              title="打开专辑详情"
              onClick={() => {
                if (window.innerWidth <= 900) player.setWindowOpen(false);
                onOpenWork(w.id);
              }}
              className="ef-pressable px-2 h-[24px] bg-white/10 border border-white/25 text-[#f4f5f7] text-[11px] font-bold cursor-pointer hover:bg-[#f3c704] hover:border-[#f3c704] hover:text-[#181a1f]"
            >
              专辑
            </button>
            <button
              type="button"
              title="最小化到浮空按钮"
              onClick={() => player.setWindowOpen(false)}
              className="ef-pressable px-2 h-[24px] bg-white/10 border border-white/25 text-[#f4f5f7] text-[11px] font-bold cursor-pointer hover:bg-[#f3c704] hover:border-[#f3c704] hover:text-[#181a1f] inline-flex items-center justify-center"
            >
              <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor">
                <path d="M5 11h14v2H5z" />
              </svg>
            </button>
            <CloseRedButton size="sm" title="停止并关闭播放器" onClick={player.stopAndClose} />
          </div>
        </div>

        {/* Main Stage: Square Cover / Lyrics / Queue */}
        <div className="relative h-[228px] bg-[var(--surface-2)] border-b border-[var(--border)] overflow-hidden">
          {player.viewMode === 'art' && (
            <div className="ef-anim-fade h-full flex flex-col items-center justify-center p-3">
              <div
                className={`w-[184px] h-[184px] border border-[var(--border-strong)] bg-[var(--surface-3)] overflow-hidden shadow-[0_8px_24px_rgba(0,0,0,0.38)] transition-transform duration-200 ${
                  player.playing ? 'scale-100' : 'scale-[0.96] opacity-90'
                }`}
              >
                {cov && <img src={cov} alt="" className="w-full h-full object-cover block" />}
              </div>
            </div>
          )}

          {player.viewMode === 'lyrics' && (
            <div
              ref={lyricsBoxRef}
              className="ef-anim-fade vh-hide-sb h-full overflow-y-auto overscroll-contain p-3 flex flex-col gap-2"
            >
              {player.subtitles.length === 0 ? (
                <div className="h-full grid place-items-center text-[12px] text-[var(--text-3)] text-center px-4">
                  当前音轨未匹配到同步字幕 (.VTT / .LRC / .SRT)
                </div>
              ) : (
                player.subtitles.map((c, i) => (
                  <button
                    key={`${c.start}-${i}`}
                    type="button"
                    data-cidx={i}
                    onClick={() => player.seekTo(c.start)}
                    className={`ef-pressable w-full text-left border-0 bg-transparent px-2 py-1 text-[12.5px] leading-relaxed cursor-pointer whitespace-pre-wrap transition-colors ${
                      i === time.activeSubIdx
                        ? 'text-[var(--accent-tag-fg)] font-extrabold bg-[var(--accent-dim)] border-l-2 border-l-[var(--accent-ui)]'
                        : 'text-[var(--text-2)] hover:text-[var(--text)]'
                    }`}
                  >
                    {c.text}
                  </button>
                ))
              )}
            </div>
          )}

          {player.viewMode === 'queue' && (
            <div className="ef-anim-fade vh-hide-sb h-full overflow-y-auto overscroll-contain flex flex-col">
              <div className="sticky top-0 flex items-center justify-between px-3 py-1.5 bg-[var(--surface)] border-b border-[var(--border)] ef-mono text-[11px] font-bold text-[var(--text-2)]">
                <span>当前播放队列</span>
                <span>{player.tracks.length} 轨</span>
              </div>
              <div className="flex flex-col">
                {player.tracks.map((tr, i) => (
                  <button
                    key={tr.rel_path}
                    type="button"
                    onClick={() => player.startPlayback(w, player.tracks, i, 0, true, player.folder)}
                    className={`ef-pressable w-full border-0 border-b border-[var(--border)] px-3 py-2 flex items-center gap-2 text-left cursor-pointer text-[12px] ${
                      i === player.idx
                        ? 'bg-[var(--accent-dim)] text-[var(--text)] font-bold border-l-[3px] border-l-[var(--accent-ui)]'
                        : 'bg-transparent text-[var(--text-2)] hover:bg-[var(--surface)]'
                    }`}
                  >
                    <span className="ef-mono text-[11px] opacity-70 w-5 shrink-0">
                      {String(i + 1).padStart(2, '0')}
                    </span>
                    <span className="flex-1 min-w-0 truncate">{tr.title}</span>
                    {tr.duration_sec ? (
                      <span className="ef-mono text-[10.5px] opacity-75 shrink-0">
                        {fmtDur(tr.duration_sec)}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Track Title + Star + Collect */}
        <div className="flex items-center justify-between gap-2 px-3 pt-2.5 pb-1.5">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-extrabold text-[var(--text)] truncate">
              {curTrack?.title || '--'}
            </div>
            <div className="text-[11.5px] text-[var(--text-2)] truncate">
              {[w.title, w.circle].filter(Boolean).join(' · ')}
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              title="收藏专辑"
              onClick={() => void player.toggleFavorite()}
              className={`ef-pressable w-[30px] h-[30px] grid place-items-center border cursor-pointer ${
                w.favorite
                  ? 'ef-active-accent bg-[var(--accent-ui)] border-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                  : 'bg-[var(--surface-2)] border-[var(--border-strong)] text-[var(--text-2)] hover:border-[var(--accent-ui)]'
              }`}
            >
              <StarIcon filled={Boolean(w.favorite)} size={15} />
            </button>
            <button
              type="button"
              title="加入收藏夹"
              onClick={() => onOpenCollect(w)}
              className="ef-pressable w-[30px] h-[30px] grid place-items-center border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] font-extrabold text-[15px] cursor-pointer hover:border-[var(--accent-ui)]"
            >
              +
            </button>
          </div>
        </div>

        {/* Flat Yellow/Black Progress Bar (NO round knob) */}
        <div className="px-3 py-1">
          <div
            ref={seekRef}
            role="slider"
            tabIndex={0}
            aria-label="播放进度"
            aria-valuemin={0}
            aria-valuemax={Math.round(dur)}
            aria-valuenow={Math.round(displayTime)}
            onKeyDown={e => {
              if (e.key === 'ArrowLeft') {
                e.preventDefault();
                e.stopPropagation();
                player.skipBy(-15);
              } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                e.stopPropagation();
                player.skipBy(15);
              } else if (e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                player.togglePlay();
              }
            }}
            onPointerDown={e => {
              e.currentTarget.setPointerCapture(e.pointerId);
              setScrubPct(calcRatio(e.clientX));
            }}
            onPointerMove={e => {
              if (scrubPct === null) return;
              setScrubPct(calcRatio(e.clientX));
            }}
            onPointerUp={e => {
              if (scrubPct === null) return;
              const ratio = calcRatio(e.clientX);
              setScrubPct(null);
              if (dur > 0) player.seekTo(ratio * dur);
            }}
            onPointerCancel={() => setScrubPct(null)}
            onLostPointerCapture={() => setScrubPct(null)}
            className="w-full h-[10px] bg-[var(--prog-bg)] border border-[var(--border-strong)] cursor-pointer touch-none overflow-hidden"
          >
            <div className="h-full bg-[var(--prog-fill)] pointer-events-none" style={{ width: `${pct}%` }} />
          </div>
          <div className="flex justify-between ef-mono text-[10.5px] text-[var(--text-3)] mt-1">
            <span>{fmtDur(displayTime)}</span>
            <span>{dur > 0 ? `-${fmtDur(Math.max(0, dur - displayTime))}` : '-00:00'}</span>
          </div>
        </div>

        {/* Transport Controls (Pure SVG, Zero Emoji) */}
        <div className="flex items-center justify-center gap-2 px-3 py-2">
          <button
            type="button"
            title="上一轨"
            onClick={player.playPrev}
            className="ef-pressable w-[34px] h-[34px] grid place-items-center border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] cursor-pointer hover:border-[var(--accent-ui)]"
          >
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
              <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
            </svg>
          </button>
          <button
            type="button"
            title="后退 15 秒"
            onClick={() => player.skipBy(-15)}
            className="ef-pressable h-[34px] px-2 ef-mono text-[11px] font-extrabold border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-2)] cursor-pointer hover:border-[var(--accent-ui)] hover:text-[var(--text)]"
          >
            -15S
          </button>
          <button
            type="button"
            title="播放 / 暂停"
            onClick={player.togglePlay}
            className="ef-pressable ef-active-accent w-[44px] h-[44px] grid place-items-center border border-[var(--accent-ui)] bg-[var(--accent-ui)] text-[var(--accent-ui-ink)] cursor-pointer"
          >
            {player.playing ? (
              <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
                <path d="M6 5h4v14H6zm8 0h4v14h-4z" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
                <path d="M8 5v14l11-7z" />
              </svg>
            )}
          </button>
          <button
            type="button"
            title="前进 15 秒"
            onClick={() => player.skipBy(15)}
            className="ef-pressable h-[34px] px-2 ef-mono text-[11px] font-extrabold border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-2)] cursor-pointer hover:border-[var(--accent-ui)] hover:text-[var(--text)]"
          >
            +15S
          </button>
          <button
            type="button"
            title="下一轨"
            onClick={() => player.playNext(true)}
            className="ef-pressable w-[34px] h-[34px] grid place-items-center border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] cursor-pointer hover:border-[var(--accent-ui)]"
          >
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
              <path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z" />
            </svg>
          </button>
        </div>

        {/* Desktop Compact Volume Control (Hidden on narrow mobile where hardware volume buttons apply) */}
        <div className="hidden sm:flex items-center gap-2 px-3 pb-2">
          <button
            type="button"
            title={player.muted ? '取消静音' : '静音'}
            aria-label={player.muted ? '取消静音' : '静音'}
            onClick={player.toggleMute}
            className={`ef-pressable w-[24px] h-[24px] grid place-items-center border cursor-pointer shrink-0 ${
              player.muted
                ? 'border-[var(--danger)] bg-[var(--danger-bg)] text-[var(--danger)]'
                : 'border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-2)] hover:border-[var(--accent-ui)] hover:text-[var(--text)]'
            }`}
          >
            {player.muted || effectiveVolPct === 0 ? (
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                <path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.796 8.796 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
              </svg>
            )}
          </button>
          <div
            ref={volRef}
            role="slider"
            tabIndex={0}
            aria-label="音量调节"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={effectiveVolPct}
            onKeyDown={e => {
              if (e.key === 'ArrowLeft') {
                e.preventDefault();
                e.stopPropagation();
                player.setVolume(player.volume - 0.05);
              } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                e.stopPropagation();
                player.setVolume(player.volume + 0.05);
              }
            }}
            onPointerDown={e => {
              e.currentTarget.setPointerCapture(e.pointerId);
              setVolDragging(true);
              player.setVolume(calcVolRatio(e.clientX));
            }}
            onPointerMove={e => {
              if (!volDragging) return;
              player.setVolume(calcVolRatio(e.clientX));
            }}
            onPointerUp={e => {
              if (!volDragging) return;
              setVolDragging(false);
              player.setVolume(calcVolRatio(e.clientX));
            }}
            onPointerCancel={() => setVolDragging(false)}
            onLostPointerCapture={() => setVolDragging(false)}
            className="flex-1 h-[8px] bg-[var(--prog-bg)] border border-[var(--border-strong)] cursor-pointer touch-none overflow-hidden"
          >
            <div
              className="h-full bg-[var(--prog-fill)] pointer-events-none"
              style={{ width: `${effectiveVolPct}%` }}
            />
          </div>
          <span className="ef-mono text-[10px] font-bold text-[var(--text-3)] w-[30px] text-right shrink-0">
            {effectiveVolPct}%
          </span>
        </div>

        {/* Bottom 6-Button Industrial Dock: Loop -> Sleep -> Speed -> SUB -> Quality -> Queue */}
        <div className="grid grid-cols-6 border-t border-[var(--border)] bg-[var(--surface-2)]">
          {/* Play Mode (Loop) Upward Menu */}
          <div className="relative border-r border-[var(--border)]" data-fp-menu="loop">
            {openMenu === 'loop' && (
              <div className="vh-anim-popup absolute bottom-[calc(100%+2px)] left-0 right-0 w-full bg-[var(--surface)] border border-[var(--accent-ui)] shadow-[0_-8px_24px_rgba(0,0,0,0.55)] flex flex-col z-30">
                {LOOP_OPTIONS.map(mode => (
                  <button
                    key={mode}
                    type="button"
                    onClick={e => {
                      e.stopPropagation();
                      player.setLoopMode(mode);
                      setOpenMenu('none');
                    }}
                    className={`ef-pressable w-full border-0 border-b border-[var(--border)] last:border-b-0 py-1.5 px-0.5 text-[11px] font-bold cursor-pointer ${
                      player.loop === mode
                        ? 'ef-active-accent bg-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                        : 'bg-transparent text-[var(--text)] hover:bg-[var(--surface-2)]'
                    }`}
                  >
                    {LOOP_META[mode].menuLabel}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              title="选择播放模式"
              onClick={e => {
                e.stopPropagation();
                setOpenMenu(m => (m === 'loop' ? 'none' : 'loop'));
              }}
              className={`ef-pressable w-full py-2 px-0.5 border-0 flex flex-col items-center gap-0.5 cursor-pointer ${
                player.loop !== 'seq'
                  ? 'ef-active-accent bg-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                  : 'bg-transparent text-[var(--text-2)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]'
              }`}
            >
              <span className="ef-mono text-[10.5px] font-extrabold leading-tight">{loopInfo.ico}</span>
              <span className="text-[10px] font-bold">{loopInfo.lbl}</span>
            </button>
          </div>

          {/* Sleep Timer Anchor */}
          <div className="relative border-r border-[var(--border)]" data-fp-menu="sleep">
            {openMenu === 'sleep' && (
              <div className="vh-anim-popup absolute bottom-[calc(100%+2px)] left-0 right-0 w-full bg-[var(--surface)] border border-[var(--accent-ui)] shadow-[0_-8px_24px_rgba(0,0,0,0.55)] flex flex-col z-30">
                {SLEEPS.map(sl => (
                  <button
                    key={sl.key}
                    type="button"
                    onClick={e => {
                      e.stopPropagation();
                      player.setSleepTimer(sl.mode, sl.mins || 0);
                      setOpenMenu('none');
                    }}
                    className={`ef-pressable w-full border-0 border-b border-[var(--border)] last:border-b-0 py-1.5 px-0.5 ef-mono text-[11px] font-bold cursor-pointer ${
                      (sl.mode === 'off' && player.sleepMode === 'off') ||
                      (sl.mode === 'track_end' && player.sleepMode === 'track_end') ||
                      (sl.mode === 'mins' && player.sleepMode === 'mins' && player.sleepMinutes === sl.mins)
                        ? 'ef-active-accent bg-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                        : 'bg-transparent text-[var(--text)] hover:bg-[var(--surface-2)]'
                    }`}
                  >
                    {sl.label}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              title="定时关闭"
              onClick={e => {
                e.stopPropagation();
                setOpenMenu(m => (m === 'sleep' ? 'none' : 'sleep'));
              }}
              className={`ef-pressable w-full py-2 px-0.5 border-0 flex flex-col items-center gap-0.5 cursor-pointer ${
                player.sleepMode !== 'off'
                  ? 'ef-active-accent bg-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                  : 'bg-transparent text-[var(--text-2)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]'
              }`}
            >
              <span className="ef-mono text-[10.5px] font-extrabold leading-tight">
                {time.sleepLabel}
              </span>
              <span className="text-[10px] font-bold">定时</span>
            </button>
          </div>

          {/* Speed Anchor */}
          <div className="relative border-r border-[var(--border)]" data-fp-menu="speed">
            {openMenu === 'speed' && (
              <div className="vh-anim-popup absolute bottom-[calc(100%+2px)] left-0 right-0 w-full bg-[var(--surface)] border border-[var(--accent-ui)] shadow-[0_-8px_24px_rgba(0,0,0,0.55)] flex flex-col z-30">
                {SPEEDS.map(sp => (
                  <button
                    key={sp}
                    type="button"
                    onClick={e => {
                      e.stopPropagation();
                      player.setSpeed(sp);
                      setOpenMenu('none');
                    }}
                    className={`ef-pressable w-full border-0 border-b border-[var(--border)] last:border-b-0 py-1.5 px-0.5 ef-mono text-[11px] font-bold cursor-pointer ${
                      Number(player.speed) === sp
                        ? 'ef-active-accent bg-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                        : 'bg-transparent text-[var(--text)] hover:bg-[var(--surface-2)]'
                    }`}
                  >
                    {sp.toFixed(sp % 1 === 0 ? 1 : 2).replace(/\.00$/, '.0')}X
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              title="播放倍速"
              onClick={e => {
                e.stopPropagation();
                setOpenMenu(m => (m === 'speed' ? 'none' : 'speed'));
              }}
              className={`ef-pressable w-full py-2 px-0.5 border-0 flex flex-col items-center gap-0.5 cursor-pointer ${
                player.speed !== 1
                  ? 'ef-active-accent bg-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                  : 'bg-transparent text-[var(--text-2)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]'
              }`}
            >
              <span className="ef-mono text-[10.5px] font-extrabold leading-tight">
                {player.speed}X
              </span>
              <span className="text-[10px] font-bold">倍速</span>
            </button>
          </div>

          {/* Subtitle Toggle (to the right of Speed) */}
          <button
            type="button"
            title="同步字幕"
            onClick={() => {
              setOpenMenu('none');
              player.setViewMode(player.viewMode === 'lyrics' ? 'art' : 'lyrics');
            }}
            className={`ef-pressable py-2 px-0.5 border-0 border-r border-[var(--border)] flex flex-col items-center gap-0.5 cursor-pointer ${
              player.viewMode === 'lyrics'
                ? 'ef-active-accent bg-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                : 'bg-transparent text-[var(--text-2)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]'
            }`}
          >
            <span className="ef-mono text-[10.5px] font-extrabold leading-tight">SUB</span>
            <span className="text-[10px] font-bold">字幕</span>
          </button>

          {/* Audio Quality Toggle */}
          <button
            type="button"
            title="切换无损 / 转码音质"
            onClick={() => {
              setOpenMenu('none');
              player.toggleTranscode();
            }}
            className={`ef-pressable py-2 px-0.5 border-0 border-r border-[var(--border)] flex flex-col items-center gap-0.5 cursor-pointer ${
              player.transcoding
                ? 'ef-active-accent bg-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                : 'bg-transparent text-[var(--text-2)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]'
            }`}
          >
            <span className="ef-mono text-[10.5px] font-extrabold leading-tight">
              {player.transcoding ? `${player.bitrate}K` : 'HI-RES'}
            </span>
            <span className="text-[10px] font-bold">
              {player.transcoding ? player.transcodeFormat.toUpperCase() : '无损'}
            </span>
          </button>

          {/* Queue Toggle */}
          <button
            type="button"
            title="播放队列"
            onClick={() => {
              setOpenMenu('none');
              player.setViewMode(player.viewMode === 'queue' ? 'art' : 'queue');
            }}
            className={`ef-pressable py-2 px-0.5 border-0 flex flex-col items-center gap-0.5 cursor-pointer ${
              player.viewMode === 'queue'
                ? 'ef-active-accent bg-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                : 'bg-transparent text-[var(--text-2)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]'
            }`}
          >
            <span className="ef-mono text-[10.5px] font-extrabold leading-tight">LIST</span>
            <span className="text-[10px] font-bold">队列</span>
          </button>
        </div>
      </div>
    </>,
    document.body,
  );
}
