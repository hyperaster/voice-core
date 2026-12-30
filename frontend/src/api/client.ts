import type {
  AdminSettings,
  AuthMeResponse,
  CacheStats,
  FacetsData,
  LibraryStats,
  PlaylistInfo,
  ScanStatus,
  UserInfo,
  UserPrefs,
  WorkDetailResponse,
  WorkSummary,
} from './types';

let _mediaToken = '';
let _onAuthRequired: ((setupRequired: boolean) => void) | null = null;

export function setMediaToken(tok: string) {
  _mediaToken = tok || '';
}

export function getMediaToken(): string {
  return _mediaToken;
}

export function setOnAuthRequired(cb: ((setupRequired: boolean) => void) | null) {
  _onAuthRequired = cb;
}

export function mediaUrl(workId: number, relPath: string, extra = ''): string {
  const enc = String(relPath).split('/').map(encodeURIComponent).join('/');
  let url = `/api/media/${workId}/${enc}${extra}`;
  if (_mediaToken) {
    url += (url.includes('?') ? '&' : '?') + `token=${encodeURIComponent(_mediaToken)}`;
  }
  return url;
}

export function mediaThumbUrl(workId: number, relPath: string, width = 360): string {
  return mediaUrl(workId, relPath, `?thumb=1&w=${width}`);
}

export function coverUrl(
  work: Pick<WorkSummary, 'rj_code' | 'cover_path' | 'updated_at'> | null | undefined,
  thumb = false,
): string {
  if (!work || !work.cover_path) return '';
  const qs: string[] = [];
  if (thumb) qs.push('thumb=1');
  if (work.updated_at) qs.push(`v=${encodeURIComponent(work.updated_at)}`);
  if (_mediaToken) qs.push(`token=${encodeURIComponent(_mediaToken)}`);
  return `/api/covers/${encodeURIComponent(work.rj_code)}${qs.length ? `?${qs.join('&')}` : ''}`;
}

