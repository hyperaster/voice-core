import { useCallback, useEffect, useState } from 'react';

export type ThemeMode = 'dark' | 'light';
export type ThemePref = 'system' | 'dark' | 'light';

const DARK_MEDIA = '(prefers-color-scheme: dark)';

declare global {
  interface Window {
    __EF_ANDROID_BRIDGE__?: {
      getSystemTheme?: () => string;
    };
    __efOnNativeTheme?: (mode: string) => void;
  }
}

export function getSystemTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'dark';
  try {
    const nativeMode = window.__EF_ANDROID_BRIDGE__?.getSystemTheme?.();
    if (nativeMode === 'dark' || nativeMode === 'light') return nativeMode;
  } catch {}
  if (!window.matchMedia) return 'dark';
  return window.matchMedia(DARK_MEDIA).matches ? 'dark' : 'light';
}

export function resolveTheme(pref: ThemePref, systemTheme: ThemeMode): ThemeMode {
  return pref === 'system' ? systemTheme : pref;
}

export function applyThemeToDom(resolved: ThemeMode): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;

  const iconHref = resolved === 'light' ? '/icons/icon-light-256.png' : '/icons/icon-dark-256.png';
  let link = document.getElementById('ef-favicon') as HTMLLinkElement | null;
  if (!link) {
    link = document.createElement('link');
    link.id = 'ef-favicon';
    link.rel = 'icon';
    link.type = 'image/png';
    document.head.appendChild(link);
  }
  if (link.getAttribute('href') !== iconHref) {
    link.setAttribute('href', iconHref);
  }

  const themeColor = resolved === 'light' ? '#e6e8ec' : '#1b1d22';
  let meta = document.getElementById('ef-theme-color') as HTMLMetaElement | null;
  if (!meta) {
    meta = document.createElement('meta');
    meta.id = 'ef-theme-color';
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  }
  meta.content = themeColor;
}

export function useTheme(storageKey = 'ef_theme_pref_v2', controlledPref?: ThemePref) {
  const [systemTheme, setSystemTheme] = useState<ThemeMode>(() => getSystemTheme());
  const [internalPref, setInternalPref] = useState<ThemePref>(() => {
    if (controlledPref) return controlledPref;
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved === 'system' || saved === 'light' || saved === 'dark') return saved;
    } catch {}
    return 'system';
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncNative = (mode: string) => {
      if (mode === 'dark' || mode === 'light') setSystemTheme(mode);
    };
    window.__efOnNativeTheme = syncNative;

    const onNativeEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<string>).detail;
      if (detail) syncNative(detail);
    };
    window.addEventListener('ef-native-theme', onNativeEvent);

    // Sync immediately from native bridge or media query
    setSystemTheme(getSystemTheme());

    let mq: MediaQueryList | null = null;
    const onMqChange = (e: MediaQueryListEvent) => {
      // If running inside Android native shell, defer to native bridge as source of truth
      try {
        const nativeMode = window.__EF_ANDROID_BRIDGE__?.getSystemTheme?.();
        if (nativeMode === 'dark' || nativeMode === 'light') {
          setSystemTheme(nativeMode);
          return;
        }
      } catch {}
      setSystemTheme(e.matches ? 'dark' : 'light');
    };
    if (window.matchMedia) {
      mq = window.matchMedia(DARK_MEDIA);
      if (mq.addEventListener) {
        mq.addEventListener('change', onMqChange);
      } else {
        mq.addListener(onMqChange);
      }
    }

    return () => {
      if (window.__efOnNativeTheme === syncNative) delete window.__efOnNativeTheme;
      window.removeEventListener('ef-native-theme', onNativeEvent);
      if (mq) {
        if (mq.removeEventListener) {
          mq.removeEventListener('change', onMqChange);
        } else {
          mq.removeListener(onMqChange);
        }
      }
    };
  }, []);

  const pref: ThemePref = controlledPref ?? internalPref;
  const theme: ThemeMode = resolveTheme(pref, systemTheme);

  useEffect(() => {
    applyThemeToDom(theme);
    if (!controlledPref) {
      try {
        localStorage.setItem(storageKey, pref);
      } catch {}
    }
  }, [theme, pref, storageKey, controlledPref]);

  const setPref = useCallback((next: ThemePref) => setInternalPref(next), []);
  const cycleTheme = useCallback(
    () =>
      setInternalPref(prev =>
        prev === 'system' ? 'light' : prev === 'light' ? 'dark' : 'system',
      ),
    [],
  );

  return { pref, theme, systemTheme, setPref, cycleTheme };
}
