import { useEffect, useRef } from 'react';

export interface NavLayerEntry {
  id: string;
  active: boolean;
  onBack: () => void;
}

function buildRouteUrl(routeHash?: string): string {
  const base = `${window.location.pathname}${window.location.search}`;
  if (!routeHash) return base;
  return routeHash.startsWith('#') ? `${base}${routeHash}` : `${base}#${routeHash}`;
}

interface EfHistoryState {
  efBase?: boolean;
  efLayer?: string;
  efDepth?: number;
  [key: string]: unknown;
}

/**
 * Deterministic Hierarchical Back Navigation + URL Hash Sync Hook
 * Supports mobile edge swipe-back, PC right-click-left-drag, browser Back/Forward,
 * manual hash changes, and refresh persistence via optional routeHash.
 * Pass layers ordered BOTTOM-MOST -> TOP-MOST.
 */
export function useNavHistory(
  layers: NavLayerEntry[],
  routeHash?: string,
  onExternalHashChange?: (hash: string) => void,
) {
  const stackRef = useRef<string[]>([]);
  const poppedByBrowserRef = useRef<Set<string>>(new Set());
  const ignorePopRef = useRef(0);
  const pendingPushRef = useRef<Array<{ id: string; depth: number }>>([]);
  const layersRef = useRef(layers);
  layersRef.current = layers;

  const hasRouteSync = routeHash !== undefined;
  const desiredHashRef = useRef<string | undefined>(routeHash);
  desiredHashRef.current = routeHash;

  const onExternalHashRef = useRef(onExternalHashChange);
  onExternalHashRef.current = onExternalHashChange;

  const activeIds = layers.filter(l => l.active).map(l => l.id);
  const activeKey = activeIds.join('|');

  // Disable browser auto scroll-restoration so history.go(-1) / Back closing an overlay
  // never snaps the page back to the scroll position when the overlay opened.
  useEffect(() => {
    try {
      if ('scrollRestoration' in window.history) {
        window.history.scrollRestoration = 'manual';
      }
      const cur = (window.history.state as EfHistoryState | null) || {};
      if (typeof cur.efDepth !== 'number' && !cur.efBase) {
        window.history.replaceState({ ...cur, efBase: true, efDepth: 0 }, '');
      }
    } catch {}
  }, []);

  useEffect(() => {
    const stack = stackRef.current;
    const currentSet = new Set(activeIds);

    let programmaticRemovals = 0;

    // 1. Remove layers that became inactive
    for (let i = stack.length - 1; i >= 0; i--) {
      const id = stack[i];
      if (!currentSet.has(id)) {
        stack.splice(i, 1);
        if (poppedByBrowserRef.current.has(id)) {
          poppedByBrowserRef.current.delete(id);
        } else {
          programmaticRemovals += 1;
        }
      }
    }

    // 2. Collect newly active layers in bottom-to-top order
    const toAdd: string[] = [];
    for (const id of activeIds) {
      if (!stack.includes(id)) {
        poppedByBrowserRef.current.delete(id);
        stack.push(id);
        toAdd.push(id);
      }
    }

    // Pair simultaneous programmatic removals and additions via replaceState to avoid back()+pushState() race
    const paired = Math.min(programmaticRemovals, toAdd.length);
    const excessBack = programmaticRemovals - paired;
    const excessPush = toAdd.slice(paired);

    if (paired > 0) {
      const topId = toAdd[paired - 1];
      const depth = stack.indexOf(topId) + 1;
      try {
        const nextState: EfHistoryState = { efLayer: topId, efDepth: depth };
        if (hasRouteSync) {
          window.history.replaceState(nextState, '', buildRouteUrl(desiredHashRef.current));
        } else {
          window.history.replaceState(nextState, '');
        }
      } catch {}
    }

    if (excessBack > 0) {
      ignorePopRef.current += 1;
      try {
        if ('scrollRestoration' in window.history) {
          window.history.scrollRestoration = 'manual';
        }
        window.history.go(-excessBack);
      } catch {
        ignorePopRef.current = Math.max(0, ignorePopRef.current - 1);
      }
    }

    for (const id of excessPush) {
      const depth = stack.indexOf(id) + 1;
      if (ignorePopRef.current > 0) {
        pendingPushRef.current.push({ id, depth });
        continue;
      }
      try {
        const nextState: EfHistoryState = { efLayer: id, efDepth: depth };
        if (hasRouteSync) {
          window.history.pushState(nextState, '', buildRouteUrl(desiredHashRef.current));
        } else {
          window.history.pushState(nextState, '');
        }
      } catch {}
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey]);

  // Keep current history entry's URL hash aligned when switching tabs or after browser popstate
  useEffect(() => {
    if (!hasRouteSync) return;
    if (ignorePopRef.current > 0) return;
    try {
      const targetUrl = buildRouteUrl(routeHash);
      const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (currentUrl !== targetUrl) {
        window.history.replaceState(window.history.state, '', targetUrl);
      }
    } catch {}
  }, [hasRouteSync, routeHash]);

  useEffect(() => {
    const syncHashUrl = () => {
      if (desiredHashRef.current === undefined) return;
      try {
        const targetUrl = buildRouteUrl(desiredHashRef.current);
        const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
        if (currentUrl !== targetUrl) {
          window.history.replaceState(window.history.state, '', targetUrl);
        }
      } catch {}
    };

    const flushPendingPushes = () => {
      if (pendingPushRef.current.length === 0) return;
      const queued = pendingPushRef.current.splice(0);
      for (const item of queued) {
        if (!stackRef.current.includes(item.id)) continue;
        try {
          const nextState: EfHistoryState = { efLayer: item.id, efDepth: item.depth };
          if (desiredHashRef.current !== undefined) {
            window.history.pushState(nextState, '', buildRouteUrl(desiredHashRef.current));
          } else {
            window.history.pushState(nextState, '');
          }
        } catch {}
      }
    };

    const onPopState = (event: PopStateEvent) => {
      if (ignorePopRef.current > 0) {
        ignorePopRef.current -= 1;
        if (ignorePopRef.current === 0) {
          flushPendingPushes();
          syncHashUrl();
        }
        return;
      }

      const st = event.state as EfHistoryState | null;
      const isManagedEntry = st !== null && (typeof st.efDepth === 'number' || st.efBase === true);

      // External / manual URL hash change (browser creates an unmanaged entry with state=null)
      if (!isManagedEntry) {
        if (onExternalHashRef.current) {
          onExternalHashRef.current(window.location.hash);
        }
        try {
          window.history.replaceState(
            { efBase: stackRef.current.length === 0, efDepth: stackRef.current.length },
            '',
          );
        } catch {}
        return;
      }

      const targetDepth = typeof st.efDepth === 'number' ? st.efDepth : 0;
      const currentDepth = stackRef.current.length;

      // Forward button pressed into an already-closed overlay: ignore instead of popping active layer
      if (targetDepth >= currentDepth) {
        if (onExternalHashRef.current && targetDepth === currentDepth) {
          onExternalHashRef.current(window.location.hash);
        } else {
          syncHashUrl();
        }
        return;
      }

      // True Back navigation: close top-most active layer(s) down to targetDepth
      const stepsToPop = Math.max(1, currentDepth - targetDepth);
      const currentLayers = layersRef.current;
      let popped = 0;
      for (let i = currentLayers.length - 1; i >= 0 && popped < stepsToPop; i--) {
        if (currentLayers[i].active) {
          const target = currentLayers[i];
          poppedByBrowserRef.current.add(target.id);
          target.onBack();
          popped += 1;
        }
      }
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
}
