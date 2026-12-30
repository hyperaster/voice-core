import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { coverUrl, fmtDur, voiceApi } from '../../api/client';
import type { MediaImage, UserPrefs, WorkDetailResponse, WorkSummary } from '../../api/types';
import { Button, Dropdown, Field, useToast } from '../../components/endfield';
import { usePlayer } from '../../context/PlayerContext';
import { DocsTab } from './DocsTab';
import { ImagesTab } from './ImagesTab';
import { TracksTab } from './TracksTab';
import { VideosTab } from './VideosTab';
import type { VideoEpisode } from '../viewers/MediaPreviewModal';

type WorkTabId = 'tracks' | 'images' | 'videos' | 'docs';

interface WorkDetailPageProps {
  workId: number | null;
  isAdmin: boolean;
  prefs: UserPrefs;
  hasOverlayAbove?: boolean;
  onClose: () => void;
  onJumpFilter: (patch: { circle?: string; va?: string; tag?: string }) => void;
  onOpenCollect: (work: WorkSummary) => void;
  onOpenLightbox: (workId: number, images: MediaImage[], startIdx: number, folder: string) => void;
  onPreviewVideo: (episodes: VideoEpisode[], startIdx: number) => void;
  onPreviewPdf: (title: string, url: string) => void;
  onPreviewText: (title: string, content: string) => void;
  onWorkMutated: (updated: WorkSummary) => void;
}

const STATUS_OPTS = [
  { value: '', label: '状态：未标记' },
  { value: 'listening', label: '在听' },
  { value: 'listened', label: '已听' },
];

const AGE_OPTS = [
  { value: '', label: '未分级' },
  { value: 'r18', label: 'R-18' },
  { value: 'all_ages', label: '全年龄' },
  { value: 'r15', label: 'R-15' },
];

