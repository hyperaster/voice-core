export interface TouchVelocity {
  vx: number;
  vy: number;
}

export interface TouchVelocityTrackerOptions {
  /** Sampling window in ms. Default: 100 */
  windowMs?: number;
  /** Stale pause threshold in ms; if last sample is older than this, velocity is 0. Default: 80 */
  staleMs?: number;
  /** Maximum speed clamp in px/ms. Default: 4.5 */
  maxSpeed?: number;
}

interface VelocitySample {
  x: number;
  y: number;
  time: number;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Tracks recent pointer/touch positions to compute release velocity in px/ms.
 */
export class TouchVelocityTracker {
  private readonly windowMs: number;
  private readonly staleMs: number;
  private readonly maxSpeed: number;
  private samples: VelocitySample[] = [];

  constructor(options: TouchVelocityTrackerOptions = {}) {
    this.windowMs = options.windowMs ?? 100;
    this.staleMs = options.staleMs ?? 80;
    this.maxSpeed = options.maxSpeed ?? 4.5;
  }

  reset(x: number, y: number, time: number = nowMs()): void {
    this.samples = [{ x, y, time }];
  }

  push(x: number, y: number, time: number = nowMs()): void {
    this.samples.push({ x, y, time });
    this.prune(time);
  }

  getVelocity(now: number = nowMs()): TouchVelocity {
    this.prune(now);

    if (this.samples.length < 2) {
      return { vx: 0, vy: 0 };
    }

    const latest = this.samples[this.samples.length - 1];
    if (now - latest.time > this.staleMs) {
      return { vx: 0, vy: 0 };
    }

    const oldest = this.samples[0];
    const dt = latest.time - oldest.time;
    if (dt <= 0) {
      return { vx: 0, vy: 0 };
    }

    const vx = clamp((latest.x - oldest.x) / dt, -this.maxSpeed, this.maxSpeed);
    const vy = clamp((latest.y - oldest.y) / dt, -this.maxSpeed, this.maxSpeed);
    return { vx, vy };
  }

  private prune(referenceTime: number): void {
    const cutoff = referenceTime - this.windowMs;
    while (this.samples.length > 0 && this.samples[0].time < cutoff) {
      this.samples.shift();
    }
  }
}

export interface InertiaOptions {
  vx: number; // px/ms
  vy: number; // px/ms
  friction?: number; // exponential decay coefficient, default 0.0032
  minSpeed?: number; // stop threshold in px/ms, default 0.025
  onStep: (dx: number, dy: number) => boolean | void;
  onEnd?: () => void;
}

export interface InertiaHandle {
  cancel: () => void;
  isRunning: () => boolean;
}

/**
 * Starts a 60fps exponential-decay touch inertia animation.
 */
export function startTouchInertia(opts: InertiaOptions): InertiaHandle {
  const friction = opts.friction ?? 0.0032;
  const minSpeed = opts.minSpeed ?? 0.025;

  let vx = opts.vx;
  let vy = opts.vy;
  let running = Math.hypot(vx, vy) >= minSpeed;
  let rafId: number | null = null;
  let lastTime = nowMs();

  const stop = (): void => {
    if (!running) {
      return;
    }
    running = false;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    opts.onEnd?.();
  };

  if (!running) {
    opts.onEnd?.();
    return {
      cancel: () => {},
      isRunning: () => false,
    };
  }

  const tick = (now: number): void => {
    if (!running) {
      return;
    }

    const dt = Math.min(32, Math.max(0, now - lastTime));
    lastTime = now;

    if (dt > 0) {
      const dx = vx * dt;
      const dy = vy * dt;
      const shouldContinue = opts.onStep(dx, dy);
      if (shouldContinue === false) {
        stop();
        return;
      }

      const decay = Math.exp(-friction * dt);
      vx *= decay;
      vy *= decay;
    }

    if (Math.hypot(vx, vy) < minSpeed) {
      stop();
      return;
    }

    rafId = requestAnimationFrame(tick);
  };

  rafId = requestAnimationFrame(tick);

  return {
    cancel: stop,
    isRunning: () => running,
  };
}

/**
 * Applies rubber-band damping for overscroll/boundary resistance.
 */
export function applyRubberBand(offset: number, limit: number, factor: number = 0.55): number {
  if (limit <= 0 || offset === 0) {
    return 0;
  }
  const sign = offset < 0 ? -1 : 1;
  const absOffset = Math.abs(offset);
  return sign * ((absOffset * factor * limit) / (limit + factor * absOffset));
}
