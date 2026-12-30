import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { coverUrl, fmtDur, mediaUrl, voiceApi } from '../api/client';
import { decodeTextBuffer } from '../utils/textDecode';
import type { AudioTrack, UserPrefs, WorkSummary } from '../api/types';
import { useToast } from '../components/endfield';

export type LoopMode = 'seq' | 'list' | 'one' | 'rand';
export type SleepMode = 'off' | 'mins' | 'track_end';
export type PlayerViewMode = 'art' | 'lyrics' | 'queue';

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

interface PlayerTimeValue {
  currentTime: number;
  duration: number;
  activeSubIdx: number;
  sleepLabel: string;
}

interface PlayerContextValue {
  work: WorkSummary | null;
  folder: string;
  tracks: AudioTrack[];
  idx: number;
  playing: boolean;
  loop: LoopMode;
  speed: number;
  volume: number;
  muted: boolean;
  transcoding: boolean;
  transcodeFormat: 'mp3' | 'aac';
  bitrate: number;
  sleepMode: SleepMode;
  sleepMinutes: number;
  subtitles: SubtitleCue[];
  viewMode: PlayerViewMode;
  windowOpen: boolean;
  setWindowOpen: (open: boolean) => void;
  setViewMode: (mode: PlayerViewMode) => void;
  startPlayback: (
    work: WorkSummary,
    tracks: AudioTrack[],
    idx?: number,
    resumeSec?: number,
    openWin?: boolean,
    folderName?: string,
  ) => void;
  togglePlay: () => void;
  pause: () => void;
  seekTo: (sec: number) => void;
  skipBy: (deltaSec: number) => void;
  playPrev: () => void;
  playNext: (manual?: boolean) => void;
  cycleLoop: () => void;
  setLoopMode: (mode: LoopMode) => void;
  setSpeed: (sp: number) => void;
  setVolume: (vol: number) => void;
  toggleMute: () => void;
  toggleTranscode: () => void;
  setSleepTimer: (mode: SleepMode, mins?: number) => void;
  toggleFavorite: () => Promise<void>;
  stopAndClose: () => void;
  resetIfWorkMatches: (workIds: Set<number>) => void;
  restoreSession: () => Promise<void>;
  syncWorkFavorite: (workId: number, fav: boolean) => void;
}

const PlayerContext = createContext<PlayerContextValue | null>(null);
const PlayerTimeContext = createContext<PlayerTimeValue>({
  currentTime: 0,
  duration: 0,
  activeSubIdx: -1,
  sleepLabel: 'OFF',
});

export function usePlayer() {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used within PlayerProvider');
  return ctx;
}

export function usePlayerTime() {
  return useContext(PlayerTimeContext);
}

function clearMediaSession(): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.metadata = null;
    if (typeof navigator.mediaSession.setPositionState === 'function') {
      try {
        navigator.mediaSession.setPositionState();
      } catch {}
    }
  } catch {}
}

function isCellularConnection(): boolean {
  const nav = navigator as Navigator & {
    connection?: { saveData?: boolean; type?: string; effectiveType?: string };
    mozConnection?: { saveData?: boolean; type?: string; effectiveType?: string };
    webkitConnection?: { saveData?: boolean; type?: string; effectiveType?: string };
  };
  const conn = nav.connection || nav.mozConnection || nav.webkitConnection;
  if (!conn) return false;
  if (conn.saveData || conn.type === 'cellular') return true;
  if (['slow-2g', '2g', '3g'].includes(conn.effectiveType || '')) return true;
  if (conn.type === 'wifi' || conn.type === 'ethernet') return false;
  return false;
}

function parseSubtitle(text: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const lrcRe = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  let hasLrc = false;
  for (const line of lines) {
    const matches = [...line.matchAll(lrcRe)];
    if (matches.length) {
      hasLrc = true;
      const body = line.replace(lrcRe, '').trim();
      if (!body) continue;
      for (const m of matches) {
        const ms = m[3] ? Number(m[3].padEnd(3, '0')) / 1000 : 0;
        const start = Number(m[1]) * 60 + Number(m[2]) + ms;
        cues.push({ start, end: start + 6, text: body });
      }
    }
  }
  if (hasLrc) {
    cues.sort((a, b) => a.start - b.start);
    const merged: SubtitleCue[] = [];
    for (const cue of cues) {
      const last = merged[merged.length - 1];
      if (last && Math.abs(last.start - cue.start) < 0.001) {
        last.text = `${last.text}\n${cue.text}`;
      } else {
        merged.push({ ...cue });
      }
    }
    for (let i = 0; i + 1 < merged.length; i++) merged[i].end = merged[i + 1].start;
    return merged;
  }

  const timeToSec = (s: string) => {
    const p = s.replace(',', '.').trim().split(':').map(Number);
    if (p.length === 3) return p[0] * 3600 + p[1] * 60 + p[2];
    if (p.length === 2) return p[0] * 60 + p[1];
    return 0;
  };
  let i = 0;
  while (i < lines.length) {
    if (lines[i].includes('-->')) {
      const [a, b] = lines[i].split('-->');
      const start = timeToSec(a);
      const end = timeToSec(b.trim().split(/\s+/)[0]);
      i++;
      const txt: string[] = [];
      while (i < lines.length && lines[i].trim() !== '') {
        txt.push(lines[i].replace(/<[^>]+>/g, '').trim());
        i++;
      }
      if (txt.length) cues.push({ start, end, text: txt.join('\n') });
    }
    i++;
  }
  return cues;
}

function volKeyFor(userId: number): string {
  return `vh_player_vol:u${userId}`;
}

function sessionKeyFor(userId: number): string {
  return `vh_player_session:u${userId}`;
}

function transcodeOverrideKeyFor(userId: number): string {
  return `vh_transcode_override:u${userId}`;
}

function loadSavedTranscodeOverride(userId: number, serverVal?: boolean | null): boolean | null {
  if (typeof serverVal === 'boolean') return serverVal;
  if (serverVal === null) return null;
  try {
    const raw = localStorage.getItem(transcodeOverrideKeyFor(userId));
    if (raw === '1' || raw === 'true') return true;
    if (raw === '0' || raw === 'false') return false;
  } catch {}
  return null;
}

