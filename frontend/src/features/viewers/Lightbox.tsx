import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { mediaThumbUrl, mediaUrl } from '../../api/client';
import type { MediaImage } from '../../api/types';
import { CloseRedButton } from '../../components/endfield';
import {
  type InertiaHandle,
  TouchVelocityTracker,
  startTouchInertia,
} from '../../utils/touchInertia';

export interface LightboxState {
  workId: number;
  images: MediaImage[];
  startIdx: number;
  folderName: string;
}

interface LightboxProps {
  session: LightboxState | null;
  onClose: () => void;
}

const MAX_SCALE = 6;
type ViewMode = 'fit-screen' | 'fit-width' | 'actual';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function Lightbox({ session, onClose }: LightboxProps) {
  const [idx, setIdx] = useState(0);
  const [slideDir, setSlideDir] = useState<-1 | 0 | 1>(0);
  const [slideKey, setSlideKey] = useState(0);
  const [switching, setSwitching] = useState(false);
  const [loadErr, setLoadErr] = useState(false);
  const [retrySeq, setRetrySeq] = useState(0);

  const [scale, setScale] = useState(1);
  const [rotate, setRotate] = useState(0);
  const [flipX, setFlipX] = useState(false);
  const [tx, setTx] = useState(0);
  const [ty, setTy] = useState(0);
  const [preferredMode, setPreferredMode] = useState<ViewMode>('fit-screen');
  const [dragging, setDragging] = useState(false);
  const [swipeOffset, setSwipeOffset] = useState<{ dx: number; active: boolean }>({
    dx: 0,
    active: false,
  });

  const vpRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const idxRef = useRef(0);
  const wheelAccumRef = useRef(0);
  const wheelResetTimerRef = useRef<number | null>(null);
  const pendingViewResetRef = useRef<ViewMode | null>(null);
  const velocityTrackerRef = useRef(new TouchVelocityTracker());
  const inertiaRef = useRef<InertiaHandle | null>(null);

  const cancelInertia = useCallback(() => {
    inertiaRef.current?.cancel();
    inertiaRef.current = null;
  }, []);

  useEffect(() => () => cancelInertia(), [cancelInertia]);

  const stateRef = useRef({ scale: 1, tx: 0, ty: 0, rotate: 0 });
  stateRef.current = { scale, tx, ty, rotate };

  const dragRef = useRef({
    mouseDown: false,
    edgeBlocked: false,
    startX: 0,
    startY: 0,
    baseX: 0,
    baseY: 0,
    moved: false,
    wasPinch: false,
    gestureMode: 'none' as 'none' | 'pan' | 'swipe',
    pinchDist: 0,
    pinchScale: 1,
    pinchMidX: 0,
    pinchMidY: 0,
    lastTapTime: 0,
    lastTapX: 0,
    lastTapY: 0,
    lastTouchDblTime: 0,
  });

  const images = session?.images || [];
  const total = images.length;

  /**
   * Compute strict pan bounds for the current viewport, image layout box, scale, and rotation.
   * When rendered width <= viewport width (within 1px), maxTx is strictly 0 so vertical scrolling
   * never drifts sideways; similarly ty is strictly bounded to [-maxTy, +maxTy].
   */
  const getBounds = useCallback((targetScale: number, targetRotate: number) => {
    const vp = vpRef.current;
    const img = imgRef.current;
    if (!vp || !img) {
      return { maxTx: 0, maxTy: 0, dispW: 0, dispH: 0, vpW: 0, vpH: 0, natW: 0, natH: 0 };
    }
    const vpW = vp.clientWidth;
    const vpH = vp.clientHeight;
    const natW = img.naturalWidth || vpW;
    const natH = img.naturalHeight || vpH;
    const baseW = img.clientWidth || Math.min(vpW, natW);
    const baseH = img.clientHeight || Math.min(vpH, natH);
    const rotated = Math.abs(targetRotate % 180) === 90;
    const dispW = rotated ? baseH : baseW;
    const dispH = rotated ? baseW : baseH;
    const effW = dispW * targetScale;
    const effH = dispH * targetScale;
    const rawMaxTx = (effW - vpW) / 2;
    const rawMaxTy = (effH - vpH) / 2;
    return {
      maxTx: rawMaxTx > 1 ? rawMaxTx : 0,
      maxTy: rawMaxTy > 1 ? rawMaxTy : 0,
      dispW,
      dispH,
      vpW,
      vpH,
      natW: rotated ? natH : natW,
      natH: rotated ? natW : natH,
    };
  }, []);

  const clampOffsets = useCallback(
    (rawTx: number, rawTy: number, targetScale: number, targetRotate: number) => {
      const { maxTx, maxTy } = getBounds(targetScale, targetRotate);
      return {
        tx: maxTx === 0 ? 0 : clamp(rawTx, -maxTx, maxTx),
        ty: maxTy === 0 ? 0 : clamp(rawTy, -maxTy, maxTy),
      };
    },
    [getBounds],
  );

  const resetTransform = useCallback(
    (nextMode: ViewMode) => {
      cancelInertia();
      setScale(1);
    setRotate(0);
    setFlipX(false);
    setTx(0);
    setTy(0);
    setSwipeOffset({ dx: 0, active: false });
    pendingViewResetRef.current = nextMode === 'fit-screen' ? null : nextMode;
  }, [cancelInertia]);

  useEffect(() => {
    if (!session) return;
    const startIdx = Math.max(0, Math.min(session.startIdx, session.images.length - 1));
    idxRef.current = startIdx;
    setIdx(startIdx);
    setSlideDir(0);
    setSlideKey(k => k + 1);
    setLoadErr(false);
    setPreferredMode('fit-screen');
    resetTransform('fit-screen');
  }, [session, resetTransform]);

  const goTo = useCallback(
    (nextRaw: number, dir: -1 | 0 | 1 = 0) => {
      if (!total) return;
      cancelInertia();
      const next = ((nextRaw % total) + total) % total;
      idxRef.current = next;
      setIdx(next);
      setSlideDir(dir);
      setSlideKey(k => k + 1);
      setSwitching(true);
      setLoadErr(false);
      resetTransform(preferredMode);
    },
    [total, preferredMode, resetTransform, cancelInertia],
  );

  // Scroll active thumb into center within the strip only (never scroll outer document)
  useEffect(() => {
    if (!session) return;
    const strip = stripRef.current;
    const el = strip?.querySelector<HTMLElement>(`[data-lbi="${idx}"]`);
    if (!strip || !el) return;
    const stripRect = strip.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const targetLeft =
      strip.scrollLeft + (elRect.left - stripRect.left) - (stripRect.width - elRect.width) / 2;
    strip.scrollTo({ left: Math.max(0, targetLeft), behavior: 'smooth' });
  }, [session, idx]);

  const applyViewMode = useCallback(
    (nextMode: ViewMode) => {
      cancelInertia();
      if (nextMode === 'fit-screen') {
        setScale(1);
        setTx(0);
        setTy(0);
        return;
      }
      const rot = stateRef.current.rotate;
      const b1 = getBounds(1, rot);
      if (!b1.vpW || !b1.dispW) {
        setScale(1);
        setTx(0);
        setTy(0);
        return;
      }
      let nextScale = 1;
      if (nextMode === 'fit-width') {
        nextScale = Math.min(MAX_SCALE, Math.max(1, b1.vpW / b1.dispW));
      } else {
        nextScale = Math.max(1, Math.min(MAX_SCALE, b1.natW / b1.dispW));
      }
      const nextBounds = getBounds(nextScale, rot);
      setScale(nextScale);
      setTx(0);
      // Start cleanly at the top when viewing tall/long images
      setTy(nextMode === 'fit-width' && nextBounds.maxTy > 0 ? nextBounds.maxTy : 0);
    },
    [getBounds],
  );

  const selectViewMode = useCallback(
    (nextMode: ViewMode) => {
      setPreferredMode(nextMode);
      const img = imgRef.current;
      pendingViewResetRef.current =
        img && img.complete && img.naturalWidth > 0 ? null : nextMode;
      applyViewMode(nextMode);
    },
    [applyViewMode],
  );

  /**
   * Smart double-tap zoom:
   * - Portrait / tall images: exact fit-width scale (fills screen edge-to-edge horizontally, maxTx = 0)
   * - Landscape images: smooth fit-height scale clamped to readable range [1.6x, 3.2x]
   * - Positions cleanly around the tap point (or top for tall images), strictly clamped to bounds
   */
  const triggerDoubleTapZoom = useCallback(
    (clientX: number, clientY: number) => {
      pendingViewResetRef.current = null;
      const { scale: curScale, rotate: curRotate } = stateRef.current;
      if (curScale > 1.05) {
        applyViewMode('fit-screen');
        return;
      }
      const vp = vpRef.current;
      const b1 = getBounds(1, curRotate);
      if (!vp || !b1.vpW || !b1.dispW || !b1.dispH) {
        applyViewMode('fit-width');
        return;
      }
      const fitWidthScale = b1.vpW / b1.dispW;
      const fitHeightScale = b1.vpH / b1.dispH;

      let targetScale: number;
      if (fitWidthScale >= 1.12) {
        // Tall / portrait image -> fill viewport width edge-to-edge (locks horizontal axis)
        targetScale = Math.min(MAX_SCALE, fitWidthScale);
      } else if (fitHeightScale >= 1.12) {
        // Landscape image -> fill viewport height meaningfully
        targetScale = clamp(fitHeightScale, 1.6, 3.2);
      } else {
        // Aspect ratio nearly identical to viewport -> smooth 2x detail zoom
        targetScale = 2.0;
      }

      const rect = vp.getBoundingClientRect();
      const cx = clientX - (rect.left + rect.width / 2);
      const cy = clientY - (rect.top + rect.height / 2);
      const bounds = getBounds(targetScale, curRotate);

      const targetTx = bounds.maxTx === 0 ? 0 : clamp(-cx * (targetScale - 1), -bounds.maxTx, bounds.maxTx);
      const targetTy = bounds.maxTy === 0 ? 0 : clamp(-cy * (targetScale - 1), -bounds.maxTy, bounds.maxTy);

      setScale(targetScale);
      setTx(targetTx);
      setTy(targetTy);
    },
    [applyViewMode, getBounds],
  );

  const updateScaleClamped = useCallback(
    (nextRawScale: number) => {
      cancelInertia();
      pendingViewResetRef.current = null;
      const next = clamp(nextRawScale, 1, MAX_SCALE);
      if (next <= 1.02) {
        setScale(1);
        setTx(0);
        setTy(0);
        return;
      }
      const clamped = clampOffsets(stateRef.current.tx, stateRef.current.ty, next, stateRef.current.rotate);
      setScale(next);
      setTx(clamped.tx);
      setTy(clamped.ty);
    },
    [clampOffsets, cancelInertia],
  );

  const stepScaleBy25 = useCallback(
    (dir: 1 | -1) => {
      const curPct = Math.round(stateRef.current.scale * 100);
      const snapped = dir > 0
        ? Math.floor(curPct / 25) * 25 + 25
        : Math.ceil(curPct / 25) * 25 - 25;
      updateScaleClamped(snapped / 100);
    },
    [updateScaleClamped],
  );

  const rotateBy = useCallback(
    (delta: number) => {
      cancelInertia();
      const nextRot = stateRef.current.rotate + delta;
      const clamped = clampOffsets(stateRef.current.tx, stateRef.current.ty, stateRef.current.scale, nextRot);
      setRotate(nextRot);
      setTx(clamped.tx);
      setTy(clamped.ty);
    },
    [clampOffsets, cancelInertia],
  );

  // Re-clamp on viewport resize / orientation change
  useEffect(() => {
    if (!session) return;
    const onResize = () => {
      const { scale: s, tx: curX, ty: curY, rotate: r } = stateRef.current;
      const clamped = clampOffsets(curX, curY, s, r);
      setTx(clamped.tx);
      setTy(clamped.ty);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [session, clampOffsets]);

  // Keyboard shortcuts
  useEffect(() => {
    if (!session) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') goTo(idx - 1, -1);
      else if (e.key === 'ArrowRight') goTo(idx + 1, 1);
      else if (e.key === 'r' || e.key === 'R') rotateBy(90);
      else if (e.key === '+' || e.key === '=') stepScaleBy25(1);
      else if (e.key === '-') stepScaleBy25(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [session, idx, goTo, onClose, rotateBy, stepScaleBy25]);

  // Non-passive wheel listener: Ctrl/Meta zooms, plain wheel switches images.
  useEffect(() => {
    const vp = vpRef.current;
    if (!session || !vp) return;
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
        stepScaleBy25(e.deltaY < 0 ? 1 : -1);
        return;
      }
      if (e.deltaY === 0 || total <= 1) return;
      if (e.deltaMode !== 0 || Math.abs(e.deltaY) >= 50) {
        clearWheelAccum();
        goTo(idxRef.current + (e.deltaY > 0 ? 1 : -1));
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
        goTo(idxRef.current + dir);
      }
    };
    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      vp.removeEventListener('wheel', onWheel);
      clearWheelAccum();
    };
  }, [session, total, goTo, stepScaleBy25]);

  // Mouse pan move/up listeners with strict bounds clamping
  useEffect(() => {
    if (!session) return;
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current.mouseDown) return;
      const { scale: curScale, rotate: curRot } = stateRef.current;
      if (curScale > 1.02) {
        const clamped = clampOffsets(
          dragRef.current.baseX + (e.clientX - dragRef.current.startX),
          dragRef.current.baseY + (e.clientY - dragRef.current.startY),
          curScale,
          curRot,
        );
        setTx(clamped.tx);
        setTy(clamped.ty);
      }
    };
    const onUp = () => {
      dragRef.current.mouseDown = false;
      setDragging(false);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [session, clampOffsets]);

  if (!session || !total) return null;

  const cur = images[idx] || images[0];
  const imgUrl = mediaUrl(session.workId, cur.rel_path);
  const dlUrl = mediaUrl(session.workId, cur.rel_path, '?download=1');
  const folderTag = cur.folder || session.folderName;
  const sx = scale * (flipX ? -1 : 1);

  const lbBtnCls = (active = false) =>
    `ef-pressable px-1.5 sm:px-2 py-1 ef-mono text-[11px] font-bold border whitespace-nowrap cursor-pointer no-underline ${
      active
        ? 'bg-[#f3c704] border-[#f3c704] text-[#181a1f]'
        : 'bg-white/8 border-white/18 text-white hover:border-[#f3c704]'
    }`;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="图片灯箱"
      className="ef-anim-fade fixed inset-0 z-[300] bg-[rgba(8,8,10,0.97)] flex flex-col text-[#f3f4f6] select-none touch-none overscroll-contain"
    >
      {/* Top Bar + 3 Separated Tool Groups */}
      <div className="flex flex-col gap-1.5 px-3 pb-2 pt-[max(8px,env(safe-area-inset-top))] bg-[rgba(18,18,22,0.96)] border-b border-white/14 shrink-0">
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="ef-mono text-[12px] font-extrabold text-[#f3c704] whitespace-nowrap">
              {idx + 1} / {total}
            </span>
            {folderTag && (
              <span className="text-[11px] font-bold px-2 py-0.5 bg-[rgba(243,199,4,0.16)] border border-[rgba(243,199,4,0.45)] text-[#ffe885] max-w-[180px] sm:max-w-[240px] truncate">
                {folderTag}
              </span>
            )}
            <span className="hidden sm:inline text-[12px] text-[#c7cad4] truncate min-w-0">
              {cur.name}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <a href={dlUrl} download={cur.name} title="下载原图" className={lbBtnCls()}>
              下载原图
            </a>
            <CloseRedButton onClick={onClose} />
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2.5 flex-wrap">
          <div className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1 px-1.5 py-0.5 bg-white/4 border border-white/16">
            <span className="hidden sm:inline ef-mono text-[10px] font-bold text-white/55 pr-1.5 border-r border-white/14 mr-0.5">
              旋转
            </span>
            <button type="button" onClick={() => rotateBy(-90)} className={lbBtnCls()}>
              ↺90°
            </button>
            <button type="button" onClick={() => rotateBy(90)} className={lbBtnCls()}>
              ↻90°
            </button>
            <button type="button" onClick={() => setFlipX(f => !f)} className={lbBtnCls(flipX)}>
              ⇄翻转
            </button>
          </div>

          <div className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1 px-1.5 py-0.5 bg-white/4 border border-white/16">
            <span className="hidden sm:inline ef-mono text-[10px] font-bold text-white/55 pr-1.5 border-r border-white/14 mr-0.5">
              视图
            </span>
            <button
              type="button"
              onClick={() => selectViewMode('fit-screen')}
              className={lbBtnCls(preferredMode === 'fit-screen')}
            >
              适应
            </button>
            <button
              type="button"
              onClick={() => selectViewMode('fit-width')}
              className={lbBtnCls(preferredMode === 'fit-width')}
            >
              铺满宽
            </button>
            <button
              type="button"
              onClick={() => selectViewMode('actual')}
              className={lbBtnCls(preferredMode === 'actual')}
            >
              1:1
            </button>
          </div>

          <div className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1 px-1.5 py-0.5 bg-white/4 border border-white/16">
            <span className="hidden sm:inline ef-mono text-[10px] font-bold text-white/55 pr-1.5 border-r border-white/14 mr-0.5">
              缩放
            </span>
            <button
              type="button"
              onClick={() => stepScaleBy25(-1)}
              className={lbBtnCls()}
            >
              −
            </button>
            <span className="ef-mono text-[11px] min-w-[38px] text-center">
              {Math.round(scale * 100)}%
            </span>
            <button
              type="button"
              onClick={() => stepScaleBy25(1)}
              className={lbBtnCls()}
            >
              +
            </button>
          </div>
        </div>
      </div>

      {/* Viewport with Strictly Clamped Pan/Zoom + Base-Scale Horizontal Swipe */}
      <div
        ref={vpRef}
        onDoubleClick={e => {
          if ((e.target as HTMLElement).closest('button')) return;
          if (Date.now() - dragRef.current.lastTouchDblTime < 500) return;
          triggerDoubleTapZoom(e.clientX, e.clientY);
        }}
        onMouseDown={e => {
          if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
          dragRef.current.mouseDown = true;
          dragRef.current.startX = e.clientX;
          dragRef.current.startY = e.clientY;
          dragRef.current.baseX = stateRef.current.tx;
          dragRef.current.baseY = stateRef.current.ty;
          setDragging(true);
        }}
        onTouchStart={e => {
          if ((e.target as HTMLElement).closest('button')) return;
          cancelInertia();
          if (e.touches.length === 2) {
            dragRef.current.edgeBlocked = false;
            dragRef.current.wasPinch = true;
            dragRef.current.moved = true;
            dragRef.current.gestureMode = 'pan';
            dragRef.current.pinchDist = Math.hypot(
              e.touches[0].clientX - e.touches[1].clientX,
              e.touches[0].clientY - e.touches[1].clientY,
            );
            dragRef.current.pinchScale = stateRef.current.scale;
            dragRef.current.pinchMidX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
            dragRef.current.pinchMidY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
            dragRef.current.baseX = stateRef.current.tx;
            dragRef.current.baseY = stateRef.current.ty;
            setSwipeOffset({ dx: 0, active: false });
            setDragging(true);
          } else if (e.touches.length === 1) {
            const x = e.touches[0].clientX;
            // Reserve 28px screen edge zones so OS swipe-back closes only Lightbox cleanly
            if (x < 28 || x > window.innerWidth - 28) {
              dragRef.current.edgeBlocked = true;
              return;
            }
            dragRef.current.edgeBlocked = false;
            dragRef.current.wasPinch = false;
            dragRef.current.moved = false;
            dragRef.current.gestureMode = stateRef.current.scale > 1.02 ? 'pan' : 'none';
            dragRef.current.startX = x;
            dragRef.current.startY = e.touches[0].clientY;
            dragRef.current.baseX = stateRef.current.tx;
            dragRef.current.baseY = stateRef.current.ty;
            velocityTrackerRef.current.reset(x, e.touches[0].clientY);
            setDragging(true);
          }
        }}
        onTouchMove={e => {
          if (dragRef.current.edgeBlocked) return;
          if (e.touches.length === 2 && dragRef.current.pinchDist > 0) {
            pendingViewResetRef.current = null;
            const d = Math.hypot(
              e.touches[0].clientX - e.touches[1].clientX,
              e.touches[0].clientY - e.touches[1].clientY,
            );
            const ratio = d / dragRef.current.pinchDist;
            const nextScale = clamp(dragRef.current.pinchScale * ratio, 1, MAX_SCALE);
            if (nextScale <= 1.02) {
              setScale(1);
              setTx(0);
              setTy(0);
              return;
            }
            const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
            const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
            const vp = vpRef.current;
            let rawTx = dragRef.current.baseX + (midX - dragRef.current.pinchMidX);
            let rawTy = dragRef.current.baseY + (midY - dragRef.current.pinchMidY);
            if (vp) {
              const rect = vp.getBoundingClientRect();
              const cx = dragRef.current.pinchMidX - (rect.left + rect.width / 2);
              const cy = dragRef.current.pinchMidY - (rect.top + rect.height / 2);
              const scaleRatio = nextScale / dragRef.current.pinchScale;
              rawTx = cx - (cx - dragRef.current.baseX) * scaleRatio + (midX - dragRef.current.pinchMidX);
              rawTy = cy - (cy - dragRef.current.baseY) * scaleRatio + (midY - dragRef.current.pinchMidY);
            }
            const clamped = clampOffsets(rawTx, rawTy, nextScale, stateRef.current.rotate);
            setScale(nextScale);
            setTx(clamped.tx);
            setTy(clamped.ty);
            return;
          }

          if (e.touches.length === 1 && !dragRef.current.wasPinch) {
            const dx = e.touches[0].clientX - dragRef.current.startX;
            const dy = e.touches[0].clientY - dragRef.current.startY;
            if (Math.hypot(dx, dy) > 8) {
              dragRef.current.moved = true;
            }

            const { scale: curScale, rotate: curRot } = stateRef.current;
            if (curScale > 1.02) {
              velocityTrackerRef.current.push(e.touches[0].clientX, e.touches[0].clientY);
              // Strictly clamped panning when zoomed/filled — never triggers prev/next swipe
              const clamped = clampOffsets(
                dragRef.current.baseX + dx,
                dragRef.current.baseY + dy,
                curScale,
                curRot,
              );
              setTx(clamped.tx);
              setTy(clamped.ty);
            } else if (total > 1) {
              // Base 1x fit-screen state: allow horizontal swipe to switch prev/next image
              if (dragRef.current.gestureMode === 'none' && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.15) {
                dragRef.current.gestureMode = 'swipe';
              }
              if (dragRef.current.gestureMode === 'swipe') {
                setSwipeOffset({ dx, active: true });
              }
            }
          }
        }}
        onTouchEnd={e => {
          if (e.touches.length > 0) {
            // Transitioning from 2 fingers -> 1 finger: re-anchor cleanly without jumping
            if (e.touches.length === 1 && stateRef.current.scale > 1.02) {
              dragRef.current.startX = e.touches[0].clientX;
              dragRef.current.startY = e.touches[0].clientY;
              dragRef.current.baseX = stateRef.current.tx;
              dragRef.current.baseY = stateRef.current.ty;
              velocityTrackerRef.current.reset(e.touches[0].clientX, e.touches[0].clientY);
            }
            if (e.touches.length < 2) dragRef.current.pinchDist = 0;
            return;
          }

          setDragging(false);
          dragRef.current.pinchDist = 0;

          if (dragRef.current.edgeBlocked) {
            dragRef.current.edgeBlocked = false;
            setSwipeOffset({ dx: 0, active: false });
            return;
          }

          if (dragRef.current.wasPinch) {
            dragRef.current.wasPinch = false;
            setSwipeOffset({ dx: 0, active: false });
            if (stateRef.current.scale <= 1.04) {
              applyViewMode('fit-screen');
            }
            return;
          }

          const touch = e.changedTouches[0];
          if (!touch) {
            setSwipeOffset({ dx: 0, active: false });
            return;
          }

          // Clean tap / double-tap detection (never fires after drag or pinch)
          if (!dragRef.current.moved && dragRef.current.gestureMode !== 'swipe') {
            const now = Date.now();
            const dt = now - dragRef.current.lastTapTime;
            const dist = Math.hypot(touch.clientX - dragRef.current.lastTapX, touch.clientY - dragRef.current.lastTapY);
            if (dt > 0 && dt < 300 && dist < 44) {
              dragRef.current.lastTapTime = 0;
              dragRef.current.lastTouchDblTime = now;
              triggerDoubleTapZoom(touch.clientX, touch.clientY);
            } else {
              dragRef.current.lastTapTime = now;
              dragRef.current.lastTapX = touch.clientX;
              dragRef.current.lastTapY = touch.clientY;
            }
            setSwipeOffset({ dx: 0, active: false });
            return;
          }

          // Only switch prev/next image when at base 1x fit-screen state
          if (stateRef.current.scale <= 1.02 && dragRef.current.gestureMode === 'swipe' && total > 1) {
            const dx = touch.clientX - dragRef.current.startX;
            const dy = Math.abs(touch.clientY - dragRef.current.startY);
            if (Math.abs(dx) > 52 && Math.abs(dx) > dy * 1.1) {
              goTo(dx < 0 ? idx + 1 : idx - 1, dx < 0 ? 1 : -1);
              return;
            }
          } else if (
            stateRef.current.scale > 1.02 &&
            dragRef.current.gestureMode === 'pan' &&
            dragRef.current.moved
          ) {
            const { vx, vy } = velocityTrackerRef.current.getVelocity();
            if (vx !== 0 || vy !== 0) {
              cancelInertia();
              inertiaRef.current = startTouchInertia({
                vx,
                vy,
                onStep: (stepDx, stepDy) => {
                  const { scale: curScale, tx: curTx, ty: curTy, rotate: curRot } = stateRef.current;
                  if (curScale <= 1.02) return false;
                  const clamped = clampOffsets(curTx + stepDx, curTy + stepDy, curScale, curRot);
                  if (clamped.tx === curTx && clamped.ty === curTy) {
                    return false;
                  }
                  setTx(clamped.tx);
                  setTy(clamped.ty);
                },
                onEnd: () => {
                  inertiaRef.current = null;
                },
              });
            }
          }
          setSwipeOffset({ dx: 0, active: false });
        }}
        onTouchCancel={() => {
          cancelInertia();
          dragRef.current.pinchDist = 0;
          dragRef.current.pinchScale = 1;
          dragRef.current.wasPinch = false;
          dragRef.current.edgeBlocked = false;
          dragRef.current.moved = false;
          dragRef.current.gestureMode = 'none';
          dragRef.current.lastTapTime = 0;
          setDragging(false);
          setSwipeOffset({ dx: 0, active: false });
          if (stateRef.current.scale <= 1.04) applyViewMode('fit-screen');
        }}
        className="relative flex-1 overflow-hidden flex items-center justify-center touch-none"
      >
        <div
          key={slideKey}
          style={
            swipeOffset.active
              ? {
                  transform: `translate3d(${Math.round(swipeOffset.dx * 0.55)}px, 0, 0)`,
                  opacity: Math.max(0.45, 1 - Math.abs(swipeOffset.dx) / 360),
                  transition: 'none',
                }
              : undefined
          }
          className={`w-full h-full flex items-center justify-center will-change-transform ${
            !swipeOffset.active && slideDir > 0
              ? 'vh-lb-slide-next'
              : !swipeOffset.active && slideDir < 0
                ? 'vh-lb-slide-prev'
                : ''
          }`}
        >
          {loadErr ? (
            <div className="flex flex-col items-center gap-3 px-6 py-5 border border-white/20 bg-white/5 text-center">
              <div className="ef-mono text-[12px] font-bold text-[#ff6b86]">
                原图加载失败
              </div>
              <div className="text-[12px] text-white/65 max-w-[280px] break-all">{cur.name}</div>
              <button
                type="button"
                onClick={() => {
                  setLoadErr(false);
                  setSwitching(true);
                  setRetrySeq(r => r + 1);
                }}
                className={lbBtnCls()}
              >
                ↻ 重试
              </button>
            </div>
          ) : (
            <img
              ref={imgRef}
              key={`${imgUrl}-${retrySeq}`}
              src={imgUrl}
              alt={cur.name}
              draggable={false}
              onLoad={() => {
                setSwitching(false);
                setLoadErr(false);
                const pendingMode = pendingViewResetRef.current;
                if (pendingMode) {
                  pendingViewResetRef.current = null;
                  window.requestAnimationFrame(() => applyViewMode(pendingMode));
                }
              }}
              onError={() => {
                setSwitching(false);
                setLoadErr(true);
              }}
              style={{
                transform: `translate3d(${tx}px, ${ty}px, 0) scale(${sx}, ${scale}) rotate(${rotate}deg)`,
                transition: dragging ? 'none' : 'transform 0.14s ease-out, opacity 0.16s ease',
                opacity: switching ? 0.25 : 1,
              }}
              className="max-w-full max-h-full object-contain origin-center cursor-grab active:cursor-grabbing"
            />
          )}
        </div>

        {total > 1 && (
          <>
            <button
              type="button"
              aria-label="上一张"
              onClick={() => goTo(idx - 1, -1)}
              className="ef-pressable absolute left-2.5 top-1/2 -translate-y-1/2 w-[34px] h-[50px] sm:w-[44px] sm:h-[64px] bg-black/62 border border-white/22 text-white hover:border-[#f3c704] hover:text-[#f3c704] text-[24px] sm:text-[30px] cursor-pointer z-[2]"
            >
              ‹
            </button>
            <button
              type="button"
              aria-label="下一张"
              onClick={() => goTo(idx + 1, 1)}
              className="ef-pressable absolute right-2.5 top-1/2 -translate-y-1/2 w-[34px] h-[50px] sm:w-[44px] sm:h-[64px] bg-black/62 border border-white/22 text-white hover:border-[#f3c704] hover:text-[#f3c704] text-[24px] sm:text-[30px] cursor-pointer z-[2]"
            >
              ›
            </button>
          </>
        )}
      </div>

      {/* Bottom Thumbnail Strip */}
      <div
        ref={stripRef}
        className="flex gap-1.5 px-3 pt-2 pb-[max(8px,env(safe-area-inset-bottom))] overflow-x-auto bg-[rgba(18,18,22,0.94)] border-t border-white/14 shrink-0"
      >
        {images.map((im, i) => (
          <button
            key={im.rel_path}
            type="button"
            data-lbi={i}
            onClick={() => goTo(i, i > idx ? 1 : i < idx ? -1 : 0)}
            className={`ef-pressable w-[54px] h-[54px] shrink-0 p-0 border-2 overflow-hidden cursor-pointer bg-black ${
              i === idx ? 'border-[#f3c704]' : 'border-transparent opacity-60 hover:opacity-100'
            }`}
          >
            <img
              src={mediaThumbUrl(session.workId, im.rel_path, 240)}
              loading="lazy"
              alt=""
              className="w-full h-full object-cover block"
            />
          </button>
        ))}
      </div>
    </div>,
    document.body,
  );
}
