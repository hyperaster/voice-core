import { useEffect, useMemo, useRef, useState } from 'react';
import type { FacetsData, LibraryStats, UserPrefs, WorkSummary } from '../../api/types';
import { Button, Dropdown, HeroBanner, KpiCard, OptionGroup, SearchBar } from '../../components/endfield';
import { WorkCard } from './WorkCard';

export interface LibraryFilters {
  q: string;
  qfilter: 'all' | 'listening' | 'listened';
  hidePlayed: boolean;
  subOnly: boolean;
  ageRating: '' | 'all_ages' | 'r15' | 'r18';
  circle: string;
  va: string;
  tag: string;
  sort: string;
}

const SORT_OPTIONS = [
  { value: 'random', label: '随机排序' },
  { value: 'recent_play', label: '最近播放优先' },
  { value: 'release_desc', label: '发售日：从新到旧' },
  { value: 'release_asc', label: '发售日：从旧到新' },
  { value: 'newest', label: '入库时间：从新到旧' },
  { value: 'oldest', label: '入库时间：从旧到新' },
  { value: 'rj_desc', label: '编号：降序' },
  { value: 'rj_asc', label: '编号：升序' },
  { value: 'duration_desc', label: '时长：从长到短' },
  { value: 'duration_asc', label: '时长：从短到长' },
];

interface LibraryPageProps {
  stats: LibraryStats | null;
  facets: FacetsData | null;
  prefs: UserPrefs;
  filters: LibraryFilters;
  onChangeFilters: (next: Partial<LibraryFilters>, resetPage?: boolean) => void;
  onResetFilters: () => void;
  works: WorkSummary[];
  total: number;
  page: number;
  loadingMore: boolean;
  onChangePage: (p: number) => void;
  onLoadMore: () => void;
  onReshuffle: () => void;
  onOpenWork: (workId: number) => void;
  onToggleFavorite: (w: WorkSummary) => void;
  onBatchFavorite: (ids: number[]) => Promise<void> | void;
  onBatchStatus: (ids: number[], status: 'listened' | '') => Promise<void> | void;
}

