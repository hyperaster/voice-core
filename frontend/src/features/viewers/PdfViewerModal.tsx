import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist/types/src/display/api';
import { CloseRedButton, Field } from '../../components/endfield';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';

interface PdfViewerModalProps {
  title: string;
  url: string;
  onClose: () => void;
}

type BaseFitMode = 'page' | 'width';

const ZOOM_MIN = 0.1;
const ZOOM_MAX = 3;

function appendDownloadParam(rawUrl: string): string {
  return rawUrl + (rawUrl.includes('?') ? '&' : '?') + 'download=1';
}

export function PdfViewerModal({ title, url, onClose }: PdfViewerModalProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);
  const pdfDocRef = useRef<PDFDocumentProxy | null>(null);
  const pageNumRef = useRef(1);
  const manualScaleRef = useRef<number | null>(null);
  const renderedScaleRef = useRef(1);
  const wheelAccumRef = useRef(0);
  const wheelResetTimerRef = useRef<number | null>(null);
  const panRef = useRef({
    active: false,
    startX: 0,
    startY: 0,
    scrollLeft: 0,
    scrollTop: 0,
  });

  const [numPages, setNumPages] = useState(0);
  const [pageNum, setPageNum] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [baseFitMode, setBaseFitMode] = useState<BaseFitMode>('width');
  const [manualScale, setManualScale] = useState<number | null>(null);
  const [renderedScale, setRenderedScale] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [flipX, setFlipX] = useState(false);
  const [panning, setPanning] = useState(false);
  const [stageOverflowing, setStageOverflowing] = useState(false);
  const touchRef = useRef<{ x: number; y: number; active: boolean }>({ x: 0, y: 0, active: false });
  const [loading, setLoading] = useState(true);
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState('');
  const [stageWidth, setStageWidth] = useState(800);
  const [stageHeight, setStageHeight] = useState(600);
  const [reloadNonce, setReloadNonce] = useState(0);

  const syncStageOverflow = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    const overflowing = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
    setStageOverflowing(prev => (prev === overflowing ? prev : overflowing));
  }, []);

  // Track stage container size for responsive fit-width / fit-page rendering
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      const styles = window.getComputedStyle(el);
      const paddingX =
        (Number.parseFloat(styles.paddingLeft) || 0) + (Number.parseFloat(styles.paddingRight) || 0);
      const paddingY =
        (Number.parseFloat(styles.paddingTop) || 0) + (Number.parseFloat(styles.paddingBottom) || 0);
      // Reserve 2px for the canvas frame border so fit-page / fit-width never overflow.
      setStageWidth(Math.max(1, el.clientWidth - paddingX - 2));
      setStageHeight(Math.max(1, el.clientHeight - paddingY - 2));
      syncStageOverflow();
    };
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [syncStageOverflow]);

  // Load PDF document via PDF.js with offline CJK CMaps
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    setNumPages(0);
    pageNumRef.current = 1;
    setPageNum(1);
    setPageInput('1');
    manualScaleRef.current = null;
    setManualScale(null);
    renderedScaleRef.current = 1;
    setRenderedScale(1);
    setRotation(0);
    setFlipX(false);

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
        let baseScale = stageWidth / baseVp.width;
        if (baseFitMode === 'page') {
          baseScale = Math.min(baseScale, stageHeight / baseVp.height);
        }
        const targetScale = manualScale ?? Math.min(2.5, baseScale);

        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        const vp = page.getViewport({ scale: targetScale * dpr, rotation });
        const cssVp = page.getViewport({ scale: targetScale, rotation });

        canvas.width = Math.floor(vp.width);
        canvas.height = Math.floor(vp.height);
        canvas.style.width = `${Math.floor(cssVp.width)}px`;
        canvas.style.height = `${Math.floor(cssVp.height)}px`;
        window.requestAnimationFrame(syncStageOverflow);

        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const task = page.render({ canvasContext: ctx, viewport: vp, canvas });
        renderTaskRef.current = task;
        await task.promise;
        if (!cancelled) {
          setRendering(false);
          renderedScaleRef.current = targetScale;
          setRenderedScale(targetScale);
          window.requestAnimationFrame(syncStageOverflow);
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
  }, [
    numPages,
    pageNum,
    manualScale,
    baseFitMode,
    rotation,
    stageWidth,
    stageHeight,
    syncStageOverflow,
  ]);

  const goPage = useCallback(
    (next: number) => {
      if (numPages <= 0) return;
      const clamped = Math.max(1, Math.min(numPages, next));
      pageNumRef.current = clamped;
      setPageNum(clamped);
      setPageInput(String(clamped));
      manualScaleRef.current = null;
      setManualScale(null);
      setRotation(0);
      setFlipX(false);
      if (stageRef.current) {
        stageRef.current.scrollTop = 0;
        stageRef.current.scrollLeft = 0;
      }
    },
    [numPages],
  );

  const zoomBy = useCallback((delta: number) => {
    const current = manualScaleRef.current ?? renderedScaleRef.current;
    const next = Math.min(
      ZOOM_MAX,
      Math.max(ZOOM_MIN, Math.round((current + delta) * 100) / 100),
    );
    manualScaleRef.current = next;
    setManualScale(next);
  }, []);

  const chooseBaseFitMode = useCallback((nextMode: BaseFitMode) => {
    setBaseFitMode(nextMode);
    manualScaleRef.current = null;
    setManualScale(null);
    if (stageRef.current) {
      stageRef.current.scrollTop = 0;
      stageRef.current.scrollLeft = 0;
    }
  }, []);

  useEffect(() => {
    const raf = window.requestAnimationFrame(syncStageOverflow);
    return () => window.cancelAnimationFrame(raf);
  }, [
    stageWidth,
    stageHeight,
    renderedScale,
    manualScale,
    baseFitMode,
    rotation,
    pageNum,
    loading,
    error,
    syncStageOverflow,
  ]);

  // Smooth left-button drag-to-pan when zoomed content overflows the stage.
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const pan = panRef.current;
      if (!pan.active) return;
      const el = stageRef.current;
      if (!el) return;
      el.scrollLeft = pan.scrollLeft - (e.clientX - pan.startX);
      el.scrollTop = pan.scrollTop - (e.clientY - pan.startY);
    };
    const onUp = () => {
      if (!panRef.current.active) return;
      panRef.current.active = false;
      setPanning(false);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
    };
  }, []);

  // Non-passive wheel listener: Ctrl/Meta zooms, plain wheel pages only.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const clearWheelAccum = () => {
      wheelAccumRef.current = 0;
      if (wheelResetTimerRef.current !== null) {
        window.clearTimeout(wheelResetTimerRef.current);
        wheelResetTimerRef.current = null;
      }
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        clearWheelAccum();
        zoomBy(e.deltaY < 0 ? 0.25 : -0.25);
        return;
      }
      if (e.deltaY === 0) return;
      if (e.deltaMode !== 0 || Math.abs(e.deltaY) >= 50) {
        clearWheelAccum();
        goPage(pageNumRef.current + (e.deltaY > 0 ? 1 : -1));
        return;
      }
      wheelAccumRef.current += e.deltaY;
      if (wheelResetTimerRef.current !== null) {
        window.clearTimeout(wheelResetTimerRef.current);
      }
      wheelResetTimerRef.current = window.setTimeout(() => {
        wheelAccumRef.current = 0;
        wheelResetTimerRef.current = null;
      }, 140);
      if (Math.abs(wheelAccumRef.current) >= 65) {
        const dir = wheelAccumRef.current > 0 ? 1 : -1;
        clearWheelAccum();
        goPage(pageNumRef.current + dir);
      }
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      stage.removeEventListener('wheel', onWheel);
      clearWheelAccum();
    };
  }, [goPage, zoomBy]);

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

  const zoomPct = Math.round((manualScale ?? renderedScale) * 100);

  const onStageMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, a, input')) return;
    const el = stageRef.current;
    if (!el) return;
    const overflowing = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
    setStageOverflowing(overflowing);
    if (!overflowing) return;
    e.preventDefault();
    panRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
    };
    setPanning(true);
  };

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
            className="inline-flex items-center gap-1 px-2 h-[30px] border border-[var(--border-strong)] bg-[var(--surface-2)] focus-within:border-[var(--accent-ui)] ef-mono text-[12px]"
          >
            <div className="w-[38px]">
              <Field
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
                className="!h-[28px] !px-0 !border-0 !bg-transparent text-center ef-mono !text-[12px] font-bold"
              />
            </div>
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
            onClick={() => chooseBaseFitMode('page')}
            className={`ef-pressable px-2.5 h-[30px] border text-[12px] font-bold cursor-pointer ${
              baseFitMode === 'page'
                ? 'ef-active-accent bg-[var(--accent-ui)] border-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                : 'bg-[var(--surface-2)] border-[var(--border-strong)] text-[var(--text-2)] hover:border-[var(--accent-ui)]'
            }`}
          >
            适应
          </button>
          <button
            type="button"
            onClick={() => chooseBaseFitMode('width')}
            className={`ef-pressable px-2.5 h-[30px] border text-[12px] font-bold cursor-pointer ${
              baseFitMode === 'width'
                ? 'ef-active-accent bg-[var(--accent-ui)] border-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                : 'bg-[var(--surface-2)] border-[var(--border-strong)] text-[var(--text-2)] hover:border-[var(--accent-ui)]'
            }`}
          >
            铺满宽
          </button>
          <button
            type="button"
            title="逆时针旋转 90°"
            onClick={() => setRotation(r => (r + 270) % 360)}
            className="ef-pressable px-2.5 h-[30px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] text-[12px] font-bold cursor-pointer hover:border-[var(--accent-ui)]"
          >
            ↺90°
          </button>
          <button
            type="button"
            title="顺时针旋转 90°"
            onClick={() => setRotation(r => (r + 90) % 360)}
            className="ef-pressable px-2.5 h-[30px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] text-[12px] font-bold cursor-pointer hover:border-[var(--accent-ui)]"
          >
            ↻90°
          </button>
          <button
            type="button"
            title="水平翻转"
            onClick={() => setFlipX(f => !f)}
            className={`ef-pressable px-2.5 h-[30px] border text-[12px] font-bold cursor-pointer ${
              flipX
                ? 'ef-active-accent bg-[var(--accent-ui)] border-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                : 'bg-[var(--surface-2)] border-[var(--border-strong)] text-[var(--text-2)] hover:border-[var(--accent-ui)]'
            }`}
          >
            ⇄翻转
          </button>
        </div>
      </div>

      {/* PDF Canvas Viewport */}
      <div
        ref={stageRef}
        onMouseDown={onStageMouseDown}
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
        className={`ef-hide-sb flex-1 min-h-0 overflow-auto overscroll-contain bg-[#121418] px-3 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] relative ${
          stageOverflowing ? (panning ? 'cursor-grabbing' : 'cursor-grab') : ''
        }`}
      >
        <div
          className="flex items-center justify-center"
          style={{
            width: 'max-content',
            height: 'max-content',
            minWidth: '100%',
            minHeight: '100%',
          }}
        >
          {loading && (
            <div className="px-4 py-2.5 bg-[var(--surface)] border border-[var(--accent-ui)] ef-mono text-[12px] font-bold text-[var(--accent-ui)]">
              正在解析文档...
            </div>
          )}

          {error && !loading && (
            <div className="max-w-[440px] p-5 bg-[var(--surface)] border border-[var(--danger)] flex flex-col gap-3 text-center">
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
                  ↻ 重试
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
            <div className="relative border border-white/18 shadow-[0_12px_36px_rgba(0,0,0,0.5)] bg-white">
              <canvas
                ref={canvasRef}
                className="block"
                style={flipX ? { transform: 'scaleX(-1)' } : undefined}
              />
              {rendering && (
                <div className="pointer-events-none absolute top-2 right-2 px-2 py-0.5 bg-[rgba(18,20,25,0.85)] border border-[#f3c704] ef-mono text-[10px] font-bold text-[#f3c704]">
                  正在渲染...
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
