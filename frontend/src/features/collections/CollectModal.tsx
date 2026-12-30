import { useCallback, useEffect, useRef, useState } from 'react';
import { voiceApi } from '../../api/client';
import type { PlaylistInfo, WorkSummary } from '../../api/types';
import { Button, Modal, useToast } from '../../components/endfield';

interface CollectModalProps {
  work: WorkSummary | null;
  onClose: () => void;
  onChanged: () => void;
}

export function CollectModal({ work, onClose, onChanged }: CollectModalProps) {
  const { toast } = useToast();
  const [collections, setCollections] = useState<PlaylistInfo[]>([]);
  const [checkedIds, setCheckedIds] = useState<Set<number>>(new Set());
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  const refreshSeqRef = useRef(0);

  const refresh = useCallback(async () => {
    if (!work) return;
    const seq = ++refreshSeqRef.current;
    try {
      const [plData, wData] = await Promise.all([
        voiceApi.listPlaylists(),
        voiceApi.getWork(work.id),
      ]);
      if (seq !== refreshSeqRef.current) return;
      setCollections(plData.playlists || []);
      setCheckedIds(new Set(wData.playlist_ids || []));
    } catch (e) {
      if (seq !== refreshSeqRef.current) return;
      toast(e instanceof Error ? e.message : String(e));
    }
  }, [work, toast]);

  useEffect(() => {
    setNewName('');
    setCheckedIds(new Set());
    if (work) void refresh();
    return () => {
      refreshSeqRef.current += 1;
    };
  }, [work, refresh]);

  const toggleItem = async (plId: number) => {
    if (!work || busy) return;
    const isChecked = checkedIds.has(plId);
    setBusy(true);
    try {
      if (isChecked) {
        await voiceApi.removePlaylistItem(plId, work.id);
        toast('已移出收藏夹');
      } else {
        await voiceApi.addPlaylistItem(plId, work.id);
        toast('已加入收藏夹');
      }
      await refresh();
      onChanged();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateAndAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed || !work || busy) return;
    setBusy(true);
    try {
      const r = await voiceApi.createPlaylist(trimmed);
      await voiceApi.addPlaylistItem(r.playlist.id, work.id);
      setNewName('');
      toast(`已创建并加入「${trimmed}」`);
      await refresh();
      onChanged();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={Boolean(work)}
      onClose={onClose}
      size="sm"
      dismissOnBackdrop={false}
      kicker="ALBUM COLLECTION"
      title="收藏此音声专辑到收藏夹"
    >
      {work && (
        <div className="text-[13px] font-bold text-[var(--text-2)] break-words">
          {work.rj_code} · {work.title}
        </div>
      )}

      <div className="flex flex-col gap-1.5 max-h-[260px] overflow-y-auto overscroll-contain">
        {collections.length === 0 ? (
          <div className="p-6 text-center text-[var(--text-3)] border border-dashed border-[var(--border-strong)] text-[13px]">
            暂无自定义收藏夹，可在下方快速新建。
          </div>
        ) : (
          collections.map(c => {
            const checked = checkedIds.has(c.id);
            return (
              <button
                key={c.id}
                type="button"
                disabled={busy}
                onClick={() => void toggleItem(c.id)}
                className={`ef-pressable flex items-center justify-between gap-2.5 px-3 py-2.5 border text-left cursor-pointer ${
                  checked
                    ? 'border-[var(--accent-ui)] bg-[var(--accent-dim)] text-[var(--text)]'
                    : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)] hover:border-[var(--border-strong)]'
                }`}
              >
                <span>
                  <b>{c.name}</b> <small className="opacity-70">({c.work_count} 部)</small>
                </span>
                <span className="ef-mono text-[12px] font-bold shrink-0">
                  {checked ? '已收录' : '+ 加入'}
                </span>
              </button>
            );
          })
        )}
      </div>

      <form onSubmit={handleCreateAndAdd} className="flex gap-2 items-center">
        <input
          type="text"
          value={newName}
          onChange={e => setNewName(e.target.value)}
          placeholder="快速新建收藏夹..."
          maxLength={64}
          required
          className="flex-1 min-w-0 h-[32px] px-3 border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] text-[13px] outline-none focus:border-[var(--accent-ui)]"
        />
        <Button type="submit" variant="accent" size="sm" disabled={busy}>
          + 创建并加入
        </Button>
      </form>
    </Modal>
  );
}
