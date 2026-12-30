import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { CloseRedButton } from '../../components/endfield';
import { PdfViewerModal } from './PdfViewerModal';
import { VideoPlayerModal, type VideoEpisode } from './VideoPlayerModal';

export type { VideoEpisode };

export type PreviewSession =
  | { kind: 'VIDEO'; episodes: VideoEpisode[]; initialIndex: number }
  | { kind: 'PDF'; title: string; url: string }
  | { kind: 'DOC'; title: string; content: string };

interface MediaPreviewModalProps {
  session: PreviewSession | null;
  ffmpeg: boolean;
  onClose: () => void;
}

export function MediaPreviewModal({ session, ffmpeg, onClose }: MediaPreviewModalProps) {
  useEffect(() => {
    if (!session || session.kind !== 'DOC') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [session, onClose]);

  if (!session) return null;

  if (session.kind === 'VIDEO') {
    return (
      <VideoPlayerModal
        episodes={session.episodes}
        initialIndex={session.initialIndex}
        ffmpeg={ffmpeg}
        onClose={onClose}
      />
    );
  }

  if (session.kind === 'PDF') {
    return <PdfViewerModal title={session.title} url={session.url} onClose={onClose} />;
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      className="ef-anim-fade fixed inset-0 z-[300] w-screen h-[100dvh] bg-[var(--bg)] text-[var(--text)] flex flex-col overflow-hidden"
    >
      <div className="flex items-center justify-between gap-2 px-3 pb-2 pt-[max(8px,env(safe-area-inset-top))] bg-[var(--panel-head-bg)] text-[var(--panel-head-fg)] border-b border-[var(--panel-head-border)] shrink-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className="ef-mono text-[11px] font-extrabold px-2 py-0.5 bg-[#f3c704] text-[#181a1f] shrink-0">
            DOC
          </span>
          <span className="text-[12.5px] font-bold text-white truncate">{session.title}</span>
        </div>
        <CloseRedButton onClick={onClose} />
      </div>

      <div className="flex-1 min-h-0 overflow-auto overscroll-contain flex items-start justify-center px-3 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] sm:px-5 sm:pt-5 sm:pb-5 bg-[var(--bg)]">
        <pre className="w-full max-w-[960px] mx-auto my-0 p-5 bg-[var(--surface)] border border-[var(--border-strong)] text-[var(--text)] whitespace-pre-wrap break-words text-[13.5px] leading-[1.8]">
          {session.content}
        </pre>
      </div>
    </div>,
    document.body,
  );
}
