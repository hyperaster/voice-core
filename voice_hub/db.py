"""Thread-safe SQLite WAL + FTS5 persistence layer for VOICE HUB."""

from __future__ import annotations

import json
import math
import os
import queue
import secrets
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime
from typing import Any, Iterator, Optional


class NotFoundError(ValueError):
    """Raised when a referenced record does not exist or is not accessible."""


def now_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _clean_str_list(items: Any) -> list[str]:
    if not isinstance(items, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for raw in items:
        s = str(raw).strip()
        if s and s not in seen:
            seen.add(s)
            out.append(s)
    return out


def _parse_json_list(raw: str) -> list[str]:
    if not raw:
        return []
    try:
        val = json.loads(raw)
        if isinstance(val, list):
            return [str(x) for x in val if str(x).strip()]
    except Exception:
        pass
    return []


def _build_fts_query(raw: str) -> str:
    tokens = [t.strip() for t in raw.strip().split() if t.strip()]
    if not tokens:
        return ""
    escaped = ['"' + t.replace('"', '""') + '"*' for t in tokens]
    return " AND ".join(escaped)


_SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    token_version INTEGER NOT NULL DEFAULT 1,
    prefs_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS works (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rj_code TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    circle TEXT NOT NULL DEFAULT '',
    vas_json TEXT NOT NULL DEFAULT '[]',
    tags_json TEXT NOT NULL DEFAULT '[]',
    series TEXT NOT NULL DEFAULT '',
    release_date TEXT NOT NULL DEFAULT '',
    duration_sec INTEGER NOT NULL DEFAULT 0,
    track_count INTEGER NOT NULL DEFAULT 0,
    image_count INTEGER NOT NULL DEFAULT 0,
    video_count INTEGER NOT NULL DEFAULT 0,
    subtitle_count INTEGER NOT NULL DEFAULT 0,
    dir_path TEXT NOT NULL,
    cover_path TEXT NOT NULL DEFAULT '',
    age_rating TEXT NOT NULL DEFAULT '',
    has_subtitle INTEGER NOT NULL DEFAULT 0,
    scraped INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS works_fts USING fts5(
    rj_code,
    title,
    circle,
    vas,
    tags,
    series
);

CREATE TABLE IF NOT EXISTS user_work_state (
    user_id INTEGER NOT NULL,
    work_id INTEGER NOT NULL,
    favorite INTEGER NOT NULL DEFAULT 0,
    play_status TEXT NOT NULL DEFAULT '',
    last_track TEXT NOT NULL DEFAULT '',
    position_sec REAL NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, work_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (work_id) REFERENCES works(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS playlists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS playlist_items (
    playlist_id INTEGER NOT NULL,
    work_id INTEGER NOT NULL,
    added_at TEXT NOT NULL,
    PRIMARY KEY (playlist_id, work_id),
    FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
    FOREIGN KEY (work_id) REFERENCES works(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_works_circle ON works(circle);
CREATE INDEX IF NOT EXISTS idx_works_release ON works(release_date);
CREATE INDEX IF NOT EXISTS idx_works_scraped ON works(scraped);
CREATE INDEX IF NOT EXISTS idx_uws_user ON user_work_state(user_id, updated_at);
"""


class Store:
    def __init__(self, data_dir: str, pool_size: int = 16):
        self.data_dir = data_dir
        os.makedirs(os.path.join(data_dir, "covers"), exist_ok=True)
        self.db_path = os.path.join(data_dir, "voice-core.db")
        self._pool: queue.LifoQueue[sqlite3.Connection] = queue.LifoQueue(maxsize=pool_size)
        self._write_lock = threading.RLock()
        self._migrate()
        self._ensure_default_settings()

    def _new_conn(self) -> sqlite3.Connection:
        conn = sqlite3.connect(
            self.db_path, timeout=15.0, isolation_level=None, check_same_thread=False
        )
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=10000")
        conn.execute("PRAGMA temp_store=MEMORY")
        return conn

    @contextmanager
    def _borrow(self) -> Iterator[sqlite3.Connection]:
        try:
            conn = self._pool.get_nowait()
        except queue.Empty:
            conn = self._new_conn()
        broken = False
        try:
            yield conn
        except sqlite3.DatabaseError:
            broken = True
            raise
        finally:
            if broken:
                try:
                    conn.close()
                except Exception:
                    pass
            else:
                try:
                    self._pool.put_nowait(conn)
                except queue.Full:
                    try:
                        conn.close()
                    except Exception:
                        pass

    def close(self) -> None:
        while True:
            try:
                c = self._pool.get_nowait()
            except queue.Empty:
                break
            try:
                c.close()
            except Exception:
                pass

    def _migrate(self) -> None:
        with self._write_lock, self._borrow() as conn:
            conn.executescript(_SCHEMA)
            cols = {r["name"] for r in conn.execute("PRAGMA table_info(users)").fetchall()}
            if "prefs_json" not in cols:
                conn.execute("ALTER TABLE users ADD COLUMN prefs_json TEXT NOT NULL DEFAULT '{}'")
            wcols = {r["name"] for r in conn.execute("PRAGMA table_info(works)").fetchall()}
            if "age_rating" not in wcols:
                conn.execute("ALTER TABLE works ADD COLUMN age_rating TEXT NOT NULL DEFAULT ''")
            if "dir_mtime" not in wcols:
                conn.execute("ALTER TABLE works ADD COLUMN dir_mtime REAL NOT NULL DEFAULT 0")
            # Migrate legacy 'want' status gracefully
            conn.execute("UPDATE user_work_state SET play_status='' WHERE play_status='want'")

    def _ensure_default_settings(self) -> None:
        default_root = os.environ.get("VH_LIBRARY_ROOT", "/library").strip() or "/library"
        default_mail_sec = (os.environ.get("MAIL_SECURITY", "none") or "none").strip().lower()
        if default_mail_sec not in ("none", "starttls", "ssl"):
            default_mail_sec = "none"
        defaults = {
            "library_root": default_root,
            "scan_depth": "2",
            "cache_limit_mb": "512",
            "proxy_enabled": "true" if os.environ.get("VH_PROXY", "").strip() else "false",
            "proxy_url": os.environ.get("VH_PROXY", "").strip(),
            "auto_scrape": "true",
            "watch_interval_min": "30",
            "notify_channel": "ntfy",
            "ntfy_host": os.environ.get("VH_NTFY_HOST", "").strip(),
            "ntfy_base": os.environ.get("VH_NTFY_BASE", "").strip(),
            "ntfy_token": os.environ.get("VH_NTFY_TOKEN", "").strip(),
            "ntfy_topic": os.environ.get("VH_NTFY_TOPIC", "").strip(),
            "ntfy_enabled": "false",
            "mail_to": "",
            "mail_relay_host": "",
            "mail_from": "",
            "mail_security": default_mail_sec,
            "mail_username": "",
            "mail_password": "",
            "mail_subject_prefix": "[VOICE HUB]",
            "public_url": os.environ.get("VH_PUBLIC_URL", "").strip(),
            "jwt_secret": secrets.token_hex(32),
        }
        with self._write_lock, self._borrow() as conn:
            conn.execute("BEGIN")
            try:
                for k, v in defaults.items():
                    conn.execute(
                        "INSERT OR IGNORE INTO settings(key, value) VALUES(?, ?)",
                        (k, v),
                    )
                # Auto-migrate single library_root into library_roots JSON array on upgrade
                has_roots = conn.execute(
                    "SELECT value FROM settings WHERE key='library_roots'"
                ).fetchone()
                if not has_roots:
                    lr_row = conn.execute(
                        "SELECT value FROM settings WHERE key='library_root'"
                    ).fetchone()
                    seed_root = (lr_row["value"].strip() if lr_row and lr_row["value"] else "") or default_root
                    conn.execute(
                        "INSERT INTO settings(key, value) VALUES('library_roots', ?)",
                        (json.dumps([seed_root], ensure_ascii=False),),
                    )
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise

    # ==================== Settings ====================

    @staticmethod
    def _normalize_library_roots(raw_roots: Any, fallback_root: str = "/library") -> list[str]:
        items: list[Any] = []
        if isinstance(raw_roots, list):
            items = raw_roots
        elif isinstance(raw_roots, str) and raw_roots.strip():
            try:
                parsed = json.loads(raw_roots)
                if isinstance(parsed, list):
                    items = parsed
            except Exception:
                pass
        out: list[str] = []
        seen: set[str] = set()
        for item in items:
            if isinstance(item, dict):
                s = str(item.get("path", "")).strip()
            else:
                s = str(item or "").strip()
            if s and s not in seen:
                seen.add(s)
                out.append(s)
        if not out:
            fb = str(fallback_root or "").strip() or "/library"
            out = [fb]
        return out

    def get_settings(self) -> dict[str, Any]:
        with self._borrow() as conn:
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
        m = {r["key"]: r["value"] for r in rows}

        def to_int(k: str, default: int) -> int:
            try:
                return int(m.get(k, str(default)))
            except Exception:
                return default

        def to_bool(k: str, default: bool) -> bool:
            raw = m.get(k)
            if raw is None:
                return default
            return raw.lower() in ("1", "true", "yes", "on")

        raw_proxy_url = m.get("proxy_url", "")
        fallback_root = m.get("library_root", "/library")
        library_roots = self._normalize_library_roots(m.get("library_roots", ""), fallback_root)
        notify_channel = (m.get("notify_channel") or "ntfy").strip().lower()
        if notify_channel not in ("ntfy", "email"):
            notify_channel = "ntfy"
        mail_security = (
            m.get("mail_security")
            or os.environ.get("MAIL_SECURITY", "none")
            or "none"
        ).strip().lower()
        if mail_security not in ("none", "starttls", "ssl"):
            mail_security = "none"
        return {
            "library_root": library_roots[0],
            "library_roots": library_roots,
            "scan_depth": max(1, min(to_int("scan_depth", 2), 5)),
            "cache_limit_mb": max(32, min(to_int("cache_limit_mb", 512), 32768)),
            "proxy_enabled": to_bool("proxy_enabled", bool(raw_proxy_url.strip())),
            "proxy_url": raw_proxy_url,
            "auto_scrape": to_bool("auto_scrape", True),
            "watch_interval_min": max(0, to_int("watch_interval_min", 30)),
            "notify_channel": notify_channel,
            "ntfy_host": m.get("ntfy_host", ""),
            "ntfy_base": m.get("ntfy_base", ""),
            "ntfy_token": m.get("ntfy_token", ""),
            "ntfy_topic": m.get("ntfy_topic", ""),
            "ntfy_enabled": to_bool("ntfy_enabled", False),
            "mail_to": m.get("mail_to", ""),
            "mail_relay_host": m.get("mail_relay_host", ""),
            "mail_from": m.get("mail_from", ""),
            "mail_security": mail_security,
            "mail_username": m.get("mail_username", ""),
            "mail_password": m.get("mail_password", ""),
            "mail_subject_prefix": m.get("mail_subject_prefix", "[VOICE HUB]") or "[VOICE HUB]",
            "public_url": m.get("public_url", ""),
            "jwt_secret": m.get("jwt_secret", ""),
        }

    def get_jwt_secret(self) -> str:
        with self._borrow() as conn:
            row = conn.execute(
                "SELECT value FROM settings WHERE key='jwt_secret'"
            ).fetchone()
            return row["value"] if row else ""

    def save_settings(self, cfg: dict[str, Any]) -> dict[str, Any]:
        cur = self.get_settings()

        def _cfg_str(key: str) -> str:
            val = cfg.get(key, cur.get(key, ""))
            if val is None:
                return str(cur.get(key, "") or "").strip()
            return str(val).strip()

        def _cfg_int(key: str, label: str, lo: int, hi: int) -> int:
            val = cfg.get(key, cur.get(key))
            if val is None:
                val = cur.get(key)
            if isinstance(val, bool):
                raise ValueError(f"{label}必须为整数")
            try:
                n = int(val)
            except (TypeError, ValueError):
                raise ValueError(f"{label}必须为整数")
            return max(lo, min(hi, n))

        def _cfg_bool(key: str, label: str) -> bool:
            val = cfg.get(key, cur.get(key, False))
            if val is None:
                return bool(cur.get(key, False))
            if isinstance(val, bool):
                return val
            if isinstance(val, int) and val in (0, 1):
                return bool(val)
            if isinstance(val, str):
                sval = val.strip().lower()
                if sval in ("true", "1", "yes", "on"):
                    return True
                if sval in ("false", "0", "no", "off", ""):
                    return False
            raise ValueError(f"{label}必须为布尔值")

        if "library_roots" in cfg and cfg.get("library_roots") is not None:
            raw_roots = cfg.get("library_roots")
            if not isinstance(raw_roots, list):
                raise ValueError("library_roots 必须为数组")
            cleaned_roots: list[str] = []
            seen_roots: set[str] = set()
            for item in raw_roots:
                raw_path = item.get("path", "") if isinstance(item, dict) else item
                s_path = "" if raw_path is None else str(raw_path).strip()
                if s_path and s_path not in seen_roots:
                    seen_roots.add(s_path)
                    cleaned_roots.append(s_path)
            if not cleaned_roots:
                raise ValueError("至少需要配置一个音声库根目录")
            roots = cleaned_roots
        elif "library_root" in cfg and cfg.get("library_root") is not None:
            single = str(cfg.get("library_root")).strip() or str(cur["library_root"])
            roots = [single]
        else:
            roots = list(cur["library_roots"])

        scan_depth = _cfg_int("scan_depth", "扫描深度", 1, 5)
        cache_limit_mb = _cfg_int("cache_limit_mb", "缓存上限", 32, 32768)
        watch_min = _cfg_int("watch_interval_min", "自动扫描间隔", 0, 525600)
        notify_channel = _cfg_str("notify_channel").lower() or "ntfy"
        if notify_channel not in ("ntfy", "email"):
            raise ValueError("通知通道必须为 ntfy 或 email")
        mail_security = _cfg_str("mail_security").lower() or "none"
        if mail_security not in ("none", "starttls", "ssl"):
            raise ValueError("邮件加密模式必须为 none、starttls 或 ssl")
        if "mail_password" in cfg:
            raw_pwd = cfg.get("mail_password")
            if raw_pwd is None or str(raw_pwd).strip() in ("__KEEP__", "********"):
                mail_password = str(cur.get("mail_password", ""))
            else:
                mail_password = str(raw_pwd)
        else:
            mail_password = str(cur.get("mail_password", ""))

        merged = {
            "library_root": roots[0],
            "library_roots": json.dumps(roots, ensure_ascii=False),
            "scan_depth": str(scan_depth),
            "cache_limit_mb": str(cache_limit_mb),
            "proxy_enabled": "true" if _cfg_bool("proxy_enabled", "代理开关") else "false",
            "proxy_url": _cfg_str("proxy_url"),
            "auto_scrape": "true" if _cfg_bool("auto_scrape", "自动刮削开关") else "false",
            "watch_interval_min": str(watch_min),
            "notify_channel": notify_channel,
            "ntfy_host": _cfg_str("ntfy_host"),
            "ntfy_base": _cfg_str("ntfy_base"),
            "ntfy_token": _cfg_str("ntfy_token"),
            "ntfy_topic": _cfg_str("ntfy_topic"),
            "ntfy_enabled": "true" if _cfg_bool("ntfy_enabled", "NTFY 开关") else "false",
            "mail_to": _cfg_str("mail_to"),
            "mail_relay_host": _cfg_str("mail_relay_host"),
            "mail_from": _cfg_str("mail_from"),
            "mail_security": mail_security,
            "mail_username": _cfg_str("mail_username"),
            "mail_password": mail_password,
            "mail_subject_prefix": _cfg_str("mail_subject_prefix") or "[VOICE HUB]",
            "public_url": _cfg_str("public_url"),
        }
        with self._write_lock, self._borrow() as conn:
            conn.execute("BEGIN")
            try:
                for k, v in merged.items():
                    conn.execute(
                        "INSERT INTO settings(key, value) VALUES(?, ?) "
                        "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                        (k, v),
                    )
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
        res = self.get_settings()
        res.pop("jwt_secret", None)
        return res

    # ==================== Users & RBAC ====================

    @staticmethod
    def _row_to_user(row: sqlite3.Row, include_secrets: bool = False) -> dict[str, Any]:
        u: dict[str, Any] = {
            "id": int(row["id"]),
            "username": row["username"],
            "is_admin": bool(row["is_admin"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }
        if include_secrets:
            u["password_hash"] = row["password_hash"]
            u["token_version"] = int(row["token_version"])
        return u

    def count_users(self) -> int:
        with self._borrow() as conn:
            row = conn.execute("SELECT COUNT(*) AS c FROM users").fetchone()
            return int(row["c"]) if row else 0

    def count_admins(self) -> int:
        with self._borrow() as conn:
            row = conn.execute(
                "SELECT COUNT(*) AS c FROM users WHERE is_admin=1"
            ).fetchone()
            return int(row["c"]) if row else 0

    def list_users(self) -> list[dict[str, Any]]:
        with self._borrow() as conn:
            rows = conn.execute(
                "SELECT * FROM users ORDER BY is_admin DESC, id ASC"
            ).fetchall()
            return [self._row_to_user(r) for r in rows]

    def get_user_by_id(
        self, user_id: int, include_secrets: bool = False
    ) -> Optional[dict[str, Any]]:
        with self._borrow() as conn:
            row = conn.execute(
                "SELECT * FROM users WHERE id=?", (user_id,)
            ).fetchone()
            return self._row_to_user(row, include_secrets=include_secrets) if row else None

    def get_user_by_username(
        self, username: str, include_secrets: bool = False
    ) -> Optional[dict[str, Any]]:
        with self._borrow() as conn:
            row = conn.execute(
                "SELECT * FROM users WHERE username=? COLLATE NOCASE",
                (username.strip(),),
            ).fetchone()
            return self._row_to_user(row, include_secrets=include_secrets) if row else None

    def create_user(
        self, username: str, password_hash: str, is_admin: bool
    ) -> dict[str, Any]:
        uname = username.strip()
        if not uname or len(uname) > 48:
            raise ValueError("用户名长度必须在 1~48 个字符之间")
        if any(ch in uname for ch in (" ", "\t", "\n", "\r")):
            raise ValueError("用户名不能包含空格")
        ts = now_iso()
        with self._write_lock, self._borrow() as conn:
            try:
                cur = conn.execute(
                    "INSERT INTO users(username, password_hash, is_admin, token_version, created_at, updated_at) "
                    "VALUES(?, ?, ?, 1, ?, ?)",
                    (uname, password_hash, 1 if is_admin else 0, ts, ts),
                )
                uid = int(cur.lastrowid)
            except sqlite3.IntegrityError:
                raise ValueError(f"用户名已存在：{uname}")
        user = self.get_user_by_id(uid)
        assert user is not None
        return user

    def create_initial_admin(
        self, username: str, password_hash: str
    ) -> dict[str, Any]:
        """Atomically create the very first admin user under write lock + IMMEDIATE txn."""
        uname = username.strip()
        if not uname or len(uname) > 48:
            raise ValueError("用户名长度必须在 1~48 个字符之间")
        if any(ch in uname for ch in (" ", "\t", "\n", "\r")):
            raise ValueError("用户名不能包含空格")
        ts = now_iso()
        with self._write_lock, self._borrow() as conn:
            conn.execute("BEGIN IMMEDIATE")
            try:
                row = conn.execute("SELECT COUNT(*) AS c FROM users").fetchone()
                if row and int(row["c"]) > 0:
                    conn.execute("ROLLBACK")
                    raise PermissionError("系统已完成初始化，请直接登录")
                cur = conn.execute(
                    "INSERT INTO users(username, password_hash, is_admin, token_version, created_at, updated_at) "
                    "VALUES(?, ?, 1, 1, ?, ?)",
                    (uname, password_hash, ts, ts),
                )
                uid = int(cur.lastrowid)
                conn.execute("COMMIT")
            except PermissionError:
                raise
            except sqlite3.IntegrityError:
                conn.execute("ROLLBACK")
                raise ValueError(f"用户名已存在：{uname}")
            except Exception:
                conn.execute("ROLLBACK")
                raise
        user = self.get_user_by_id(uid)
        assert user is not None
        return user

    def update_user(
        self,
        user_id: int,
        username: Optional[str] = None,
        password_hash: Optional[str] = None,
        is_admin: Optional[bool] = None,
    ) -> dict[str, Any]:
        with self._write_lock:
            existing = self.get_user_by_id(user_id, include_secrets=True)
            if not existing:
                raise ValueError("用户不存在")

            new_username = existing["username"]
            if username is not None:
                cand = username.strip()
                if not cand or len(cand) > 48:
                    raise ValueError("用户名长度必须在 1~48 个字符之间")
                if any(ch in cand for ch in (" ", "\t", "\n", "\r")):
                    raise ValueError("用户名不能包含空格")
                new_username = cand

            new_admin = existing["is_admin"]
            if is_admin is not None:
                if existing["is_admin"] and not is_admin and self.count_admins() <= 1:
                    raise ValueError("至少需要保留一名管理员，无法取消最后一位管理员权限")
                new_admin = bool(is_admin)

            new_hash = existing["password_hash"]
            new_ver = int(existing["token_version"])
            revoke_tokens = False
            if password_hash is not None:
                new_hash = password_hash
                revoke_tokens = True
            if existing["is_admin"] and not new_admin:
                revoke_tokens = True
            if revoke_tokens:
                new_ver += 1

            with self._borrow() as conn:
                try:
                    conn.execute(
                        "UPDATE users SET username=?, password_hash=?, is_admin=?, token_version=?, updated_at=? WHERE id=?",
                        (new_username, new_hash, 1 if new_admin else 0, new_ver, now_iso(), user_id),
                    )
                except sqlite3.IntegrityError:
                    raise ValueError(f"用户名已被占用：{new_username}")

        updated = self.get_user_by_id(user_id, include_secrets=True)
        assert updated is not None
        return updated

    def bump_token_version(self, user_id: int) -> None:
        with self._write_lock, self._borrow() as conn:
            conn.execute(
                "UPDATE users SET token_version=token_version+1, updated_at=? WHERE id=?",
                (now_iso(), user_id),
            )

    def delete_user(self, user_id: int) -> None:
        with self._write_lock:
            existing = self.get_user_by_id(user_id)
            if not existing:
                raise ValueError("用户不存在")
            if existing["is_admin"] and self.count_admins() <= 1:
                raise ValueError("不能删除最后一位管理员")
            with self._borrow() as conn:
                conn.execute("DELETE FROM users WHERE id=?", (user_id,))

    def get_user_prefs(self, user_id: int) -> dict[str, Any]:
        with self._borrow() as conn:
            row = conn.execute("SELECT prefs_json FROM users WHERE id=?", (user_id,)).fetchone()
            if not row or not row["prefs_json"]:
                return {}
            try:
                parsed = json.loads(row["prefs_json"])
                return parsed if isinstance(parsed, dict) else {}
            except Exception:
                return {}

    def save_user_prefs(self, user_id: int, prefs: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(prefs, dict):
            raise ValueError("偏好设置格式错误")
        with self._write_lock:
            merged = self.get_user_prefs(user_id)
            merged.update(prefs)
            raw = json.dumps(merged, ensure_ascii=False)
            if len(raw) > 32768:
                raise ValueError("偏好设置过大")
            with self._borrow() as conn:
                conn.execute(
                    "UPDATE users SET prefs_json=?, updated_at=? WHERE id=?",
                    (raw, now_iso(), user_id),
                )
        return merged

    # ==================== Works & FTS5 ====================

    @staticmethod
    def _row_to_work(row: sqlite3.Row) -> dict[str, Any]:
        keys = row.keys()
        return {
            "id": int(row["id"]),
            "rj_code": row["rj_code"],
            "title": row["title"],
            "circle": row["circle"],
            "vas": _parse_json_list(row["vas_json"]),
            "tags": _parse_json_list(row["tags_json"]),
            "series": row["series"],
            "release_date": row["release_date"],
            "duration_sec": int(row["duration_sec"]),
            "track_count": int(row["track_count"]),
            "image_count": int(row["image_count"]),
            "video_count": int(row["video_count"]),
            "subtitle_count": int(row["subtitle_count"]),
            "dir_path": row["dir_path"],
            "cover_path": row["cover_path"],
            "age_rating": row["age_rating"] if "age_rating" in keys else "",
            "has_subtitle": bool(row["has_subtitle"]),
            "scraped": bool(row["scraped"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "favorite": bool(row["favorite"]) if "favorite" in keys else False,
            "play_status": (
                row["play_status"]
                if ("play_status" in keys and row["play_status"] in ("listening", "listened"))
                else ""
            ),
            "last_track": (row["last_track"] or "") if "last_track" in keys else "",
            "position_sec": float(row["position_sec"] or 0.0) if "position_sec" in keys else 0.0,
        }

    def _sync_fts(self, conn: sqlite3.Connection, work_id: int) -> None:
        row = conn.execute(
            "SELECT id, rj_code, title, circle, vas_json, tags_json, series FROM works WHERE id=?",
            (work_id,),
        ).fetchone()
        if not row:
            return
        vas_txt = " ".join(_parse_json_list(row["vas_json"]))
        tags_txt = " ".join(_parse_json_list(row["tags_json"]))
        conn.execute("DELETE FROM works_fts WHERE rowid=?", (work_id,))
        conn.execute(
            "INSERT INTO works_fts(rowid, rj_code, title, circle, vas, tags, series) "
            "VALUES(?, ?, ?, ?, ?, ?, ?)",
            (
                work_id,
                row["rj_code"],
                row["title"],
                row["circle"],
                vas_txt,
                tags_txt,
                row["series"],
            ),
        )

    def get_scan_fingerprints(self) -> dict[str, tuple[str, float, str]]:
        """Return {rj_code: (dir_path, dir_mtime, cover_path)} for incremental scan skip."""
        with self._borrow() as conn:
            rows = conn.execute(
                "SELECT rj_code, dir_path, dir_mtime, cover_path FROM works"
            ).fetchall()
            return {
                r["rj_code"]: (
                    str(r["dir_path"] or ""),
                    float(r["dir_mtime"] or 0.0),
                    str(r["cover_path"] or ""),
                )
                for r in rows
            }

    def upsert_scanned_work(self, w: dict[str, Any]) -> tuple[int, bool]:
        ts = now_iso()
        dir_mtime = float(w.get("dir_mtime", 0.0) or 0.0)
        with self._write_lock, self._borrow() as conn:
            conn.execute("BEGIN")
            try:
                existing = conn.execute(
                    """
                    SELECT id, scraped, title, circle, dir_path, duration_sec,
                           track_count, image_count, video_count, subtitle_count,
                           has_subtitle, cover_path, dir_mtime
                    FROM works WHERE rj_code=?
                    """,
                    (w["rj_code"],),
                ).fetchone()
                if existing:
                    wid = int(existing["id"])
                    keep_cover = existing["cover_path"]
                    if not keep_cover or not os.path.isfile(keep_cover):
                        keep_cover = w.get("cover_path", "")
                    new_dur = int(w.get("duration_sec", 0))
                    new_trk = int(w.get("track_count", 0))
                    new_img = int(w.get("image_count", 0))
                    new_vid = int(w.get("video_count", 0))
                    new_sub = int(w.get("subtitle_count", 0))
                    new_has_sub = 1 if w.get("has_subtitle") else 0

                    if existing["scraped"]:
                        unchanged = (
                            existing["dir_path"] == w["dir_path"]
                            and int(existing["duration_sec"]) == new_dur
                            and int(existing["track_count"]) == new_trk
                            and int(existing["image_count"]) == new_img
                            and int(existing["video_count"]) == new_vid
                            and int(existing["subtitle_count"]) == new_sub
                            and int(existing["has_subtitle"]) == new_has_sub
                            and (existing["cover_path"] or "") == (keep_cover or "")
                        )
                        if unchanged:
                            if abs(float(existing["dir_mtime"] or 0.0) - dir_mtime) > 1e-3:
                                conn.execute(
                                    "UPDATE works SET dir_mtime=? WHERE id=?",
                                    (dir_mtime, wid),
                                )
                            conn.execute("COMMIT")
                            return wid, False
                        conn.execute(
                            """
                            UPDATE works SET
                                dir_path=?, duration_sec=?, track_count=?, image_count=?,
                                video_count=?, subtitle_count=?, has_subtitle=?,
                                cover_path=?, dir_mtime=?, updated_at=?
                            WHERE id=?
                            """,
                            (
                                w["dir_path"],
                                new_dur,
                                new_trk,
                                new_img,
                                new_vid,
                                new_sub,
                                new_has_sub,
                                keep_cover,
                                dir_mtime,
                                ts,
                                wid,
                            ),
                        )
                    else:
                        circle = existing["circle"] or w.get("circle", "")
                        unchanged = (
                            existing["title"] == w["title"]
                            and existing["circle"] == circle
                            and existing["dir_path"] == w["dir_path"]
                            and int(existing["duration_sec"]) == new_dur
                            and int(existing["track_count"]) == new_trk
                            and int(existing["image_count"]) == new_img
                            and int(existing["video_count"]) == new_vid
                            and int(existing["subtitle_count"]) == new_sub
                            and int(existing["has_subtitle"]) == new_has_sub
                            and (existing["cover_path"] or "") == (keep_cover or "")
                        )
                        if unchanged:
                            if abs(float(existing["dir_mtime"] or 0.0) - dir_mtime) > 1e-3:
                                conn.execute(
                                    "UPDATE works SET dir_mtime=? WHERE id=?",
                                    (dir_mtime, wid),
                                )
                            conn.execute("COMMIT")
                            return wid, False
                        conn.execute(
                            """
                            UPDATE works SET
                                title=?, circle=?, dir_path=?, duration_sec=?,
                                track_count=?, image_count=?, video_count=?,
                                subtitle_count=?, has_subtitle=?, cover_path=?, dir_mtime=?, updated_at=?
                            WHERE id=?
                            """,
                            (
                                w["title"],
                                circle,
                                w["dir_path"],
                                new_dur,
                                new_trk,
                                new_img,
                                new_vid,
                                new_sub,
                                new_has_sub,
                                keep_cover,
                                dir_mtime,
                                ts,
                                wid,
                            ),
                        )
                    self._sync_fts(conn, wid)
                    conn.execute("COMMIT")
                    return wid, False

                cur = conn.execute(
                    """
                    INSERT INTO works(
                        rj_code, title, circle, vas_json, tags_json, series, release_date,
                        duration_sec, track_count, image_count, video_count, subtitle_count,
                        dir_path, cover_path, has_subtitle, scraped, dir_mtime, created_at, updated_at
                    ) VALUES(?, ?, ?, '[]', '[]', '', '', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
                    """,
                    (
                        w["rj_code"],
                        w["title"],
                        w.get("circle", ""),
                        int(w.get("duration_sec", 0)),
                        int(w.get("track_count", 0)),
                        int(w.get("image_count", 0)),
                        int(w.get("video_count", 0)),
                        int(w.get("subtitle_count", 0)),
                        w["dir_path"],
                        w.get("cover_path", ""),
                        1 if w.get("has_subtitle") else 0,
                        dir_mtime,
                        ts,
                        ts,
                    ),
                )
                wid = int(cur.lastrowid)
                self._sync_fts(conn, wid)
                conn.execute("COMMIT")
                return wid, True
            except Exception:
                conn.execute("ROLLBACK")
                raise

    def prune_missing_works(self, valid_rjs: set[str]) -> int:
        with self._write_lock, self._borrow() as conn:
            rows = conn.execute("SELECT id, rj_code, cover_path FROM works").fetchall()
            to_del = [r for r in rows if r["rj_code"] not in valid_rjs]
            if not to_del:
                return 0
            conn.execute("BEGIN")
            try:
                for r in to_del:
                    wid = int(r["id"])
                    conn.execute("DELETE FROM works_fts WHERE rowid=?", (wid,))
                    conn.execute("DELETE FROM works WHERE id=?", (wid,))
                remaining_covers = {
                    os.path.realpath(r["cover_path"])
                    for r in conn.execute("SELECT cover_path FROM works WHERE cover_path != ''").fetchall()
                    if r["cover_path"]
                }
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise

        # Clean up orphaned downloaded cover files inside data_dir/covers
        covers_root = os.path.realpath(os.path.join(self.data_dir, "covers"))
        for r in to_del:
            cp = str(r["cover_path"] or "")
            if not cp:
                continue
            try:
                real_cp = os.path.realpath(cp)
                if (
                    real_cp.startswith(covers_root + os.sep)
                    and real_cp not in remaining_covers
                    and os.path.isfile(real_cp)
                ):
                    os.remove(real_cp)
            except OSError:
                pass
        return len(to_del)

    def update_work_metadata(
        self,
        work_id: int,
        title: str,
        circle: str,
        vas: list[str],
        tags: list[str],
        series: str,
        release_date: str,
        cover_path: str = "",
        mark_scraped: bool = False,
        age_rating: Optional[str] = None,
    ) -> None:
        with self._write_lock, self._borrow() as conn:
            cur_row = conn.execute(
                "SELECT title, cover_path, scraped, age_rating FROM works WHERE id=?", (work_id,)
            ).fetchone()
            if not cur_row:
                raise ValueError("作品不存在")
            final_title = title.strip() or cur_row["title"]
            final_cover = cover_path.strip() or cur_row["cover_path"]
            final_scraped = 1 if (mark_scraped or cur_row["scraped"]) else 0
            if age_rating is None:
                final_age = cur_row["age_rating"]
            else:
                final_age = str(age_rating).strip().lower()
                if final_age not in ("", "all_ages", "r15", "r18"):
                    raise ValueError("年龄分级仅支持 all_ages / r15 / r18")
            vas_json = json.dumps(_clean_str_list(vas), ensure_ascii=False)
            tags_json = json.dumps(_clean_str_list(tags), ensure_ascii=False)
            conn.execute("BEGIN")
            try:
                conn.execute(
                    """
                    UPDATE works SET
                        title=?, circle=?, vas_json=?, tags_json=?, series=?,
                        release_date=?, cover_path=?, age_rating=?, scraped=?, updated_at=?
                    WHERE id=?
                    """,
                    (
                        final_title,
                        circle.strip(),
                        vas_json,
                        tags_json,
                        series.strip(),
                        release_date.strip(),
                        final_cover,
                        final_age,
                        final_scraped,
                        now_iso(),
                        work_id,
                    ),
                )
                self._sync_fts(conn, work_id)
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise

    def list_unscraped_works(self, include_missing_rating: bool = True, force_all: bool = False) -> list[dict[str, Any]]:
        code_filter = "(rj_code LIKE 'RJ%' OR rj_code LIKE 'VJ%' OR rj_code LIKE 'BJ%')"
        if force_all:
            cond = code_filter
        elif include_missing_rating:
            cond = f"(scraped=0 OR age_rating='') AND {code_filter}"
        else:
            cond = f"scraped=0 AND {code_filter}"
        with self._borrow() as conn:
            rows = conn.execute(
                f"SELECT * FROM works WHERE {cond} ORDER BY scraped ASC, id DESC"
            ).fetchall()
            return [self._row_to_work(r) for r in rows]

    def get_work_by_id(self, work_id: int, user_id: int) -> Optional[dict[str, Any]]:
        with self._borrow() as conn:
            row = conn.execute(
                """
                SELECT w.*,
                       COALESCE(s.favorite, 0) AS favorite,
                       COALESCE(s.play_status, '') AS play_status,
                       COALESCE(s.last_track, '') AS last_track,
                       COALESCE(s.position_sec, 0) AS position_sec
                FROM works w
                LEFT JOIN user_work_state s ON s.work_id = w.id AND s.user_id = ?
                WHERE w.id = ?
                """,
                (user_id, work_id),
            ).fetchone()
            return self._row_to_work(row) if row else None

    def get_work_by_rj(self, rj_code: str, user_id: int = 0) -> Optional[dict[str, Any]]:
        with self._borrow() as conn:
            row = conn.execute(
                """
                SELECT w.*,
                       COALESCE(s.favorite, 0) AS favorite,
                       COALESCE(s.play_status, '') AS play_status,
                       COALESCE(s.last_track, '') AS last_track,
                       COALESCE(s.position_sec, 0) AS position_sec
                FROM works w
                LEFT JOIN user_work_state s ON s.work_id = w.id AND s.user_id = ?
                WHERE w.rj_code = ? COLLATE NOCASE
                """,
                (user_id, rj_code.strip()),
            ).fetchone()
            return self._row_to_work(row) if row else None

    def list_works(
        self,
        user_id: int,
        query: str = "",
        circle: str = "",
        va: str = "",
        tag: str = "",
        favorite_only: bool = False,
        play_status: str = "",
        hide_played: bool = False,
        subtitle_only: bool = False,
        age_rating: str = "",
        playlist_id: int = 0,
        sort: str = "",
        page: int = 1,
        page_size: int = 36,
    ) -> tuple[list[dict[str, Any]], int]:
        page = max(1, page)
        page_size = max(1, min(page_size or 36, 120))
        offset = (page - 1) * page_size

        joins = [
            "LEFT JOIN user_work_state s ON s.work_id = w.id AND s.user_id = ?",
        ]
        join_args: list[Any] = [user_id]
        where: list[str] = []
        where_args: list[Any] = []

        if playlist_id > 0:
            joins.append(
                "INNER JOIN playlist_items pi ON pi.work_id = w.id AND pi.playlist_id = ? "
                "INNER JOIN playlists p ON p.id = pi.playlist_id AND p.user_id = ?"
            )
            join_args.extend([playlist_id, user_id])

        q = query.strip()
        if q:
            fts_q = _build_fts_query(q)
            if fts_q:
                where.append(
                    "w.id IN (SELECT rowid FROM works_fts WHERE works_fts MATCH ?)"
                )
                where_args.append(fts_q)

        if circle.strip():
            where.append("w.circle = ?")
            where_args.append(circle.strip())
        if va.strip():
            where.append(
                "EXISTS (SELECT 1 FROM json_each(w.vas_json) WHERE value = ?)"
            )
            where_args.append(va.strip())
        if tag.strip():
            where.append(
                "EXISTS (SELECT 1 FROM json_each(w.tags_json) WHERE value = ?)"
            )
            where_args.append(tag.strip())
        if favorite_only:
            where.append("COALESCE(s.favorite, 0) = 1")
        if play_status.strip():
            where.append("COALESCE(s.play_status, '') = ?")
            where_args.append(play_status.strip())
        if hide_played:
            where.append("COALESCE(s.play_status, '') NOT IN ('listening', 'listened')")
        if subtitle_only:
            where.append("w.has_subtitle = 1")
        ar = age_rating.strip().lower()
        if ar in ("r18", "r15", "all_ages"):
            where.append("w.age_rating = ?")
            where_args.append(ar)

        order_map = {
            "release": "CASE WHEN w.release_date='' THEN 1 ELSE 0 END, w.release_date DESC, w.id DESC",
            "release_desc": "CASE WHEN w.release_date='' THEN 1 ELSE 0 END, w.release_date DESC, w.id DESC",
            "release_asc": "CASE WHEN w.release_date='' THEN 1 ELSE 0 END, w.release_date ASC, w.id ASC",
            "newest": "w.created_at DESC, w.id DESC",
            "oldest": "w.created_at ASC, w.id ASC",
            "recent_play": "CASE WHEN COALESCE(s.updated_at,'')='' THEN 1 ELSE 0 END, s.updated_at DESC, w.id DESC",
            "rj_desc": "LENGTH(w.rj_code) DESC, w.rj_code DESC",
            "rj_asc": "LENGTH(w.rj_code) ASC, w.rj_code ASC",
            "duration": "w.duration_sec DESC, w.id DESC",
            "duration_desc": "w.duration_sec DESC, w.id DESC",
            "duration_asc": "CASE WHEN w.duration_sec=0 THEN 1 ELSE 0 END, w.duration_sec ASC, w.id ASC",
            "random": "RANDOM()",
        }
        order_sql = order_map.get(sort.strip(), order_map["release"])

        join_sql = " ".join(joins)
        where_sql = (" WHERE " + " AND ".join(where)) if where else ""
        base_args = join_args + where_args

        with self._borrow() as conn:
            def run_query(w_sql: str, args_in: list[Any]) -> tuple[list[dict[str, Any]], int]:
                cnt = conn.execute(
                    f"SELECT COUNT(*) AS c FROM works w {join_sql}{w_sql}", args_in
                ).fetchone()
                total = int(cnt["c"]) if cnt else 0
                rows = conn.execute(
                    f"""
                    SELECT w.*,
                           COALESCE(s.favorite, 0) AS favorite,
                           COALESCE(s.play_status, '') AS play_status,
                           COALESCE(s.last_track, '') AS last_track,
                           COALESCE(s.position_sec, 0) AS position_sec
                    FROM works w
                    {join_sql}
                    {w_sql}
                    ORDER BY {order_sql}
                    LIMIT ? OFFSET ?
                    """,
                    args_in + [page_size, offset],
                ).fetchall()
                return [self._row_to_work(r) for r in rows], total

            try:
                return run_query(where_sql, base_args)
            except sqlite3.OperationalError:
                # Fallback to LIKE if FTS5 query syntax hits an unusual edge case
                if q and where and where[0].startswith("w.id IN (SELECT rowid FROM works_fts"):
                    like = f"%{q}%"
                    where[0] = (
                        "(w.rj_code LIKE ? OR w.title LIKE ? OR w.circle LIKE ? "
                        "OR w.vas_json LIKE ? OR w.tags_json LIKE ? OR w.series LIKE ?)"
                    )
                    where_args = [like, like, like, like, like, like] + where_args[1:]
                    where_sql = " WHERE " + " AND ".join(where)
                    return run_query(where_sql, join_args + where_args)
                raise

    def upsert_user_work_state(
        self,
        user_id: int,
        work_id: int,
        favorite: Optional[bool] = None,
        play_status: Optional[str] = None,
        last_track: Optional[str] = None,
        position_sec: Optional[float] = None,
    ) -> None:
        validated_pos: Optional[float] = None
        if position_sec is not None:
            if isinstance(position_sec, bool):
                raise ValueError("position_sec 必须为非负有限数值")
            try:
                pos_val = float(position_sec)
            except (TypeError, ValueError):
                raise ValueError("position_sec 必须为非负有限数值")
            if not math.isfinite(pos_val) or pos_val < 0:
                raise ValueError("position_sec 必须为非负有限数值")
            validated_pos = pos_val

        with self._write_lock, self._borrow() as conn:
            cur = conn.execute(
                "SELECT favorite, play_status, last_track, position_sec, updated_at "
                "FROM user_work_state WHERE user_id=? AND work_id=?",
                (user_id, work_id),
            ).fetchone()
            fav = bool(cur["favorite"]) if cur else False
            ps = (cur["play_status"] or "") if cur else ""
            lt = (cur["last_track"] or "") if cur else ""
            pos = float(cur["position_sec"] or 0.0) if cur else 0.0
            old_updated = (cur["updated_at"] or "") if cur else ""

            if favorite is not None:
                if isinstance(favorite, bool):
                    fav = favorite
                elif isinstance(favorite, int) and favorite in (0, 1):
                    fav = bool(favorite)
                else:
                    raise ValueError("favorite 必须为布尔值")
            if play_status is not None:
                cand_ps = str(play_status).strip()
                if cand_ps not in ("", "listening", "listened"):
                    raise ValueError("无效的收听状态")
                ps = cand_ps
            if last_track is not None:
                lt = str(last_track)
            if validated_pos is not None:
                pos = validated_pos

            # updated_at drives "最近播放" ordering; favorite-only toggles must keep
            # the existing playback timestamp, while playback edits refresh it.
            playback_touched = (
                play_status is not None
                or last_track is not None
                or position_sec is not None
            )
            if playback_touched:
                has_play_activity = bool(ps) or bool(lt) or pos > 0
                updated_at = now_iso() if has_play_activity else ""
            else:
                updated_at = old_updated

            try:
                conn.execute(
                    """
                    INSERT INTO user_work_state(user_id, work_id, favorite, play_status, last_track, position_sec, updated_at)
                    VALUES(?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(user_id, work_id) DO UPDATE SET
                        favorite=excluded.favorite,
                        play_status=excluded.play_status,
                        last_track=excluded.last_track,
                        position_sec=excluded.position_sec,
                        updated_at=excluded.updated_at
                    """,
                    (user_id, work_id, 1 if fav else 0, ps, lt, pos, updated_at),
                )
            except sqlite3.IntegrityError:
                raise NotFoundError("作品不存在")

    def get_stats(self, user_id: int) -> dict[str, int]:
        with self._borrow() as conn:
            r = conn.execute(
                """
                SELECT
                    COUNT(*) AS works,
                    COALESCE(SUM(CASE WHEN scraped=1 THEN 1 ELSE 0 END), 0) AS scraped,
                    COALESCE(SUM(CASE WHEN has_subtitle=1 THEN 1 ELSE 0 END), 0) AS subtitled,
                    COALESCE(SUM(track_count), 0) AS tracks,
                    COALESCE(SUM(image_count), 0) AS images
                FROM works
                """
            ).fetchone()
            favs = 0
            if user_id > 0:
                fr = conn.execute(
                    "SELECT COUNT(*) AS c FROM user_work_state WHERE user_id=? AND favorite=1",
                    (user_id,),
                ).fetchone()
                favs = int(fr["c"]) if fr else 0
            return {
                "works": int(r["works"]) if r else 0,
                "scraped": int(r["scraped"]) if r else 0,
                "subtitled": int(r["subtitled"]) if r else 0,
                "tracks": int(r["tracks"]) if r else 0,
                "images": int(r["images"]) if r else 0,
                "favorites": favs,
            }

    def get_facets(
        self,
        user_id: int = 0,
        query: str = "",
        circle: str = "",
        va: str = "",
        tag: str = "",
        favorite_only: bool = False,
        play_status: str = "",
        hide_played: bool = False,
        subtitle_only: bool = False,
        age_rating: str = "",
        playlist_id: int = 0,
    ) -> dict[str, list[dict[str, Any]]]:
        joins = [
            "LEFT JOIN user_work_state s ON s.work_id = w.id AND s.user_id = ?",
        ]
        join_args: list[Any] = [user_id]
        where: list[str] = []
        where_args: list[Any] = []

        if playlist_id > 0:
            joins.append(
                "INNER JOIN playlist_items pi ON pi.work_id = w.id AND pi.playlist_id = ? "
                "INNER JOIN playlists p ON p.id = pi.playlist_id AND p.user_id = ?"
            )
            join_args.extend([playlist_id, user_id])

        q = query.strip()
        if q:
            fts_q = _build_fts_query(q)
            if fts_q:
                where.append(
                    "w.id IN (SELECT rowid FROM works_fts WHERE works_fts MATCH ?)"
                )
                where_args.append(fts_q)

        if favorite_only:
            where.append("COALESCE(s.favorite, 0) = 1")
        if play_status.strip():
            where.append("COALESCE(s.play_status, '') = ?")
            where_args.append(play_status.strip())
        if hide_played:
            where.append("COALESCE(s.play_status, '') NOT IN ('listening', 'listened')")
        if subtitle_only:
            where.append("w.has_subtitle = 1")

        join_sql = " ".join(joins)
        where_sql = (" WHERE " + " AND ".join(where)) if where else ""
        base_args = join_args + where_args

        with self._borrow() as conn:
            def fetch_rows(w_sql: str, args_in: list[Any]) -> list[sqlite3.Row]:
                return conn.execute(
                    f"SELECT w.circle, w.vas_json, w.tags_json, w.age_rating FROM works w {join_sql}{w_sql}",
                    args_in,
                ).fetchall()

            try:
                rows = fetch_rows(where_sql, base_args)
            except sqlite3.OperationalError:
                if q and where and where[0].startswith("w.id IN (SELECT rowid FROM works_fts"):
                    like = f"%{q}%"
                    where[0] = (
                        "(w.rj_code LIKE ? OR w.title LIKE ? OR w.circle LIKE ? "
                        "OR w.vas_json LIKE ? OR w.tags_json LIKE ? OR w.series LIKE ?)"
                    )
                    where_args = [like, like, like, like, like, like] + where_args[1:]
                    where_sql = " WHERE " + " AND ".join(where)
                    rows = fetch_rows(where_sql, join_args + where_args)
                else:
                    raise

        circle_f = circle.strip()
        va_f = va.strip()
        tag_f = tag.strip()
        ar_f = age_rating.strip().lower()
        if ar_f not in ("all_ages", "r15", "r18"):
            ar_f = ""

        circle_counts: dict[str, int] = {}
        va_counts: dict[str, int] = {}
        tag_counts: dict[str, int] = {}
        age_counts: dict[str, int] = {"all_ages": 0, "r15": 0, "r18": 0}

        for r in rows:
            c = str(r["circle"] or "")
            vas_list = _parse_json_list(r["vas_json"])
            tags_list = _parse_json_list(r["tags_json"])
            ar = str(r["age_rating"] or "").strip().lower()

            m_circle = (not circle_f) or (c == circle_f)
            m_va = (not va_f) or (va_f in vas_list)
            m_tag = (not tag_f) or (tag_f in tags_list)
            m_ar = (not ar_f) or (ar == ar_f)

            if m_va and m_tag and m_ar and c:
                circle_counts[c] = circle_counts.get(c, 0) + 1
            if m_circle and m_tag and m_ar:
                for v in vas_list:
                    va_counts[v] = va_counts.get(v, 0) + 1
            if m_circle and m_va and m_ar:
                for t in tags_list:
                    tag_counts[t] = tag_counts.get(t, 0) + 1
            if m_circle and m_va and m_tag and ar in age_counts:
                age_counts[ar] += 1

        def top_items(counts: dict[str, int], selected: str, limit: int = 120) -> list[dict[str, Any]]:
            ordered = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
            sliced = ordered[:limit]
            if selected and selected in counts and all(k != selected for k, _ in sliced):
                sliced.append((selected, counts[selected]))
            return [{"name": k, "count": v} for k, v in sliced]

        return {
            "circles": top_items(circle_counts, circle_f),
            "vas": top_items(va_counts, va_f),
            "tags": top_items(tag_counts, tag_f),
            "age_ratings": [
                {"name": "all_ages", "count": age_counts["all_ages"]},
                {"name": "r15", "count": age_counts["r15"]},
                {"name": "r18", "count": age_counts["r18"]},
            ],
        }

    # ==================== Playlists ====================

    def list_playlists(self, user_id: int) -> list[dict[str, Any]]:
        with self._borrow() as conn:
            rows = conn.execute(
                """
                SELECT p.id, p.user_id, p.name, p.created_at, COUNT(pi.work_id) AS work_count
                FROM playlists p
                LEFT JOIN playlist_items pi ON pi.playlist_id = p.id
                WHERE p.user_id = ?
                GROUP BY p.id
                ORDER BY p.id DESC
                """,
                (user_id,),
            ).fetchall()
            return [
                {
                    "id": int(r["id"]),
                    "user_id": int(r["user_id"]),
                    "name": r["name"],
                    "work_count": int(r["work_count"]),
                    "created_at": r["created_at"],
                }
                for r in rows
            ]

    def create_playlist(self, user_id: int, name: str) -> dict[str, Any]:
        clean = name.strip()
        if not clean or len(clean) > 64:
            raise ValueError("歌单名称长度需在 1~64 字之间")
        ts = now_iso()
        with self._write_lock, self._borrow() as conn:
            cur = conn.execute(
                "INSERT INTO playlists(user_id, name, created_at) VALUES(?, ?, ?)",
                (user_id, clean, ts),
            )
            pid = int(cur.lastrowid)
        return {
            "id": pid,
            "user_id": user_id,
            "name": clean,
            "work_count": 0,
            "created_at": ts,
        }

    def rename_playlist(self, user_id: int, playlist_id: int, name: str) -> dict[str, Any]:
        clean = name.strip()
        if not clean or len(clean) > 64:
            raise ValueError("歌单名称长度需在 1~64 字之间")
        with self._write_lock, self._borrow() as conn:
            cur = conn.execute(
                "UPDATE playlists SET name=? WHERE id=? AND user_id=?",
                (clean, playlist_id, user_id),
            )
            if cur.rowcount == 0:
                raise NotFoundError("歌单不存在或无权限")
            row = conn.execute(
                """
                SELECT p.id, p.user_id, p.name, p.created_at, COUNT(pi.work_id) AS work_count
                FROM playlists p
                LEFT JOIN playlist_items pi ON pi.playlist_id = p.id
                WHERE p.id = ? AND p.user_id = ?
                GROUP BY p.id
                """,
                (playlist_id, user_id),
            ).fetchone()
            assert row is not None
            return {
                "id": int(row["id"]),
                "user_id": int(row["user_id"]),
                "name": row["name"],
                "work_count": int(row["work_count"]),
                "created_at": row["created_at"],
            }

    def delete_playlist(self, user_id: int, playlist_id: int) -> None:
        with self._write_lock, self._borrow() as conn:
            cur = conn.execute(
                "DELETE FROM playlists WHERE id=? AND user_id=?",
                (playlist_id, user_id),
            )
            if cur.rowcount == 0:
                raise NotFoundError("歌单不存在或无权限")

    def add_playlist_work(self, user_id: int, playlist_id: int, work_id: int) -> None:
        with self._write_lock, self._borrow() as conn:
            own = conn.execute(
                "SELECT id FROM playlists WHERE id=? AND user_id=?",
                (playlist_id, user_id),
            ).fetchone()
            if not own:
                raise NotFoundError("歌单不存在或无权限")
            try:
                conn.execute(
                    "INSERT OR IGNORE INTO playlist_items(playlist_id, work_id, added_at) VALUES(?, ?, ?)",
                    (playlist_id, work_id, now_iso()),
                )
            except sqlite3.IntegrityError:
                raise NotFoundError("作品不存在")

    def remove_playlist_work(self, user_id: int, playlist_id: int, work_id: int) -> None:
        with self._write_lock, self._borrow() as conn:
            own = conn.execute(
                "SELECT id FROM playlists WHERE id=? AND user_id=?",
                (playlist_id, user_id),
            ).fetchone()
            if not own:
                raise NotFoundError("歌单不存在或无权限")
            conn.execute(
                "DELETE FROM playlist_items WHERE playlist_id=? AND work_id=?",
                (playlist_id, work_id),
            )

    def get_work_playlist_ids(self, user_id: int, work_id: int) -> list[int]:
        with self._borrow() as conn:
            rows = conn.execute(
                """
                SELECT pi.playlist_id
                FROM playlist_items pi
                INNER JOIN playlists p ON p.id = pi.playlist_id
                WHERE p.user_id = ? AND pi.work_id = ?
                ORDER BY pi.playlist_id ASC
                """,
                (user_id, work_id),
            ).fetchall()
            return [int(r["playlist_id"]) for r in rows]
