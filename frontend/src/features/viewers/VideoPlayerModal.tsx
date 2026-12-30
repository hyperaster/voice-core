import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fmtDur, mediaUrl } from '../../api/client';
import { CloseRedButton, useToast } from '../../components/endfield';

export interface VideoEpisode {
  title: string;
  workId: number;
  relPath: string;
  size?: number;
}

export type VideoQuality = 'orig' | '1080' | '720' | '480';
export type VideoLoopMode = 'seq' | 'one';

interface VideoPlayerModalProps {
  episodes: VideoEpisode[];
  initialIndex: number;
  ffmpeg: boolean;
  onClose: () => void;
}

interface OrientationApi {
  lock?: (orientation: string) => Promise<void>;
  unlock?: () => void;
}

interface FullscreenDoc extends Document {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface FullscreenEl extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

interface AndroidVideoBridge {
  setVideoFullscreen?: (active: boolean) => void;
  isVideoFullscreen?: () => boolean;
}

function getAndroidBridge(): AndroidVideoBridge | null {
  try {
    const b = (window as Window & { __EF_ANDROID_BRIDGE__?: AndroidVideoBridge }).__EF_ANDROID_BRIDGE__;
    if (b && typeof b.setVideoFullscreen === 'function') return b;
  } catch {}
  return null;
}

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2] as const;
const QUALITY_OPTIONS: Array<{ value: VideoQuality; label: string; short: string }> = [
  { value: 'orig', label: '原画', short: 'ORIG' },
  { value: '1080', label: '1080P', short: '1080P' },
  { value: '720', label: '720P', short: '720P' },
  { value: '480', label: '480P', short: '480P' },
];

const VOL_STORAGE_KEY = 'vh_video_vol_v1';

function loadVideoVol(): { volume: number; muted: boolean } {
  try {
    const raw = JSON.parse(localStorage.getItem(VOL_STORAGE_KEY) || 'null') as {
      volume?: number;
      muted?: boolean;
    } | null;
    if (raw && typeof raw.volume === 'number' && Number.isFinite(raw.volume)) {
      return { volume: Math.max(0, Math.min(1, raw.volume)), muted: Boolean(raw.muted) };
    }
  } catch {}
  return { volume: 1, muted: false };
}

function getFullscreenEl(): Element | null {
  const doc = document as FullscreenDoc;
  return doc.fullscreenElement || doc.webkitFullscreenElement || null;
}

async function tryLockLandscape(): Promise<boolean> {
  try {
    const orient = (window.screen as Screen & { orientation?: OrientationApi }).orientation;
    if (orient && typeof orient.lock === 'function') {
      await orient.lock('landscape');
      return true;
    }
  } catch {}
  return false;
}

function tryUnlockOrientation(): void {
  try {
    const orient = (window.screen as Screen & { orientation?: OrientationApi }).orientation;
    if (orient && typeof orient.unlock === 'function') {
      orient.unlock();
    }
  } catch {}
}

async function tryExitNativeFullscreen(): Promise<void> {
  try {
    const doc = document as FullscreenDoc;
    if (doc.fullscreenElement && typeof doc.exitFullscreen === 'function') {
      await doc.exitFullscreen();
    } else if (doc.webkitFullscreenElement && typeof doc.webkitExitFullscreen === 'function') {
      await doc.webkitExitFullscreen();
    }
  } catch {}
}

function buildVideoSrc(ep: VideoEpisode, quality: VideoQuality, startSec: number): string {
  if (quality === 'orig') {
    return mediaUrl(ep.workId, ep.relPath);
  }
  const startPart = startSec > 0.1 ? `&start=${startSec.toFixed(2)}` : '';
  return mediaUrl(ep.workId, ep.relPath, `?vtranscode=1&quality=${quality}${startPart}`);
}

