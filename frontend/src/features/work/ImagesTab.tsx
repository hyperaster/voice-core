import { useEffect, useState } from 'react';
import { mediaThumbUrl } from '../../api/client';
import type { ImageFolder, MediaImage } from '../../api/types';
import { Button } from '../../components/endfield';

interface ImagesTabProps {
  workId: number;
  allImages: MediaImage[];
  groups: ImageFolder[];
  onOpenLightbox: (images: MediaImage[], startIdx: number, folderName: string) => void;
}

export function ImagesTab({ workId, allImages, groups, onOpenLightbox }: ImagesTabProps) {
  const [activeFolder, setActiveFolder] = useState('ALL');

  useEffect(() => {
    setActiveFolder('ALL');
  }, [workId]);

  if (!groups.length) {
    return (
      <div className="p-9 text-center text-[var(--text-3)] border border-dashed border-[var(--border-strong)] text-[13px]">
        暂无特典图片。
      </div>
    );
  }

  const visibleGroups =
    activeFolder === 'ALL' ? groups : groups.filter(g => g.folder === activeFolder);

  return (
    <div>
      <div className="flex flex-wrap gap-1.5 mb-3">
        {groups.length > 1 && (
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
            <span className="ef-mono text-[10px] px-1.5 py-[1px] bg-black/22">{allImages.length}</span>
          </button>
        )}
        {groups.map(g => {
          const active = groups.length === 1 || activeFolder === g.folder;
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
              <span className="ef-mono text-[10px] px-1.5 py-[1px] bg-black/22">{g.count}张</span>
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
              <div className="ef-mono text-[11px] text-[var(--text-2)] flex items-center gap-2">
                <span>{g.count} 张</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onOpenLightbox(g.images, 0, g.folder)}
                >
                  全屏看本组
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-3 sm:grid-cols-[repeat(auto-fill,minmax(145px,1fr))] gap-1.5 sm:gap-2 p-2 sm:p-2.5">
              {g.images.map((img, ii) => (
                <div
                  key={img.rel_path}
                  title={img.name}
                  onClick={() => onOpenLightbox(g.images, ii, g.folder)}
                  className="relative aspect-square bg-[var(--surface-2)] border border-[var(--border)] hover:border-[var(--accent-ui)] overflow-hidden cursor-pointer"
                >
                  <img
                    src={mediaThumbUrl(workId, img.rel_path, 360)}
                    loading="lazy"
                    alt={img.name}
                    className="w-full h-full object-cover block"
                  />
                  <div className="absolute left-0 right-0 bottom-0 px-1.5 py-0.5 text-[10.5px] bg-[rgba(16,16,16,0.8)] text-white truncate">
                    {img.name}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
