import { useEffect, useMemo, useState } from 'react';
import { fmtSize, mediaUrl } from '../../api/client';
import type { DocFolder, MediaFile } from '../../api/types';
import { useToast } from '../../components/endfield';
import { decodeTextBuffer } from '../../utils/textDecode';

interface DocsTabProps {
  workId: number;
  allDocs: MediaFile[];
  groups: DocFolder[];
  onPreviewPdf: (title: string, url: string) => void;
  onPreviewText: (title: string, content: string) => void;
}

export function DocsTab({
  workId,
  allDocs,
  groups,
  onPreviewPdf,
  onPreviewText,
}: DocsTabProps) {
  const { toast } = useToast();
  const [format, setFormat] = useState('ALL');
  const [activeFolder, setActiveFolder] = useState('ALL');

  useEffect(() => {
    setFormat('ALL');
    setActiveFolder('ALL');
  }, [workId]);

  const formats = useMemo(
    () => Array.from(new Set(allDocs.map(d => (d.ext || '').toUpperCase()).filter(Boolean))),
    [allDocs],
  );

  const fmtGroups = useMemo(
    () =>
      groups
        .map(g => {
          const docs =
            format === 'ALL'
              ? g.docs
              : g.docs.filter(d => (d.ext || '').toUpperCase() === format);
          return { ...g, docs, count: docs.length };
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
        暂无文档文件。
      </div>
    );
  }

  const totalCount = fmtGroups.reduce((a, g) => a + g.count, 0);
  const visibleGroups =
    activeFolder === 'ALL' ? fmtGroups : fmtGroups.filter(g => g.folder === activeFolder);

  const openDoc = async (d: MediaFile) => {
    const url = mediaUrl(workId, d.rel_path);
    if (d.ext.toLowerCase() === 'pdf') {
      onPreviewPdf(d.name, url);
    } else {
      try {
        const res = await fetch(url, { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        onPreviewText(d.name, decodeTextBuffer(buf));
      } catch {
        toast('读取文档失败');
      }
    }
  };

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
              <span className="ef-mono text-[10px] px-1.5 py-[1px] bg-black/22">{g.count}份</span>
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
              <span className="ef-mono text-[11px] text-[var(--text-2)]">{g.count} 份文档</span>
            </div>
            <div className="flex flex-col">
              {g.docs.map(d => (
                <div
                  key={d.rel_path}
                  onClick={() => void openDoc(d)}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 border-b border-[var(--border)] last:border-b-0 cursor-pointer hover:bg-[var(--surface-2)]"
                >
                  <span className="text-[13px] font-semibold text-[var(--text)] break-words">
                    DOC // {d.name}
                  </span>
                  <span className="ef-mono text-[11px] text-[var(--text-2)] whitespace-nowrap shrink-0">
                    {d.ext.toUpperCase()} · {fmtSize(d.size)}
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