export function VideoPlayerModal({
  episodes,
  initialIndex,
  ffmpeg,
  onClose,
}: VideoPlayerModalProps) {
  const { toast } = useToast();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const seekBarRef = useRef<HTMLDivElement | null>(null);
  const volBarRef = useRef<HTMLDivElement | null>(null);

  const [epIdx, setEpIdx] = useState(() => Math.max(0, Math.min(initialIndex, episodes.length - 1)));
  const [quality, setQuality] = useState<VideoQuality>('orig');
  const [loopMode, setLoopMode] = useState<VideoLoopMode>('seq');
  const [speed, setSpeed] = useState<number>(1);
  const [volState, setVolState] = useState<{ volume: number; muted: boolean }>(() => loadVideoVol());
  const { volume, muted } = volState;

  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [scrubPct, setScrubPct] = useState<number | null>(null);
  const [volDragging, setVolDragging] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [openMenu, setOpenMenu] = useState<'none' | 'speed' | 'quality'>('none');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [inFullscreen, setInFullscreen] = useState(false);
  const [cssLandscape, setCssLandscape] = useState(false);

  const streamOffsetRef = useRef(0);
  const pendingSeekRef = useRef<number | null>(null);
  const loadSeqRef = useRef(0);
  const hideTimerRef = useRef<number | null>(null);
  const cssFallbackTimerRef = useRef<number | null>(null);
  const probedDurRef = useRef<number>(0);

  const curEp = episodes[epIdx] || episodes[0];

  const getEffectiveTime = useCallback(() => {
    if (pendingSeekRef.current !== null) return pendingSeekRef.current;
    const v = videoRef.current;
    if (!v) return currentTime;
    return streamOffsetRef.current + (v.currentTime || 0);
  }, [currentTime]);

  const scheduleHideControls = useCallback(() => {
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    setControlsVisible(true);
    hideTimerRef.current = window.setTimeout(() => {
      const v = videoRef.current;
      if (v && !v.paused && !v.ended) {
        setControlsVisible(false);
        setOpenMenu('none');
      }
    }, 3200);
  }, []);

  const loadVideoStream = useCallback(
    (ep: VideoEpisode, q: VideoQuality, startSec: number, autoPlay: boolean) => {
      const v = videoRef.current;
      if (!v) return;
      const seq = ++loadSeqRef.current;
      const safeStart = Number.isFinite(startSec) && startSec > 0.2 ? startSec : 0;
      const isTrans = q !== 'orig';

      streamOffsetRef.current = isTrans ? safeStart : 0;
      pendingSeekRef.current = !isTrans && safeStart > 0.2 ? safeStart : null;
      setCurrentTime(safeStart);
      setBuffering(true);
      setOpenMenu('none');

      v.src = buildVideoSrc(ep, q, safeStart);
      v.load();
      v.playbackRate = speed;
      v.volume = volume;
      v.muted = muted;

      const onMeta = () => {
        if (seq !== loadSeqRef.current) return;
        if (!isTrans && Number.isFinite(v.duration) && v.duration > 0) {
          setDuration(v.duration);
        } else if (probedDurRef.current > 0) {
          setDuration(probedDurRef.current);
        }
        if (!isTrans && pendingSeekRef.current !== null) {
          const tgt = pendingSeekRef.current;
          try {
            v.currentTime = tgt;
          } catch {}
        }
      };

      const onCanPlay = () => {
        if (seq !== loadSeqRef.current) return;
        setBuffering(false);
        if (!isTrans && pendingSeekRef.current !== null) {
          const tgt = pendingSeekRef.current;
          if (Math.abs((v.currentTime || 0) - tgt) > 1.0) {
            try {
              v.currentTime = tgt;
            } catch {}
          } else {
            pendingSeekRef.current = null;
          }
        }
        v.playbackRate = speed;
      };

      v.addEventListener('loadedmetadata', onMeta, { once: true });
      v.addEventListener('canplay', onCanPlay, { once: true });

      if (autoPlay) {
        void v.play().catch(() => {
          if (seq === loadSeqRef.current) {
            setPlaying(false);
            setBuffering(false);
          }
        });
      }
    },
    [muted, speed, volume],
  );

  // Probe video metadata (duration/resolution) & start playing whenever episode changes
  useEffect(() => {
    if (!curEp) return;
    probedDurRef.current = 0;
    setDuration(0);
    setCurrentTime(0);

    let cancelled = false;
    fetch(mediaUrl(curEp.workId, curEp.relPath, '?probe=1'), { credentials: 'same-origin' })
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (cancelled || !data) return;
        const d = Number(data.duration_sec || 0);
        if (Number.isFinite(d) && d > 0) {
          probedDurRef.current = d;
          setDuration(prev => (prev > 0 ? prev : d));
        }
      })
      .catch(() => {});

    loadVideoStream(curEp, quality, 0, true);
    scheduleHideControls();

    return () => {
      cancelled = true;
    };
    // Intentionally triggered on episode index change only; quality switch is handled explicitly
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epIdx]);

  // Apply volume & speed live
  useEffect(() => {
    const v = videoRef.current;
    if (v) {
      v.volume = volume;
      v.muted = muted;
    }
    try {
      localStorage.setItem(VOL_STORAGE_KEY, JSON.stringify({ volume, muted }));
    } catch {}
  }, [volume, muted]);

  useEffect(() => {
    const v = videoRef.current;
    if (v) v.playbackRate = speed;
  }, [speed]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused || v.ended) {
      void v.play().catch(() => {});
      scheduleHideControls();
    } else {
      v.pause();
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      setControlsVisible(true);
    }
  }, [scheduleHideControls]);

  const seekTo = useCallback(
    (targetSec: number) => {
      const v = videoRef.current;
      if (!v || !curEp) return;
      const total = duration || probedDurRef.current || (Number.isFinite(v.duration) ? v.duration : 0);
      const clamped = total > 0 ? Math.max(0, Math.min(total - 0.2, targetSec)) : Math.max(0, targetSec);
      if (quality !== 'orig') {
        const wasPlaying = !v.paused && !v.ended;
        loadVideoStream(curEp, quality, clamped, wasPlaying);
        return;
      }
      pendingSeekRef.current = null;
      try {
        v.currentTime = clamped;
      } catch {}
      setCurrentTime(clamped);
    },
    [curEp, duration, loadVideoStream, quality],
  );

  const skipBy = useCallback(
    (delta: number) => {
      seekTo(getEffectiveTime() + delta);
      scheduleHideControls();
    },
    [getEffectiveTime, scheduleHideControls, seekTo],
  );

  const handleSelectQuality = useCallback(
    (nextQ: VideoQuality) => {
      setOpenMenu('none');
      if (nextQ === quality) return;
      if (nextQ !== 'orig' && !ffmpeg) {
        toast('服务端未检测到 FFMPEG，当前仅支持原画播放');
        return;
      }
      const v = videoRef.current;
      const pos = getEffectiveTime();
      const wasPlaying = Boolean(v && !v.paused && !v.ended);
      setQuality(nextQ);
      if (curEp) {
        loadVideoStream(curEp, nextQ, pos, wasPlaying);
      }
      const label = QUALITY_OPTIONS.find(o => o.value === nextQ)?.label || nextQ;
      toast(`视频清晰度已切换：${label}`);
    },
    [curEp, ffmpeg, getEffectiveTime, loadVideoStream, quality, toast],
  );

  const goPrevEp = useCallback(() => {
    if (episodes.length <= 1) return;
    setEpIdx(i => (i - 1 + episodes.length) % episodes.length);
  }, [episodes.length]);

  const goNextEp = useCallback(() => {
    if (episodes.length <= 1) return;
    setEpIdx(i => (i + 1) % episodes.length);
  }, [episodes.length]);

  const exitLandscape = useCallback(async () => {
    if (cssFallbackTimerRef.current) {
      window.clearTimeout(cssFallbackTimerRef.current);
      cssFallbackTimerRef.current = null;
    }
    setCssLandscape(false);
    const androidBridge = getAndroidBridge();
    if (androidBridge?.setVideoFullscreen) {
      try {
        androidBridge.setVideoFullscreen(false);
      } catch {}
      setInFullscreen(false);
    }
    await tryExitNativeFullscreen();
    tryUnlockOrientation();
  }, []);

  const enterLandscapeFullscreen = useCallback(async () => {
    if (cssFallbackTimerRef.current) {
      window.clearTimeout(cssFallbackTimerRef.current);
      cssFallbackTimerRef.current = null;
    }
    // Inside VOICE HUB Android App: use native immersive landscape mode directly
    // (avoids Chromium WebView DOM-fullscreen detach glitches and CSS double-rotation races)
    const androidBridge = getAndroidBridge();
    if (androidBridge?.setVideoFullscreen) {
      try {
        setCssLandscape(false);
        androidBridge.setVideoFullscreen(true);
        setInFullscreen(true);
        return;
      } catch {}
    }

    const el = rootRef.current as FullscreenEl | null;
    const isPortrait = window.innerHeight > window.innerWidth;
    let enteredNative = false;
    try {
      if (el && typeof el.requestFullscreen === 'function') {
        await el.requestFullscreen();
        enteredNative = true;
      } else if (el && typeof el.webkitRequestFullscreen === 'function') {
        await el.webkitRequestFullscreen();
        enteredNative = true;
      }
    } catch {
      enteredNative = false;
    }

    if (enteredNative) {
      const locked = await tryLockLandscape();
      if (!locked && isPortrait) {
        // Wait long enough for hardware rotation animation to finish before falling back to CSS rotate
        cssFallbackTimerRef.current = window.setTimeout(() => {
          cssFallbackTimerRef.current = null;
          if (window.innerHeight > window.innerWidth && getFullscreenEl()) {
            setCssLandscape(true);
          }
        }, 450);
      }
      return;
    }

    if (isPortrait) {
      setCssLandscape(true);
      void tryLockLandscape();
    }
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (inFullscreen || cssLandscape) {
      void exitLandscape();
    } else {
      void enterLandscapeFullscreen();
    }
  }, [cssLandscape, enterLandscapeFullscreen, exitLandscape, inFullscreen]);

  // Listen to fullscreen & orientation events
  useEffect(() => {
    const onFsChange = () => {
      const active = Boolean(getFullscreenEl());
      if (!active && !getAndroidBridge()?.isVideoFullscreen?.()) {
        setInFullscreen(false);
        setCssLandscape(false);
        if (cssFallbackTimerRef.current) {
          window.clearTimeout(cssFallbackTimerRef.current);
          cssFallbackTimerRef.current = null;
        }
        tryUnlockOrientation();
      } else if (active) {
        setInFullscreen(true);
      }
    };
    const onOrient = () => {
      if (window.innerWidth > window.innerHeight) {
        if (cssFallbackTimerRef.current) {
          window.clearTimeout(cssFallbackTimerRef.current);
          cssFallbackTimerRef.current = null;
        }
        setCssLandscape(false);
      }
    };
    const onNativeExitFs = () => {
      setInFullscreen(false);
      setCssLandscape(false);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    window.addEventListener('orientationchange', onOrient);
    window.addEventListener('resize', onOrient);
    window.addEventListener('ef-native-exit-fullscreen', onNativeExitFs);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
      window.removeEventListener('orientationchange', onOrient);
      window.removeEventListener('resize', onOrient);
      window.removeEventListener('ef-native-exit-fullscreen', onNativeExitFs);
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      if (cssFallbackTimerRef.current) window.clearTimeout(cssFallbackTimerRef.current);
      try {
        getAndroidBridge()?.setVideoFullscreen?.(false);
      } catch {}
      void tryExitNativeFullscreen();
      tryUnlockOrientation();
    };
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (openMenu !== 'none') {
          setOpenMenu('none');
        } else if (drawerOpen) {
          setDrawerOpen(false);
        } else if (cssLandscape || getFullscreenEl()) {
          void exitLandscape();
        } else {
          onClose();
        }
      } else if (e.key === ' ' || e.key === 'k') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        skipBy(-15);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        skipBy(15);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setVolState(prev => ({ volume: Math.min(1, +(prev.volume + 0.1).toFixed(2)), muted: false }));
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setVolState(prev => {
          const next = Math.max(0, +(prev.volume - 0.1).toFixed(2));
          return { volume: next, muted: next <= 0.001 };
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cssLandscape, drawerOpen, exitLandscape, onClose, openMenu, skipBy, togglePlay]);

  const calcBarRatio = (el: HTMLDivElement | null, clientX: number, clientY: number) => {
    const rect = el?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return 0;
    // When container is CSS-rotated 90deg clockwise, visual horizontal axis maps to screen Y
    if (cssLandscape) {
      return Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    }
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };

  const totalDur = duration || 0;
  const displayTime = scrubPct !== null ? scrubPct * totalDur : currentTime;
  const progressPct =
    scrubPct !== null
      ? scrubPct * 100
      : totalDur > 0
        ? Math.min(100, Math.max(0, (currentTime / totalDur) * 100))
        : 0;
  const effectiveVolPct = muted ? 0 : Math.round(volume * 100);
  const curQualityObj = QUALITY_OPTIONS.find(o => o.value === quality) || QUALITY_OPTIONS[0];
  const showUi = controlsVisible || !playing || openMenu !== 'none' || drawerOpen;

  return createPortal(
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label="视频播放器"
      onMouseMove={() => scheduleHideControls()}
      className={
        cssLandscape
          ? 'fixed top-1/2 left-1/2 w-[100dvh] h-[100vw] -translate-x-1/2 -translate-y-1/2 rotate-90 z-[310] bg-black text-[#f3f4f6] flex flex-col overflow-hidden select-none'
          : 'ef-anim-fade fixed inset-0 z-[300] w-full h-full bg-[#0c0d10] text-[#f3f4f6] flex flex-col overflow-hidden select-none'
      }
    >
      {/* Top Endfield Tactical Header */}
      <div
        style={{
          paddingLeft: 'max(12px, env(safe-area-inset-left))',
          paddingRight: 'max(12px, env(safe-area-inset-right))',
          paddingTop: 'max(8px, env(safe-area-inset-top))',
        }}
        className={`ef-anim-bar-top absolute top-0 left-0 right-0 z-20 flex items-center justify-between gap-2 pb-2 bg-[rgba(18,20,25,0.92)] border-b border-white/14 transition-opacity duration-200 ${
          showUi ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className="ef-mono text-[11px] font-extrabold px-2 py-0.5 bg-[#f3c704] text-[#181a1f] shrink-0">
            VIDEO
          </span>
          {episodes.length > 1 && (
            <span className="ef-mono text-[11px] font-bold px-1.5 py-0.5 bg-white/10 border border-white/20 text-[#ffe885] shrink-0">
              {String(epIdx + 1).padStart(2, '0')}/{String(episodes.length).padStart(2, '0')}
            </span>
          )}
          <span className="text-[12.5px] font-bold text-[#f3f4f6] truncate">{curEp?.title}</span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span className="hidden sm:inline-block ef-mono text-[10.5px] font-bold px-1.5 py-0.5 bg-white/10 border border-white/20 text-[#f3f4f6]">
            {curQualityObj.short}
          </span>
          {episodes.length > 1 && (
            <button
              type="button"
              onClick={() => {
                setOpenMenu('none');
                setDrawerOpen(v => !v);
              }}
              className={`ef-pressable px-2.5 h-[30px] border text-[12px] font-bold cursor-pointer ${
                drawerOpen
                  ? 'bg-[#f3c704] border-[#f3c704] text-[#181a1f]'
                  : 'bg-white/10 border-white/25 text-[#f3f4f6] hover:border-[#f3c704]'
              }`}
            >
              选集
            </button>
          )}
          <button
            type="button"
            onClick={toggleFullscreen}
            className="ef-pressable px-2.5 h-[30px] border border-white/25 bg-white/10 text-[#f3f4f6] text-[12px] font-bold cursor-pointer hover:bg-[#f3c704] hover:border-[#f3c704] hover:text-[#181a1f]"
          >
            {inFullscreen || cssLandscape ? '退出全屏' : '横屏全屏'}
          </button>
          <CloseRedButton
            onClick={() => {
              void exitLandscape();
              onClose();
            }}
          />
        </div>
      </div>

      {/* Video Stage */}
      <div
        onClick={() => {
          if (openMenu !== 'none') {
            setOpenMenu('none');
            return;
          }
          if (drawerOpen) {
            setDrawerOpen(false);
            return;
          }
          if (controlsVisible) {
            setControlsVisible(false);
          } else {
            scheduleHideControls();
          }
        }}
        onDoubleClick={() => togglePlay()}
        className="relative flex-1 min-h-0 w-full bg-black flex items-center justify-center overflow-hidden"
      >
        <video
          ref={videoRef}
          playsInline
          preload="auto"
          onPlay={() => {
            setPlaying(true);
            setBuffering(false);
            scheduleHideControls();
          }}
          onPause={() => {
            setPlaying(false);
            setControlsVisible(true);
          }}
          onWaiting={() => setBuffering(true)}
          onPlaying={() => {
            setBuffering(false);
            setPlaying(true);
          }}
          onSeeked={() => {
            pendingSeekRef.current = null;
            setBuffering(false);
          }}
          onTimeUpdate={e => {
            const v = e.currentTarget;
            if (pendingSeekRef.current !== null) return;
            const real = streamOffsetRef.current + (v.currentTime || 0);
            setCurrentTime(real);
            if (quality === 'orig' && Number.isFinite(v.duration) && v.duration > 0) {
              setDuration(v.duration);
            }
          }}
          onEnded={() => {
            setPlaying(false);
            if (loopMode === 'one') {
              if (curEp) loadVideoStream(curEp, quality, 0, true);
            } else if (epIdx + 1 < episodes.length) {
              setEpIdx(i => i + 1);
            } else {
              setControlsVisible(true);
            }
          }}
          onError={() => {
            setBuffering(false);
            setPlaying(false);
            setControlsVisible(true);
            toast('视频流加载失败，可尝试切换清晰度或原画');
          }}
          className="w-full h-full object-contain bg-black block"
        />

        {/* Buffering Indicator */}
        {buffering && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center bg-black/30">
            <div className="px-4 py-2 bg-[rgba(18,20,25,0.92)] border border-[#f3c704] ef-mono text-[12px] font-bold text-[#f3c704]">
              正在加载视频流...
            </div>
          </div>
        )}

        {/* Center Play Trigger when Paused */}
        {!playing && !buffering && (
          <button
            type="button"
            aria-label="播放视频"
            onClick={e => {
              e.stopPropagation();
              togglePlay();
            }}
            className="ef-pressable absolute w-[64px] h-[64px] bg-[rgba(24,26,31,0.88)] border-2 border-[#f3c704] text-[#f3c704] grid place-items-center cursor-pointer hover:bg-[#f3c704] hover:text-[#181a1f]"
          >
            <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
          </button>
        )}
      </div>

      {/* Collapsible Episode Drawer */}
      {drawerOpen && episodes.length > 1 && (
        <div
          onClick={e => e.stopPropagation()}
          className="ef-anim-drawer absolute top-[47px] bottom-[92px] right-0 z-30 w-[280px] max-w-[82vw] bg-[rgba(22,24,30,0.96)] border-l border-white/18 flex flex-col overflow-hidden"
        >
          <div className="px-3 py-2 border-b border-white/14 flex items-center justify-between ef-mono text-[11px] font-bold text-[#f3c704]">
            <span>EPISODES // 视频列表</span>
            <span>{episodes.length} 集</span>
          </div>
          <div className="flex-1 overflow-y-auto overscroll-contain">
            {episodes.map((ep, i) => {
              const active = i === epIdx;
              return (
                <button
                  key={`${ep.workId}-${ep.relPath}`}
                  type="button"
                  onClick={() => {
                    setEpIdx(i);
                    setDrawerOpen(false);
                  }}
                  className={`ef-pressable w-full text-left px-3 py-2.5 border-0 border-b border-white/10 flex items-center gap-2 cursor-pointer text-[12.5px] ${
                    active
                      ? 'bg-[rgba(243,199,4,0.16)] text-[#ffe885] font-extrabold border-l-[3px] border-l-[#f3c704]'
                      : 'bg-transparent text-[#d4d8e1] hover:bg-white/8'
                  }`}
                >
                  <span className="ef-mono text-[11px] opacity-75 shrink-0">
                    {String(i + 1).padStart(2, '0')}
                  </span>
                  <span className="flex-1 min-w-0 truncate">{ep.title}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Bottom Endfield Control Deck */}
      <div
        onClick={e => e.stopPropagation()}
        style={{
          paddingLeft: 'max(12px, env(safe-area-inset-left))',
          paddingRight: 'max(12px, env(safe-area-inset-right))',
          paddingBottom: 'max(10px, env(safe-area-inset-bottom))',
        }}
        className={`ef-anim-bar-bottom absolute bottom-0 left-0 right-0 z-20 bg-[rgba(18,20,25,0.94)] border-t border-white/14 pt-2 flex flex-col gap-2 transition-opacity duration-200 ${
          showUi ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* Flat Endfield Progress Bar */}
        <div className="flex items-center gap-2.5">
          <span className="ef-mono text-[11px] font-bold text-[#f3f4f6] w-[48px] text-right shrink-0">
            {fmtDur(displayTime)}
          </span>
          <div
            ref={seekBarRef}
            role="slider"
            tabIndex={0}
            aria-label="视频进度"
            aria-valuemin={0}
            aria-valuemax={Math.round(totalDur)}
            aria-valuenow={Math.round(displayTime)}
            onPointerDown={e => {
              e.currentTarget.setPointerCapture(e.pointerId);
              setScrubPct(calcBarRatio(seekBarRef.current, e.clientX, e.clientY));
              scheduleHideControls();
            }}
            onPointerMove={e => {
              if (scrubPct !== null) {
                setScrubPct(calcBarRatio(seekBarRef.current, e.clientX, e.clientY));
              }
            }}
            onPointerUp={e => {
              if (scrubPct !== null) {
                const ratio = calcBarRatio(seekBarRef.current, e.clientX, e.clientY);
                setScrubPct(null);
                if (totalDur > 0) seekTo(ratio * totalDur);
              }
            }}
            onPointerCancel={() => setScrubPct(null)}
            onLostPointerCapture={() => setScrubPct(null)}
            className="relative flex-1 h-[18px] flex items-center cursor-pointer touch-none"
          >
            <div className="w-full h-[5px] bg-white/18 border border-white/20 overflow-hidden">
              <div className="h-full bg-[#f3c704]" style={{ width: `${progressPct}%` }} />
            </div>
          </div>
          <span className="ef-mono text-[11px] font-bold text-[#9aa1b0] w-[48px] shrink-0">
            {fmtDur(totalDur)}
          </span>
        </div>

        {/* Transport & Options Strip */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          {/* Left: Prev / -15s / Play / +15s / Next */}
          <div className="flex items-center gap-1.5">
            {episodes.length > 1 && (
              <button
                type="button"
                title="上一集"
                onClick={goPrevEp}
                className="ef-pressable px-2 h-[32px] border border-white/20 bg-white/8 text-[#f3f4f6] text-[12px] font-bold cursor-pointer hover:border-[#f3c704] hover:text-[#f3c704] inline-flex items-center justify-center"
              >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                  <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
                </svg>
              </button>
            )}
            <button
              type="button"
              title="后退 15 秒"
              onClick={() => skipBy(-15)}
              className="ef-pressable px-2 h-[32px] border border-white/20 bg-white/8 text-[#f3f4f6] ef-mono text-[11px] font-bold cursor-pointer hover:border-[#f3c704] hover:text-[#f3c704]"
            >
              -15S
            </button>
            <button
              type="button"
              title={playing ? '暂停' : '播放'}
              onClick={togglePlay}
              className="ef-pressable px-3.5 h-[32px] border border-[#f3c704] bg-[#f3c704] text-[#181a1f] text-[13px] font-extrabold cursor-pointer hover:bg-[#deb500] inline-flex items-center justify-center"
            >
              {playing ? (
                <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                  <path d="M6 5h4v14H6zm8 0h4v14h-4z" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                  <path d="M8 5v14l11-7z" />
                </svg>
              )}
            </button>
            <button
              type="button"
              title="快进 15 秒"
              onClick={() => skipBy(15)}
              className="ef-pressable px-2 h-[32px] border border-white/20 bg-white/8 text-[#f3f4f6] ef-mono text-[11px] font-bold cursor-pointer hover:border-[#f3c704] hover:text-[#f3c704]"
            >
              +15S
            </button>
            {episodes.length > 1 && (
              <button
                type="button"
                title="下一集"
                onClick={goNextEp}
                className="ef-pressable px-2 h-[32px] border border-white/20 bg-white/8 text-[#f3f4f6] text-[12px] font-bold cursor-pointer hover:border-[#f3c704] hover:text-[#f3c704] inline-flex items-center justify-center"
              >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                  <path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z" />
                </svg>
              </button>
            )}
          </div>

          {/* Right: Volume / Loop / Speed / Quality / Fullscreen */}
          <div className="flex items-center gap-1.5 flex-wrap">
            {/* Volume Control */}
            <div className="flex items-center gap-1.5 px-2 h-[32px] border border-white/20 bg-white/6">
              <button
                type="button"
                title={muted ? '取消静音' : '静音'}
                onClick={() =>
                  setVolState(prev =>
                    prev.muted
                      ? { volume: prev.volume > 0.05 ? prev.volume : 0.7, muted: false }
                      : { ...prev, muted: true },
                  )
                }
                className="ef-pressable border-0 bg-transparent text-[#f3f4f6] ef-mono text-[11px] font-bold cursor-pointer hover:text-[#f3c704]"
              >
                {muted || volume <= 0.001 ? 'MUTE' : `VOL ${effectiveVolPct}%`}
              </button>
              <div
                ref={volBarRef}
                role="slider"
                tabIndex={0}
                aria-label="视频音量"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={effectiveVolPct}
                onPointerDown={e => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setVolDragging(true);
                  const r = calcBarRatio(volBarRef.current, e.clientX, e.clientY);
                  setVolState({ volume: r, muted: r <= 0.001 });
                }}
                onPointerMove={e => {
                  if (volDragging) {
                    const r = calcBarRatio(volBarRef.current, e.clientX, e.clientY);
                    setVolState({ volume: r, muted: r <= 0.001 });
                  }
                }}
                onPointerUp={() => setVolDragging(false)}
                onPointerCancel={() => setVolDragging(false)}
                onLostPointerCapture={() => setVolDragging(false)}
                className="w-[52px] sm:w-[64px] h-[16px] flex items-center cursor-pointer touch-none"
              >
                <div className="w-full h-[4px] bg-white/20 overflow-hidden">
                  <div className="h-full bg-[#f3c704]" style={{ width: `${effectiveVolPct}%` }} />
                </div>
              </div>
            </div>

            {/* Loop Mode: 顺序播放 / 单集循环 */}
            <button
              type="button"
              title="切换顺序播放 / 单集循环"
              onClick={() => {
                const next: VideoLoopMode = loopMode === 'seq' ? 'one' : 'seq';
                setLoopMode(next);
                toast(next === 'one' ? '播放模式：单集循环' : '播放模式：顺序播放');
              }}
              className={`ef-pressable px-2.5 h-[32px] border text-[11.5px] font-bold cursor-pointer ${
                loopMode === 'one'
                  ? 'bg-[#f3c704] border-[#f3c704] text-[#181a1f]'
                  : 'bg-white/8 border-white/20 text-[#f3f4f6] hover:border-[#f3c704]'
              }`}
            >
              {loopMode === 'one' ? '单集循环' : '顺序播放'}
            </button>

            {/* Playback Speed Popup */}
            <div className="relative">
              {openMenu === 'speed' && (
                <div className="ef-anim-pop absolute bottom-[38px] right-0 z-30 min-w-[84px] bg-[#181a1f] border border-[#f3c704] shadow-lg flex flex-col">
                  {SPEED_OPTIONS.map(sp => (
                    <button
                      key={sp}
                      type="button"
                      onClick={() => {
                        setSpeed(sp);
                        setOpenMenu('none');
                      }}
                      className={`ef-pressable px-3 py-1.5 text-left ef-mono text-[11.5px] font-bold border-0 border-b border-white/10 last:border-b-0 cursor-pointer ${
                        speed === sp
                          ? 'bg-[#f3c704] text-[#181a1f]'
                          : 'bg-transparent text-[#f3f4f6] hover:bg-white/10'
                      }`}
                    >
                      {sp}X
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                title="倍速播放"
                onClick={() => setOpenMenu(m => (m === 'speed' ? 'none' : 'speed'))}
                className={`ef-pressable px-2.5 h-[32px] border ef-mono text-[11.5px] font-bold cursor-pointer ${
                  speed !== 1 || openMenu === 'speed'
                    ? 'bg-[#f3c704] border-[#f3c704] text-[#181a1f]'
                    : 'bg-white/8 border-white/20 text-[#f3f4f6] hover:border-[#f3c704]'
                }`}
              >
                {speed}X
              </button>
            </div>

            {/* Quality Selector Popup (原画 / 1080P / 720P / 480P) */}
            <div className="relative">
              {openMenu === 'quality' && (
                <div className="ef-anim-pop absolute bottom-[38px] right-0 z-30 min-w-[96px] bg-[#181a1f] border border-[#f3c704] shadow-lg flex flex-col">
                  {QUALITY_OPTIONS.map(opt => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => handleSelectQuality(opt.value)}
                      className={`ef-pressable px-3 py-1.5 text-left text-[12px] font-bold border-0 border-b border-white/10 last:border-b-0 cursor-pointer flex items-center justify-between gap-2 ${
                        quality === opt.value
                          ? 'bg-[#f3c704] text-[#181a1f]'
                          : 'bg-transparent text-[#f3f4f6] hover:bg-white/10'
                      }`}
                    >
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                title="切换视频清晰度"
                onClick={() => setOpenMenu(m => (m === 'quality' ? 'none' : 'quality'))}
                className={`ef-pressable px-2.5 h-[32px] border text-[11.5px] font-bold cursor-pointer ${
                  quality !== 'orig' || openMenu === 'quality'
                    ? 'bg-[#f3c704] border-[#f3c704] text-[#181a1f]'
                    : 'bg-white/8 border-white/20 text-[#f3f4f6] hover:border-[#f3c704]'
                }`}
              >
                {curQualityObj.label}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