function saveTranscodeOverride(userId: number, val: boolean | null): void {
  try {
    const key = transcodeOverrideKeyFor(userId);
    if (val === null) localStorage.removeItem(key);
    else localStorage.setItem(key, val ? '1' : '0');
  } catch {}
}

function loadSavedVolume(userId: number, prefs?: UserPrefs): { volume: number; muted: boolean } {
  if (prefs && typeof prefs.playerVolume === 'number' && Number.isFinite(prefs.playerVolume)) {
    return {
      volume: Math.max(0, Math.min(1, prefs.playerVolume)),
      muted: Boolean(prefs.playerMuted),
    };
  }
  try {
    const raw = JSON.parse(localStorage.getItem(volKeyFor(userId)) || 'null') as {
      volume?: number;
      muted?: boolean;
    } | null;
    if (raw && typeof raw.volume === 'number' && Number.isFinite(raw.volume)) {
      return { volume: Math.max(0, Math.min(1, raw.volume)), muted: Boolean(raw.muted) };
    }
  } catch {}
  return { volume: 1, muted: false };
}

interface DeferredTranscodeStream {
  workId: number;
  relPath: string;
  query: string;
  resumeSec: number;
  bitrate: number;
  format: 'mp3' | 'aac';
  trackDur: number;
}

