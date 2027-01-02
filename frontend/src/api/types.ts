export interface UserInfo {
  id: number;
  username: string;
  is_admin: boolean;
}

export interface PlayerSessionSnapshot {
  workId: number;
  folder: string;
  trackRel: string;
  positionSec: number;
  updatedAt: number;
}

export interface UserPrefs {
  transcodeMode: 'off' | 'cellular' | 'always';
  transcodeFormat: 'mp3' | 'aac';
  transcodeBitrate: 96 | 128 | 192;
  autoResume: boolean;
  autoSubtitle: boolean;
  libraryLayout: 'grid' | 'waterfall';
  cardDensity: 'comfortable' | 'standard' | 'compact';
  pageSize: 30 | 50 | 80 | 100;
  theme: 'system' | 'dark' | 'light';
  showMeta: boolean;
  showBadges: boolean;
  playerLoop?: 'seq' | 'list' | 'one' | 'rand';
  playerSpeed?: number;
  playerVolume?: number;
  playerMuted?: boolean;
  playerTranscodeOverride?: boolean | null;
  playerLastSession?: PlayerSessionSnapshot | null;
  hide_played?: boolean;
  subtitle_only?: boolean;
  sort?: string;
}

export const DEFAULT_PREFS: UserPrefs = {
  transcodeMode: 'always',
  transcodeFormat: 'mp3',
  transcodeBitrate: 128,
  autoResume: true,
  autoSubtitle: true,
  libraryLayout: 'grid',
  cardDensity: 'standard',
  pageSize: 30,
  theme: 'system',
  showMeta: true,
  showBadges: true,
  playerLoop: 'seq',
  playerSpeed: 1,
  playerVolume: 1,
  playerMuted: false,
  playerTranscodeOverride: null,
  playerLastSession: null,
  hide_played: false,
  subtitle_only: false,
  sort: 'release_desc',
};

export interface WorkSummary {
  id: number;
  rj_code: string;
  title: string;
  circle: string;
  series?: string;
  release_date?: string;
  age_rating?: 'r18' | 'all_ages' | 'r15' | '' | string;
  vas: string[];
  tags: string[];
  duration_sec: number;
  track_count: number;
  image_count: number;
  video_count: number;
  doc_count?: number;
  subtitle_count?: number;
  scraped?: boolean;
  created_at?: string;
  has_subtitle: boolean;
  cover_path?: string;
  updated_at?: string;
  favorite: boolean;
  play_status?: '' | 'listening' | 'listened' | string;
  last_track?: string;
  position_sec?: number;
}

export interface AudioTrack {
  title: string;
  rel_path: string;
  folder?: string;
  ext: string;
  duration_sec?: number;
  size?: number;
  subtitle_rel?: string;
}

export interface AudioFolder {
  folder: string;
  format: string;
  se_mode: string;
  se_label: string;
  is_bonus?: boolean;
  track_count: number;
  tracks: AudioTrack[];
}

export interface MediaImage {
  name: string;
  rel_path: string;
  folder?: string;
}

export interface ImageFolder {
  folder: string;
  count: number;
  images: MediaImage[];
}

export interface MediaFile {
  name: string;
  rel_path: string;
  ext: string;
  size: number;
}

export interface VideoFolder {
  folder: string;
  count: number;
  videos: MediaFile[];
}

export interface DocFolder {
  folder: string;
  count: number;
  docs: MediaFile[];
}

export interface WorkMedia {
  recommended_folder?: string;
  folders: AudioFolder[];
  images: MediaImage[];
  image_folders: ImageFolder[];
  videos: MediaFile[];
  video_folders: VideoFolder[];
  docs: MediaFile[];
  doc_folders: DocFolder[];
}

export interface WorkDetailResponse {
  work: WorkSummary;
  media: WorkMedia;
  playlist_ids: number[];
}

export interface LibraryStats {
  works: number;
  scraped: number;
  subtitled: number;
  tracks: number;
  images: number;
  favorites: number;
}

export interface ScanStatus {
  running: boolean;
  phase: string;
  discovered: number;
  processed: number;
  skipped?: number;
  added: number;
  scraped: number;
  scrape_failed: number;
  pruned: number;
  current_item?: string;
  last_started_at?: string;
  last_done_at?: string;
  last_error?: string;
}

export interface CacheStats {
  thumbs_files: number;
  thumbs_bytes: number;
  covers_files: number;
  covers_bytes: number;
}

export interface FacetItem {
  name: string;
  count: number;
}

export interface FacetsData {
  circles: FacetItem[];
  vas: FacetItem[];
  tags: FacetItem[];
  age_ratings?: FacetItem[];
}

export interface PlaylistInfo {
  id: number;
  user_id?: number;
  name: string;
  created_at?: string;
  work_count: number;
}

export interface AdminSettings {
  library_root: string;
  library_roots?: string[];
  scan_depth: number;
  cache_limit_mb?: number;
  proxy_enabled: boolean;
  proxy_url: string;
  auto_scrape: boolean;
  watch_interval_min: number;
  notify_channel?: 'ntfy' | 'email';
  ntfy_enabled: boolean;
  ntfy_host: string;
  ntfy_base: string;
  ntfy_topic: string;
  ntfy_token: string;
  mail_to?: string;
  mail_relay_host?: string;
  mail_from?: string;
  mail_security?: 'none' | 'starttls' | 'ssl';
  mail_username?: string;
  mail_password?: string;
  mail_subject_prefix?: string;
  mail_relay_env_configured?: boolean;
  mail_from_env_configured?: boolean;
  mail_has_password?: boolean;
  public_url: string;
}

export interface AuthMeResponse {
  user: UserInfo;
  token?: string;
  ffmpeg?: boolean;
  prefs?: Partial<UserPrefs>;
}
