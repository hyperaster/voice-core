import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist/types/src/display/api';
import { CloseRedButton } from '../../components/endfield';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';

interface PdfViewerModalProps {
  title: string;
  url: string;
  onClose: () => void;
}

type FitMode = 'width' | 'page' | 'custom';

function appendDownloadParam(rawUrl: string): string {
  return rawUrl + (rawUrl.includes('?') ? '&' : '?') + 'download=1';
}

export function PdfViewerModal({ title, url, onClose }: PdfViewerModalProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);
  const pdfDocRef = useRef<PDFDocumentProxy | null>(null);

  const [numPages, setNumPages] = useState(0);
  const [pageNum, setPageNum] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [fitMode, setFitMode] = useState<FitMode>('width');
  const [customScale, setCustomScale] = useState(1);
  const [renderedScale, setRenderedScale] = useState(1);
  const [rotation, setRotation] = useState(0);
  const touchRef = useRef<{ x: number; y: number; active: boolean }>({ x: 0, y: 0, active: false });
  const [loading, setLoading] = useState(true);
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState('');
  const [stageWidth, setStageWidth] = useState(800);
  const [stageHeight, setStageHeight] = useState(600);
  const [reloadNonce, setReloadNonce] = useState(0);

  // Track stage container size for responsive fit-width / fit-page rendering
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      setStageWidth(Math.max(280, el.clientWidth - 24));
      setStageHeight(Math.max(240, el.clientHeight - 24));
    };
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  // Load PDF document via PDF.js with offline CJK CMaps
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    setNumPages(0);
    setPageNum(1);
    setPageInput('1');

    const loadingTask = pdfjsLib.getDocument({
      url,
      withCredentials: true,
      cMapUrl: '/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/pdfjs/standard_fonts/',
    });

    loadingTask.promise
      .then(doc => {
        if (cancelled) {
          void loadingTask.destroy();
          return;
        }
        pdfDocRef.current = doc;
        setNumPages(doc.numPages);
        setLoading(false);
      })
      .catch(err => {
        if (cancelled) return;
        setLoading(false);
        setError(err instanceof Error ? err.message : '文档加载失败');
      });

    return () => {
      cancelled = true;
      try {
        renderTaskRef.current?.cancel();
      } catch {}
      renderTaskRef.current = null;
      pdfDocRef.current = null;
      void loadingTask.destroy();
    };
  }, [url, reloadNonce]);

  // Render current page onto HiDPI canvas
  useEffect(() => {
    const doc = pdfDocRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas || numPages <= 0) return;

    let cancelled = false;
    setRendering(true);

    (async () => {
      try {
        try {
          renderTaskRef.current?.cancel();
        } catch {}
        renderTaskRef.current = null;

        const page = await doc.getPage(pageNum);
        if (cancelled) return;

        const baseVp = page.getViewport({ scale: 1, rotation });
        let targetScale = customScale;
        if (fitMode === 'width') {
          targetScale = Math.min(2.5, Math.max(0.4, stageWidth / baseVp.width));
        } else if (fitMode === 'page') {
          const sx = stageWidth / baseVp.width;
          const sy = stageHeight / baseVp.height;
          targetScale = Math.min(2.5, Math.max(0.4, Math.min(sx, sy)));
        }

        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        const vp = page.getViewport({ scale: targetScale * dpr, rotation });
        const cssVp = page.getViewport({ scale: targetScale, rotation });

        canvas.width = Math.floor(vp.width);
        canvas.height = Math.floor(vp.height);
        canvas.style.width = `${Math.floor(cssVp.width)}px`;
        canvas.style.height = `${Math.floor(cssVp.height)}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const task = page.render({ canvasContext: ctx, viewport: vp, canvas });
        renderTaskRef.current = task;
        await task.promise;
        if (!cancelled) {
          setRendering(false);
          setRenderedScale(Math.round(targetScale * 100) / 100);
        }
      } catch (err) {
        if (cancelled) return;
        const name = (err as { name?: string })?.name;
        if (name === 'RenderingCancelledException') return;
        setRendering(false);
      }
    })();

    return () => {
      cancelled = true;
      try {
        renderTaskRef.current?.cancel();
      } catch {}
      renderTaskRef.current = null;
    };
  }, [numPages, pageNum, customScale, fitMode, rotation, stageWidth, stageHeight]);

  const goPage = useCallback(
    (next: number) => {
      if (numPages <= 0) return;
      const clamped = Math.max(1, Math.min(numPages, next));
      setPageNum(clamped);
      setPageInput(String(clamped));
      if (stageRef.current) stageRef.current.scrollTop = 0;
    },
    [numPages],
  );

  const zoomBy = useCallback(
    (delta: number) => {
      setFitMode('custom');
      const base = fitMode === 'custom' ? customScale : renderedScale;
      setCustomScale(Math.min(3, Math.max(0.4, Math.round((base + delta) * 100) / 100)));
    },
    [fitMode, customScale, renderedScale],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.target instanceof HTMLInputElement) return;
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        goPage(pageNum - 1);
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        goPage(pageNum + 1);
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        zoomBy(0.2);
      } else if (e.key === '-') {
        e.preventDefault();
        zoomBy(-0.2);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goPage, onClose, pageNum, zoomBy]);

  const zoomPct = Math.round((fitMode === 'custom' ? customScale : renderedScale) * 100);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="PDF 查看器"
      className="ef-anim-fade fixed inset-0 z-[300] w-screen h-[100dvh] bg-[var(--bg)] text-[var(--text)] flex flex-col overflow-hidden"
    >
      {/* Top Endfield Header */}
      <div className="flex items-center justify-between gap-2 px-3 pb-2 pt-[max(8px,env(safe-area-inset-top))] bg-[var(--panel-head-bg)] text-[var(--panel-head-fg)] border-b border-[var(--panel-head-border)] shrink-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className="ef-mono text-[11px] font-extrabold px-2 py-0.5 bg-[#f3c704] text-[#181a1f] shrink-0">
            PDF
          </span>
          <span className="text-[12.5px] font-bold text-white truncate">{title}</span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {numPages > 0 && (
            <span className="hidden sm:inline-block ef-mono text-[11px] font-bold px-2 py-0.5 bg-white/10 border border-white/20 text-[#ffe885]">
              {pageNum} / {numPages}
            </span>
          )}
          <a
            href={appendDownloadParam(url)}
            download
            className="ef-pressable px-2.5 h-[30px] inline-flex items-center border border-white/25 bg-white/10 text-white text-[12px] font-bold no-underline hover:bg-[#f3c704] hover:border-[#f3c704] hover:text-[#181a1f]"
          >
            下载
          </a>
          <CloseRedButton onClick={onClose} />
        </div>
      </div>

      {/* Endfield Toolbar */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-[var(--surface)] border-b border-[var(--border-strong)] flex-wrap shrink-0">
        {/* Page Controls */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={pageNum <= 1 || numPages <= 0}
            onClick={() => goPage(pageNum - 1)}
            className="ef-pressable px-2.5 h-[30px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] text-[12px] font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed hover:border-[var(--accent-ui)]"
          >
            ← 上一页
          </button>
          <form
            onSubmit={e => {
              e.preventDefault();
              const parsed = parseInt(pageInput, 10);
              if (Number.isFinite(parsed)) goPage(parsed);
              else setPageInput(String(pageNum));
            }}
            className="inline-flex items-center gap-1 px-2 h-[30px] border border-[var(--border-strong)] bg-[var(--surface-2)] ef-mono text-[12px]"
          >
            <input
              type="text"
              inputMode="numeric"
              value={pageInput}
              onChange={e => setPageInput(e.target.value)}
              onBlur={() => {
                const parsed = parseInt(pageInput, 10);
                if (Number.isFinite(parsed)) goPage(parsed);
                else setPageInput(String(pageNum));
              }}
              aria-label="页码"
              className="w-[38px] text-center bg-transparent border-0 text-[var(--text)] font-bold outline-none"
            />
            <span className="text-[var(--text-3)]">/ {numPages || '-'}</span>
          </form>
          <button
            type="button"
            disabled={pageNum >= numPages || numPages <= 0}
            onClick={() => goPage(pageNum + 1)}
            className="ef-pressable px-2.5 h-[30px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] text-[12px] font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed hover:border-[var(--accent-ui)]"
          >
            下一页 →
          </button>
        </div>

        {/* Zoom & Rotate Controls */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            title="缩小"
            onClick={() => zoomBy(-0.2)}
            className="ef-pressable w-[30px] h-[30px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] ef-mono text-[14px] font-bold cursor-pointer hover:border-[var(--accent-ui)]"
          >
            -
          </button>
          <span className="ef-mono text-[11.5px] font-bold px-2 h-[30px] inline-flex items-center border border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)] min-w-[54px] justify-center">
            {zoomPct}%
          </span>
          <button
            type="button"
            title="放大"
            onClick={() => zoomBy(0.2)}
            className="ef-pressable w-[30px] h-[30px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] ef-mono text-[14px] font-bold cursor-pointer hover:border-[var(--accent-ui)]"
          >
            +
          </button>
          <button
            type="button"
            onClick={() => setFitMode('width')}
            className={`ef-pressable px-2.5 h-[30px] border text-[12px] font-bold cursor-pointer ${
              fitMode === 'width'
                ? 'ef-active-accent bg-[var(--accent-ui)] border-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                : 'bg-[var(--surface-2)] border-[var(--border-strong)] text-[var(--text-2)] hover:border-[var(--accent-ui)]'
            }`}
          >
            适宽
          </button>
          <button
            type="button"
            onClick={() => setFitMode('page')}
            className={`ef-pressable px-2.5 h-[30px] border text-[12px] font-bold cursor-pointer ${
              fitMode === 'page'
                ? 'ef-active-accent bg-[var(--accent-ui)] border-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                : 'bg-[var(--surface-2)] border-[var(--border-strong)] text-[var(--text-2)] hover:border-[var(--accent-ui)]'
            }`}
          >
            适页
          </button>
          <button
            type="button"
            title="顺时针旋转 90°"
            onClick={() => setRotation(r => (r + 90) % 360)}
            className="ef-pressable px-2.5 h-[30px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] text-[12px] font-bold cursor-pointer hover:border-[var(--accent-ui)]"
          >
            ↻ 旋转
          </button>
        </div>
      </div>

      {/* PDF Canvas Viewport */}
      <div
        ref={stageRef}
        onTouchStart={e => {
          if (e.touches.length !== 1) {
            touchRef.current.active = false;
            return;
          }
          const el = stageRef.current;
          // Only swipe-turn pages when viewport is not horizontally panned
          if (el && el.scrollWidth > el.clientWidth + 16) {
            touchRef.current.active = false;
            return;
          }
          touchRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, active: true };
        }}
        onTouchEnd={e => {
          if (!touchRef.current.active || e.changedTouches.length !== 1) return;
          touchRef.current.active = false;
          const dx = e.changedTouches[0].clientX - touchRef.current.x;
          const dy = Math.abs(e.changedTouches[0].clientY - touchRef.current.y);
          if (Math.abs(dx) >= 56 && Math.abs(dx) > dy * 1.4) {
            goPage(dx < 0 ? pageNum + 1 : pageNum - 1);
          }
        }}
        className="flex-1 min-h-0 overflow-auto overscroll-contain bg-[#121418] px-3 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] flex justify-center items-start relative"
      >
        {loading && (
          <div className="my-auto px-4 py-2.5 bg-[var(--surface)] border border-[var(--accent-ui)] ef-mono text-[12px] font-bold text-[var(--accent-ui)]">
            正在解析文档...
          </div>
        )}

        {error && !loading && (
          <div className="my-auto max-w-[440px] p-5 bg-[var(--surface)] border border-[var(--danger)] flex flex-col gap-3 text-center">
            <div className="ef-mono text-[12px] font-extrabold text-[var(--danger)]">
              文档加载失败
            </div>
            <div className="text-[12.5px] text-[var(--text-2)] break-all">{error}</div>
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setReloadNonce(n => n + 1)}
                className="ef-pressable px-3 py-1.5 border border-[var(--accent-ui)] bg-[var(--accent-ui)] text-[var(--accent-ui-ink)] text-[12px] font-bold cursor-pointer"
              >
                ↻ 重新加载
              </button>
              <a
                href={appendDownloadParam(url)}
                download
                className="ef-pressable px-3 py-1.5 border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] text-[12px] font-bold no-underline"
              >
                下载原文件
              </a>
            </div>
          </div>
        )}

        {!loading && !error && (
          <div className="relative my-auto border border-white/18 shadow-[0_12px_36px_rgba(0,0,0,0.5)] bg-white">
            <canvas ref={canvasRef} className="block" />
            {rendering && (
              <div className="pointer-events-none absolute top-2 right-2 px-2 py-0.5 bg-[rgba(18,20,25,0.85)] border border-[#f3c704] ef-mono text-[10px] font-bold text-[#f3c704]">
                正在渲染...
              </div>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