export function fmtDur(sec: number | undefined | null): string {
  const sAll = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(sAll / 3600);
  const m = Math.floor((sAll % 3600) / 60);
  const s = sAll % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function fmtSize(bytes: number | undefined | null): string {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

async function request<T>(path: string, opts: RequestInit = {}, notifyAuth = true): Promise<T> {
  const headers: Record<string, string> = {
    ...((opts.headers as Record<string, string>) || {}),
  };
  if (opts.body && !(opts.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, { credentials: 'same-origin', ...opts, headers });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 401) {
    if (notifyAuth) _onAuthRequired?.(Boolean(data.setup_required));
    throw new Error(String(data.error || '请先登录'));
  }
  if (!res.ok) {
    throw new Error(String(data.error || `HTTP ${res.status}`));
  }
  return data as T;
}

export const voiceApi = {
  authStatus: () =>
    fetch('/api/auth/status', { credentials: 'same-origin' }).then(r => r.json()) as Promise<{
      setup_required: boolean;
      ffmpeg?: boolean;
    }>,

  authSetup: (username: string, password: string) =>
    request<{ ok: boolean }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }, false),

  authLogin: (username: string, password: string) =>
    request<{ ok: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }, false),

  authLogout: () => fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }),

  authMe: () => request<AuthMeResponse>('/api/auth/me'),

  savePrefs: (prefs: Partial<UserPrefs>, keepalive = false) =>
    request<{ ok: boolean; prefs: UserPrefs }>('/api/auth/prefs', {
      method: 'PUT',
      keepalive,
      body: JSON.stringify({ prefs }),
    }),

  changeOwnUsername: (username: string) =>
    request<{ ok: boolean; token?: string; user: UserInfo }>('/api/auth/username', {
      method: 'POST',
      body: JSON.stringify({ username }),
    }),

  changeOwnPassword: (current_password: string, new_password: string) =>
    request<{ ok: boolean; token?: string; user?: UserInfo }>('/api/auth/password', {
      method: 'PUT',
      body: JSON.stringify({ current_password, new_password }),
    }),

  stats: () => request<{ stats: LibraryStats; scan: ScanStatus }>('/api/stats'),

  facets: (qs?: URLSearchParams, signal?: AbortSignal) => {
    const query = qs?.toString();
    return request<FacetsData>(query ? `/api/facets?${query}` : '/api/facets', { signal });
  },

  listWorks: (qs: URLSearchParams, signal?: AbortSignal) =>
    request<{ works: WorkSummary[]; total: number }>(`/api/works?${qs.toString()}`, { signal }),

  getWork: (id: number) => request<WorkDetailResponse>(`/api/works/${id}`),

  updateWorkMeta: (id: number, body: Record<string, unknown>) =>
    request<{ work: WorkSummary }>(`/api/works/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  updateWorkState: (id: number, body: Record<string, unknown>, keepalive = false) =>
    request<{ work: WorkSummary }>(`/api/works/${id}/state`, {
      method: 'PUT',
      keepalive,
      body: JSON.stringify(body),
    }),

  listPlaylists: () => request<{ playlists: PlaylistInfo[] }>('/api/playlists'),

  createPlaylist: (name: string) =>
    request<{ playlist: PlaylistInfo }>('/api/playlists', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),

  renamePlaylist: (id: number | string, name: string) =>
    request<{ ok: boolean; playlist: PlaylistInfo }>(`/api/playlists/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ name }),
    }),

  deletePlaylist: (id: number | string) =>
    request<{ ok: boolean }>(`/api/playlists/${id}`, { method: 'DELETE' }),

  addPlaylistItem: (playlistId: number, workId: number) =>
    request<{ ok: boolean }>(`/api/playlists/${playlistId}/items`, {
      method: 'POST',
      body: JSON.stringify({ work_id: workId }),
    }),

  removePlaylistItem: (playlistId: number, workId: number) =>
    request<{ ok: boolean }>(`/api/playlists/${playlistId}/items/${workId}`, {
      method: 'DELETE',
    }),

  getAdminSettings: () => request<{ settings: AdminSettings }>('/api/admin/settings'),

  saveAdminSettings: (payload: Partial<AdminSettings>) =>
    request<{ settings: AdminSettings }>('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  testNtfy: (settings: Partial<AdminSettings> = {}) =>
    request<{ ok: boolean; detail?: string }>('/api/admin/ntfy/test', {
      method: 'POST',
      body: JSON.stringify(settings),
    }),

  listAdminUsers: () => request<{ users: UserInfo[] }>('/api/admin/users'),

  createAdminUser: (username: string, password: string, is_admin: boolean) =>
    request<{ user: UserInfo }>('/api/admin/users', {
      method: 'POST',
      body: JSON.stringify({ username, password, is_admin }),
    }),

  updateAdminUser: (uid: number, body: Record<string, unknown>) =>
    request<{ user: UserInfo; token?: string }>(`/api/admin/users/${uid}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  deleteAdminUser: (uid: number) =>
    request<{ ok: boolean }>(`/api/admin/users/${uid}`, { method: 'DELETE' }),

  scanStatus: () => request<{ status: ScanStatus }>('/api/admin/scan/status'),

  triggerScan: (scrape_missing: boolean, force_full = false) =>
    request<{ ok: boolean; started?: boolean }>('/api/admin/scan', {
      method: 'POST',
      body: JSON.stringify({ scrape_missing, force_full }),
    }),

  getCacheStats: () => request<CacheStats>('/api/admin/cache'),

  clearThumbCache: () =>
    request<{ ok: boolean; removed: number; freed_bytes: number }>('/api/admin/cache', {
      method: 'DELETE',
    }),

  triggerScrapeMissing: (backfill_rating: boolean) =>
    request<{ ok: boolean; started?: boolean }>('/api/admin/scrape-missing', {
      method: 'POST',
      body: JSON.stringify({ backfill_rating }),
    }),
};
