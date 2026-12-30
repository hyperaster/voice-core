import { useEffect, useMemo, useState } from 'react';
import { fmtSize } from '../../api/client';
import type { MediaFile, VideoFolder } from '../../api/types';
import type { VideoEpisode } from '../viewers/MediaPreviewModal';

interface VideosTabProps {
  workId: number;
  allVideos: MediaFile[];
  groups: VideoFolder[];
  onPreviewVideo: (episodes: VideoEpisode[], startIdx: number) => void;
}

export function VideosTab({ workId, allVideos, groups, onPreviewVideo }: VideosTabProps) {
  const [format, setFormat] = useState('ALL');
  const [activeFolder, setActiveFolder] = useState('ALL');

  useEffect(() => {
    setFormat('ALL');
    setActiveFolder('ALL');
  }, [workId]);

  const formats = useMemo(
    () => Array.from(new Set(allVideos.map(v => (v.ext || '').toUpperCase()).filter(Boolean))),
    [allVideos],
  );

  const fmtGroups = useMemo(
    () =>
      groups
        .map(g => {
          const videos =
            format === 'ALL'
              ? g.videos
              : g.videos.filter(v => (v.ext || '').toUpperCase() === format);
          return { ...g, videos, count: videos.length };
        })
        .filter(g => g.count > 0),
    [groups, format],
  );

  useEffect(() => {
    if (activeFolder !== 'ALL' && !fmtGroups.some(g => g.folder === activeFolder)) {
      setActiveFolder('ALL');
    }
  }, [fmtGroups, activeFolder]);

  if (!groups.length) {
    return (
      <div className="p-9 text-center text-[var(--text-3)] border border-dashed border-[var(--border-strong)] text-[13px]">
        暂无视频文件。
      </div>
    );
  }

  const totalCount = fmtGroups.reduce((a, g) => a + g.count, 0);
  const visibleGroups =
    activeFolder === 'ALL' ? fmtGroups : fmtGroups.filter(g => g.folder === activeFolder);

  return (
    <div>
      {formats.length > 1 && (
        <div className="flex flex-wrap gap-x-4 gap-y-2 items-center px-3 py-2 bg-[var(--surface)] border border-[var(--border)] mb-2.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="ef-mono text-[11px] font-bold text-[var(--text-3)]">格式</span>
            {['ALL', ...formats].map(f => (
              <button
                key={f}
                type="button"
                onClick={() => setFormat(f)}
                className={`ef-pressable px-2.5 py-1 text-[12px] font-bold border cursor-pointer ${
                  format === f
                    ? 'ef-active-accent bg-[var(--accent-ui)] border-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                    : 'bg-[var(--surface-2)] border-[var(--border-strong)] text-[var(--text-2)] hover:text-[var(--text)]'
                }`}
              >
                {f === 'ALL' ? '全部' : f}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5 mb-3">
        {fmtGroups.length > 1 && (
          <button
            type="button"
            onClick={() => setActiveFolder('ALL')}
            className={`ef-pressable inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] border cursor-pointer ${
              activeFolder === 'ALL'
                ? 'ef-active-accent bg-[var(--accent-ui)] border-[var(--accent-ui)] text-[var(--accent-ui-ink)] font-bold'
                : 'bg-[var(--surface)] border-[var(--border-strong)] text-[var(--text-2)] font-semibold hover:border-[var(--accent-ui)]'
            }`}
          >
            <span>全部分组</span>
            <span className="ef-mono text-[10px] px-1.5 py-[1px] bg-black/22">{totalCount}</span>
          </button>
        )}
        {fmtGroups.map(g => {
          const active = fmtGroups.length === 1 || activeFolder === g.folder;
          return (
            <button
              key={g.folder}
              type="button"
              onClick={() => setActiveFolder(g.folder)}
              className={`ef-pressable inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] border cursor-pointer max-w-full break-all text-left ${
                active
                  ? 'ef-active-accent bg-[var(--accent-ui)] border-[var(--accent-ui)] text-[var(--accent-ui-ink)] font-bold'
                  : 'bg-[var(--surface)] border-[var(--border-strong)] text-[var(--text-2)] font-semibold hover:border-[var(--accent-ui)]'
              }`}
            >
              <span>{g.folder}</span>
              <span className="ef-mono text-[10px] px-1.5 py-[1px] bg-black/22">{g.count}个</span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-col gap-4">
        {visibleGroups.map(g => (
          <div key={g.folder} className="border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
            <div className="flex items-center justify-between gap-2.5 px-3 py-2 bg-[var(--surface-2)] border-b border-[var(--border)] border-l-[3px] border-l-[var(--accent-ui)] flex-wrap">
              <span className="text-[12.5px] font-extrabold text-[var(--text)] break-all">
                DIR // {g.folder}
              </span>
              <span className="ef-mono text-[11px] text-[var(--text-2)]">{g.count} 个视频</span>
            </div>
            <div className="flex flex-col">
              {g.videos.map((v, vIdx) => (
                <div
                  key={v.rel_path}
                  onClick={() =>
                    onPreviewVideo(
                      g.videos.map(item => ({
                        title: item.name,
                        workId,
                        relPath: item.rel_path,
                        size: item.size,
                      })),
                      vIdx,
                    )
                  }
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 border-b border-[var(--border)] last:border-b-0 cursor-pointer hover:bg-[var(--surface-2)]"
                >
                  <span className="text-[13px] font-semibold text-[var(--text)] break-words">
                    ▶ {v.name}
                  </span>
                  <span className="ef-mono text-[11px] text-[var(--text-2)] whitespace-nowrap shrink-0">
                    {v.ext.toUpperCase()} · {fmtSize(v.size)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