export function WorkDetailPage({
  workId,
  isAdmin,
  prefs,
  hasOverlayAbove = false,
  onClose,
  onJumpFilter,
  onOpenCollect,
  onOpenLightbox,
  onPreviewVideo,
  onPreviewPdf,
  onPreviewText,
  onWorkMutated,
}: WorkDetailPageProps) {
  const { toast } = useToast();
  const player = usePlayer();

  const [detail, setDetail] = useState<WorkDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<WorkTabId>('tracks');
  const [tabAnim, setTabAnim] = useState<'' | 'ef-anim-slide-right' | 'ef-anim-slide-left'>('');
  const [activeAudioFolder, setActiveAudioFolder] = useState('');
  const [compact, setCompact] = useState(false);
  const [editing, setEditing] = useState(false);
  const [savingMeta, setSavingMeta] = useState(false);
  const [coverErr, setCoverErr] = useState(false);

  // Admin editor form fields
  const [edTitle, setEdTitle] = useState('');
  const [edCircle, setEdCircle] = useState('');
  const [edAge, setEdAge] = useState('');
  const [edVAs, setEdVAs] = useState('');
  const [edTags, setEdTags] = useState('');
  const [edSeries, setEdSeries] = useState('');
  const [edRelease, setEdRelease] = useState('');

  const scrollRef = useRef<HTMLDivElement>(null);
  const compactRef = useRef(false);
  const compactLockRef = useRef(0);
  const compactRafRef = useRef(0);
  const lastScrollTopRef = useRef(0);
  const keepCompactAtTopRef = useRef(false);
  const swipeRef = useRef({ x: 0, y: 0, valid: false });
  const onCloseRef = useRef(onClose);
  const toastRef = useRef(toast);
  onCloseRef.current = onClose;
  toastRef.current = toast;

  const setCompactState = useCallback((next: boolean) => {
    compactRef.current = next;
    setCompact(next);
  }, []);

  useEffect(() => {
    if (!workId) {
      setDetail(null);
      setEditing(false);
      setCompactState(false);
      keepCompactAtTopRef.current = false;
      lastScrollTopRef.current = 0;
      return;
    }
    let alive = true;
    setLoading(true);
    setEditing(false);
    setCoverErr(false);
    setCompactState(false);
    keepCompactAtTopRef.current = false;
    lastScrollTopRef.current = 0;
    setActiveTab('tracks');
    setTabAnim('');
    if (scrollRef.current) scrollRef.current.scrollTop = 0;

    voiceApi
      .getWork(workId)
      .then(data => {
        if (!alive) return;
        setDetail(data);
        let targetFolder = data.media.recommended_folder || data.media.folders[0]?.folder || '';
        if (prefs.autoResume && data.work.last_track) {
          const resumeFolder = data.media.folders.find(fl =>
            fl.tracks.some(t => t.rel_path === data.work.last_track),
          );
          if (resumeFolder) targetFolder = resumeFolder.folder;
        }
        setActiveAudioFolder(targetFolder);
      })
      .catch(e => {
        if (!alive) return;
        toastRef.current(e instanceof Error ? e.message : String(e));
        onCloseRef.current();
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [workId, setCompactState]);

  const work = detail?.work || null;
  const media = detail?.media || null;

  // Browser tab title follows opened work; restores previous title when closed
  useEffect(() => {
    if (!workId || !work) return;
    const prevTitle = document.title;
    document.title = `${work.rj_code} ${work.title} · VOICE HUB`;
    return () => {
      document.title = prevTitle;
    };
  }, [workId, work]);

  // PC Escape key closes inline editor first, or closes Work Detail when no higher overlay is active
  useEffect(() => {
    if (!workId || hasOverlayAbove) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (editing) setEditing(false);
      else onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [workId, hasOverlayAbove, editing]);

  const counts = useMemo(() => {
    const trk = (media?.folders || []).reduce((a, f) => a + f.track_count, 0);
    return {
      tracks: trk,
      images: (media?.images || []).length,
      videos: (media?.videos || []).length,
      docs: (media?.docs || []).length,
    };
  }, [media]);

  const visibleTabs = useMemo(() => {
    const tabs: { id: WorkTabId; label: string; count: number }[] = [
      { id: 'tracks', label: '音轨', count: counts.tracks },
    ];
    if (counts.images > 0) tabs.push({ id: 'images', label: '图片', count: counts.images });
    if (counts.videos > 0) tabs.push({ id: 'videos', label: '视频', count: counts.videos });
    if (counts.docs > 0) tabs.push({ id: 'docs', label: '文档', count: counts.docs });
    return tabs;
  }, [counts]);

  const selectTab = useCallback((next: WorkTabId, dir: -1 | 0 | 1 = 0) => {
    // Preserve current header compact/expanded state and guard against initial downward scroll at y=0
    compactLockRef.current = Date.now() + 450;
    keepCompactAtTopRef.current = compactRef.current;
    lastScrollTopRef.current = 0;
    setActiveTab(next);
    setTabAnim(dir > 0 ? 'ef-anim-slide-right' : dir < 0 ? 'ef-anim-slide-left' : '');
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, []);

  const handleMediaScroll = () => {
    if (compactRafRef.current) return;
    compactRafRef.current = requestAnimationFrame(() => {
      compactRafRef.current = 0;
      const el = scrollRef.current;
      if (!el || window.innerWidth > 900 || editing) {
        if (compactRef.current) setCompactState(false);
        keepCompactAtTopRef.current = false;
        return;
      }
      const y = el.scrollTop;
      const prevY = lastScrollTopRef.current;
      lastScrollTopRef.current = y;

      // Once user genuinely scrolls down into the switched tab, re-enable scroll-to-top expand
      if (y > 28 && keepCompactAtTopRef.current) {
        keepCompactAtTopRef.current = false;
      }

      const now = Date.now();
      if (now < compactLockRef.current) return;

      const hasOverflow = el.scrollHeight - el.clientHeight > 72;
      if (y > 32 && hasOverflow && !compactRef.current) {
        setCompactState(true);
        compactLockRef.current = now + 360;
      } else if (y <= 2 && compactRef.current && !keepCompactAtTopRef.current && y < prevY) {
        setCompactState(false);
        compactLockRef.current = now + 360;
      }
    });
  };

  const handlePlayNow = () => {
    if (!work || !media || !media.folders.length) {
      toast('没有可播放音轨');
      return;
    }
    let f = media.folders.find(x => x.folder === activeAudioFolder) || media.folders[0];
    let idx = 0;
    let resume = 0;
    if (prefs.autoResume && work.last_track) {
      const inCurrent = f.tracks.findIndex(t => t.rel_path === work.last_track);
      if (inCurrent >= 0) {
        idx = inCurrent;
        resume = work.position_sec || 0;
      } else {
        const matchedFolder = media.folders.find(fl =>
          fl.tracks.some(t => t.rel_path === work.last_track),
        );
        if (matchedFolder) {
          f = matchedFolder;
          idx = matchedFolder.tracks.findIndex(t => t.rel_path === work.last_track);
          resume = work.position_sec || 0;
          setActiveAudioFolder(matchedFolder.folder);
        }
      }
    }
    player.startPlayback(work, f.tracks, idx, resume, true, f.folder);
  };

  const handleChangeStatus = async (val: string) => {
    if (!work) return;
    try {
      const r = await voiceApi.updateWorkState(work.id, { play_status: val });
      setDetail(prev => (prev ? { ...prev, work: r.work } : prev));
      onWorkMutated(r.work);
      toast('收听状态已更新');
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  };

  const openEditor = () => {
    if (!work) return;
    const nextOpen = !editing;
    if (nextOpen) {
      setEdTitle(work.title || '');
      setEdCircle(work.circle || '');
      setEdAge(work.age_rating || '');
      setEdVAs((work.vas || []).join(', '));
      setEdTags((work.tags || []).join(', '));
      setEdSeries(work.series || '');
      setEdRelease(work.release_date || '');
      setCompactState(false);
    }
    setEditing(nextOpen);
  };

  const handleSaveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!work || savingMeta) return;
    const split = (s: string) =>
      s
        .split(/[,，]/)
        .map(x => x.trim())
        .filter(Boolean);
    setSavingMeta(true);
    try {
      const r = await voiceApi.updateWorkMeta(work.id, {
        title: edTitle.trim(),
        circle: edCircle.trim(),
        age_rating: edAge,
        vas: split(edVAs),
        tags: split(edTags),
        series: edSeries.trim(),
        release_date: edRelease.trim(),
      });
      setDetail(prev => (prev ? { ...prev, work: r.work } : prev));
      setEditing(false);
      onWorkMutated(r.work);
      toast('元数据已保存');
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingMeta(false);
    }
  };

  if (!workId) return null;

  const cov = work ? coverUrl(work) : '';
  const hasExtraRows = Boolean(
    work && (work.circle || work.series || work.vas?.length || work.tags?.length),
  );

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      className="ef-anim-page fixed inset-0 z-[150] w-screen h-[100dvh] bg-[var(--bg)] flex flex-col overflow-hidden"
    >
      {/* Single-Line Topbar */}
      <div className="shrink-0 flex items-center justify-between gap-2 px-2.5 pb-2 pt-[max(8px,env(safe-area-inset-top))] sm:px-4 sm:pb-2.5 sm:pt-[max(10px,env(safe-area-inset-top))] bg-[var(--panel-head-bg)] text-[var(--panel-head-fg)] border-b border-[var(--panel-head-border)] border-t-[3px] border-t-[#f3c704] flex-nowrap">
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 overflow-hidden flex-nowrap">
          <Button variant="topbar" onClick={onClose} className="!px-2 sm:!px-3 !py-1 !text-[11.5px] sm:!text-[12px]">
            ← 返回
          </Button>
          <span className="ef-mono text-[11px] sm:text-[12px] font-extrabold px-1.5 sm:px-2 py-0.5 bg-[#f3c704] text-[#181a1f] whitespace-nowrap shrink-0">
            {work?.rj_code || '...'}
          </span>
          {work?.age_rating === 'r18' && (
            <span className="ef-mono text-[10px] sm:text-[11px] font-extrabold px-1.5 py-0.5 border border-[rgba(243,199,4,0.55)] text-[#f3c704] whitespace-nowrap shrink-0">
              R-18
            </span>
          )}
          {work?.age_rating === 'all_ages' && (
            <span className="ef-mono text-[10px] sm:text-[11px] font-extrabold px-1.5 py-0.5 border border-[rgba(0,255,162,0.55)] text-[#00ffa2] whitespace-nowrap shrink-0">
              全年龄
            </span>
          )}
          {work?.age_rating === 'r15' && (
            <span className="ef-mono text-[10px] sm:text-[11px] font-extrabold px-1.5 py-0.5 border border-[rgba(0,255,162,0.55)] text-[#00ffa2] whitespace-nowrap shrink-0">
              R-15
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0 flex-nowrap">
          {isAdmin && work && (
            <Button variant="topbar" onClick={openEditor} className="!px-2 sm:!px-3 !py-1 !text-[11.5px] sm:!text-[12px]">
              ✎ 编辑信息
            </Button>
          )}
        </div>
      </div>

      {/* Fixed Header: Work Info + Admin Editor + Sticky Media Tabs */}
      <div className={`vh-work-fixed-head ${editing ? 'editing' : ''} ${compact ? 'compact' : ''}`}>
        <div
          className="vh-work-hero"
          onClick={e => {
            if (
              compactRef.current &&
              window.innerWidth <= 900 &&
              !(e.target as HTMLElement).closest('button, a')
            ) {
              keepCompactAtTopRef.current = false;
              setCompactState(false);
              compactLockRef.current = Date.now() + 360;
            }
          }}
        >
          <div className="vh-work-cover-wrap">
            {cov && !coverErr ? (
              <img
                src={cov}
                alt="cover"
                onError={() => setCoverErr(true)}
                className="w-full h-full object-cover block"
              />
            ) : (
              <div className="w-full h-full grid place-items-center ef-mono text-[12px] text-[var(--text-3)]">
                {work?.rj_code || ''}
              </div>
            )}
          </div>

          <div className="flex-1 min-w-0 flex flex-col gap-1.5">
            <h2 className="vh-work-title m-0 text-[14px] md:text-[17px] font-extrabold leading-[1.3] text-[var(--text)] break-words line-clamp-2 md:line-clamp-none">
              {loading ? '加载中...' : work?.title || ''}
            </h2>

            {work && (
              <div className="flex flex-col gap-1 text-[11px] md:text-[12.5px] text-[var(--text-2)]">
                {/* Row 1 (Primary): Duration + Release Date — stays visible in mobile compact state */}
                {(work.duration_sec > 0 || work.release_date) && (
                  <div className="vh-meta-primary flex flex-wrap gap-x-4 gap-y-1 items-baseline">
                    {work.duration_sec > 0 && (
                      <span className="inline-flex items-baseline gap-1.5">
                        <span className="ef-mono text-[10.5px] md:text-[11px] text-[var(--text-3)] font-bold">
                          时长
                        </span>
                        <span className="text-[var(--text)] font-bold">{fmtDur(work.duration_sec)}</span>
                      </span>
                    )}
                    {work.release_date && (
                      <span className="inline-flex items-baseline gap-1.5">
                        <span className="ef-mono text-[10.5px] md:text-[11px] text-[var(--text-3)] font-bold">
                          发售日
                        </span>
                        <span className="text-[var(--text)] font-bold">{work.release_date}</span>
                      </span>
                    )}
                  </div>
                )}

                {/* Rows 2-4 wrapped in Grid-Row collapsible container on mobile */}
                {hasExtraRows && (
                  <div className="vh-meta-extra">
                    <div className="vh-meta-extra-inner">
                      {(work.circle || work.series) && (
                        <div className="flex flex-wrap gap-x-4 gap-y-1 items-baseline">
                          {work.circle && (
                            <span className="inline-flex items-baseline gap-1.5">
                              <span className="ef-mono text-[10.5px] md:text-[11px] text-[var(--text-3)] font-bold">
                                社团
                              </span>
                              <button
                                type="button"
                                onClick={() => onJumpFilter({ circle: work.circle })}
                                className="ef-pressable bg-transparent border-0 border-b border-dashed border-[var(--border-strong)] p-0 text-[var(--text)] font-bold cursor-pointer hover:text-[var(--accent-tag-fg)] hover:border-[var(--accent-ui)]"
                              >
                                {work.circle}
                              </button>
                            </span>
                          )}
                          {work.series && (
                            <span className="inline-flex items-baseline gap-1.5">
                              <span className="ef-mono text-[10.5px] md:text-[11px] text-[var(--text-3)] font-bold">
                                系列
                              </span>
                              <span className="text-[var(--text)] font-bold">{work.series}</span>
                            </span>
                          )}
                        </div>
                      )}

                      {work.vas?.length > 0 && (
                        <div className="flex flex-wrap gap-x-2 gap-y-0.5 items-baseline">
                          <span className="ef-mono text-[10.5px] md:text-[11px] text-[var(--text-3)] font-bold">
                            声优
                          </span>
                          <span className="flex flex-wrap gap-x-1.5 gap-y-0.5">
                            {work.vas.map((v, idx) => (
                              <span key={v}>
                                <button
                                  type="button"
                                  onClick={() => onJumpFilter({ va: v })}
                                  className="ef-pressable bg-transparent border-0 border-b border-dashed border-[var(--border-strong)] p-0 text-[var(--text)] font-bold cursor-pointer hover:text-[var(--accent-tag-fg)] hover:border-[var(--accent-ui)]"
                                >
                                  {v}
                                </button>
                                {idx + 1 < work.vas.length && <span className="opacity-50 ml-1">/</span>}
                              </span>
                            ))}
                          </span>
                        </div>
                      )}

                      {work.tags?.length > 0 && (
                        <div className="flex flex-wrap gap-x-1.5 gap-y-0.5 items-baseline">
                          <span className="ef-mono text-[10.5px] md:text-[11px] text-[var(--text-3)] font-bold">
                            标签
                          </span>
                          {work.tags.map(t => (
                            <button
                              key={t}
                              type="button"
                              onClick={() => onJumpFilter({ tag: t })}
                              className="ef-pressable bg-transparent border-0 border-b border-dashed border-[var(--border-strong)] p-0 text-[var(--text)] font-bold cursor-pointer hover:text-[var(--accent-tag-fg)] hover:border-[var(--accent-ui)]"
                            >
                              #{t}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Action Buttons (Smoothly collapsible on mobile scroll) */}
            {work && (
              <div className="vh-work-ops-wrap">
                <div className="vh-work-ops-inner">
                  <div className="flex flex-wrap gap-1.5 md:gap-2 mt-0.5 items-center">
                    <Button variant="accent" size="sm" onClick={handlePlayNow}>
                      {prefs.autoResume && work.last_track && (work.position_sec || 0) > 5
                        ? `▶ 继续播放 · ${fmtDur(work.position_sec)}`
                        : '▶ 立即播放'}
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => onOpenCollect(work)}>
                      + 加入收藏夹
                    </Button>
                    <Dropdown
                      size="sm"
                      options={STATUS_OPTS}
                      value={work.play_status === 'listening' || work.play_status === 'listened' ? work.play_status : ''}
                      onChange={handleChangeStatus}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Inline Admin Metadata Editor */}
        {editing && work && (
          <form
            onSubmit={handleSaveMeta}
            className="ef-anim-page bg-[var(--surface-2)] border border-[var(--border-strong)] p-3 mb-3 flex flex-col gap-2.5 max-h-[55dvh] md:max-h-none overflow-y-auto overscroll-contain"
          >
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              <Field label="作品标题" value={edTitle} onChange={e => setEdTitle(e.target.value)} required />
              <Field label="所属社团" optional value={edCircle} onChange={e => setEdCircle(e.target.value)} />
              <div className="flex flex-col gap-1.5 min-w-0">
                <label className="text-[12.5px] font-bold text-[var(--text)]">年龄分级</label>
                <Dropdown options={AGE_OPTS} value={edAge} onChange={setEdAge} />
              </div>
              <Field label="参与声优" optional value={edVAs} onChange={e => setEdVAs(e.target.value)} hint="多个声优使用逗号分隔。" />
              <Field label="作品标签" optional value={edTags} onChange={e => setEdTags(e.target.value)} hint="多个标签使用逗号分隔。" />
              <Field label="所属系列" optional value={edSeries} onChange={e => setEdSeries(e.target.value)} />
              <Field
                label="发售日期"
                optional
                value={edRelease}
                onChange={e => setEdRelease(e.target.value)}
                hint="格式为 YYYY-MM-DD 的日期。"
              />
            </div>
            <div className="pt-2 border-t border-[var(--border)] flex flex-wrap items-center justify-end gap-2">
              <Button variant="outline" size="md" disabled={savingMeta} onClick={() => setEditing(false)}>
                取消
              </Button>
              <Button type="submit" variant="accent" size="md" disabled={savingMeta}>
                {savingMeta ? '保存中...' : 'APPLY // 保存'}
              </Button>
            </div>
          </form>
        )}

        {/* Sticky Media Tabs */}
        <div className="vh-hide-sb flex gap-1 overflow-x-auto border-t border-[var(--border)] pt-1">
          {visibleTabs.map(t => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => selectTab(t.id, 0)}
                className={`ef-pressable px-4 py-2 text-[13px] font-extrabold bg-transparent border-0 border-b-[3px] whitespace-nowrap cursor-pointer ${
                  active
                    ? 'text-[var(--text)] border-b-[var(--accent-ui)]'
                    : 'text-[var(--text-2)] border-b-transparent hover:text-[var(--text)]'
                }`}
              >
                {t.label}{' '}
                <span
                  className={`ef-mono text-[11px] ml-1 px-1.5 py-[1px] ${
                    active
                      ? 'ef-active-accent bg-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                      : 'bg-[var(--surface-2)] text-[var(--text-2)]'
                  }`}
                >
                  {t.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Independent Scrollable Media Body (with Mobile Horizontal Tab Swipe) */}
      <div
        ref={scrollRef}
        onScroll={handleMediaScroll}
        onTouchStart={e => {
          if (e.touches.length !== 1) {
            swipeRef.current.valid = false;
            return;
          }
          const x = e.touches[0].clientX;
          // Ignore 28px screen edge zones so OS swipe-back is never affected
          if (x < 28 || x > window.innerWidth - 28) {
            swipeRef.current.valid = false;
            return;
          }
          swipeRef.current = { x, y: e.touches[0].clientY, valid: true };
        }}
        onTouchEnd={e => {
          if (!swipeRef.current.valid || e.changedTouches.length !== 1) return;
          swipeRef.current.valid = false;
          const dx = e.changedTouches[0].clientX - swipeRef.current.x;
          const dyRaw = e.changedTouches[0].clientY - swipeRef.current.y;
          const dy = Math.abs(dyRaw);
          if (Math.abs(dx) >= 58 && Math.abs(dx) >= dy * 1.5 && visibleTabs.length > 1) {
            const curIdx = visibleTabs.findIndex(t => t.id === activeTab);
            if (curIdx < 0) return;
            const nextIdx = dx < 0 ? curIdx + 1 : curIdx - 1;
            if (nextIdx >= 0 && nextIdx < visibleTabs.length) {
              selectTab(visibleTabs[nextIdx].id, dx < 0 ? 1 : -1);
            }
            return;
          }
          // Allow downward pull at top of a short tab to expand a compacted mobile header
          if (
            window.innerWidth <= 900 &&
            compactRef.current &&
            (scrollRef.current?.scrollTop ?? 0) <= 2 &&
            dyRaw > 44 &&
            dyRaw > Math.abs(dx) * 1.4
          ) {
            keepCompactAtTopRef.current = false;
            setCompactState(false);
            compactLockRef.current = Date.now() + 360;
          }
        }}
        className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain px-3 pt-3 pb-[calc(96px+env(safe-area-inset-bottom))] sm:px-5 sm:pt-4"
      >
        {work && media && (
          <div key={activeTab} className={tabAnim || 'ef-anim-page'}>
            {activeTab === 'tracks' && (
              <TracksTab
                work={work}
                folders={media.folders || []}
                recommendedFolder={media.recommended_folder}
                activeFolder={activeAudioFolder}
                playingWorkId={player.work?.id}
                playingRelPath={player.tracks[player.idx]?.rel_path}
                onSelectFolderChange={setActiveAudioFolder}
                onPlayTrack={(trList, i, folderName) =>
                  player.startPlayback(work, trList, i, 0, true, folderName)
                }
              />
            )}
            {activeTab === 'images' && (
              <ImagesTab
                workId={work.id}
                allImages={media.images || []}
                groups={media.image_folders || []}
                onOpenLightbox={(imgs, startIdx, folderName) =>
                  onOpenLightbox(work.id, imgs, startIdx, folderName)
                }
              />
            )}
            {activeTab === 'videos' && (
              <VideosTab
                workId={work.id}
                allVideos={media.videos || []}
                groups={media.video_folders || []}
                onPreviewVideo={onPreviewVideo}
              />
            )}
            {activeTab === 'docs' && (
              <DocsTab
                workId={work.id}
                allDocs={media.docs || []}
                groups={media.doc_folders || []}
                onPreviewPdf={onPreviewPdf}
                onPreviewText={onPreviewText}
              />
            )}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
