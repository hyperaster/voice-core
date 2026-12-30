import { useCallback, useEffect, useRef, useState } from 'react';
import { voiceApi } from '../../api/client';
import type { PlaylistInfo, UserPrefs, WorkSummary } from '../../api/types';
import { Button, Field, HeroBanner, KpiCard, Modal, Panel, useDialog, useToast } from '../../components/endfield';
import { usePlayer } from '../../context/PlayerContext';
import { WorkCard } from '../library/WorkCard';

interface CollectionsPageProps {
  prefs: UserPrefs;
  refreshSignal: number;
  onOpenWork: (workId: number) => void;
  onToggleFavorite: (w: WorkSummary) => Promise<boolean>;
  onResetWorksProgress: (ids: Set<number>) => void;
  onFavoritesRemoved: (ids: Set<number>) => void;
}

const BUILTIN_TITLES: Record<string, string> = {
  fav: 'FAVORITES // 默认收藏',
  listening: 'LISTENING // 在听专辑',
  listened: 'LISTENED // 已听专辑',
};

const PAGE_SIZE = 60;

export function CollectionsPage({
  prefs,
  refreshSignal,
  onOpenWork,
  onToggleFavorite,
  onResetWorksProgress,
  onFavoritesRemoved,
}: CollectionsPageProps) {
  const { toast } = useToast();
  const { confirm } = useDialog();
  const player = usePlayer();

  const [collections, setCollections] = useState<PlaylistInfo[]>([]);
  const [counts, setCounts] = useState({ fav: 0, listening: 0, listened: 0 });
  const [activeId, setActiveId] = useState('fav');
  const [works, setWorks] = useState<WorkSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loadingWorks, setLoadingWorks] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [newName, setNewName] = useState('');
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [batchMode, setBatchMode] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [creating, setCreating] = useState(false);
  const [removingId, setRemovingId] = useState<number | null>(null);
  const activeIdRef = useRef(activeId);
  const metaSeqRef = useRef(0);
  const loadedPageRef = useRef(1);
  const loadSeqRef = useRef(0);
  const worksAbortRef = useRef<AbortController | null>(null);
  activeIdRef.current = activeId;

  const loadMeta = useCallback(async () => {
    const seq = ++metaSeqRef.current;
    try {
      const [plData, stData, lData, dData] = await Promise.all([
        voiceApi.listPlaylists(),
        voiceApi.stats(),
        voiceApi.listWorks(new URLSearchParams({ page: '1', page_size: '1', status: 'listening' })),
        voiceApi.listWorks(new URLSearchParams({ page: '1', page_size: '1', status: 'listened' })),
      ]);
      if (seq !== metaSeqRef.current) return;
      const pls = plData.playlists || [];
      setCollections(pls);
      setCounts({
        fav: stData.stats?.favorites ?? 0,
        listening: lData.total ?? 0,
        listened: dData.total ?? 0,
      });
      setActiveId(prev => {
        if (prev in BUILTIN_TITLES) return prev;
        return pls.some(c => String(c.id) === prev) ? prev : 'fav';
      });
    } catch {}
  }, []);

  const buildQuery = useCallback(
    (pageNum: number) => {
      const activeId = activeIdRef.current;
      const qs = new URLSearchParams({
        page: String(pageNum),
        page_size: String(PAGE_SIZE),
        sort: 'recent_play',
      });
      if (activeId === 'fav') qs.set('favorite', '1');
      else if (activeId === 'listening') qs.set('status', 'listening');
      else if (activeId === 'listened') qs.set('status', 'listened');
      else qs.set('playlist_id', activeId);
      return qs;
    },
    [],
  );

  const loadWorks = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    loadedPageRef.current = 1;
    worksAbortRef.current?.abort();
    const ac = new AbortController();
    worksAbortRef.current = ac;
    setBatchMode(false);
    setSelectedIds(new Set());
    setLoadingMore(false);
    setLoadingWorks(true);
    try {
      const data = await voiceApi.listWorks(buildQuery(1), ac.signal);
      if (seq !== loadSeqRef.current) return;
      setWorks(data.works || []);
      setTotal(data.total || 0);
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError' || seq !== loadSeqRef.current) return;
      toast(e instanceof Error ? e.message : String(e));
    } finally {
      if (worksAbortRef.current === ac) worksAbortRef.current = null;
      if (seq === loadSeqRef.current) setLoadingWorks(false);
    }
  }, [buildQuery, toast]);

  const loadMoreWorks = async () => {
    if (loadingMore || loadingWorks) return;
    const seq = ++loadSeqRef.current;
    const nextPage = loadedPageRef.current + 1;
    worksAbortRef.current?.abort();
    const ac = new AbortController();
    worksAbortRef.current = ac;
    setLoadingMore(true);
    try {
      const data = await voiceApi.listWorks(buildQuery(nextPage), ac.signal);
      if (seq !== loadSeqRef.current) return;
      loadedPageRef.current = nextPage;
      setWorks(prev => {
        const seen = new Set(prev.map(w => w.id));
        return prev.concat((data.works || []).filter(w => !seen.has(w.id)));
      });
      setTotal(data.total || 0);
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError') return;
      if (seq !== loadSeqRef.current) return;
      toast(e instanceof Error ? e.message : String(e));
    } finally {
      if (worksAbortRef.current === ac) worksAbortRef.current = null;
      if (seq === loadSeqRef.current) setLoadingMore(false);
    }
  };

  useEffect(() => {
    void loadMeta();
  }, [loadMeta, refreshSignal]);

  useEffect(() => {
    void loadWorks();
  }, [activeId, loadWorks, refreshSignal]);

  useEffect(
    () => () => {
      worksAbortRef.current?.abort();
      metaSeqRef.current += 1;
    },
    [],
  );

  const isBuiltin = activeId in BUILTIN_TITLES;
  const curCustom = collections.find(c => String(c.id) === activeId);
  const panelTitle = isBuiltin ? BUILTIN_TITLES[activeId] : `COLLECTION // ${curCustom?.name || ''}`;
  const allVisibleSelected = works.length > 0 && works.every(w => selectedIds.has(w.id));

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    try {
      const r = await voiceApi.createPlaylist(trimmed);
      setNewName('');
      setActiveId(String(r.playlist.id));
      toast('收藏夹已创建');
      await loadMeta();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isBuiltin || !curCustom) return;
    const trimmed = renameDraft.trim();
    if (!trimmed) return;
    setRenaming(true);
    try {
      await voiceApi.renamePlaylist(curCustom.id, trimmed);
      setRenameOpen(false);
      toast('收藏夹已重命名');
      await loadMeta();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    } finally {
      setRenaming(false);
    }
  };

  const handleDeleteCollection = async () => {
    if (isBuiltin) return;
    const ok = await confirm({
      title: '删除收藏夹',
      message: `将删除收藏夹「${curCustom?.name || ''}」，不会删除音声文件本身。`,
      confirmLabel: '确认删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await voiceApi.deletePlaylist(activeId);
      setActiveId('fav');
      toast('收藏夹已删除');
      await loadMeta();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBatchConfirm = async () => {
    const ids = Array.from(selectedIds);
    if (!ids.length || batchBusy) return;
    const isFavTab = activeId === 'fav';
    const isProgressTab = activeId === 'listening' || activeId === 'listened';
    const ok = await confirm({
      title: isFavTab
        ? '移出默认收藏'
        : isProgressTab
          ? '移出所选记录'
          : '移出收藏夹作品',
      message: isFavTab
        ? `将取消收藏所选 ${ids.length} 部专辑，不会删除本地音声文件。`
        : isProgressTab
          ? `将移出 ${ids.length} 部专辑并重置其收听进度，操作不可恢复。`
          : `将从当前收藏夹移出 ${ids.length} 部作品，不会删除本地音声文件。`,
      confirmLabel: '确认移出',
      danger: true,
    });
    if (!ok) return;
    setBatchBusy(true);
    try {
      const succeeded: number[] = [];
      const errors: string[] = [];
      for (let i = 0; i < ids.length; i += 8) {
        const results = await Promise.allSettled(
          ids.slice(i, i + 8).map(id =>
            (isFavTab
              ? voiceApi.updateWorkState(id, { favorite: false })
              : isProgressTab
                ? voiceApi.updateWorkState(id, { play_status: '', last_track: '', position_sec: 0 })
                : voiceApi.removePlaylistItem(Number(activeId), id)
            ).then(() => id),
          ),
        );
        for (const result of results) {
          if (result.status === 'fulfilled') succeeded.push(result.value);
          else errors.push(result.reason instanceof Error ? result.reason.message : String(result.reason));
        }
      }
      if (succeeded.length) {
        const succeededSet = new Set(succeeded);
        if (isFavTab) {
          onFavoritesRemoved(succeededSet);
        } else if (isProgressTab) {
          player.resetIfWorkMatches(succeededSet);
          onResetWorksProgress(succeededSet);
        }
        setBatchMode(false);
        setSelectedIds(new Set());
        await loadMeta();
        await loadWorks();
      }
      if (errors.length) {
        toast(
          succeeded.length
            ? `已移出 ${succeeded.length} 项，${errors.length} 项失败：${errors[0]}`
            : errors[0],
        );
      } else {
        toast(
          isFavTab
            ? `已移出 ${ids.length} 部收藏专辑`
            : isProgressTab
              ? `已移除 ${ids.length} 条记录并重置播放进度`
              : `已从当前收藏夹移出 ${ids.length} 部作品`,
        );
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    } finally {
      setBatchBusy(false);
    }
  };

  const handleRemoveCustomItem = async (workId: number) => {
    if (batchMode || removingId !== null) return;
    setRemovingId(workId);
    try {
      await voiceApi.removePlaylistItem(Number(activeId), workId);
      toast('已移出收藏夹');
      await loadMeta();
      await loadWorks();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    } finally {
      setRemovingId(null);
    }
  };

  const pills = [
    { id: 'fav', name: '默认收藏', count: counts.fav },
    { id: 'listening', name: '在听', count: counts.listening },
    { id: 'listened', name: '已听', count: counts.listened },
    ...collections.map(c => ({ id: String(c.id), name: c.name, count: c.work_count })),
  ];

  const gridCls = [
    'vh-works-grid',
    `density-${prefs.cardDensity || 'standard'}`,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <section className="ef-anim-page w-full flex flex-col gap-4">
      <HeroBanner
        kicker="SECTOR 02 // ALBUM COLLECTIONS"
        title="COLLECTIONS // 个人收藏夹"
        desc="按专辑维度管理收藏、在听、已听与自定义收藏夹，同步记录各专辑播放进度。"
        actions={
          <form onSubmit={handleCreate} className="flex gap-2 items-center w-full sm:w-auto">
            <input
              type="text"
              value={newName}
              onChange={e => setNewName(e.target.value)}
              placeholder="新建专辑收藏夹名称..."
              maxLength={64}
              required
              className="flex-1 min-w-0 sm:w-[210px] h-[36px] px-3 border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] text-[13px] outline-none focus:border-[var(--accent-ui)]"
            />
            <Button type="submit" variant="accent" disabled={creating}>
              {creating ? '创建中...' : '+ 新建收藏夹'}
            </Button>
          </form>
        }
      />

      {/* 4-Col Unified KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div
          role="button"
          tabIndex={0}
          className="cursor-pointer ef-pressable"
          onClick={() => setActiveId('fav')}
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setActiveId('fav');
            }
          }}
        >
          <KpiCard label="FAVORITES // 默认收藏" value={counts.fav} tone="default" sub="已星标收藏的专辑" />
        </div>
        <div
          role="button"
          tabIndex={0}
          className="cursor-pointer ef-pressable"
          onClick={() => setActiveId('listening')}
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setActiveId('listening');
            }
          }}
        >
          <KpiCard label="LISTENING // 正在收听" value={counts.listening} tone="default" sub="记录播放进度的专辑" />
        </div>
        <div
          role="button"
          tabIndex={0}
          className="cursor-pointer ef-pressable"
          onClick={() => setActiveId('listened')}
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setActiveId('listened');
            }
          }}
        >
          <KpiCard label="LISTENED // 已听归档" value={counts.listened} tone="default" sub="已标记听完的专辑" />
        </div>
        <KpiCard label="CUSTOM // 自建收藏夹" value={collections.length} tone="default" sub="自定义专辑分类夹数" />
      </div>

      {/* Collection Group Tabs (aligned with READER HUB Bookshelf chamfered sm buttons) */}
      <div className="flex flex-wrap items-center gap-1.5 bg-[var(--surface)] border border-[var(--border)] p-3">
        {pills.map(it => (
          <Button
            key={it.id}
            size="sm"
            variant={activeId === it.id ? 'accent' : 'outline'}
            onClick={() => setActiveId(it.id)}
          >
            {it.name} ({it.count})
          </Button>
        ))}
      </div>

      <Panel
        idx="COL"
        title={panelTitle}
        headRight={
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <Button
              variant={batchMode ? 'danger' : 'topbar'}
              size="sm"
              onClick={() => {
                const next = !batchMode;
                setBatchMode(next);
                if (!next) setSelectedIds(new Set());
              }}
            >
              {batchMode ? '取消多选' : '批量移出'}
            </Button>
            {!isBuiltin && (
              <>
                <Button
                  variant="topbar"
                  size="sm"
                  onClick={() => {
                    setRenameDraft(curCustom?.name || '');
                    setRenameOpen(true);
                  }}
                >
                  ✎ 重命名
                </Button>
                <Button variant="danger" size="sm" onClick={handleDeleteCollection}>
                  删除收藏夹
                </Button>
              </>
            )}
          </div>
        }
        bodyClassName="p-0"
      >
        {batchMode && (
          <div className="ef-anim-page flex items-center justify-between gap-2.5 px-4 py-2.5 bg-[var(--surface-2)] border-b border-[var(--border)] flex-wrap">
            <span className="ef-mono text-[12px] font-extrabold text-[var(--accent-tag-fg)]">
              已选 {selectedIds.size} 项
            </span>
            <div className="flex flex-wrap gap-1.5 items-center">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  if (allVisibleSelected) setSelectedIds(new Set());
                  else setSelectedIds(new Set(works.map(w => w.id)));
                }}
              >
                全选
              </Button>
              <Button
                variant="danger"
                size="sm"
                disabled={batchBusy || selectedIds.size === 0}
                onClick={handleBatchConfirm}
              >
                移出所选
              </Button>
              <Button
                variant="outline"
                size="sm"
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

        <div className="p-4">
          {works.length === 0 ? (
            <div className="p-9 text-center text-[var(--text-3)] border border-dashed border-[var(--border-strong)] text-[13px]">
              {loadingWorks ? '正在加载专辑列表...' : '该分类下暂无音声专辑。'}
            </div>
          ) : (
            <div
              key={activeId}
              className={`ef-anim-fade ${gridCls} transition-opacity duration-150 ${
                loadingWorks ? 'opacity-60 pointer-events-none' : 'opacity-100'
              }`}
            >
              {works.map(w => (
                <WorkCard
                  key={w.id}
                  work={w}
                  prefs={prefs}
                  batchMode={batchMode}
                  batchSelected={selectedIds.has(w.id)}
                  canRemoveCustom={!isBuiltin}
                  onOpen={onOpenWork}
                  onToggleBatch={wid => {
                    setSelectedIds(prev => {
                      const next = new Set(prev);
                      if (next.has(wid)) next.delete(wid);
                      else next.add(wid);
                      return next;
                    });
                  }}
                  onToggleFavorite={async wk => {
                    const ok = await onToggleFavorite(wk);
                    if (!ok) return;
                    if (activeId === 'fav') {
                      await loadWorks();
                    } else {
                      setWorks(prev => prev.map(w => (w.id === wk.id ? { ...w, favorite: !wk.favorite } : w)));
                    }
                    await loadMeta();
                  }}
                  onRemoveCustom={handleRemoveCustomItem}
                />
              ))}
            </div>
          )}
          {works.length < total && (
            <div className="flex items-center justify-center gap-3 mt-4">
              <span className="ef-mono text-[12px] text-[var(--text-3)]">
                已显示 {works.length} / {total} 部
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={loadingMore || loadingWorks}
                onClick={() => void loadMoreWorks()}
              >
                {loadingMore ? '加载中...' : '加载更多'}
              </Button>
            </div>
          )}
        </div>
      </Panel>

      <Modal
        open={renameOpen}
        onClose={() => !renaming && setRenameOpen(false)}
        title="COLLECTION // 重命名收藏夹"
        size="sm"
        footer={
          <>
            <Button variant="outline" disabled={renaming} onClick={() => setRenameOpen(false)}>
              取消
            </Button>
            <Button variant="accent" disabled={renaming} type="submit" form="vh-rename-pl-form">
              {renaming ? '保存中...' : 'APPLY // 保存'}
            </Button>
          </>
        }
      >
        <form id="vh-rename-pl-form" onSubmit={handleRenameSubmit} className="flex flex-col gap-3">
          <Field
            label="收藏夹名称"
            value={renameDraft}
            onChange={e => setRenameDraft(e.target.value)}
            maxLength={64}
            autoFocus
            required
          />
        </form>
      </Modal>
    </section>
  );
}
