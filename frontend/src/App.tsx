import { Component, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { setMediaToken, setOnAuthRequired, voiceApi } from './api/client';
import {
  DEFAULT_PREFS,
  type AuthMeResponse,
  type FacetsData,
  type LibraryStats,
  type MediaImage,
  type ScanStatus,
  type UserInfo,
  type UserPrefs,
  type WorkSummary,
} from './api/types';
import { AccountMenu, AppShell, DialogProvider, ToastProvider, useToast, type NavItem } from './components/endfield';
import { PlayerProvider, usePlayer } from './context/PlayerContext';
import { AuthGate } from './features/auth/AuthGate';
import { CollectModal } from './features/collections/CollectModal';
import { CollectionsPage } from './features/collections/CollectionsPage';
import { LibraryPage, type LibraryFilters } from './features/library/LibraryPage';
import { FloatingPlayer } from './features/player/FloatingPlayer';
import { SettingsPage } from './features/settings/SettingsPage';
import { Lightbox, type LightboxState } from './features/viewers/Lightbox';
import { MediaPreviewModal, type PreviewSession, type VideoEpisode } from './features/viewers/MediaPreviewModal';
import { WorkDetailPage } from './features/work/WorkDetailPage';
import { useNavHistory } from './hooks/useNavHistory';
import { useScrollLock } from './hooks/useScrollLock';
import { useTheme, type ThemeMode, type ThemePref } from './hooks/useTheme';

type TabId = 'library' | 'collections' | 'settings';

const VALID_TABS: readonly TabId[] = ['library', 'collections', 'settings'];

function parseRouteHash(rawHash: string): { tab: TabId; workId: number | null } {
  try {
    const parts = rawHash.replace(/^#\/?/, '').split('/').filter(Boolean);
    let tab: TabId = 'library';
    let workId: number | null = null;
    if (parts[0] && VALID_TABS.includes(parts[0] as TabId)) {
      tab = parts[0] as TabId;
      if (parts[1] === 'work' && parts[2]) {
        const n = Number(parts[2]);
        if (Number.isInteger(n) && n > 0) workId = n;
      }
    } else if (parts[0] === 'work' && parts[1]) {
      const n = Number(parts[1]);
      if (Number.isInteger(n) && n > 0) workId = n;
    }
    return { tab, workId };
  } catch {
    return { tab: 'library', workId: null };
  }
}

function parseInitialRoute(): { tab: TabId; workId: number | null } {
  return parseRouteHash(window.location.hash);
}

const NAV_ITEMS: NavItem[] = [
  { id: 'library', idx: '01', cn: '音声档案', mobileCn: '档案', en: 'ARCHIVE', crumb: '01 // 音声档案 ARCHIVE' },
  { id: 'collections', idx: '02', cn: '个人收藏', mobileCn: '收藏', en: 'COLLECTIONS', crumb: '02 // 个人收藏 COLLECTIONS' },
  { id: 'settings', idx: '03', cn: '系统设置', mobileCn: '设置', en: 'SETTINGS', crumb: '03 // 系统设置 SETTINGS' },
];

const INITIAL_FILTERS: LibraryFilters = {
  q: '',
  qfilter: 'all',
  hidePlayed: false,
  subOnly: false,
  ageRating: '',
  circle: '',
  va: '',
  tag: '',
  sort: 'release_desc',
};

const LIB_STATE_KEY = 'vh_lib_state_v1';
function libStateKeyFor(userId: number): string {
  return `${LIB_STATE_KEY}:u${userId}`;
}
const VALID_SORTS = new Set([
  'random',
  'recent_play',
  'release_desc',
  'release_asc',
  'newest',
  'oldest',
  'rj_desc',
  'rj_asc',
  'duration_desc',
  'duration_asc',
]);

function loadSavedLibraryState(prefs: UserPrefs, userId: number): { filters: LibraryFilters; page: number } {
  const persistedHidePlayed = Boolean(prefs.hide_played);
  const persistedSubOnly = Boolean(prefs.subtitle_only);
  const persistedSort = prefs.sort && VALID_SORTS.has(prefs.sort) ? prefs.sort : INITIAL_FILTERS.sort;
  try {
    const raw = sessionStorage.getItem(libStateKeyFor(userId));
    if (raw) {
      const parsed = JSON.parse(raw) as { filters?: Partial<LibraryFilters>; page?: number };
      if (parsed && parsed.filters && typeof parsed.filters === 'object') {
        const qf = parsed.filters.qfilter;
        const validQf: LibraryFilters['qfilter'] =
          qf === 'listening' || qf === 'listened' ? qf : 'all';
        const ar = parsed.filters.ageRating;
        const validAr: LibraryFilters['ageRating'] =
          ar === 'all_ages' || ar === 'r15' || ar === 'r18' ? ar : '';
        return {
          filters: {
            ...INITIAL_FILTERS,
            q: String(parsed.filters.q || ''),
            circle: String(parsed.filters.circle || ''),
            va: String(parsed.filters.va || ''),
            tag: String(parsed.filters.tag || ''),
            qfilter: persistedHidePlayed && (validQf === 'listening' || validQf === 'listened') ? 'all' : validQf,
            ageRating: validAr,
            hidePlayed: persistedHidePlayed,
            subOnly: persistedSubOnly,
            sort: persistedSort,
          },
          page: typeof parsed.page === 'number' && parsed.page >= 1 ? Math.floor(parsed.page) : 1,
        };
      }
    }
  } catch {}
  return {
    filters: {
      ...INITIAL_FILTERS,
      hidePlayed: persistedHidePlayed,
      subOnly: persistedSubOnly,
      sort: persistedSort,
    },
    page: 1,
  };
}

const PREFS_KEY = 'vh_prefs_v2';
const VALID_PAGE_SIZES = [30, 50, 80, 100] as const;

function prefsKeyFor(userId: number): string {
  return `${PREFS_KEY}:u${userId}`;
}

function sanitizePageSize(val: unknown): UserPrefs['pageSize'] {
  const n = Number(val);
  if ((VALID_PAGE_SIZES as readonly number[]).includes(n)) {
    return n as UserPrefs['pageSize'];
  }
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_PREFS.pageSize;
  if (n <= 40) return 30;
  if (n <= 65) return 50;
  if (n <= 90) return 80;
  return 100;
}

function normalizePrefs(raw?: Partial<UserPrefs>): UserPrefs {
  const merged = { ...DEFAULT_PREFS, ...(raw || {}) };
  const libraryLayout: UserPrefs['libraryLayout'] =
    merged.libraryLayout === 'waterfall' ? 'waterfall' : 'grid';
  const transcodeFormat: UserPrefs['transcodeFormat'] =
    merged.transcodeFormat === 'aac' ? 'aac' : 'mp3';
  const playerLoop: UserPrefs['playerLoop'] =
    merged.playerLoop === 'list' || merged.playerLoop === 'one' || merged.playerLoop === 'rand'
      ? merged.playerLoop
      : 'seq';
  const rawSpeed = Number(merged.playerSpeed);
  const playerSpeed = Number.isFinite(rawSpeed) && rawSpeed >= 0.5 && rawSpeed <= 3 ? rawSpeed : 1;
  const rawVol = Number(merged.playerVolume);
  const playerVolume = Number.isFinite(rawVol) ? Math.max(0, Math.min(1, rawVol)) : 1;
  const playerMuted = Boolean(merged.playerMuted);
  const playerTranscodeOverride =
    typeof merged.playerTranscodeOverride === 'boolean' ? merged.playerTranscodeOverride : null;
  const hide_played = Boolean(merged.hide_played);
  const subtitle_only = Boolean(merged.subtitle_only);
  const sort =
    typeof merged.sort === 'string' && VALID_SORTS.has(merged.sort)
      ? merged.sort
      : INITIAL_FILTERS.sort;
  return {
    ...merged,
    libraryLayout,
    transcodeFormat,
    pageSize: sanitizePageSize(merged.pageSize),
    playerLoop,
    playerSpeed,
    playerVolume,
    playerMuted,
    playerTranscodeOverride,
    hide_played,
    subtitle_only,
    sort,
  };
}

function loadLocalPrefs(userId?: number): UserPrefs {
  if (!userId) return { ...DEFAULT_PREFS };
  try {
    const raw = localStorage.getItem(prefsKeyFor(userId));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UserPrefs>;
      if (parsed && typeof parsed === 'object') return normalizePrefs(parsed);
    }
  } catch {}
  return { ...DEFAULT_PREFS };
}

function sameStringList(a?: string[], b?: string[]): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

interface FavSyncEvent {
  workId: number;
  favorite: boolean;
  seq: number;
}

interface WorkSyncEvent {
  workId: number;
  patch: { play_status?: string; last_track?: string; position_sec?: number };
  seq: number;
}

interface InnerProps {
  user: UserInfo;
  ffmpeg: boolean;
  prefs: UserPrefs;
  theme: ThemeMode;
  themePref: ThemePref;
  onToggleTheme: () => void;
  onUpdatePrefs: (patch: Partial<UserPrefs>, reloadLibrary?: boolean) => void;
  onUserUpdated: (user: UserInfo) => void;
  onLogout: () => void;
  statsRefreshSignal: number;
  onBumpStats: () => void;
  favSyncEvent: FavSyncEvent | null;
  workSyncEvents: WorkSyncEvent[];
}

function VoiceHubWorkspace({
  user,
  ffmpeg,
  prefs,
  theme,
  themePref,
  onToggleTheme,
  onUpdatePrefs,
  onUserUpdated,
  onLogout,
  statsRefreshSignal,
  onBumpStats,
  favSyncEvent,
  workSyncEvents,
}: InnerProps) {
  const { toast } = useToast();
  const player = usePlayer();
  const { restoreSession, syncWorkFavorite } = player;

  const initialRoute = useRef(parseInitialRoute()).current;
  const [activeTab, setActiveTab] = useState<TabId>(initialRoute.tab);
  const [stats, setStats] = useState<LibraryStats | null>(null);
  const [scanStatus, setScanStatus] = useState<ScanStatus | null>(null);
  const [facets, setFacets] = useState<FacetsData | null>(null);
  const savedLib = useRef(loadSavedLibraryState(prefs, user.id)).current;
  const [filters, setFilters] = useState<LibraryFilters>(savedLib.filters);
  const [works, setWorks] = useState<WorkSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(savedLib.page);
  const [loadingMore, setLoadingMore] = useState(false);
  const [colRefresh, setColRefresh] = useState(0);

  const [openWorkId, setOpenWorkId] = useState<number | null>(initialRoute.workId);
  const [streamMode, setStreamMode] = useState<'EMAIL' | 'NTFY' | 'NONE'>('NONE');
  const [collectWork, setCollectWork] = useState<WorkSummary | null>(null);
  const [lightboxSession, setLightboxSession] = useState<LightboxState | null>(null);
  const [previewSession, setPreviewSession] = useState<PreviewSession | null>(null);

  const scanTimerRef = useRef<number | null>(null);
  const wasScanningRef = useRef(false);
  const restoredRef = useRef(false);
  const worksReqSeqRef = useRef(0);
  const worksAbortRef = useRef<AbortController | null>(null);
  const facetsReqSeqRef = useRef(0);
  const facetsAbortRef = useRef<AbortController | null>(null);
  const filtersRef = useRef(filters);
  const pageSizeRef = useRef(prefs.pageSize);
  const pageRef = useRef(page);
  const layoutRef = useRef(prefs.libraryLayout);
  const worksRef = useRef<WorkSummary[]>([]);
  const lastPlayStatusRef = useRef<Map<number, string>>(new Map());
  const lastWorkSyncSeqRef = useRef(0);
  const prevFilterDepsRef = useRef({
    filters,
    pageSize: prefs.pageSize,
    layout: prefs.libraryLayout,
  });
  filtersRef.current = filters;
  pageSizeRef.current = prefs.pageSize;
  pageRef.current = page;
  layoutRef.current = prefs.libraryLayout;
  worksRef.current = works;

  useEffect(() => {
    try {
      const sessionFilters = {
        q: filters.q,
        qfilter: filters.qfilter,
        ageRating: filters.ageRating,
        circle: filters.circle,
        va: filters.va,
        tag: filters.tag,
      };
      sessionStorage.setItem(libStateKeyFor(user.id), JSON.stringify({ filters: sessionFilters, page }));
    } catch {}
  }, [filters, page, user.id]);

  // Keep works list & collections in sync when FloatingPlayer toggles favorite
  useEffect(() => {
    if (!favSyncEvent) return;
    setWorks(prev =>
      prev.map(x => (x.id === favSyncEvent.workId ? { ...x, favorite: favSyncEvent.favorite } : x)),
    );
    setColRefresh(c => c + 1);
  }, [favSyncEvent]);

  // Browser tab title follows the active sector
  useEffect(() => {
    const nav = NAV_ITEMS.find(n => n.id === activeTab);
    document.title = `${nav?.cn ?? ''} · VOICE HUB`;
  }, [activeTab]);

  const loadStats = useCallback(async () => {
    try {
      const data = await voiceApi.stats();
      setStats(data.stats);
      if (data.scan) setScanStatus(data.scan);
    } catch {}
  }, []);

  const loadFacets = useCallback(async (curFilters?: LibraryFilters) => {
    const f = curFilters || filtersRef.current;
    const seq = ++facetsReqSeqRef.current;
    facetsAbortRef.current?.abort();
    const ac = new AbortController();
    facetsAbortRef.current = ac;
    try {
      const qs = new URLSearchParams();
      if (f.q) qs.set('q', f.q);
      if (f.circle) qs.set('circle', f.circle);
      if (f.va) qs.set('va', f.va);
      if (f.tag) qs.set('tag', f.tag);
      if (f.ageRating) qs.set('age_rating', f.ageRating);
      if (f.subOnly) qs.set('subtitle', '1');
      if (f.hidePlayed) qs.set('hide_played', '1');
      if (f.qfilter !== 'all') qs.set('status', f.qfilter);
      const data = await voiceApi.facets(qs, ac.signal);
      if (seq !== facetsReqSeqRef.current) return;
      setFacets(data);
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError') return;
    }
  }, []);

  const loadWorks = useCallback(
    async (pageNum: number, append: boolean, curFilters: LibraryFilters, pageSize: number) => {
      const seq = ++worksReqSeqRef.current;
      worksAbortRef.current?.abort();
      const ac = new AbortController();
      worksAbortRef.current = ac;
      setLoadingMore(true);
      try {
        const qs = new URLSearchParams();
        qs.set('page', String(pageNum));
        qs.set('page_size', String(pageSize));
        qs.set('sort', curFilters.sort || 'release_desc');
        if (curFilters.q) qs.set('q', curFilters.q);
        if (curFilters.circle) qs.set('circle', curFilters.circle);
        if (curFilters.va) qs.set('va', curFilters.va);
        if (curFilters.tag) qs.set('tag', curFilters.tag);
        if (curFilters.ageRating) qs.set('age_rating', curFilters.ageRating);
        if (curFilters.subOnly) qs.set('subtitle', '1');
        if (curFilters.hidePlayed) qs.set('hide_played', '1');
        if (curFilters.qfilter !== 'all') qs.set('status', curFilters.qfilter);

        const data = await voiceApi.listWorks(qs, ac.signal);
        if (seq !== worksReqSeqRef.current) return;
        setTotal(data.total);
        const incoming = data.works || [];
        setWorks(prev => {
          if (!append) return incoming;
          const seen = new Set(prev.map(w => w.id));
          return prev.concat(incoming.filter(w => !seen.has(w.id)));
        });
      } catch (e) {
        if ((e as { name?: string })?.name === 'AbortError' || seq !== worksReqSeqRef.current) return;
        toast(e instanceof Error ? e.message : String(e));
      } finally {
        if (seq === worksReqSeqRef.current) setLoadingMore(false);
      }
    },
    [toast],
  );

  // Reloading starts from page 1 for waterfall (its page state is an append cursor)
  // and whenever a play-status filter may have shifted result pages.
  const reloadLibrary = useCallback(
    (resetToFirst = false) => {
      const f = filtersRef.current;
      const targetPage =
        resetToFirst || layoutRef.current === 'waterfall' ? 1 : pageRef.current;
      if (targetPage !== pageRef.current) {
        pageRef.current = targetPage;
        setPage(targetPage);
      }
      void loadWorks(targetPage, false, f, pageSizeRef.current);
    },
    [loadWorks],
  );

  // Keep playback progress/status and filtered membership in sync when the player saves state
  useEffect(() => {
    const fresh = workSyncEvents
      .filter(event => event.seq > lastWorkSyncSeqRef.current)
      .sort((a, b) => a.seq - b.seq);
    if (!fresh.length) return;
    lastWorkSyncSeqRef.current = fresh[fresh.length - 1].seq;

    const patches = new Map<number, WorkSyncEvent['patch']>();
    let statusChanged = false;
    for (const event of fresh) {
      const current = worksRef.current.find(x => x.id === event.workId);
      const previousStatus =
        lastPlayStatusRef.current.get(event.workId) ?? current?.play_status ?? '';
      const nextStatus = event.patch.play_status ?? previousStatus;
      if (previousStatus !== nextStatus) statusChanged = true;
      lastPlayStatusRef.current.set(event.workId, nextStatus);
      patches.set(event.workId, { ...patches.get(event.workId), ...event.patch });
    }
    setWorks(prev =>
      prev.map(x => {
        const patch = patches.get(x.id);
        return patch ? { ...x, ...patch } : x;
      }),
    );
    if (!statusChanged) return;
    setColRefresh(c => c + 1);
    if (activeTab === 'library') {
      const f = filtersRef.current;
      if (f.hidePlayed || f.qfilter !== 'all') reloadLibrary(true);
    }
  }, [workSyncEvents, activeTab, reloadLibrary]);

  // Reloading after filters/page changes keeps waterfall state from collapsing to a single page
  const handleBatchFavorite = useCallback(
    async (ids: number[]) => {
      if (!ids.length) return;
      const succeeded: number[] = [];
      const errors: string[] = [];
      try {
        for (let i = 0; i < ids.length; i += 8) {
          const results = await Promise.allSettled(
            ids.slice(i, i + 8).map(id =>
              voiceApi.updateWorkState(id, { favorite: true }).then(() => id),
            ),
          );
          for (const result of results) {
            if (result.status === 'fulfilled') succeeded.push(result.value);
            else errors.push(result.reason instanceof Error ? result.reason.message : String(result.reason));
          }
        }
        if (succeeded.length) {
          const idSet = new Set(succeeded);
          setWorks(prev => prev.map(w => (idSet.has(w.id) ? { ...w, favorite: true } : w)));
          succeeded.forEach(id => syncWorkFavorite(id, true));
          onBumpStats();
          setColRefresh(c => c + 1);
        }
        if (errors.length) {
          if (activeTab === 'library') reloadLibrary(false);
          toast(
            succeeded.length
              ? `已收藏 ${succeeded.length} 部，${errors.length} 部失败：${errors[0]}`
              : errors[0],
          );
        } else {
          toast(`已收藏 ${ids.length} 部音声专辑`);
        }
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e));
      }
    },
    [activeTab, onBumpStats, reloadLibrary, syncWorkFavorite, toast],
  );

  const handleBatchStatus = useCallback(
    async (ids: number[], status: 'listened' | '') => {
      if (!ids.length) return;
      const succeeded: number[] = [];
      const errors: string[] = [];
      try {
        for (let i = 0; i < ids.length; i += 8) {
          const results = await Promise.allSettled(
            ids.slice(i, i + 8).map(id =>
              (status === 'listened'
                ? voiceApi.updateWorkState(id, { play_status: 'listened' })
                : voiceApi.updateWorkState(id, {
                    play_status: '',
                    last_track: '',
                    position_sec: 0,
                  })
              ).then(() => id),
            ),
          );
          for (const result of results) {
            if (result.status === 'fulfilled') succeeded.push(result.value);
            else errors.push(result.reason instanceof Error ? result.reason.message : String(result.reason));
          }
        }
        if (succeeded.length) {
          const idSet = new Set(succeeded);
          for (const id of succeeded) {
            lastPlayStatusRef.current.set(id, status === 'listened' ? 'listened' : '');
          }
          if (status === 'listened') {
            setWorks(prev =>
              prev.map(w => (idSet.has(w.id) ? { ...w, play_status: 'listened' } : w)),
            );
          } else {
            player.resetIfWorkMatches(idSet);
            setWorks(prev =>
              prev.map(w =>
                idSet.has(w.id)
                  ? { ...w, play_status: '', last_track: '', position_sec: 0 }
                  : w,
              ),
            );
          }
          onBumpStats();
          void loadFacets(filtersRef.current);
          setColRefresh(c => c + 1);
          const f = filtersRef.current;
          reloadLibrary(f.hidePlayed || f.qfilter !== 'all');
        }
        if (errors.length) {
          toast(
            succeeded.length
              ? `已处理 ${succeeded.length} 部，${errors.length} 部失败：${errors[0]}`
              : errors[0],
          );
        } else {
          toast(
            status === 'listened'
              ? `已将 ${ids.length} 部作品标为已听`
              : `已将 ${ids.length} 部作品标为未听`,
          );
        }
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e));
      }
    },
    [loadFacets, onBumpStats, player, reloadLibrary, toast],
  );

  const pollScanStatus = useCallback(async (assumeStarted = false) => {
    if (!user.is_admin) return;
    if (assumeStarted) wasScanningRef.current = true;
    try {
      const data = await voiceApi.scanStatus();
      const st = data.status;
      setScanStatus(st);
      if (scanTimerRef.current) window.clearTimeout(scanTimerRef.current);
      if (st.running) {
        wasScanningRef.current = true;
        scanTimerRef.current = window.setTimeout(() => void pollScanStatus(), 1200);
      } else if (wasScanningRef.current) {
        wasScanningRef.current = false;
        void loadStats();
        void loadFacets();
        setPage(1);
        void loadWorks(1, false, filtersRef.current, pageSizeRef.current);
        setColRefresh(c => c + 1);
      }
    } catch {}
  }, [user.is_admin, loadStats, loadFacets, loadWorks]);

  // Initial load on auth (never re-fires on player state updates)
  useEffect(() => {
    void loadStats();
    if (!restoredRef.current) {
      restoredRef.current = true;
      void restoreSession();
    }
    if (user.is_admin) void pollScanStatus();
    return () => {
      if (scanTimerRef.current) window.clearTimeout(scanTimerRef.current);
    };
  }, [loadStats, user.is_admin, pollScanStatus, restoreSession]);

  useEffect(() => {
    if (!user.is_admin) {
      setStreamMode('NONE');
      return;
    }
    let cancelled = false;
    voiceApi
      .getAdminSettings()
      .then(res => {
        if (cancelled) return;
        const s = res?.settings;
        if (!s?.ntfy_enabled) {
          setStreamMode('NONE');
        } else {
          setStreamMode(s.notify_channel === 'email' ? 'EMAIL' : 'NTFY');
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user.is_admin]);

  // Reload dynamic cross-filtered facets whenever non-sort filters change
  useEffect(() => {
    void loadFacets(filters);
  }, [
    filters.q,
    filters.qfilter,
    filters.hidePlayed,
    filters.subOnly,
    filters.ageRating,
    filters.circle,
    filters.va,
    filters.tag,
    loadFacets,
  ]);

  useEffect(() => {
    void loadStats();
  }, [statsRefreshSignal, loadStats]);

  // Restore the saved page once on mount; StrictMode's second effect pass must not reset it.
  useEffect(() => {
    const startPage = prefs.libraryLayout === 'waterfall' ? 1 : savedLib.page;
    if (startPage !== page) setPage(startPage);
    void loadWorks(startPage, false, filters, prefs.pageSize);
  }, []);

  // Reload from page 1 whenever filters or pageSize/layout actually change
  useEffect(() => {
    const prev = prevFilterDepsRef.current;
    const changed =
      prev.filters !== filters ||
      prev.pageSize !== prefs.pageSize ||
      prev.layout !== prefs.libraryLayout;
    prevFilterDepsRef.current = {
      filters,
      pageSize: prefs.pageSize,
      layout: prefs.libraryLayout,
    };
    if (!changed) return;
    setPage(1);
    void loadWorks(1, false, filters, prefs.pageSize);
  }, [filters, prefs.pageSize, prefs.libraryLayout, loadWorks]);

  const handleChangeFilters = useCallback(
    (patch: Partial<LibraryFilters>, resetPage = true) => {
      setFilters(prev => ({ ...prev, ...patch }));
      if (resetPage) setPage(1);
      // Persist ONLY the 3 cross-device preferences: hide_played, subtitle_only, sort
      const prefPatch: Partial<UserPrefs> = {};
      if ('hidePlayed' in patch) prefPatch.hide_played = Boolean(patch.hidePlayed);
      if ('subOnly' in patch) prefPatch.subtitle_only = Boolean(patch.subOnly);
      if ('sort' in patch && patch.sort) prefPatch.sort = patch.sort;
      if (Object.keys(prefPatch).length > 0) {
        onUpdatePrefs(prefPatch);
      }
    },
    [onUpdatePrefs],
  );

  const handleResetFilters = useCallback(() => {
    setFilters(prev => ({ ...INITIAL_FILTERS, sort: prev.sort }));
    setPage(1);
    onUpdatePrefs({ hide_played: false, subtitle_only: false });
  }, [onUpdatePrefs]);

  const handleChangePage = useCallback(
    (nextPage: number) => {
      setPage(nextPage);
      void loadWorks(nextPage, false, filters, prefs.pageSize);
    },
    [loadWorks, filters, prefs.pageSize],
  );

  const handleLoadMore = useCallback(() => {
    if (loadingMore) return;
    const next = page + 1;
    setPage(next);
    void loadWorks(next, true, filters, prefs.pageSize);
  }, [loadingMore, page, loadWorks, filters, prefs.pageSize]);

  const handleReshuffle = useCallback(() => {
    setPage(1);
    void loadWorks(1, false, filtersRef.current, pageSizeRef.current);
  }, [loadWorks]);

  const handleToggleFavorite = useCallback(
    async (w: WorkSummary): Promise<boolean> => {
      const nextFav = !w.favorite;
      try {
        await voiceApi.updateWorkState(w.id, { favorite: nextFav });
        setWorks(prev => prev.map(x => (x.id === w.id ? { ...x, favorite: nextFav } : x)));
        syncWorkFavorite(w.id, nextFav);
        toast(nextFav ? '已收藏该音声专辑' : '已取消收藏');
        onBumpStats();
        return true;
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e));
        return false;
      }
    },
    [syncWorkFavorite, toast, onBumpStats],
  );

  const handleCloseWork = useCallback(() => setOpenWorkId(null), []);
  const handleJumpFilter = useCallback(
    (patch: { circle?: string; va?: string; tag?: string }) => {
      setFilters(prev => ({ ...prev, ...patch }));
      setPage(1);
      setOpenWorkId(null);
      setActiveTab('library');
    },
    [],
  );
  const handleOpenLightbox = useCallback(
    (wid: number, images: MediaImage[], startIdx: number, folderName: string) => {
      setLightboxSession({ workId: wid, images, startIdx, folderName });
    },
    [],
  );
  const handlePreviewVideo = useCallback(
    (episodes: VideoEpisode[], initialIndex: number) => {
      player.pause();
      setPreviewSession({ kind: 'VIDEO', episodes, initialIndex });
    },
    [player],
  );
  const handlePreviewPdf = useCallback(
    (title: string, url: string) => setPreviewSession({ kind: 'PDF', title, url }),
    [],
  );
  const handlePreviewText = useCallback(
    (title: string, content: string) => setPreviewSession({ kind: 'DOC', title, content }),
    [],
  );

  const handleWorkMutated = useCallback(
    (updated: WorkSummary) => {
      const previous = worksRef.current.find(x => x.id === updated.id);
      const metadataChanged =
        Boolean(previous) &&
        (previous!.title !== updated.title ||
          previous!.circle !== updated.circle ||
          previous!.series !== updated.series ||
          previous!.release_date !== updated.release_date ||
          previous!.age_rating !== updated.age_rating ||
          !sameStringList(previous!.vas, updated.vas) ||
          !sameStringList(previous!.tags, updated.tags));
      const statusChanged = (previous?.play_status || '') !== (updated.play_status || '');
      setWorks(prev => prev.map(x => (x.id === updated.id ? { ...x, ...updated } : x)));
      lastPlayStatusRef.current.set(updated.id, updated.play_status || '');
      onBumpStats();
      void loadFacets(filtersRef.current);
      setColRefresh(c => c + 1);
      if (activeTab === 'library') {
        const f = filtersRef.current;
        const statusFilterActive = f.hidePlayed || f.qfilter !== 'all';
        const metadataFilterActive = Boolean(
          f.q || f.circle || f.va || f.tag || f.ageRating,
        );
        reloadLibrary(
          (statusChanged && statusFilterActive) ||
            (metadataChanged && metadataFilterActive),
        );
      }
    },
    [onBumpStats, loadFacets, activeTab, reloadLibrary],
  );

  const handleResetWorksProgress = useCallback(
    (ids: Set<number>) => {
      for (const id of ids) lastPlayStatusRef.current.set(id, '');
      setWorks(prev =>
        prev.map(w => (ids.has(w.id) ? { ...w, play_status: '', last_track: '', position_sec: 0 } : w)),
      );
      void loadFacets(filtersRef.current);
    },
    [loadFacets],
  );

  const handleFavoritesRemoved = useCallback(
    (ids: Set<number>) => {
      setWorks(prev => prev.map(w => (ids.has(w.id) ? { ...w, favorite: false } : w)));
      ids.forEach(id => syncWorkFavorite(id, false));
      onBumpStats();
      void loadFacets(filtersRef.current);
    },
    [loadFacets, onBumpStats, syncWorkFavorite],
  );

  // Scroll lock when full-screen overlays or mobile floating player are open
  const [isNarrowViewport, setIsNarrowViewport] = useState(
    () => typeof window !== 'undefined' && window.innerWidth <= 900,
  );
  useEffect(() => {
    const onResize = () => setIsNarrowViewport(window.innerWidth <= 900);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const isMobileFp = isNarrowViewport && player.windowOpen;
  useScrollLock(Boolean(openWorkId || lightboxSession || previewSession || collectWork || isMobileFp));

  const routeHash = openWorkId
    ? activeTab === 'library'
      ? `#/work/${openWorkId}`
      : `#/${activeTab}/work/${openWorkId}`
    : activeTab === 'library'
      ? ''
      : `#/${activeTab}`;

  const handleExternalHashChange = useCallback((hash: string) => {
    const parsed = parseRouteHash(hash);
    setActiveTab(parsed.tab);
    setOpenWorkId(parsed.workId);
  }, []);

  // Hierarchical Back Navigation (bottom -> top) + URL Hash sync
  useNavHistory(
    [
      { id: 'tab', active: activeTab !== 'library', onBack: () => setActiveTab('library') },
      { id: 'work', active: Boolean(openWorkId), onBack: () => setOpenWorkId(null) },
      { id: 'player', active: player.windowOpen, onBack: () => player.setWindowOpen(false) },
      { id: 'collect', active: Boolean(collectWork), onBack: () => setCollectWork(null) },
      { id: 'preview', active: Boolean(previewSession), onBack: () => setPreviewSession(null) },
      { id: 'lightbox', active: Boolean(lightboxSession), onBack: () => setLightboxSession(null) },
    ],
    routeHash,
    handleExternalHashChange,
  );

  const sysMeta = [
    { label: 'ENGINE', value: 'PYTHON 3.12' },
    { label: 'UI', value: 'REACT 19' },
    user.is_admin ? { label: 'STREAM', value: streamMode } : { label: 'ROLE', value: 'USER' },
  ];

  return (
    <AppShell
      brandTitle="VOICE HUB"
      brandVersion="V0.7.6"
      brandSub="ENDFIELD // ACOUSTIC ARCHIVE TERMINAL"
      navItems={NAV_ITEMS}
      activeTab={activeTab}
      onSelectTab={id => {
        setActiveTab(id as TabId);
        window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
        if (id === 'collections') setColRefresh(c => c + 1);
        if (id === 'library') {
          const f = filtersRef.current;
          reloadLibrary(f.hidePlayed || f.qfilter !== 'all');
        }
      }}
      theme={theme}
      themePref={themePref}
      onToggleTheme={onToggleTheme}
      topbarRight={
        <>
          {scanStatus?.running && (
            <span className="inline-flex items-center gap-1.5 h-[30px] px-2 sm:px-2.5 ef-mono text-[10.5px] sm:text-[11px] font-bold border border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)]">
              <span
                className="w-[7px] h-[7px] bg-[var(--warn)] shrink-0"
                style={{ animation: 'efPulse 1.2s infinite' }}
              />
              <span className="hidden sm:inline">{scanStatus.phase.toUpperCase()}</span>
              <span>
                {scanStatus.processed}/{scanStatus.discovered}
              </span>
            </span>
          )}
          <AccountMenu
            username={user.username}
            onChangeUsername={async nextName => {
              const r = await voiceApi.changeOwnUsername(nextName);
              if (r.token) setMediaToken(r.token);
              onUserUpdated(r.user);
            }}
            onChangePassword={async (curPw, newPw) => {
              const r = await voiceApi.changeOwnPassword(curPw, newPw);
              if (r.token) setMediaToken(r.token);
              if (r.user) onUserUpdated(r.user);
            }}
            onLogout={onLogout}
            logoutMessage="退出后需重新输入账号密码才能继续使用，正在播放的音频将停止。"
          />
        </>
      }
      sysMeta={sysMeta}
    >
      {activeTab === 'library' && (
        <LibraryPage
          stats={stats}
          facets={facets}
          prefs={prefs}
          filters={filters}
          onChangeFilters={handleChangeFilters}
          onResetFilters={handleResetFilters}
          works={works}
          total={total}
          page={page}
          loadingMore={loadingMore}
          onChangePage={handleChangePage}
          onLoadMore={handleLoadMore}
          onReshuffle={handleReshuffle}
          onOpenWork={setOpenWorkId}
          onToggleFavorite={handleToggleFavorite}
          onBatchFavorite={handleBatchFavorite}
          onBatchStatus={handleBatchStatus}
        />
      )}

      {activeTab === 'collections' && (
        <CollectionsPage
          prefs={prefs}
          refreshSignal={colRefresh}
          onOpenWork={setOpenWorkId}
          onToggleFavorite={handleToggleFavorite}
          onResetWorksProgress={handleResetWorksProgress}
          onFavoritesRemoved={handleFavoritesRemoved}
        />
      )}

      {activeTab === 'settings' && (
        <SettingsPage
          user={user}
          ffmpeg={ffmpeg}
          prefs={prefs}
          scanStatus={scanStatus}
          onUpdatePrefs={onUpdatePrefs}
          onUserUpdated={onUserUpdated}
          onTriggerPollScan={(assumeStarted = false) => void pollScanStatus(assumeStarted)}
          onNotifyStreamChanged={setStreamMode}
        />
      )}

      {/* Full-Screen Work Detail */}
      <WorkDetailPage
        workId={openWorkId}
        isAdmin={user.is_admin}
        prefs={prefs}
        hasOverlayAbove={Boolean(lightboxSession || previewSession || collectWork)}
        onClose={handleCloseWork}
        onJumpFilter={handleJumpFilter}
        onOpenCollect={setCollectWork}
        onOpenLightbox={handleOpenLightbox}
        onPreviewVideo={handlePreviewVideo}
        onPreviewPdf={handlePreviewPdf}
        onPreviewText={handlePreviewText}
        onWorkMutated={handleWorkMutated}
      />

      {/* Collect Album Modal */}
      <CollectModal
        work={collectWork}
        onClose={() => setCollectWork(null)}
        onChanged={() => setColRefresh(c => c + 1)}
      />

      {/* Full-Screen Image Lightbox */}
      <Lightbox session={lightboxSession} onClose={() => setLightboxSession(null)} />

      {/* Full-Screen Video / PDF / Doc Viewer */}
      {previewSession && (
        <div data-vh-fullscreen-viewer>
          <MediaPreviewModal
            session={previewSession}
            ffmpeg={ffmpeg}
            onClose={() => setPreviewSession(null)}
          />
        </div>
      )}

      {/* Kikoeru-Style Floating Audio Player */}
      <FloatingPlayer onOpenWork={setOpenWorkId} onOpenCollect={setCollectWork} />
    </AppShell>
  );
}

function VoiceHubAppInner() {
  const { pref: themePref, theme, setPref: setThemePref } = useTheme('vh_theme_v2');
  const [authMode, setAuthMode] = useState<'loading' | 'setup' | 'login' | 'authed'>('loading');
  const [user, setUser] = useState<UserInfo | null>(null);
  const [ffmpeg, setFfmpeg] = useState(false);
  const [prefs, setPrefs] = useState<UserPrefs>(() => ({ ...DEFAULT_PREFS }));
  const [statsSignal, setStatsSignal] = useState(0);
  const [favSyncEvent, setFavSyncEvent] = useState<FavSyncEvent | null>(null);
  const [workSyncEvents, setWorkSyncEvents] = useState<WorkSyncEvent[]>([]);
  const saveTimerRef = useRef<number | null>(null);
  const pendingPatchRef = useRef<Partial<UserPrefs>>({});
  const userIdRef = useRef<number | null>(null);
  const prefsRef = useRef<UserPrefs>({ ...DEFAULT_PREFS });
  userIdRef.current = user?.id ?? null;

  const flushPendingPrefs = useCallback((keepalive = false) => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const uid = userIdRef.current;
    const patch = pendingPatchRef.current;
    if (!uid || Object.keys(patch).length === 0) return;
    pendingPatchRef.current = {};
    voiceApi.savePrefs(patch, keepalive).catch(() => {});
  }, []);

  const onAuthed = useCallback(
    (data: AuthMeResponse) => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      pendingPatchRef.current = {};
      setFavSyncEvent(null);
      setWorkSyncEvents([]);
      setUser(data.user);
      setMediaToken(data.token || '');
      setFfmpeg(Boolean(data.ffmpeg));
      const merged: UserPrefs = normalizePrefs({
        ...loadLocalPrefs(data.user.id),
        ...(data.prefs || {}),
      });
      try {
        localStorage.setItem(prefsKeyFor(data.user.id), JSON.stringify(merged));
      } catch {}
      if (merged.theme === 'system' || merged.theme === 'dark' || merged.theme === 'light') {
        setThemePref(merged.theme);
      }
      prefsRef.current = merged;
      setPrefs(merged);
      setAuthMode('authed');
    },
    [setThemePref],
  );

  useEffect(() => {
    setOnAuthRequired(setupReq => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      pendingPatchRef.current = {};
      prefsRef.current = { ...DEFAULT_PREFS };
      setFavSyncEvent(null);
      setWorkSyncEvents([]);
      setMediaToken('');
      setPrefs({ ...DEFAULT_PREFS });
      setUser(null);
      setAuthMode(setupReq ? 'setup' : 'login');
    });

    (async () => {
      try {
        const st = await voiceApi.authStatus();
        if (st.setup_required) {
          setAuthMode('setup');
          return;
        }
      } catch {}
      try {
        const me = await voiceApi.authMe();
        onAuthed(me);
      } catch {
        setAuthMode(prev => (prev === 'setup' ? 'setup' : 'login'));
      }
    })();

    return () => setOnAuthRequired(null);
  }, [onAuthed]);

  // Flush any pending debounced preference/player edits when tab hides or unloads
  useEffect(() => {
    const onHide = () => flushPendingPrefs(true);
    const onVis = () => {
      if (document.visibilityState === 'hidden') flushPendingPrefs(true);
    };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [flushPendingPrefs]);

  const updatePrefs = useCallback((patch: Partial<UserPrefs>) => {
    const uid = userIdRef.current;
    const next = { ...prefsRef.current, ...patch };
    prefsRef.current = next;
    setPrefs(next);
    if (uid) {
      try {
        localStorage.setItem(prefsKeyFor(uid), JSON.stringify(next));
      } catch {}
    }
    pendingPatchRef.current = { ...pendingPatchRef.current, ...patch };
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      flushPendingPrefs(false);
    }, 250);
  }, [flushPendingPrefs]);

  const handleToggleTheme = useCallback(() => {
    const next: UserPrefs['theme'] =
      themePref === 'system' ? 'light' : themePref === 'light' ? 'dark' : 'system';
    setThemePref(next);
    updatePrefs({ theme: next });
  }, [setThemePref, themePref, updatePrefs]);

  const handleLogout = useCallback(async () => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingPatchRef.current = {};
    const uid = userIdRef.current;
    await voiceApi.authLogout();
    try {
      localStorage.removeItem('vh_player_session');
      if (uid) {
        localStorage.removeItem(`vh_player_session:u${uid}`);
      }
    } catch {}
    setUser(null);
    setMediaToken('');
    setFavSyncEvent(null);
    setWorkSyncEvents([]);
    prefsRef.current = { ...DEFAULT_PREFS };
    setPrefs({ ...DEFAULT_PREFS });
    setAuthMode('login');
  }, []);

  const handlePlayerWorkFavoriteChanged = useCallback((workId: number, favorite: boolean) => {
    setFavSyncEvent(prev => ({ workId, favorite, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  const handlePlayerWorkStateChanged = useCallback(
    (workId: number, patch: { play_status?: string; last_track?: string; position_sec?: number }) => {
      setWorkSyncEvents(prev => {
        const seq = (prev[prev.length - 1]?.seq ?? 0) + 1;
        return [...prev.slice(-15), { workId, patch, seq }];
      });
    },
    [],
  );

  if (authMode === 'setup' || authMode === 'login') {
    return <AuthGate mode={authMode} theme={theme} onAuthed={onAuthed} />;
  }

  if (authMode === 'loading' || !user) {
    return (
      <div className="fixed inset-0 bg-[var(--bg)] grid place-items-center ef-mono text-[12px] text-[var(--text-3)]">
        正在初始化音声终端...
      </div>
    );
  }

  return (
    <PlayerProvider
      key={user.id}
      userId={user.id}
      prefs={prefs}
      ffmpeg={ffmpeg}
      onUpdatePrefs={updatePrefs}
      onStatsChanged={() => setStatsSignal(s => s + 1)}
      onWorkFavoriteChanged={handlePlayerWorkFavoriteChanged}
      onWorkStateChanged={handlePlayerWorkStateChanged}
    >
      <VoiceHubWorkspace
        user={user}
        ffmpeg={ffmpeg}
        prefs={prefs}
        theme={theme}
        themePref={themePref}
        onToggleTheme={handleToggleTheme}
        onUpdatePrefs={updatePrefs}
        onUserUpdated={setUser}
        onLogout={handleLogout}
        statsRefreshSignal={statsSignal}
        onBumpStats={() => setStatsSignal(s => s + 1)}
        favSyncEvent={favSyncEvent}
        workSyncEvents={workSyncEvents}
      />
    </PlayerProvider>
  );
}

class VoiceErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || '界面渲染异常' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="fixed inset-0 bg-[var(--bg)] grid place-items-center p-6">
          <div className="max-w-[460px] w-full bg-[var(--surface)] border border-[var(--danger)] p-5 flex flex-col gap-3">
            <div className="ef-mono text-[11px] font-extrabold text-[var(--danger)]">
              RENDER GUARD // 界面异常恢复
            </div>
            <div className="text-[13px] text-[var(--text-2)] break-words">
              {this.state.message}
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, message: '' })}
                className="ef-btn-accent px-3.5 py-1.5 text-[12px] font-extrabold cursor-pointer"
              >
                重试恢复
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="px-3.5 py-1.5 text-[12px] font-bold border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] cursor-pointer"
              >
                刷新页面
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <VoiceErrorBoundary>
      <ToastProvider position="top-center">
        <DialogProvider>
          <VoiceHubAppInner />
        </DialogProvider>
      </ToastProvider>
    </VoiceErrorBoundary>
  );
}