export function PlayerProvider({
  userId,
  prefs,
  ffmpeg,
  onUpdatePrefs,
  onStatsChanged,
  onWorkFavoriteChanged,
  onWorkStateChanged,
  children,
}: {
  userId: number;
  prefs: UserPrefs;
  ffmpeg: boolean;
  onUpdatePrefs?: (patch: Partial<UserPrefs>) => void;
  onStatsChanged: () => void;
  onWorkFavoriteChanged?: (workId: number, favorite: boolean) => void;
  onWorkStateChanged?: (
    workId: number,
    patch: { play_status?: string; last_track?: string; position_sec?: number },
  ) => void;
  children: ReactNode;
}) {
  const { toast } = useToast();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const streamOffsetRef = useRef(0);
  const loadSeqRef = useRef(0);
  const pendingSeekRef = useRef<number | null>(null);
  const subtitleSeqRef = useRef(0);
  const subtitleAbortRef = useRef<AbortController | null>(null);
  const loadCleanupRef = useRef<(() => void) | null>(null);
  const deferredStreamRef = useRef<DeferredTranscodeStream | null>(null);
  const activeStreamTranscodedRef = useRef(false);
  const activeStreamBitrateRef = useRef<number>(Number(prefs.transcodeBitrate) || 128);
  const activeStreamFormatRef = useRef<'mp3' | 'aac'>(prefs.transcodeFormat === 'aac' ? 'aac' : 'mp3');
  const suppressPauseSaveRef = useRef(false);
  const playingRef = useRef(false);

  const [work, setWork] = useState<WorkSummary | null>(null);
  const [folder, setFolder] = useState('');
  const [tracks, setTracks] = useState<AudioTrack[]>([]);
  const [idx, setIdx] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [loop, setLoop] = useState<LoopMode>(() => prefs.playerLoop || 'seq');
  const [speed, setSpeedState] = useState<number>(() => Number(prefs.playerSpeed) || 1);
  const [volState, setVolState] = useState<{ volume: number; muted: boolean }>(() =>
    loadSavedVolume(userId, prefs),
  );
  const { volume, muted } = volState;
  const [transcodeOverride, setTranscodeOverride] = useState<boolean | null>(() =>
    loadSavedTranscodeOverride(userId, prefs.playerTranscodeOverride),
  );
  const [sleepMode, setSleepMode] = useState<SleepMode>('off');
  const [sleepMinutes, setSleepMinutes] = useState(0);
  const [sleepEnd, setSleepEnd] = useState(0);
  const [sleepTick, setSleepTick] = useState(0);
  const [subtitles, setSubtitles] = useState<SubtitleCue[]>([]);
  const [activeSubIdx, setActiveSubIdx] = useState(-1);
  const [viewMode, setViewMode] = useState<PlayerViewMode>('art');
  const [windowOpen, setWindowOpenState] = useState(false);

  playingRef.current = playing;

  // Refs for synchronous access in audio event listeners
  const stateRef = useRef({
    userId,
    work,
    folder,
    tracks,
    idx,
    loop,
    speed,
    transcodeOverride,
    sleepMode,
    prefs,
    ffmpeg,
    windowOpen,
    subtitles,
    lastSaveTs: 0,
  });
  stateRef.current = {
    ...stateRef.current,
    userId,
    work,
    folder,
    tracks,
    idx,
    loop,
    speed,
    transcodeOverride,
    sleepMode,
    prefs,
    ffmpeg,
    windowOpen,
    subtitles,
  };

  const getEffectiveCurrentTime = useCallback(() => {
    if (pendingSeekRef.current !== null) return pendingSeekRef.current;
    if (deferredStreamRef.current) return deferredStreamRef.current.resumeSec;
    const audio = audioRef.current;
    return streamOffsetRef.current + Number(audio?.currentTime || 0);
  }, []);

  const shouldTranscode = useCallback(
    (overrideVal?: boolean | null) => {
      const s = stateRef.current;
      if (!s.ffmpeg) return false;
      const ov = overrideVal !== undefined ? overrideVal : s.transcodeOverride;
      if (ov !== null) return ov;
      if (s.prefs.transcodeMode === 'always') return true;
      if (s.prefs.transcodeMode === 'cellular') return isCellularConnection();
      return false;
    },
    [],
  );

  const persistLocal = useCallback((positionOverride?: number) => {
    const s = stateRef.current;
    const sKey = sessionKeyFor(s.userId);
    if (!s.work || !s.tracks[s.idx]) {
      try {
        localStorage.removeItem(sKey);
      } catch {}
      return;
    }
    try {
      const realPos = positionOverride ?? getEffectiveCurrentTime();
      localStorage.setItem(
        sKey,
        JSON.stringify({
          workId: s.work.id,
          folder: s.folder,
          trackRel: s.tracks[s.idx].rel_path,
          positionSec: realPos,
          loop: s.loop,
          speed: s.speed,
          transcodeOverride: s.transcodeOverride,
          ts: Date.now(),
        }),
      );
    } catch {}
  }, [getEffectiveCurrentTime]);

  const savePlaybackState = useCallback(
    (finished = false, useKeepalive = false) => {
      const s = stateRef.current;
      if (!s.work || !s.tracks[s.idx]) return;
      const pos = finished ? 0 : getEffectiveCurrentTime();
      const trRel = s.tracks[s.idx].rel_path;
      const playStatus = finished ? 'listened' : 'listening';
      s.lastSaveTs = Date.now();
      persistLocal(finished ? 0 : undefined);
      const sessionSnap = {
        workId: s.work.id,
        folder: s.folder,
        trackRel: trRel,
        positionSec: pos,
        updatedAt: Date.now(),
      };
      if (useKeepalive) {
        voiceApi.savePrefs({ playerLastSession: sessionSnap }, true).catch(() => {});
      } else {
        onUpdatePrefs?.({ playerLastSession: sessionSnap });
      }
      voiceApi
        .updateWorkState(
          s.work.id,
          { play_status: playStatus, last_track: trRel, position_sec: pos },
          useKeepalive,
        )
        .catch(() => {});
      onWorkStateChanged?.(s.work.id, {
        play_status: playStatus,
        last_track: trRel,
        position_sec: pos,
      });
    },
    [getEffectiveCurrentTime, onUpdatePrefs, persistLocal, onWorkStateChanged],
  );

  const cancelSubtitle = useCallback(() => {
    subtitleSeqRef.current += 1;
    subtitleAbortRef.current?.abort();
    subtitleAbortRef.current = null;
  }, []);

  const loadSubtitle = useCallback(async (workId: number, tr: AudioTrack) => {
    const seq = ++subtitleSeqRef.current;
    subtitleAbortRef.current?.abort();
    subtitleAbortRef.current = null;
    setSubtitles([]);
    setActiveSubIdx(-1);
    if (!stateRef.current.prefs.autoSubtitle || !tr.subtitle_rel) return;
    const ac = new AbortController();
    subtitleAbortRef.current = ac;
    try {
      const res = await fetch(mediaUrl(workId, tr.subtitle_rel), {
        credentials: 'same-origin',
        signal: ac.signal,
      });
      if (seq !== subtitleSeqRef.current) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      if (seq !== subtitleSeqRef.current) return;
      setSubtitles(parseSubtitle(decodeTextBuffer(buf)));
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError' || seq !== subtitleSeqRef.current) return;
      setSubtitles([]);
    } finally {
      if (subtitleAbortRef.current === ac) subtitleAbortRef.current = null;
    }
  }, []);

  const loadTrack = useCallback(
    (
      w: WorkSummary,
      trList: AudioTrack[],
      nextIdx: number,
      resumeSec: number,
      autoPlay: boolean,
      folderName: string,
      openWin: boolean,
      overrideTc?: boolean | null,
    ) => {
      if (!trList.length) {
        toast('当前目录没有可播放音轨');
        return;
      }
      const clampedIdx = Math.max(0, Math.min(nextIdx, trList.length - 1));
      const tr = trList[clampedIdx];
      const nextFolder = folderName || trList[0].folder || '';

      // Clean up any previous listeners / deferred stream / pending seek before starting new load
      loadCleanupRef.current?.();
      loadCleanupRef.current = null;
      deferredStreamRef.current = null;
      pendingSeekRef.current = null;

      const audio = audioRef.current;
      suppressPauseSaveRef.current = false;
      // Replacing a playing source queues a pause event after this track is already
      // active in stateRef. Save the outgoing track now and ignore that one transition
      // pause so it cannot overwrite the incoming track's resume position.
      if (audio && !audio.paused && audio.getAttribute('src')) {
        if (!audio.ended) savePlaybackState(false);
        suppressPauseSaveRef.current = true;
      }

      const seq = ++loadSeqRef.current;
      const tc = shouldTranscode(overrideTc);
      const br = Number(stateRef.current.prefs.transcodeBitrate) || 128;
      const fmt: 'mp3' | 'aac' = stateRef.current.prefs.transcodeFormat === 'aac' ? 'aac' : 'mp3';
      const trDur = Number(tr.duration_sec || 0);
      const safeResume =
        Number.isFinite(resumeSec) && resumeSec > 0.5
          ? trDur > 1
            ? Math.min(resumeSec, Math.max(0, trDur - 1))
            : resumeSec
          : 0;

      activeStreamTranscodedRef.current = tc;
      activeStreamBitrateRef.current = br;
      activeStreamFormatRef.current = fmt;

      setWork(w);
      setFolder(nextFolder);
      setTracks(trList);
      setIdx(clampedIdx);
      setCurrentTime(safeResume);
      setDuration(trDur);
      if (openWin) setWindowOpenState(true);

      // Update ref synchronously so savePlaybackState/persistLocal see new track immediately
      stateRef.current.work = w;
      stateRef.current.folder = nextFolder;
      stateRef.current.tracks = trList;
      stateRef.current.idx = clampedIdx;

      if (audio) {
        const nextOffset = tc ? safeResume : 0;
        streamOffsetRef.current = nextOffset;
        const query = tc
          ? `?transcode=1&format=${fmt}&bitrate=${br}${nextOffset > 0.1 ? `&start=${nextOffset.toFixed(2)}` : ''}`
          : '';

        if (tc && !autoPlay) {
          // Defer transcoded stream until user explicitly plays to avoid spawning idle FFmpeg
          audio.pause();
          if (audio.getAttribute('src')) {
            audio.removeAttribute('src');
            audio.load();
          }
          setPlaying(false);
          deferredStreamRef.current = {
            workId: w.id,
            relPath: tr.rel_path,
            query,
            resumeSec: safeResume,
            bitrate: br,
            format: fmt,
            trackDur: trDur,
          };
        } else {
          if (!tc && safeResume > 0.5) {
            pendingSeekRef.current = safeResume;
          }

          audio.src = mediaUrl(w.id, tr.rel_path, query);
          audio.load();
          audio.playbackRate = stateRef.current.speed;

          let seekDone = false;
          const applyDirectSeek = () => {
            if (seq !== loadSeqRef.current || tc || seekDone) return;
            const target = pendingSeekRef.current ?? safeResume;
            if (target > 0.5 && (!Number.isFinite(audio.duration) || target < audio.duration - 1)) {
              if (Math.abs((audio.currentTime || 0) - target) > 1.0) {
                try {
                  audio.currentTime = target;
                  setCurrentTime(target);
                } catch {}
              } else {
                seekDone = true;
                pendingSeekRef.current = null;
              }
            } else {
              seekDone = true;
              pendingSeekRef.current = null;
            }
          };

          const cleanup = () => {
            audio.removeEventListener('loadedmetadata', onMeta);
            audio.removeEventListener('canplay', onCanPlay);
          };

          const onMeta = () => {
            audio.removeEventListener('loadedmetadata', onMeta);
            if (seq !== loadSeqRef.current) return;
            audio.playbackRate = stateRef.current.speed;
            if (!tc) {
              if (Number.isFinite(audio.duration) && audio.duration > 0) setDuration(audio.duration);
              applyDirectSeek();
            } else {
              if (trDur > 0) {
                setDuration(trDur);
              } else if (Number.isFinite(audio.duration) && audio.duration > 0) {
                setDuration(nextOffset + audio.duration);
              }
              setCurrentTime(nextOffset);
            }
          };
          const onCanPlay = () => {
            audio.removeEventListener('canplay', onCanPlay);
            if (seq !== loadSeqRef.current) return;
            audio.playbackRate = stateRef.current.speed;
            applyDirectSeek();
          };

          audio.addEventListener('loadedmetadata', onMeta);
          audio.addEventListener('canplay', onCanPlay);
          loadCleanupRef.current = cleanup;

          if (autoPlay) {
            const p = audio.play();
            if (p && typeof p.catch === 'function') {
              p.catch(err => {
                if (seq !== loadSeqRef.current) return;
                const errName = (err as { name?: string } | null)?.name;
                if (errName === 'AbortError') return;
                if (errName === 'NotSupportedError' && !tc && stateRef.current.ffmpeg) {
                  const fallbackPos = getEffectiveCurrentTime();
                  setTranscodeOverride(true);
                  stateRef.current.transcodeOverride = true;
                  saveTranscodeOverride(stateRef.current.userId, true);
                  toast('当前格式移动端不支持直出，已自动切换转码');
                  loadTrack(
                    w,
                    trList,
                    clampedIdx,
                    fallbackPos,
                    true,
                    nextFolder,
                    stateRef.current.windowOpen,
                    true,
                  );
                } else {
                  setPlaying(false);
                  toast('请点击播放按钮开始播放');
                }
              });
            }
          }
        }
      }

      void loadSubtitle(w.id, tr);

      // Media Session metadata
      if ('mediaSession' in navigator) {
        try {
          const cov = coverUrl(w);
          navigator.mediaSession.metadata = new MediaMetadata({
            title: tr.title,
            artist: w.vas?.length ? w.vas.join(' / ') : w.circle || w.rj_code,
            album: w.title,
            artwork: cov ? [{ src: cov, sizes: '512x512', type: 'image/jpeg' }] : [],
          });
        } catch {}
      }

      persistLocal();
      if (autoPlay) savePlaybackState(false);
    },
    [getEffectiveCurrentTime, loadSubtitle, persistLocal, savePlaybackState, shouldTranscode, toast],
  );

  const startPlayback = useCallback(
    (
      w: WorkSummary,
      trList: AudioTrack[],
      nextIdx = 0,
      resumeSec = 0,
      openWin = true,
      folderName = '',
    ) => {
      loadTrack(w, trList, nextIdx, resumeSec, true, folderName, openWin);
    },
    [loadTrack],
  );

  const setSleepTimer = useCallback((mode: SleepMode, mins = 0) => {
    setSleepMode(mode);
    setSleepMinutes(mode === 'mins' ? mins : 0);
    setSleepEnd(mode === 'mins' ? Date.now() + mins * 60000 : 0);
  }, []);

  const playPrev = useCallback(() => {
    const s = stateRef.current;
    const audio = audioRef.current;
    if (!s.work || !s.tracks.length) return;
    const realPos = getEffectiveCurrentTime();
    if (audio && realPos > 4) {
      if (shouldTranscode()) {
        const wasPlaying = !audio.paused && !deferredStreamRef.current;
        loadTrack(s.work, s.tracks, s.idx, 0, wasPlaying, s.folder, s.windowOpen, s.transcodeOverride);
      } else {
        pendingSeekRef.current = null;
        audio.currentTime = 0;
        setCurrentTime(0);
      }
      return;
    }
    const prev = s.idx > 0 ? s.idx - 1 : s.tracks.length - 1;
    loadTrack(s.work, s.tracks, prev, 0, true, s.folder, s.windowOpen);
  }, [getEffectiveCurrentTime, loadTrack, shouldTranscode]);

  const playNext = useCallback(
    (manual = false) => {
      const s = stateRef.current;
      if (!s.work || !s.tracks.length) return;
      if (!manual && s.sleepMode === 'track_end') {
        savePlaybackState(false);
        setSleepTimer('off');
        audioRef.current?.pause();
        toast('已播完本轨，定时关闭生效');
        return;
      }
      if (!manual && s.loop === 'one') {
        loadTrack(s.work, s.tracks, s.idx, 0, true, s.folder, s.windowOpen);
        return;
      }
      if (s.loop === 'rand') {
        const next = Math.floor(Math.random() * s.tracks.length);
        loadTrack(s.work, s.tracks, next, 0, true, s.folder, s.windowOpen);
        return;
      }
      if (s.idx + 1 < s.tracks.length) {
        loadTrack(s.work, s.tracks, s.idx + 1, 0, true, s.folder, s.windowOpen);
      } else if (s.loop === 'list' || manual) {
        loadTrack(s.work, s.tracks, 0, 0, true, s.folder, s.windowOpen);
      } else {
        savePlaybackState(true);
        setPlaying(false);
      }
    },
    [loadTrack, savePlaybackState, setSleepTimer, toast],
  );

  // Sleep countdown interval
  useEffect(() => {
    if (sleepMode !== 'mins' || !sleepEnd) return;
    const id = window.setInterval(() => {
      if (sleepEnd - Date.now() <= 0) {
        setSleepTimer('off');
        audioRef.current?.pause();
        toast('定时关闭已触发，已暂停播放');
      } else {
        setSleepTick(t => t + 1);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [sleepMode, sleepEnd, setSleepTimer, toast]);

  // Sync active stream when prefs.transcodeMode, prefs.transcodeFormat, or prefs.transcodeBitrate changes
  const prevTranscodeModeRef = useRef(prefs.transcodeMode);
  useEffect(() => {
    const s = stateRef.current;
    let effectiveOverride = s.transcodeOverride;
    if (prevTranscodeModeRef.current !== prefs.transcodeMode) {
      prevTranscodeModeRef.current = prefs.transcodeMode;
      effectiveOverride = null;
      setTranscodeOverride(null);
      stateRef.current.transcodeOverride = null;
      saveTranscodeOverride(s.userId, null);
      onUpdatePrefs?.({ playerTranscodeOverride: null });
    }
    if (!s.work || !s.tracks[s.idx]) return;
    const desiredTc = shouldTranscode(effectiveOverride);
    const desiredBr = Number(prefs.transcodeBitrate) || 128;
    const desiredFmt: 'mp3' | 'aac' = prefs.transcodeFormat === 'aac' ? 'aac' : 'mp3';
    const streamDiffers =
      desiredTc !== activeStreamTranscodedRef.current ||
      (desiredTc &&
        (desiredBr !== activeStreamBitrateRef.current || desiredFmt !== activeStreamFormatRef.current));
    if (!streamDiffers) return;
    const audio = audioRef.current;
    const curPos = getEffectiveCurrentTime();
    const wasPlaying = Boolean(audio && !audio.paused && !deferredStreamRef.current);
    loadTrack(s.work, s.tracks, s.idx, curPos, wasPlaying, s.folder, s.windowOpen, effectiveOverride);
  }, [
    prefs.transcodeMode,
    prefs.transcodeFormat,
    prefs.transcodeBitrate,
    ffmpeg,
    shouldTranscode,
    getEffectiveCurrentTime,
    loadTrack,
  ]);

  // Reset player state cleanly when userId changes or on unmount
  const prevUserIdRef = useRef(userId);
  useEffect(() => {
    if (prevUserIdRef.current !== userId) {
      prevUserIdRef.current = userId;
      loadCleanupRef.current?.();
      loadCleanupRef.current = null;
      deferredStreamRef.current = null;
      pendingSeekRef.current = null;
      streamOffsetRef.current = 0;
      activeStreamTranscodedRef.current = false;
      loadSeqRef.current += 1;
      cancelSubtitle();
      clearMediaSession();
      const audio = audioRef.current;
      if (audio) {
        audio.pause();
        if (audio.getAttribute('src')) {
          audio.removeAttribute('src');
          audio.load();
        }
      }
      const nextOv = loadSavedTranscodeOverride(userId);
      setWork(null);
      setFolder('');
      setTracks([]);
      setIdx(-1);
      setPlaying(false);
      setCurrentTime(0);
      setDuration(0);
      setSubtitles([]);
      setActiveSubIdx(-1);
      setWindowOpenState(false);
      setSleepMode('off');
      setSleepEnd(0);
      setTranscodeOverride(nextOv);
      stateRef.current.userId = userId;
      stateRef.current.work = null;
      stateRef.current.tracks = [];
      stateRef.current.idx = -1;
      stateRef.current.transcodeOverride = nextOv;
    }
  }, [userId, cancelSubtitle]);

  useEffect(() => {
    return () => {
      loadCleanupRef.current?.();
      loadCleanupRef.current = null;
      deferredStreamRef.current = null;
      pendingSeekRef.current = null;
      loadSeqRef.current += 1;
      cancelSubtitle();
      clearMediaSession();
      const audio = audioRef.current;
      if (audio) {
        audio.pause();
        if (audio.getAttribute('src')) {
          audio.removeAttribute('src');
          audio.load();
        }
      }
    };
  }, []);

  const setWindowOpen = useCallback((open: boolean) => {
    setWindowOpenState(Boolean(open) && Boolean(stateRef.current.work));
  }, []);

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (deferredStreamRef.current) {
      const s = stateRef.current;
      const def = deferredStreamRef.current;
      if (s.work && s.tracks[s.idx]) {
        loadTrack(s.work, s.tracks, s.idx, def.resumeSec, true, s.folder, s.windowOpen, s.transcodeOverride);
      }
      return;
    }
    if (audio.paused) void audio.play().catch(() => {});
    else audio.pause();
  }, [loadTrack]);

  const pause = useCallback(() => {
    const audio = audioRef.current;
    if (audio && !audio.paused) {
      audio.pause();
    }
  }, []);

  const seekTo = useCallback(
    (sec: number) => {
      const s = stateRef.current;
      const audio = audioRef.current;
      if (!audio) return;
      const tr = s.tracks[s.idx];
      const tc = shouldTranscode();
      const totalDur =
        !tc && Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : tr?.duration_sec || (Number.isFinite(audio.duration) ? streamOffsetRef.current + audio.duration : 0);
      if (!totalDur || !Number.isFinite(totalDur)) return;
      const clamped = Math.max(0, Math.min(totalDur, sec));
      if (tc && s.work && tr) {
        const wasPlaying = !audio.paused && !deferredStreamRef.current;
        loadTrack(s.work, s.tracks, s.idx, clamped, wasPlaying, s.folder, s.windowOpen, s.transcodeOverride);
        return;
      }
      if (audio.readyState >= 1) {
        pendingSeekRef.current = null;
        audio.currentTime = clamped;
      } else {
        pendingSeekRef.current = clamped;
      }
      setCurrentTime(clamped);
    },
    [loadTrack, shouldTranscode],
  );

  const skipBy = useCallback(
    (deltaSec: number) => {
      const s = stateRef.current;
      const audio = audioRef.current;
      if (!audio) return;
      const tr = s.tracks[s.idx];
      const tc = shouldTranscode();
      const totalDur =
        !tc && Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : tr?.duration_sec || 1e9;
      const cur = getEffectiveCurrentTime();
      const next = Math.max(0, Math.min(totalDur, cur + deltaSec));
      if (tc && s.work && tr) {
        const wasPlaying = !audio.paused && !deferredStreamRef.current;
        loadTrack(s.work, s.tracks, s.idx, next, wasPlaying, s.folder, s.windowOpen, s.transcodeOverride);
        return;
      }
      if (audio.readyState >= 1) {
        pendingSeekRef.current = null;
        audio.currentTime = next;
      } else {
        pendingSeekRef.current = next;
      }
      setCurrentTime(next);
    },
    [getEffectiveCurrentTime, loadTrack, shouldTranscode],
  );

  // Wire global pagehide/visibility + Media Session handlers
  useEffect(() => {
    const onHide = () => {
      const audio = audioRef.current;
      if (audio && !audio.paused && !audio.ended) savePlaybackState(false, true);
    };
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        const audio = audioRef.current;
        if (audio && !audio.paused && !audio.ended) savePlaybackState(false, true);
      }
    };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVis);
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.setActionHandler('play', () => togglePlay());
        navigator.mediaSession.setActionHandler('pause', () => audioRef.current?.pause());
        navigator.mediaSession.setActionHandler('previoustrack', () => playPrev());
        navigator.mediaSession.setActionHandler('nexttrack', () => playNext(true));
        navigator.mediaSession.setActionHandler('seekbackward', details =>
          skipBy(-(details.seekOffset || 15)),
        );
        navigator.mediaSession.setActionHandler('seekforward', details =>
          skipBy(details.seekOffset || 15),
        );
        navigator.mediaSession.setActionHandler('seekto', details => {
          if (typeof details.seekTime === 'number' && Number.isFinite(details.seekTime)) {
            seekTo(details.seekTime);
          }
        });
      } catch {}
    }
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVis);
      if ('mediaSession' in navigator) {
        try {
          for (const action of [
            'play',
            'pause',
            'previoustrack',
            'nexttrack',
            'seekbackward',
            'seekforward',
            'seekto',
          ] as MediaSessionAction[]) {
            navigator.mediaSession.setActionHandler(action, null);
          }
        } catch {}
      }
    };
  }, [playNext, playPrev, savePlaybackState, seekTo, skipBy, togglePlay]);

  // Sync MediaSession position state for lock-screen / OS scrubbers
  useEffect(() => {
    if (!('mediaSession' in navigator) || typeof navigator.mediaSession.setPositionState !== 'function') {
      return;
    }
    if (!work || !Number.isFinite(duration) || duration <= 0) return;
    try {
      navigator.mediaSession.setPositionState({
        duration,
        playbackRate: Number.isFinite(speed) && speed > 0 ? speed : 1,
        position: Math.max(0, Math.min(duration, currentTime)),
      });
    } catch {}
  }, [work, duration, speed, Math.floor(currentTime / 2)]);

  const setLoopMode = useCallback(
    (next: LoopMode) => {
      setLoop(next);
      stateRef.current.loop = next;
      persistLocal();
      onUpdatePrefs?.({ playerLoop: next });
    },
    [onUpdatePrefs, persistLocal],
  );

  const cycleLoop = useCallback(() => {
    const order: LoopMode[] = ['seq', 'list', 'one', 'rand'];
    const next = order[(order.indexOf(stateRef.current.loop) + 1) % order.length];
    setLoop(next);
    stateRef.current.loop = next;
    persistLocal();
    onUpdatePrefs?.({ playerLoop: next });
  }, [onUpdatePrefs, persistLocal]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.volume = volume;
      audio.muted = muted;
    }
    try {
      localStorage.setItem(volKeyFor(stateRef.current.userId), JSON.stringify({ volume, muted }));
    } catch {}
  }, [volume, muted]);

  const setVolume = useCallback(
    (vol: number) => {
      const clamped = Math.max(0, Math.min(1, Number(vol) || 0));
      const nextMuted = clamped <= 0.001;
      setVolState({ volume: clamped, muted: nextMuted });
      onUpdatePrefs?.({ playerVolume: clamped, playerMuted: nextMuted });
    },
    [onUpdatePrefs],
  );

  const toggleMute = useCallback(() => {
    const next = muted
      ? { volume: volume > 0.05 ? volume : 0.7, muted: false }
      : { volume, muted: true };
    setVolState(next);
    onUpdatePrefs?.({ playerVolume: next.volume, playerMuted: next.muted });
  }, [muted, onUpdatePrefs, volume]);

  const setSpeed = useCallback(
    (sp: number) => {
      setSpeedState(sp);
      stateRef.current.speed = sp;
      if (audioRef.current) audioRef.current.playbackRate = sp;
      persistLocal();
      onUpdatePrefs?.({ playerSpeed: sp });
    },
    [onUpdatePrefs, persistLocal],
  );

  const toggleTranscode = useCallback(() => {
    const s = stateRef.current;
    if (!s.ffmpeg) {
      toast('服务端未检测到 FFMPEG，当前仅支持无损直出');
      return;
    }
    const next = !shouldTranscode();
    const audio = audioRef.current;
    const pos = getEffectiveCurrentTime();
    const wasPlaying = Boolean(audio && !audio.paused && !deferredStreamRef.current);
    setTranscodeOverride(next);
    stateRef.current.transcodeOverride = next;
    saveTranscodeOverride(s.userId, next);
    onUpdatePrefs?.({ playerTranscodeOverride: next });
    if (s.work && s.tracks[s.idx]) {
      loadTrack(s.work, s.tracks, s.idx, pos, wasPlaying, s.folder, s.windowOpen, next);
    }
    const fmtLabel = s.prefs.transcodeFormat === 'aac' ? 'AAC' : 'MP3';
    toast(next ? `音质切换：${s.prefs.transcodeBitrate}K ${fmtLabel}` : '音质切换：HI-RES 无损');
  }, [getEffectiveCurrentTime, loadTrack, onUpdatePrefs, shouldTranscode, toast]);

  const toggleFavorite = useCallback(async () => {
    const w = stateRef.current.work;
    if (!w) return;
    const nextFav = !w.favorite;
    try {
      await voiceApi.updateWorkState(w.id, { favorite: nextFav });
      setWork(prev => (prev && prev.id === w.id ? { ...prev, favorite: nextFav } : prev));
      onWorkFavoriteChanged?.(w.id, nextFav);
      toast(nextFav ? '已收藏该音声专辑' : '已取消收藏');
      onStatsChanged();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  }, [onStatsChanged, onWorkFavoriteChanged, toast]);

  const syncWorkFavorite = useCallback((workId: number, fav: boolean) => {
    setWork(prev => (prev && prev.id === workId ? { ...prev, favorite: fav } : prev));
  }, []);

  const stopAndClose = useCallback(() => {
    const audio = audioRef.current;
    if (audio && !audio.ended && !deferredStreamRef.current) {
      savePlaybackState(false);
    }
    loadCleanupRef.current?.();
    loadCleanupRef.current = null;
    deferredStreamRef.current = null;
    pendingSeekRef.current = null;
    streamOffsetRef.current = 0;
    activeStreamTranscodedRef.current = false;
    loadSeqRef.current += 1;
    cancelSubtitle();
    clearMediaSession();
    if (audio) {
      audio.pause();
      if (audio.getAttribute('src')) {
        audio.removeAttribute('src');
        audio.load();
      }
    }
    setWork(null);
    setTracks([]);
    setIdx(-1);
    setPlaying(false);
    setSubtitles([]);
    setActiveSubIdx(-1);
    setCurrentTime(0);
    setDuration(0);
    setWindowOpenState(false);
    setSleepTimer('off');
    stateRef.current.work = null;
    stateRef.current.folder = '';
    stateRef.current.tracks = [];
    stateRef.current.idx = -1;
    suppressPauseSaveRef.current = false;
    try {
      localStorage.removeItem(sessionKeyFor(stateRef.current.userId));
    } catch {}
    onUpdatePrefs?.({ playerLastSession: null });
  }, [cancelSubtitle, onUpdatePrefs, savePlaybackState, setSleepTimer]);

  const resetIfWorkMatches = useCallback((workIds: Set<number>) => {
    if (stateRef.current.work && workIds.has(stateRef.current.work.id)) {
      loadCleanupRef.current?.();
      loadCleanupRef.current = null;
      deferredStreamRef.current = null;
      pendingSeekRef.current = null;
      streamOffsetRef.current = 0;
      activeStreamTranscodedRef.current = false;
      loadSeqRef.current += 1;
      cancelSubtitle();
      clearMediaSession();
      const audio = audioRef.current;
      if (audio) {
        audio.pause();
        if (audio.getAttribute('src')) {
          audio.removeAttribute('src');
          audio.load();
        }
      }
      setWork(null);
      setTracks([]);
      setIdx(-1);
      setPlaying(false);
      setSubtitles([]);
      setActiveSubIdx(-1);
      setCurrentTime(0);
      setDuration(0);
      setWindowOpenState(false);
      setSleepTimer('off');
      stateRef.current.work = null;
      stateRef.current.folder = '';
      stateRef.current.tracks = [];
      stateRef.current.idx = -1;
      suppressPauseSaveRef.current = false;
    }
    try {
      const sKey = sessionKeyFor(stateRef.current.userId);
      const saved = JSON.parse(localStorage.getItem(sKey) || 'null') as { workId?: number } | null;
      if (saved?.workId && workIds.has(saved.workId)) {
        localStorage.removeItem(sKey);
      }
    } catch {}
    const serverSnap = stateRef.current.prefs.playerLastSession;
    if (serverSnap && workIds.has(serverSnap.workId)) {
      onUpdatePrefs?.({ playerLastSession: null });
    }
  }, [cancelSubtitle, onUpdatePrefs, setSleepTimer]);

  const restoreSession = useCallback(async () => {
    if (stateRef.current.work) return;
    const uid = stateRef.current.userId;
    const curPrefs = stateRef.current.prefs;
    const autoResume = curPrefs.autoResume !== false;

    // Apply server-synced player controls first (multi-device sync)
    if (curPrefs.playerLoop) {
      setLoop(curPrefs.playerLoop);
      stateRef.current.loop = curPrefs.playerLoop;
    }
    if (typeof curPrefs.playerSpeed === 'number' && Number.isFinite(curPrefs.playerSpeed)) {
      setSpeedState(curPrefs.playerSpeed);
      stateRef.current.speed = curPrefs.playerSpeed;
    }
    if (typeof curPrefs.playerVolume === 'number' && Number.isFinite(curPrefs.playerVolume)) {
      setVolState({
        volume: Math.max(0, Math.min(1, curPrefs.playerVolume)),
        muted: Boolean(curPrefs.playerMuted),
      });
    }
    const syncedOv = loadSavedTranscodeOverride(uid, curPrefs.playerTranscodeOverride);
    setTranscodeOverride(syncedOv);
    stateRef.current.transcodeOverride = syncedOv;

    let localSnap: {
      workId?: number;
      folder?: string;
      trackRel?: string;
      positionSec?: number;
      loop?: LoopMode;
      speed?: number;
      transcodeOverride?: boolean | null;
      ts?: number;
    } | null = null;
    try {
      localSnap = JSON.parse(localStorage.getItem(sessionKeyFor(uid)) || 'null');
    } catch {}

    const serverSnap = curPrefs.playerLastSession || null;
    const localTs = Number(localSnap?.ts || 0);
    const serverTs = Number(serverSnap?.updatedAt || 0);

    // Prefer whichever session snapshot (server vs local) is fresher, enabling cross-device continuity
    const useServer = Boolean(serverSnap?.workId && (!localSnap?.workId || serverTs >= localTs));
    const snap = useServer
      ? {
          workId: serverSnap!.workId,
          folder: serverSnap!.folder,
          trackRel: serverSnap!.trackRel,
          positionSec: serverSnap!.positionSec,
        }
      : localSnap;

    if (!snap?.workId) return;
    try {
      const data = await voiceApi.getWork(snap.workId);
      if (stateRef.current.userId !== uid || stateRef.current.work) return;
      const w = data.work;
      const m = data.media;
      if (!w || !m?.folders?.length) return;
      const f = autoResume
        ? m.folders.find(x => x.folder === snap?.folder) ||
          m.folders.find(x => x.tracks.some(t => t.rel_path === snap?.trackRel)) ||
          m.folders[0]
        : m.folders[0];
      const matchedIdx = f.tracks.findIndex(t => t.rel_path === snap?.trackRel);
      const tIdx = autoResume ? Math.max(0, matchedIdx) : 0;

      const snapPos =
        typeof snap.positionSec === 'number' && Number.isFinite(snap.positionSec) && snap.positionSec >= 0
          ? snap.positionSec
          : null;
      const serverPos = Number(w.position_sec || 0);
      const sameTrack = Boolean(w.last_track && snap.trackRel && w.last_track === snap.trackRel);
      const resumePos = autoResume
        ? snapPos !== null
          ? snapPos
          : sameTrack && Number.isFinite(serverPos) && serverPos > 0
            ? serverPos
            : 0
        : 0;
      loadTrack(w, f.tracks, tIdx, resumePos, false, f.folder, false, syncedOv);
    } catch {}
  }, [loadTrack]);

  const sleepLabel = useMemo(() => {
    void sleepTick;
    if (sleepMode === 'off') return 'OFF';
    if (sleepMode === 'track_end') return 'END';
    const sec = Math.max(0, Math.ceil((sleepEnd - Date.now()) / 1000));
    return fmtDur(sec);
  }, [sleepMode, sleepEnd, sleepTick]);

  const transcoding = shouldTranscode();
  const transcodeFormat: 'mp3' | 'aac' = prefs.transcodeFormat === 'aac' ? 'aac' : 'mp3';
  const bitrate = Number(prefs.transcodeBitrate) || 128;

  const coreValue = useMemo<PlayerContextValue>(
    () => ({
      work,
      folder,
      tracks,
      idx,
      playing,
      loop,
      speed,
      volume,
      muted,
      transcoding,
      transcodeFormat,
      bitrate,
      sleepMode,
      sleepMinutes,
      subtitles,
      viewMode,
      windowOpen,
      setWindowOpen,
      setViewMode,
      startPlayback,
      togglePlay,
      pause,
      seekTo,
      skipBy,
      playPrev,
      playNext,
      cycleLoop,
      setLoopMode,
      setSpeed,
      setVolume,
      toggleMute,
      toggleTranscode,
      setSleepTimer,
      toggleFavorite,
      stopAndClose,
      resetIfWorkMatches,
      restoreSession,
      syncWorkFavorite,
    }),
    [
      work,
      folder,
      tracks,
      idx,
      playing,
      loop,
      speed,
      volume,
      muted,
      transcoding,
      transcodeFormat,
      bitrate,
      sleepMode,
      sleepMinutes,
      subtitles,
      viewMode,
      windowOpen,
      setWindowOpen,
      startPlayback,
      togglePlay,
      pause,
      seekTo,
      skipBy,
      playPrev,
      playNext,
      cycleLoop,
      setLoopMode,
      setSpeed,
      setVolume,
      toggleMute,
      toggleTranscode,
      setSleepTimer,
      toggleFavorite,
      stopAndClose,
      resetIfWorkMatches,
      restoreSession,
      syncWorkFavorite,
    ],
  );

  const timeValue = useMemo<PlayerTimeValue>(
    () => ({ currentTime, duration, activeSubIdx, sleepLabel }),
    [currentTime, duration, activeSubIdx, sleepLabel],
  );

  return (
    <PlayerContext.Provider value={coreValue}>
      <PlayerTimeContext.Provider value={timeValue}>
        {children}
      </PlayerTimeContext.Provider>
      <audio
        ref={audioRef}
        preload="metadata"
        playsInline
        onPlay={() => {
          suppressPauseSaveRef.current = false;
          setPlaying(true);
        }}
        onPause={e => {
          setPlaying(false);
          if (!e.currentTarget.ended && !deferredStreamRef.current) {
            if (suppressPauseSaveRef.current) {
              suppressPauseSaveRef.current = false;
            } else {
              savePlaybackState(false);
            }
          }
        }}
        onEnded={() => playNext(false)}
        onSeeked={e => {
          const audio = e.currentTarget;
          if (pendingSeekRef.current !== null) {
            if (Math.abs((audio.currentTime || 0) - pendingSeekRef.current) <= 1.0) {
              pendingSeekRef.current = null;
            }
          }
          if (!audio.ended) savePlaybackState(false);
        }}
        onLoadedMetadata={e => {
          if (!activeStreamTranscodedRef.current) {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setDuration(d);
          }
        }}
        onError={() => {
          const s = stateRef.current;
          const audio = audioRef.current;
          if (!s.work || !s.tracks[s.idx] || !audio || !audio.getAttribute('src')) return;
          if (!activeStreamTranscodedRef.current && s.ffmpeg) {
            const curPos = getEffectiveCurrentTime();
            const wasPlaying = !audio.paused || playingRef.current;
            setTranscodeOverride(true);
            stateRef.current.transcodeOverride = true;
            saveTranscodeOverride(s.userId, true);
            toast('当前音频格式不支持直出，已自动切换转码播放');
            loadTrack(s.work, s.tracks, s.idx, curPos, wasPlaying, s.folder, s.windowOpen, true);
          }
        }}
        onTimeUpdate={e => {
          const audio = e.currentTarget;
          if (deferredStreamRef.current) return;
          if (pendingSeekRef.current !== null) {
            if (Math.abs((audio.currentTime || 0) - pendingSeekRef.current) <= 1.0) {
              pendingSeekRef.current = null;
            } else {
              return;
            }
          }
          const t = streamOffsetRef.current + (audio.currentTime || 0);
          setCurrentTime(t);
          const cues = stateRef.current.subtitles;
          if (cues.length) {
            const found = cues.findIndex(c => t >= c.start && t < c.end);
            setActiveSubIdx(prev => (prev === found ? prev : found));
          }
          if (!audio.paused && !audio.ended) {
            const now = Date.now();
            if (now - stateRef.current.lastSaveTs > 5000) {
              stateRef.current.lastSaveTs = now;
              savePlaybackState(false);
            }
          }
        }}
      />
    </PlayerContext.Provider>
  );
}