export function LibraryPage({
  stats,
  facets,
  prefs,
  filters,
  onChangeFilters,
  onResetFilters,
  works,
  total,
  page,
  loadingMore,
  onChangePage,
  onLoadMore,
  onReshuffle,
  onOpenWork,
  onToggleFavorite,
  onBatchFavorite,
  onBatchStatus,
}: LibraryPageProps) {
  const [searchDraft, setSearchDraft] = useState(filters.q);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const pageSize = Number(prefs.pageSize) || 30;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  // Random sort reorders on every query and pages dedupe results, so length never reaches total.
  const hasMoreWorks =
    filters.sort === 'random' ? page < totalPages : works.length < total;

  // Keep local search input synced when external filter reset occurs, without stripping a trailing space mid-typing
  useEffect(() => {
    setSearchDraft(prev => (prev.trim() === filters.q ? prev : filters.q));
  }, [filters.q]);

  // Debounce typing
  useEffect(() => {
    if (searchDraft.trim() === filters.q) return;
    const id = window.setTimeout(() => {
      onChangeFilters({ q: searchDraft.trim() }, true);
    }, 260);
    return () => window.clearTimeout(id);
  }, [searchDraft, filters.q, onChangeFilters]);

  // Keep batch selection in sync when the visible works list changes
  useEffect(() => {
    setSelectedIds(prev => {
      const visible = new Set(works.map(w => w.id));
      const next = new Set<number>();
      for (const id of prev) if (visible.has(id)) next.add(id);
      return next.size === prev.size ? prev : next;
    });
  }, [works]);

  // A filter or paged-list change invalidates prior selections; waterfall "page"
  // is only an append cursor, so loading more must preserve the current selection.
  const selectionPageKey = prefs.libraryLayout === 'waterfall' ? 0 : page;
  useEffect(() => {
    setSelectedIds(new Set());
  }, [filters, prefs.libraryLayout, prefs.pageSize, selectionPageKey]);

  const toggleBatchMode = () => {
    const next = !batchMode;
    setBatchMode(next);
    if (!next) setSelectedIds(new Set());
  };

  const toggleSelectedId = (id: number) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBatchFavorite = async () => {
    if (batchBusy) return;
    const ids = Array.from(selectedIds);
    if (!ids.length) return;
    setBatchBusy(true);
    try {
      await onBatchFavorite(ids);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchStatus = async (status: 'listened' | '') => {
    if (batchBusy) return;
    const ids = Array.from(selectedIds);
    if (!ids.length) return;
    setBatchBusy(true);
    try {
      await onBatchStatus(ids, status);
    } finally {
      setBatchBusy(false);
    }
  };

  // Waterfall infinite scroll observer
  useEffect(() => {
    if (prefs.libraryLayout !== 'waterfall') return;
    const el = sentinelRef.current;
    if (!el || !('IntersectionObserver' in window)) return;
    const obs = new IntersectionObserver(
      entries => {
        if (entries.some(ent => ent.isIntersecting) && !loadingMore && hasMoreWorks) {
          onLoadMore();
        }
      },
      { rootMargin: '220px' },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [prefs.libraryLayout, loadingMore, hasMoreWorks, onLoadMore]);

  const ageOpts = useMemo(() => {
    const map = new Map((facets?.age_ratings || []).map(a => [a.name, a.count]));
    const fmt = (key: string, lbl: string) =>
      facets?.age_ratings ? `${lbl} (${map.get(key) ?? 0})` : lbl;
    return [
      { value: '', label: '全部分级' },
      { value: 'all_ages', label: fmt('all_ages', '全年龄') },
      { value: 'r15', label: fmt('r15', 'R-15') },
      { value: 'r18', label: fmt('r18', 'R-18') },
    ];
  }, [facets]);

  const circleOpts = useMemo(() => {
    const items = (facets?.circles || []).map(c => ({ value: c.name, label: `${c.name} (${c.count})` }));
    if (filters.circle && !items.some(i => i.value === filters.circle)) {
      items.unshift({ value: filters.circle, label: `${filters.circle} (0)` });
    }
    return [{ value: '', label: '全部社团' }, ...items];
  }, [facets, filters.circle]);

  const vaOpts = useMemo(() => {
    const items = (facets?.vas || []).map(v => ({ value: v.name, label: `${v.name} (${v.count})` }));
    if (filters.va && !items.some(i => i.value === filters.va)) {
      items.unshift({ value: filters.va, label: `${filters.va} (0)` });
    }
    return [{ value: '', label: '全部声优' }, ...items];
  }, [facets, filters.va]);

  const tagOpts = useMemo(() => {
    const items = (facets?.tags || []).map(t => ({ value: t.name, label: `${t.name} (${t.count})` }));
    if (filters.tag && !items.some(i => i.value === filters.tag)) {
      items.unshift({ value: filters.tag, label: `${filters.tag} (0)` });
    }
    return [{ value: '', label: '全部标签' }, ...items];
  }, [facets, filters.tag]);

  const hasActiveFilters = Boolean(
    filters.q ||
      filters.circle ||
      filters.va ||
      filters.tag ||
      filters.ageRating ||
      filters.subOnly ||
      filters.hidePlayed ||
      filters.qfilter !== 'all',
  );

  const pageOptions = useMemo(
    () =>
      Array.from({ length: totalPages }, (_, i) => ({
        value: String(i + 1),
        label: `PAGE ${i + 1} / ${totalPages}`,
      })),
    [totalPages],
  );

  const gridCls = [
    'vh-works-grid',
    `density-${prefs.cardDensity || 'standard'}`,
  ]
    .filter(Boolean)
    .join(' ');

  const toggleChipCls = (active: boolean) =>
    `ef-pressable inline-flex items-center justify-center h-[32px] px-2.5 ef-mono text-[12px] font-bold border whitespace-nowrap cursor-pointer transition-colors ${
      active
        ? 'ef-active-accent bg-[var(--accent-ui)] border-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
        : 'bg-[var(--surface)] border-[var(--border-strong)] text-[var(--text-2)] hover:text-[var(--text)] hover:border-[var(--accent-ui)]'
    }`;
  const allVisibleSelected =
    works.length > 0 && works.every(w => selectedIds.has(w.id));

  return (
    <section className="ef-anim-page w-full flex flex-col gap-4">
      <HeroBanner
        kicker="SECTOR 01 // VOICE ARCHIVE MATRIX"
        title="ARCHIVE // 音声档案库"
        desc="提供全文检索、年龄分级筛选、多格式 SE 分级音轨与保留原目录结构的全屏特典画廊。"
        actions={
          filters.sort === 'random' ? (
            <Button variant="outline" onClick={onReshuffle}>
              ↻ 换一批
            </Button>
          ) : undefined
        }
      />

      {/* 4-Col Unified KPI Strip */}
      {stats && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <KpiCard label="WORKS // 收录作品" value={stats.works} tone="default" sub="已建立全文检索索引" />
          <KpiCard label="SCRAPED // 已刮削" value={stats.scraped} tone="default" sub="已匹配元数据档案" />
          <KpiCard label="TRACKS // 音轨总数" value={stats.tracks} tone="default" sub="全库可播放音频轨" />
          <KpiCard label="IMAGES // 特典图片" value={stats.images} tone="default" sub="保留目录画廊素材" />
        </div>
      )}

      {/* Unified Search + Filter Bar */}
      <div className="bg-[var(--surface)] border border-[var(--border)] p-3 md:px-3.5 md:py-3 flex flex-col gap-2.5">
        {/* Top Row: Search Box (Left) + Listening Status Toggle */}
        <div className="flex items-center justify-between gap-2 flex-wrap min-w-0">
          <SearchBar
            value={searchDraft}
            onChange={setSearchDraft}
            onClear={() => {
              setSearchDraft('');
              if (filters.q) onChangeFilters({ q: '' }, true);
            }}
            placeholder="搜索 RJ/VJ 号、标题、社团、声优或标签..."
          />

          <OptionGroup<LibraryFilters['qfilter']>
            size="md"
            value={filters.qfilter}
            onChange={k =>
              onChangeFilters(
                k === 'listening' || k === 'listened'
                  ? { qfilter: k, hidePlayed: false }
                  : { qfilter: k },
                true,
              )
            }
            options={[
              { value: 'all', label: '全部' },
              { value: 'listening', label: '在听' },
              { value: 'listened', label: '已听' },
            ]}
          />
        </div>

        {/* Bottom Row: Age Rating (Far Left) + Circle/VA/Tag/Sort + SUB + UNPLAYED Left-Aligned, Reset Flush-Right */}
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <Dropdown
            size="sm"
            options={ageOpts}
            value={filters.ageRating}
            active={Boolean(filters.ageRating)}
            onChange={v => onChangeFilters({ ageRating: v as LibraryFilters['ageRating'] }, true)}
          />
          <Dropdown
            size="sm"
            className="max-w-full sm:max-w-[190px]"
            options={circleOpts}
            value={filters.circle}
            active={Boolean(filters.circle)}
            onChange={v => onChangeFilters({ circle: v }, true)}
          />
          <Dropdown
            size="sm"
            className="max-w-full sm:max-w-[190px]"
            options={vaOpts}
            value={filters.va}
            active={Boolean(filters.va)}
            onChange={v => onChangeFilters({ va: v }, true)}
          />
          <Dropdown
            size="sm"
            className="max-w-full sm:max-w-[190px]"
            options={tagOpts}
            value={filters.tag}
            active={Boolean(filters.tag)}
            onChange={v => onChangeFilters({ tag: v }, true)}
          />
          <Dropdown
            size="sm"
            options={SORT_OPTIONS}
            value={filters.sort}
            onChange={v => onChangeFilters({ sort: v }, true)}
          />

          <button
            type="button"
            title="仅显示含字幕作品（跨设备同步）"
            onClick={() => onChangeFilters({ subOnly: !filters.subOnly }, true)}
            className={toggleChipCls(filters.subOnly)}
          >
            SUB
          </button>

          <button
            type="button"
            title="屏蔽已听与在听作品，专注未听新作（跨设备同步）"
            onClick={() => {
              const next = !filters.hidePlayed;
              onChangeFilters(
                next && (filters.qfilter === 'listening' || filters.qfilter === 'listened')
                  ? { hidePlayed: true, qfilter: 'all' }
                  : { hidePlayed: next },
                true,
              );
            }}
            className={toggleChipCls(filters.hidePlayed)}
          >
            UNPLAYED
          </button>

          <div className="ml-auto shrink-0 flex items-center gap-1.5">
            <Button
              size="sm"
              variant={batchMode ? 'accent' : 'outline'}
              onClick={toggleBatchMode}
            >
              {batchMode ? '退出批量管理' : '批量管理'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setSearchDraft('');
                onResetFilters();
              }}
            >
              重置筛选
            </Button>
          </div>
        </div>
      </div>

      {batchMode && (
        <div className="ef-anim-page flex items-center justify-between gap-2 flex-wrap px-3 py-2 bg-[var(--surface-2)] border border-[var(--border-strong)]">
          <span className="ef-mono text-[11.5px] font-extrabold text-[var(--accent-tag-fg)]">
            已选 {selectedIds.size} 部
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                if (allVisibleSelected) setSelectedIds(new Set());
                else setSelectedIds(new Set(works.map(w => w.id)));
              }}
            >
              全选
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={batchBusy || selectedIds.size === 0}
              onClick={() => void handleBatchFavorite()}
            >
              批量收藏
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={batchBusy || selectedIds.size === 0}
              onClick={() => void handleBatchStatus('listened')}
            >
              批量标为已听
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={batchBusy || selectedIds.size === 0}
              onClick={() => void handleBatchStatus('')}
            >
              批量标为未听
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setBatchMode(false);
                setSelectedIds(new Set());
              }}
            >
              取消
            </Button>
          </div>
        </div>
      )}

      {/* Works Grid */}
      {works.length === 0 ? (
        <div className="p-9 text-center text-[var(--text-3)] border border-dashed border-[var(--border-strong)] text-[13px]">
          {loadingMore ? '正在加载音声列表...' : hasActiveFilters ? '没有符合当前筛选条件的音声作品，可点击「重置筛选」后重试。' : '音声库暂无作品，请前往「系统设置」执行扫描入库。'}
        </div>
      ) : (
        <div
          className={`${gridCls} transition-opacity duration-150 ${
            loadingMore && prefs.libraryLayout !== 'waterfall' ? 'opacity-60' : ''
          }`}
        >
          {works.map(w => (
            <WorkCard
              key={w.id}
              work={w}
              prefs={prefs}
              batchMode={batchMode}
              batchSelected={selectedIds.has(w.id)}
              onOpen={onOpenWork}
              onToggleBatch={toggleSelectedId}
              onToggleFavorite={onToggleFavorite}
            />
          ))}
        </div>
      )}

      {/* Waterfall Sentinel */}
      {prefs.libraryLayout === 'waterfall' && hasMoreWorks && (
        <div
          ref={sentinelRef}
          className="text-center p-4 ef-mono text-[12px] text-[var(--text-3)]"
        >
          已加载 {works.length} / {total} 部，下滑继续加载...
        </div>
      )}

      {/* Pagination with Unified Jump Dropdown */}
      {prefs.libraryLayout !== 'waterfall' && total > 0 && (
        <div className="flex items-center justify-center gap-2">
          {totalPages <= 1 ? (
            <span className="ef-mono text-[12px] font-extrabold px-3.5 py-1.5 bg-[var(--surface)] border border-[var(--border-strong)] text-[var(--text)]">
              PAGE 1 / 1 · {total} 部
            </span>
          ) : (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => {
                  onChangePage(Math.max(1, page - 1));
                  window.scrollTo(0, 0);
                }}
              >
                ← 上一页
              </Button>
              <div className="min-w-[144px]">
                <Dropdown
                  size="sm"
                  className="w-full"
                  options={pageOptions}
                  value={String(page)}
                  alignCenter
                  onChange={v => {
                    onChangePage(Number(v));
                    window.scrollTo(0, 0);
                  }}
                />
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= totalPages}
                onClick={() => {
                  onChangePage(Math.min(totalPages, page + 1));
                  window.scrollTo(0, 0);
                }}
              >
                下一页 →
              </Button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
