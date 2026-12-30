import { useEffect, useMemo, useRef, useState } from 'react';
import { fmtDur, fmtSize } from '../../api/client';
import type { AudioFolder, AudioTrack, WorkSummary } from '../../api/types';

interface TracksTabProps {
  work: WorkSummary;
  folders: AudioFolder[];
  recommendedFolder?: string;
  activeFolder: string;
  playingWorkId?: number;
  playingRelPath?: string;
  onSelectFolderChange: (folder: string) => void;
  onPlayTrack: (tracks: AudioTrack[], idx: number, folder: string) => void;
}

export function TracksTab({
  work,
  folders,
  recommendedFolder,
  activeFolder,
  playingWorkId,
  playingRelPath,
  onSelectFolderChange,
  onPlayTrack,
}: TracksTabProps) {
  const [filterState, setFilterState] = useState<{ workId: number; format: string; seMode: string }>({
    workId: work.id,
    format: 'ALL',
    seMode: 'ALL',
  });
  const format = filterState.workId === work.id ? filterState.format : 'ALL';
  const seMode = filterState.workId === work.id ? filterState.seMode : 'ALL';
  const setFormat = (next: string) =>
    setFilterState(prev => ({
      workId: work.id,
      format: next,
      seMode: prev.workId === work.id ? prev.seMode : 'ALL',
    }));
  const setSeMode = (next: string) =>
    setFilterState(prev => ({
      workId: work.id,
      format: prev.workId === work.id ? prev.format : 'ALL',
      seMode: next,
    }));

  const onSelectFolderRef = useRef(onSelectFolderChange);
  onSelectFolderRef.current = onSelectFolderChange;

  const folderFormat = (f: AudioFolder) => f.format || 'AUDIO';
  const formats = useMemo(
    () => Array.from(new Set(folders.map(folderFormat))),
    [folders],
  );
  const seModes = useMemo(() => {
    const out: [string, string][] = [];
    if (folders.some(f => f.se_mode === 'with_se')) out.push(['with_se', '有 SE']);
    if (folders.some(f => f.se_mode === 'low_se')) out.push(['low_se', '弱 SE']);
    if (folders.some(f => f.se_mode === 'no_se')) out.push(['no_se', '无 SE']);
    if (folders.some(f => f.is_bonus)) out.push(['bonus', '特典']);
    return out;
  }, [folders]);

  const filtered = useMemo(
    () =>
      folders.filter(f => {
        if (format !== 'ALL' && folderFormat(f) !== format) return false;
        if (seMode === 'bonus' && !f.is_bonus) return false;
        if (seMode !== 'ALL' && seMode !== 'bonus' && f.se_mode !== seMode) return false;
        return true;
      }),
    [folders, format, seMode],
  );

  const desiredFolder =
    activeFolder && folders.some(f => f.folder === activeFolder)
      ? activeFolder
      : recommendedFolder || folders[0]?.folder || '';
  const cur = filtered.find(f => f.folder === desiredFolder) || filtered[0];

  useEffect(() => {
    if (cur && cur.folder !== activeFolder) {
      onSelectFolderRef.current(cur.folder);
    }
  }, [cur?.folder, activeFolder]);

  if (!folders.length) {
    return (
      <div className="p-9 text-center text-[var(--text-3)] border border-dashed border-[var(--border-strong)] text-[13px]">
        此作品未检测到可播放音频轨。
      </div>
    );
  }

  const optBtn = (active: boolean) =>
    `ef-pressable px-2.5 py-1 text-[12px] font-bold border cursor-pointer ${
      active
        ? 'ef-active-accent bg-[var(--accent-ui)] border-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
        : 'bg-[var(--surface-2)] border-[var(--border-strong)] text-[var(--text-2)] hover:text-[var(--text)] hover:bg-[var(--surface-3)]'
    }`;

  return (
    <div>
      {(formats.length > 1 || seModes.length > 0) && (
        <div className="flex flex-wrap gap-x-4 gap-y-2 items-center px-3 py-2 bg-[var(--surface)] border border-[var(--border)] mb-2.5">
          {formats.length > 1 && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="ef-mono text-[11px] font-bold text-[var(--text-3)]">格式</span>
              <button type="button" onClick={() => setFormat('ALL')} className={optBtn(format === 'ALL')}>
                全部
              </button>
              {formats.map(f => (
                <button key={f} type="button" onClick={() => setFormat(f)} className={optBtn(format === f)}>
                  {f}
                </button>
              ))}
            </div>
          )}
          {seModes.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="ef-mono text-[11px] font-bold text-[var(--text-3)]">音效 / SE</span>
              <button type="button" onClick={() => setSeMode('ALL')} className={optBtn(seMode === 'ALL')}>
                全部
              </button>
              {seModes.map(([k, lbl]) => (
                <button key={k} type="button" onClick={() => setSeMode(k)} className={optBtn(seMode === k)}>
                  {lbl}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {!cur ? (
        <div className="p-9 text-center text-[var(--text-3)] border border-dashed border-[var(--border-strong)] text-[13px]">
          当前格式与 SE 组合下没有匹配目录，请切换筛选条件。
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5 mb-3">
            {filtered.map(f => {
              const active = f.folder === cur.folder;
              return (
                <button
                  key={f.folder}
                  type="button"
                  onClick={() => {
                    onSelectFolderChange(f.folder);
                  }}
                  className={`ef-pressable inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] border cursor-pointer max-w-full break-all text-left ${
                    active
                      ? 'ef-active-accent bg-[var(--accent-ui)] border-[var(--accent-ui)] text-[var(--accent-ui-ink)] font-bold'
                      : 'bg-[var(--surface)] border-[var(--border-strong)] text-[var(--text-2)] font-semibold hover:border-[var(--accent-ui)]'
                  }`}
                >
                  <span className="ef-mono text-[10px] px-1.5 py-[1px] bg-black/22">
                    {f.format || 'AUDIO'}
                  </span>
                  {f.se_mode !== 'standard' && (
                    <span className="ef-mono text-[10px] px-1.5 py-[1px] bg-black/22">
                      {f.se_label}
                    </span>
                  )}
                  {f.is_bonus && (
                    <span className="ef-mono text-[10px] px-1.5 py-[1px] bg-black/22">特典</span>
                  )}
                  <span>{f.folder}</span>
                  <span className="ef-mono text-[10px] px-1.5 py-[1px] bg-black/22">
                    {f.track_count}轨
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-col gap-1.5">
            {cur.tracks.map((tr, i) => {
              const isPlaying = playingWorkId === work.id && playingRelPath === tr.rel_path;
              return (
                <div
                  key={tr.rel_path}
                  onClick={() => onPlayTrack(cur.tracks, i, cur.folder)}
                  className={`vh-track-row flex items-center gap-2.5 px-3 py-2 border cursor-pointer min-w-0 transition-colors ${
                    isPlaying
                      ? 'border-[var(--accent-ui)] border-l-[3px] bg-[var(--accent-dim)]'
                      : 'bg-[var(--surface)] border-[var(--border)] hover:border-[var(--accent-ui)] hover:bg-[var(--surface-2)]'
                  }`}
                >
                  <span className="ef-mono text-[11.5px] text-[var(--text-3)] w-6 shrink-0">
                    {String(i + 1).padStart(2, '0')}
                  </span>
                  <span className="flex-1 min-w-0 text-[13px] font-semibold text-[var(--text)] break-words">
                    {tr.title}
                  </span>
                  {tr.subtitle_rel && (
                    <span className="ef-mono text-[10px] font-bold px-1.5 py-[1px] bg-[var(--ok-bg)] text-[var(--ok)] border border-[var(--ok)] shrink-0">
                      SUB
                    </span>
                  )}
                  <span className="ef-mono text-[11px] text-[var(--text-2)] whitespace-nowrap shrink-0">
                    {tr.ext.toUpperCase()} · {tr.duration_sec ? fmtDur(tr.duration_sec) : fmtSize(tr.size)}
                  </span>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
