"""HTTP/1.1 multi-threaded REST & Range 206 media streaming server for VOICE HUB."""

from __future__ import annotations

import json
import math
import mimetypes
import os
import shutil
import sqlite3
import subprocess
import threading
from email.utils import formatdate
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Optional
from urllib.parse import parse_qs, quote, unquote, urlsplit

from . import audio_probe, ntfy
from .auth import AuthService, hash_password, verify_password
from .db import NotFoundError, Store, now_iso
from .scanner import ScanManager, build_work_media
from .thumbs import ThumbnailCache

mimetypes.add_type("audio/flac", ".flac")
mimetypes.add_type("audio/mp4", ".m4a")
mimetypes.add_type("audio/ogg", ".ogg")
mimetypes.add_type("audio/opus", ".opus")
mimetypes.add_type("audio/wav", ".wav")
mimetypes.add_type("text/vtt; charset=utf-8", ".vtt")
mimetypes.add_type("text/plain; charset=utf-8", ".lrc")
mimetypes.add_type("text/plain; charset=utf-8", ".srt")
mimetypes.add_type("image/webp", ".webp")
mimetypes.add_type("image/avif", ".avif")

_CHUNK_SIZE = 64 * 1024
_MAX_JSON_BODY = 2 * 1024 * 1024


def safe_join(root: str, rel: str) -> Optional[str]:
    if "\x00" in root or "\x00" in rel:
        return None
    try:
        abs_root = os.path.realpath(root)
        rel_clean = rel.lstrip("/\\")
        target = os.path.realpath(os.path.join(abs_root, rel_clean))
    except (ValueError, OSError):
        return None
    if target == abs_root or target.startswith(abs_root + os.sep):
        return target
    return None


def _path_within(root: str, path: str) -> bool:
    try:
        real_root = os.path.realpath(root)
        real_path = os.path.realpath(path)
        return os.path.commonpath((real_root, real_path)) == real_root
    except (OSError, ValueError):
        return False


def _parse_int(raw: str, default: int = 0) -> int:
    try:
        value = int(raw.strip())
    except Exception:
        return default
    # Reject values beyond SQLite's signed 64-bit INTEGER range so malformed IDs/pages never raise OverflowError.
    if abs(value) > 9223372036854775807:
        return default
    return value


def _parse_bool_strict(value: Any, field: str) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, int) and value in (0, 1):
        return bool(value)
    raise ValueError(f"{field} 必须为布尔值")


def _parse_range_header(hdr: str, total_size: int) -> Optional[tuple[int, int]]:
    """Parse single RFC 7233 byte range. Returns (start, end) inclusive, or None if invalid."""
    if not hdr or not hdr.lower().startswith("bytes="):
        return None
    spec = hdr[6:].strip().split(",", 1)[0].strip()
    if "-" not in spec:
        return None
    start_s, end_s = spec.split("-", 1)
    start_s, end_s = start_s.strip(), end_s.strip()
    if total_size <= 0:
        return None
    try:
        if not start_s:
            suffix = int(end_s)
            if suffix <= 0:
                return None
            start = max(0, total_size - suffix)
            end = total_size - 1
        else:
            start = int(start_s)
            end = int(end_s) if end_s else total_size - 1
    except ValueError:
        return None
    if start < 0 or start >= total_size or end < start:
        return None
    return start, min(end, total_size - 1)


class VoiceHubServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    block_on_close = False

    def __init__(
        self,
        addr: tuple[str, int],
        store: Store,
        auth_svc: AuthService,
        scan_mgr: ScanManager,
        web_dir: str,
    ):
        self.store = store
        self.auth_svc = auth_svc
        self.scan_mgr = scan_mgr
        self.web_dir = web_dir
        self.has_ffmpeg = shutil.which("ffmpeg") is not None
        cache_limit_mb = int(store.get_settings().get("cache_limit_mb", 512))
        self.thumb_cache = ThumbnailCache(
            os.path.join(store.data_dir, "thumbs"),
            max_bytes=cache_limit_mb * 1024 * 1024,
        )
        self._audio_sem = threading.Semaphore(4)
        self._video_sem = threading.Semaphore(2)
        super().__init__(addr, VoiceHubHandler)


class VoiceHubHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 60
    server: VoiceHubServer

    def log_message(self, format: str, *args: Any) -> None:
        return  # Keep container stdout clean

    # ==================== Response Helpers ====================

    def _unread_body(self) -> bool:
        """True when this request may still have unread body bytes (oversized body, chunked, non-JSON routes)."""
        if self.headers.get("Transfer-Encoding"):
            return True
        clen = _parse_int(self.headers.get("Content-Length", "0"), 0)
        return clen > 0 and not getattr(self, "_body_consumed", False)

    def _send_json(
        self,
        status: int,
        obj: Any,
        extra_headers: Optional[list[tuple[str, str]]] = None,
    ) -> None:
        body = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        unread_body = self._unread_body()
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            if unread_body:
                self.send_header("Connection", "close")
                self.close_connection = True
            if extra_headers:
                for k, v in extra_headers:
                    self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _send_text(self, status: int, text: str) -> None:
        body = text.encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            if self._unread_body():
                self.send_header("Connection", "close")
                self.close_connection = True
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _read_json(self) -> tuple[Optional[dict[str, Any]], Optional[str]]:
        length = _parse_int(self.headers.get("Content-Length", "0"), 0)
        if length <= 0:
            self._body_consumed = True
            return {}, None
        if length > _MAX_JSON_BODY:
            return None, "请求体过大"
        raw = self.rfile.read(length)
        self._body_consumed = True
        try:
            parsed = json.loads(raw.decode("utf-8"))
            if not isinstance(parsed, dict):
                return None, "请求体必须为 JSON 对象"
            return parsed, None
        except Exception:
            return None, "请求格式错误"

    def _serve_file(
        self,
        file_path: str,
        cache_control: str = "no-cache",
        download_name: Optional[str] = None,
    ) -> None:
        try:
            st = os.stat(file_path)
            if not os.path.isfile(file_path):
                self._send_text(404, "not found")
                return
        except OSError:
            self._send_text(404, "not found")
            return

        size = st.st_size
        etag = f'"{st.st_mtime_ns:x}-{size:x}"'
        last_mod = formatdate(st.st_mtime, usegmt=True)
        ct, _ = mimetypes.guess_type(file_path)
        low_path = file_path.lower()
        if low_path.endswith(".mjs"):
            ct = "application/javascript"
        elif low_path.endswith(".wasm"):
            ct = "application/wasm"
        elif not ct:
            ct = "application/octet-stream"
        elif ct.startswith("text/") and "charset=" not in ct:
            ct += "; charset=utf-8"

        if not download_name and self.headers.get("If-None-Match") == etag:
            try:
                self.send_response(304)
                self.send_header("ETag", etag)
                self.send_header("Cache-Control", cache_control)
                self.send_header("Content-Length", "0")
                if self._unread_body():
                    self.send_header("Connection", "close")
                    self.close_connection = True
                self.end_headers()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
            return

        range_hdr = self.headers.get("Range")
        start, end = 0, max(0, size - 1)
        status = 200
        if range_hdr and size > 0:
            parsed = _parse_range_header(range_hdr, size)
            if parsed is None:
                try:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    if self._unread_body():
                        self.send_header("Connection", "close")
                        self.close_connection = True
                    self.end_headers()
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    pass
                return
            start, end = parsed
            status = 206

        length = (end - start + 1) if size > 0 else 0
        try:
            self.send_response(status)
            self.send_header("Content-Type", ct)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("ETag", etag)
            self.send_header("Last-Modified", last_mod)
            self.send_header("Cache-Control", cache_control)
            if download_name:
                self.send_header(
                    "Content-Disposition",
                    f"attachment; filename*=UTF-8''{quote(download_name)}",
                )
            if status == 206:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.send_header("Content-Length", str(length))
            if self._unread_body():
                self.send_header("Connection", "close")
                self.close_connection = True
            self.end_headers()

            if self.command == "HEAD" or length == 0:
                return

            with open(file_path, "rb") as f:
                if start > 0:
                    f.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = f.read(min(_CHUNK_SIZE, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _serve_transcoded_audio(
        self,
        file_path: str,
        bitrate_kbps: int = 128,
        start_sec: float = 0.0,
        codec_fmt: str = "mp3",
    ) -> None:
        if bitrate_kbps not in (96, 128, 192):
            bitrate_kbps = 128
        fmt = "aac" if str(codec_fmt or "").strip().lower() == "aac" else "mp3"
        content_type = "audio/aac" if fmt == "aac" else "audio/mpeg"
        if self.command == "HEAD":
            try:
                self.send_response(200)
                self.send_header("Content-Type", content_type)
                self.send_header("Cache-Control", "no-store")
                self.send_header("Connection", "close")
                self.end_headers()
                self.close_connection = True
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
            return

        safe_start = start_sec if (math.isfinite(start_sec) and start_sec > 0.1) else 0.0
        cmd = ["ffmpeg", "-v", "error"]
        if safe_start > 0:
            cmd += ["-ss", f"{safe_start:.3f}"]
        cmd += ["-i", file_path, "-vn"]
        if fmt == "aac":
            cmd += [
                "-c:a",
                "aac",
                "-b:a",
                f"{bitrate_kbps}k",
                "-f",
                "adts",
                "pipe:1",
            ]
        else:
            cmd += [
                "-c:a",
                "libmp3lame",
                "-b:a",
                f"{bitrate_kbps}k",
                "-f",
                "mp3",
                "pipe:1",
            ]
        if not self.server._audio_sem.acquire(timeout=5):
            self._send_text(503, "transcode busy")
            return
        proc = None
        try:
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
            )
            first_chunk = proc.stdout.read(_CHUNK_SIZE) if proc.stdout is not None else b""
            if not first_chunk:
                self._send_json(500, {"error": "音频转码失败"})
                return
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            chunk = first_chunk
            while chunk:
                self.wfile.write(chunk)
                chunk = proc.stdout.read(_CHUNK_SIZE) if proc.stdout is not None else b""
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass
        finally:
            if proc is not None:
                if proc.stdout is not None:
                    try:
                        proc.stdout.close()
                    except Exception:
                        pass
                if proc.poll() is None:
                    try:
                        proc.terminate()
                    except OSError:
                        pass
                    try:
                        proc.wait(timeout=2)
                    except subprocess.TimeoutExpired:
                        try:
                            proc.kill()
                        except OSError:
                            pass
                        try:
                            proc.wait(timeout=2)
                        except subprocess.TimeoutExpired:
                            pass
                else:
                    try:
                        proc.wait(timeout=1)
                    except Exception:
                        pass
            self.server._audio_sem.release()

    def _serve_transcoded_video(
        self,
        file_path: str,
        quality: str = "720",
        start_sec: float = 0.0,
    ) -> None:
        presets = {
            "480": (480, "25", "1200k", "2400k", "128k"),
            "720": (720, "23", "2500k", "5000k", "128k"),
            "1080": (1080, "22", "4500k", "9000k", "192k"),
        }
        q_key = str(quality or "720").strip().lower().rstrip("p")
        target_h, crf, maxrate, bufsize, ab = presets.get(q_key, presets["720"])

        if self.command == "HEAD":
            try:
                self.send_response(200)
                self.send_header("Content-Type", "video/mp4")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Connection", "close")
                self.end_headers()
                self.close_connection = True
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
            return

        safe_start = start_sec if (math.isfinite(start_sec) and start_sec > 0.1) else 0.0
        cmd = ["ffmpeg", "-v", "error"]
        if safe_start > 0:
            cmd += ["-ss", f"{safe_start:.3f}"]
        cmd += [
            "-i",
            file_path,
            "-vf",
            f"scale=-2:'min({target_h},ih)'",
            "-c:v",
            "libx264",
            "-threads",
            "2",
            "-preset",
            "veryfast",
            "-crf",
            crf,
            "-maxrate",
            maxrate,
            "-bufsize",
            bufsize,
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            ab,
            "-movflags",
            "frag_keyframe+empty_moov+default_base_moof",
            "-f",
            "mp4",
            "pipe:1",
        ]
        if not self.server._video_sem.acquire(timeout=5):
            self._send_text(503, "video transcode busy")
            return
        proc = None
        try:
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
            )
            first_chunk = proc.stdout.read(_CHUNK_SIZE) if proc.stdout is not None else b""
            if not first_chunk:
                self._send_json(500, {"error": "视频转码失败"})
                return
            self.send_response(200)
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            chunk = first_chunk
            while chunk:
                self.wfile.write(chunk)
                chunk = proc.stdout.read(_CHUNK_SIZE) if proc.stdout is not None else b""
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass
        finally:
            if proc is not None:
                if proc.stdout is not None:
                    try:
                        proc.stdout.close()
                    except Exception:
                        pass
                if proc.poll() is None:
                    try:
                        proc.terminate()
                    except OSError:
                        pass
                    try:
                        proc.wait(timeout=2)
                    except subprocess.TimeoutExpired:
                        try:
                            proc.kill()
                        except OSError:
                            pass
                        try:
                            proc.wait(timeout=2)
                        except subprocess.TimeoutExpired:
                            pass
                else:
                    try:
                        proc.wait(timeout=1)
                    except Exception:
                        pass
            self.server._video_sem.release()

    # ==================== Auth Guards ====================

    def _require_user(self) -> Optional[dict[str, Any]]:
        u = self.server.auth_svc.authenticate_request(self.headers, self.path)
        if not u:
            self._send_json(
                401,
                {
                    "error": "请先登录",
                    "auth_required": True,
                    "setup_required": self.server.store.count_users() == 0,
                },
            )
            return None
        return u

    def _require_admin(self) -> Optional[dict[str, Any]]:
        u = self._require_user()
        if not u:
            return None
        if not u["is_admin"]:
            self._send_json(403, {"error": "需要管理员权限"})
            return None
        return u

    def _allow_methods(self, method: str, allowed: tuple[str, ...]) -> bool:
        if method in allowed:
            return True
        self._send_json(405, {"error": "method not allowed"})
        return False

    @staticmethod
    def _public_user(u: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": u["id"],
            "username": u["username"],
            "is_admin": u["is_admin"],
            "created_at": u["created_at"],
            "updated_at": u["updated_at"],
        }

    # ==================== Method Dispatch ====================

    def do_HEAD(self) -> None:
        self._dispatch()

    def do_GET(self) -> None:
        self._dispatch()

    def do_POST(self) -> None:
        self._dispatch()

    def do_PUT(self) -> None:
        self._dispatch()

    def do_DELETE(self) -> None:
        self._dispatch()

    def end_headers(self) -> None:
        self._headers_sent = True
        super().end_headers()

    def _dispatch(self) -> None:
        self._body_consumed = False
        self._headers_sent = False
        parsed = urlsplit(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)
        method = self.command

        try:
            # Public endpoints
            if path == "/api/health":
                if not self._allow_methods(method, ("GET", "HEAD")):
                    return
                st = self.server.store.get_stats(0)
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "app": "VOICE HUB",
                        "engine": "Python 3.12",
                        "setup_required": self.server.store.count_users() == 0,
                        "works": st["works"],
                        "ffmpeg": self.server.has_ffmpeg,
                        "webp_thumbs": self.server.thumb_cache.enabled,
                        "scan_state": self.server.scan_mgr.status()["phase"],
                    },
                )
                return

            if path == "/api/auth/status":
                if not self._allow_methods(method, ("GET", "HEAD")):
                    return
                self._send_json(
                    200,
                    {
                        "setup_required": self.server.store.count_users() == 0,
                        "ffmpeg": self.server.has_ffmpeg,
                    },
                )
                return

            if path == "/api/auth/setup":
                self._handle_setup(method)
                return

            if path == "/api/auth/login":
                self._handle_login(method)
                return
            if path == "/api/auth/logout":
                if method != "POST":
                    self._send_json(405, {"error": "method not allowed"})
                    return
                u = self.server.auth_svc.authenticate_request(self.headers, self.path)
                if u:
                    self.server.store.bump_token_version(u["id"])
                self._send_json(
                    200,
                    {"ok": True},
                    [("Set-Cookie", AuthService.build_clear_cookie())],
                )
                return

            # API routes (authenticated)
            if path.startswith("/api/"):
                self._dispatch_api(method, path, qs)
                return

            # Static WebUI
            if not self._allow_methods(method, ("GET", "HEAD")):
                return
            self._handle_static(path)
        except OverflowError as e:
            if not getattr(self, "_headers_sent", False):
                self._send_json(400, {"error": str(e)})
        except Exception as e:
            if not getattr(self, "_headers_sent", False):
                self._send_json(500, {"error": str(e)})

    def _dispatch_api(
        self, method: str, path: str, qs: dict[str, list[str]]
    ) -> None:
        if path == "/api/auth/me":
            if not self._allow_methods(method, ("GET", "HEAD")):
                return
            u = self._require_user()
            if u:
                self._send_json(
                    200,
                    {
                        "user": self._public_user(u),
                        "token": self.server.auth_svc.sign_token(u),
                        "prefs": self.server.store.get_user_prefs(u["id"]),
                        "ffmpeg": self.server.has_ffmpeg,
                    },
                )
            return

        if path == "/api/auth/prefs":
            u = self._require_user()
            if u:
                if method == "GET":
                    self._send_json(200, {"prefs": self.server.store.get_user_prefs(u["id"])})
                elif method == "PUT":
                    body, err = self._read_json()
                    if err or body is None:
                        self._send_json(400, {"error": err or "请求格式错误"})
                        return
                    prefs_in = body.get("prefs") if isinstance(body.get("prefs"), dict) else body
                    try:
                        saved = self.server.store.save_user_prefs(u["id"], prefs_in)
                    except ValueError as e:
                        self._send_json(400, {"error": str(e)})
                        return
                    self._send_json(200, {"ok": True, "prefs": saved})
                else:
                    self._send_json(405, {"error": "method not allowed"})
            return

        if path == "/api/auth/password":
            u = self._require_user()
            if u:
                self._handle_change_own_password(method, u)
            return

        if path == "/api/auth/username":
            u = self._require_user()
            if u:
                self._handle_change_own_username(method, u)
            return

        if path == "/api/stats":
            if not self._allow_methods(method, ("GET", "HEAD")):
                return
            u = self._require_user()
            if u:
                self._send_json(
                    200,
                    {
                        "stats": self.server.store.get_stats(u["id"]),
                        "scan": self.server.scan_mgr.status(),
                        "ffmpeg": self.server.has_ffmpeg,
                    },
                )
            return

        if path == "/api/facets":
            if not self._allow_methods(method, ("GET", "HEAD")):
                return
            u = self._require_user()
            if u:
                def fq1(key: str) -> str:
                    vals = qs.get(key)
                    return vals[0] if vals else ""

                facets = self.server.store.get_facets(
                    user_id=u["id"],
                    query=fq1("q"),
                    circle=fq1("circle"),
                    va=fq1("va"),
                    tag=fq1("tag"),
                    favorite_only=fq1("favorite") in ("1", "true"),
                    play_status=fq1("status"),
                    hide_played=(
                        fq1("hide_played") in ("1", "true")
                        or fq1("hide_listened") in ("1", "true")
                    ),
                    subtitle_only=fq1("subtitle") in ("1", "true"),
                    age_rating=fq1("age_rating"),
                    playlist_id=_parse_int(fq1("playlist_id"), 0),
                )
                self._send_json(200, facets)
            return

        if path == "/api/works":
            if not self._allow_methods(method, ("GET", "HEAD")):
                return
            u = self._require_user()
            if u:
                self._handle_works_list(u, qs)
            return

        if path.startswith("/api/works/"):
            u = self._require_user()
            if u:
                self._handle_work_subroutes(method, path, u)
            return

        if path == "/api/playlists":
            u = self._require_user()
            if u:
                self._handle_playlists(method, u)
            return

        if path.startswith("/api/playlists/"):
            u = self._require_user()
            if u:
                self._handle_playlist_subroutes(method, path, u)
            return

        if path.startswith("/api/covers/"):
            if not self._allow_methods(method, ("GET", "HEAD")):
                return
            u = self._require_user()
            if u:
                rj = unquote(path[len("/api/covers/") :].strip("/"))
                work = self.server.store.get_work_by_rj(rj, 0)
                if not work or not work["cover_path"]:
                    self._send_text(404, "not found")
                    return
                target = work["cover_path"]
                covers_root = os.path.join(self.server.store.data_dir, "covers")
                if not (
                    _path_within(work["dir_path"], target)
                    or _path_within(covers_root, target)
                ):
                    self._send_text(403, "forbidden")
                    return
                target = os.path.realpath(target)
                cc = "public, max-age=3600, must-revalidate"
                if qs.get("thumb") == ["1"]:
                    w = _parse_int((qs.get("w") or ["480"])[0], 480)
                    thumb_path = self.server.thumb_cache.get_or_create(target, max_w=w)
                    if thumb_path:
                        target = thumb_path
                        cc = "public, max-age=86400, must-revalidate"
                self._serve_file(target, cache_control=cc)
            return

        if path.startswith("/api/media/"):
            u = self._require_user()
            if u:
                if method not in ("GET", "HEAD"):
                    self._send_json(405, {"error": "method not allowed"})
                    return
                self._handle_media(path, qs)
            return

        # Admin endpoints
        if path == "/api/admin/users":
            u = self._require_admin()
            if u:
                self._handle_admin_users(method)
            return

        if path.startswith("/api/admin/users/"):
            u = self._require_admin()
            if u:
                self._handle_admin_user_by_id(method, path, u)
            return

        if path == "/api/admin/settings":
            u = self._require_admin()
            if u:
                self._handle_admin_settings(method)
            return

        if path == "/api/admin/scan":
            u = self._require_admin()
            if u:
                if method != "POST":
                    self._send_json(405, {"error": "method not allowed"})
                    return
                body, err = self._read_json()
                if err or body is None:
                    self._send_json(400, {"error": err or "请求格式错误"})
                    return
                b = body
                scrape_missing = bool(b.get("scrape_missing", False))
                force_full = bool(b.get("force_full", False))
                started = self.server.scan_mgr.start_scan(scrape_missing, force_full=force_full)
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "started": started,
                        "status": self.server.scan_mgr.status(),
                    },
                )
            return

        if path == "/api/admin/cache":
            u = self._require_admin()
            if u:
                if method == "GET":
                    th = self.server.thumb_cache.stats()
                    covers_dir = os.path.join(self.server.store.data_dir, "covers")
                    c_files = 0
                    c_bytes = 0
                    if os.path.isdir(covers_dir):
                        for fn in os.listdir(covers_dir):
                            fp = os.path.join(covers_dir, fn)
                            if os.path.isfile(fp):
                                try:
                                    c_bytes += os.path.getsize(fp)
                                    c_files += 1
                                except OSError:
                                    pass
                    self._send_json(
                        200,
                        {
                            "thumbs_files": th["files"],
                            "thumbs_bytes": th["bytes"],
                            "covers_files": c_files,
                            "covers_bytes": c_bytes,
                        },
                    )
                    return
                if method == "DELETE":
                    res = self.server.thumb_cache.clear()
                    self._send_json(200, {"ok": True, **res})
                    return
                self._send_json(405, {"error": "method not allowed"})
            return

        if path == "/api/admin/scan/status":
            if not self._allow_methods(method, ("GET", "HEAD")):
                return
            u = self._require_admin()
            if u:
                self._send_json(200, {"status": self.server.scan_mgr.status()})
            return

        if path == "/api/admin/scrape-missing":
            u = self._require_admin()
            if u:
                if method != "POST":
                    self._send_json(405, {"error": "method not allowed"})
                    return
                body, err = self._read_json()
                if err or body is None:
                    self._send_json(400, {"error": err or "请求格式错误"})
                    return
                b = body
                started = self.server.scan_mgr.start_scrape_missing(
                    include_missing_rating=bool(b.get("backfill_rating", True)),
                    force_all=bool(b.get("force_all", False)),
                )
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "started": started,
                        "status": self.server.scan_mgr.status(),
                    },
                )
            return

        if path == "/api/admin/ntfy/test":
            u = self._require_admin()
            if u:
                if method != "POST":
                    self._send_json(405, {"error": "method not allowed"})
                    return
                body, err = self._read_json()
                if err or body is None:
                    self._send_json(400, {"error": err or "请求格式错误"})
                    return
                cfg = self.server.store.get_settings()
                for key in (
                    "notify_channel",
                    "ntfy_host",
                    "ntfy_base",
                    "ntfy_topic",
                    "ntfy_token",
                    "public_url",
                    "ntfy_enabled",
                    "mail_to",
                    "mail_relay_host",
                    "mail_from",
                    "mail_security",
                    "mail_username",
                    "mail_subject_prefix",
                ):
                    if key in body:
                        cfg[key] = body[key]
                if "mail_password" in body:
                    raw_pwd = body.get("mail_password")
                    if raw_pwd is not None and str(raw_pwd).strip() not in ("__KEEP__", "********"):
                        cfg["mail_password"] = str(raw_pwd)
                try:
                    detail = ntfy.push_card(
                        cfg,
                        {
                            "title": "[VOICE HUB] 推送通道测试",
                            "message": (
                                f"VOICE HUB 通知推送测试成功。\n"
                                f"触发账号：{u['username']}\n"
                                f"时间：{now_iso()}"
                            ),
                            "priority": 3,
                            "tags": ["headphones", "white_check_mark"],
                            "click": cfg.get("public_url", ""),
                        },
                    )
                    self._send_json(200, {"ok": True, "detail": detail})
                except Exception as e:
                    self._send_json(200, {"ok": False, "detail": str(e)})
            return

        self._send_json(404, {"error": "not found"})

    # ==================== Endpoint Handlers ====================

    def _handle_setup(self, method: str) -> None:
        if method != "POST":
            self._send_json(405, {"error": "method not allowed"})
            return
        if self.server.store.count_users() > 0:
            self._send_json(403, {"error": "系统已完成初始化，请直接登录"})
            return
        body, err = self._read_json()
        if err or body is None:
            self._send_json(400, {"error": err or "请求格式错误"})
            return
        username = str(body.get("username", "")).strip()
        password = str(body.get("password", ""))
        try:
            pw_hash = hash_password(password)
            created = self.server.store.create_initial_admin(username, pw_hash)
        except PermissionError as e:
            self._send_json(403, {"error": str(e)})
            return
        except ValueError as e:
            self._send_json(400, {"error": str(e)})
            return
        full_u = self.server.store.get_user_by_id(created["id"], include_secrets=True)
        assert full_u is not None
        tok = self.server.auth_svc.sign_token(full_u)
        self._send_json(
            200,
            {"ok": True, "token": tok, "user": created},
            [("Set-Cookie", AuthService.build_set_cookie(tok))],
        )

    def _handle_login(self, method: str) -> None:
        if method != "POST":
            self._send_json(405, {"error": "method not allowed"})
            return
        body, err = self._read_json()
        if err or body is None:
            self._send_json(400, {"error": err or "请求格式错误"})
            return
        username = str(body.get("username", "")).strip()
        password = str(body.get("password", ""))
        u = self.server.store.get_user_by_username(username, include_secrets=True)
        if not u or not verify_password(u["password_hash"], password):
            self._send_json(401, {"error": "用户名或密码错误"})
            return
        tok = self.server.auth_svc.sign_token(u)
        self._send_json(
            200,
            {"ok": True, "token": tok, "user": self._public_user(u)},
            [("Set-Cookie", AuthService.build_set_cookie(tok))],
        )

    def _handle_change_own_password(self, method: str, u: dict[str, Any]) -> None:
        if method != "PUT":
            self._send_json(405, {"error": "method not allowed"})
            return
        body, err = self._read_json()
        if err or body is None:
            self._send_json(400, {"error": err or "请求格式错误"})
            return
        cur_pw = str(body.get("current_password", ""))
        new_pw = str(body.get("new_password", ""))
        if not verify_password(u["password_hash"], cur_pw):
            self._send_json(400, {"error": "当前密码错误"})
            return
        try:
            pw_hash = hash_password(new_pw)
            updated = self.server.store.update_user(u["id"], password_hash=pw_hash)
        except ValueError as e:
            self._send_json(400, {"error": str(e)})
            return
        tok = self.server.auth_svc.sign_token(updated)
        self._send_json(
            200,
            {"ok": True, "token": tok, "user": self._public_user(updated)},
            [("Set-Cookie", AuthService.build_set_cookie(tok))],
        )

    def _handle_change_own_username(self, method: str, u: dict[str, Any]) -> None:
        if method != "POST":
            self._send_json(405, {"error": "method not allowed"})
            return
        body, err = self._read_json()
        if err or body is None:
            self._send_json(400, {"error": err or "请求格式错误"})
            return
        new_username = str(body.get("username", "")).strip()
        try:
            updated = self.server.store.update_user(u["id"], username=new_username)
        except ValueError as e:
            self._send_json(400, {"error": str(e)})
            return
        tok = self.server.auth_svc.sign_token(updated)
        self._send_json(
            200,
            {"ok": True, "token": tok, "user": self._public_user(updated)},
            [("Set-Cookie", AuthService.build_set_cookie(tok))],
        )

    def _handle_works_list(self, u: dict[str, Any], qs: dict[str, list[str]]) -> None:
        def q1(key: str) -> str:
            vals = qs.get(key)
            return vals[0] if vals else ""

        page = max(1, min(100000, _parse_int(q1("page"), 1)))
        page_size = max(1, min(_parse_int(q1("page_size"), 30), 120))
        pl_id = _parse_int(q1("playlist_id"), 0)
        works, total = self.server.store.list_works(
            user_id=u["id"],
            query=q1("q"),
            circle=q1("circle"),
            va=q1("va"),
            tag=q1("tag"),
            favorite_only=q1("favorite") in ("1", "true"),
            play_status=q1("status"),
            hide_played=(
                q1("hide_played") in ("1", "true")
                or q1("hide_listened") in ("1", "true")
            ),
            subtitle_only=q1("subtitle") in ("1", "true"),
            age_rating=q1("age_rating"),
            playlist_id=pl_id,
            sort=q1("sort"),
            page=page,
            page_size=page_size,
        )
        self._send_json(
            200,
            {
                "works": works,
                "total": total,
                "page": page,
                "page_size": page_size,
            },
        )

    def _handle_work_subroutes(
        self, method: str, path: str, u: dict[str, Any]
    ) -> None:
        rest = path[len("/api/works/") :].strip("/")
        parts = [p for p in rest.split("/") if p]
        if not parts:
            self._send_json(404, {"error": "not found"})
            return
        wid = _parse_int(parts[0], -1)
        if wid <= 0:
            self._send_json(400, {"error": "无效的作品 ID"})
            return

        if len(parts) == 1:
            if method == "GET":
                work = self.server.store.get_work_by_id(wid, u["id"])
                if not work:
                    self._send_json(404, {"error": "作品不存在"})
                    return
                media = build_work_media(work["dir_path"])
                pl_ids = self.server.store.get_work_playlist_ids(u["id"], wid)
                self._send_json(200, {"work": work, "media": media, "playlist_ids": pl_ids})
                return
            if method == "PUT":
                if not u["is_admin"]:
                    self._send_json(403, {"error": "需要管理员权限"})
                    return
                body, err = self._read_json()
                if err or body is None:
                    self._send_json(400, {"error": err or "参数格式错误"})
                    return
                age_rating = None
                if "age_rating" in body and body.get("age_rating") is not None:
                    age_rating = str(body["age_rating"]).strip().lower()
                try:
                    self.server.store.update_work_metadata(
                        work_id=wid,
                        title=str(body.get("title", "")),
                        circle=str(body.get("circle", "")),
                        vas=body.get("vas") or [],
                        tags=body.get("tags") or [],
                        series=str(body.get("series", "")),
                        release_date=str(body.get("release_date", "")),
                        age_rating=age_rating,
                    )
                except ValueError as e:
                    if str(e) == "作品不存在":
                        self._send_json(404, {"error": str(e)})
                    else:
                        self._send_json(400, {"error": str(e)})
                    return
                work = self.server.store.get_work_by_id(wid, u["id"])
                self._send_json(200, {"ok": True, "work": work})
                return
            self._send_json(405, {"error": "method not allowed"})
            return

        sub = parts[1]
        if sub == "state":
            if len(parts) != 2:
                self._send_json(404, {"error": "not found"})
                return
            if method != "PUT":
                self._send_json(405, {"error": "method not allowed"})
                return
            body, err = self._read_json()
            if err or body is None:
                self._send_json(400, {"error": err or "参数格式错误"})
                return
            try:
                self.server.store.upsert_user_work_state(
                    user_id=u["id"],
                    work_id=wid,
                    favorite=body["favorite"] if "favorite" in body else None,
                    play_status=body["play_status"] if "play_status" in body else None,
                    last_track=body["last_track"] if "last_track" in body else None,
                    position_sec=body["position_sec"] if "position_sec" in body else None,
                )
            except (NotFoundError, sqlite3.IntegrityError) as e:
                self._send_json(404, {"error": str(e) if isinstance(e, NotFoundError) else "作品不存在"})
                return
            except ValueError as e:
                self._send_json(400, {"error": str(e)})
                return
            work = self.server.store.get_work_by_id(wid, u["id"])
            if not work:
                self._send_json(404, {"error": "作品不存在"})
                return
            self._send_json(200, {"ok": True, "work": work})
            return

        self._send_json(404, {"error": "not found"})

    def _handle_playlists(self, method: str, u: dict[str, Any]) -> None:
        if method == "GET":
            self._send_json(
                200, {"playlists": self.server.store.list_playlists(u["id"])}
            )
            return
        if method == "POST":
            body, err = self._read_json()
            if err or body is None:
                self._send_json(400, {"error": err or "格式错误"})
                return
            try:
                pl = self.server.store.create_playlist(
                    u["id"], str(body.get("name", ""))
                )
            except ValueError as e:
                self._send_json(400, {"error": str(e)})
                return
            self._send_json(200, {"ok": True, "playlist": pl})
            return
        self._send_json(405, {"error": "method not allowed"})

    def _handle_playlist_subroutes(
        self, method: str, path: str, u: dict[str, Any]
    ) -> None:
        rest = path[len("/api/playlists/") :].strip("/")
        parts = [p for p in rest.split("/") if p]
        if not parts:
            self._send_json(404, {"error": "not found"})
            return
        pl_id = _parse_int(parts[0], -1)
        if pl_id <= 0:
            self._send_json(400, {"error": "无效的歌单 ID"})
            return

        if len(parts) == 1:
            if method == "PUT":
                body, err = self._read_json()
                if err or body is None:
                    self._send_json(400, {"error": err or "格式错误"})
                    return
                try:
                    pl = self.server.store.rename_playlist(
                        u["id"], pl_id, str(body.get("name", ""))
                    )
                except NotFoundError as e:
                    self._send_json(404, {"error": str(e)})
                    return
                except ValueError as e:
                    self._send_json(400, {"error": str(e)})
                    return
                self._send_json(200, {"ok": True, "playlist": pl})
                return

            if method == "DELETE":
                try:
                    self.server.store.delete_playlist(u["id"], pl_id)
                except NotFoundError as e:
                    self._send_json(404, {"error": str(e)})
                    return
                self._send_json(200, {"ok": True})
                return

            self._send_json(405, {"error": "method not allowed"})
            return

        if len(parts) == 2 and parts[1] == "items":
            if method != "POST":
                self._send_json(405, {"error": "method not allowed"})
                return
            body, err = self._read_json()
            if err or body is None:
                self._send_json(400, {"error": err or "格式错误"})
                return
            wid = _parse_int(str(body.get("work_id", "")), -1)
            if wid <= 0:
                self._send_json(400, {"error": "无效的 work_id"})
                return
            try:
                self.server.store.add_playlist_work(u["id"], pl_id, wid)
            except (NotFoundError, sqlite3.IntegrityError) as e:
                self._send_json(404, {"error": str(e) if isinstance(e, NotFoundError) else "歌单或作品不存在"})
                return
            except ValueError as e:
                self._send_json(400, {"error": str(e)})
                return
            self._send_json(200, {"ok": True})
            return

        if len(parts) == 3 and parts[1] == "items":
            if method != "DELETE":
                self._send_json(405, {"error": "method not allowed"})
                return
            wid = _parse_int(parts[2], -1)
            if wid <= 0:
                self._send_json(400, {"error": "无效的 work_id"})
                return
            try:
                self.server.store.remove_playlist_work(u["id"], pl_id, wid)
            except NotFoundError as e:
                self._send_json(404, {"error": str(e)})
                return
            except ValueError as e:
                self._send_json(400, {"error": str(e)})
                return
            self._send_json(200, {"ok": True})
            return

        self._send_json(404, {"error": "not found"})

    def _handle_media(self, path: str, qs: dict[str, list[str]]) -> None:
        rest = path[len("/api/media/") :]
        if "/" not in rest:
            self._send_text(404, "not found")
            return
        id_str, raw_rel = rest.split("/", 1)
        wid = _parse_int(id_str, -1)
        if wid <= 0:
            self._send_text(404, "not found")
            return
        work = self.server.store.get_work_by_id(wid, 0)
        if not work:
            self._send_text(404, "not found")
            return
        rel = unquote(raw_rel)
        if "\x00" in rel:
            self._send_text(400, "bad request")
            return
        rel_parts = [p for p in rel.replace("\\", "/").split("/") if p]
        for part in rel_parts:
            if part.startswith(".") or part.lower() in ("@eadir", "#recycle", "__macosx"):
                self._send_text(403, "forbidden")
                return
        full = safe_join(work["dir_path"], rel)
        if not full:
            self._send_text(403, "forbidden")
            return
        if not os.path.isfile(full):
            self._send_text(404, "not found")
            return

        fname = os.path.basename(full)
        if audio_probe.classify(fname) == audio_probe.KIND_OTHER:
            self._send_text(404, "not found")
            return
        if qs.get("probe") == ["1"] and audio_probe.is_video(fname):
            info = audio_probe.probe_video_info(full)
            info["ffmpeg"] = self.server.has_ffmpeg
            self._send_json(200, info)
            return

        if (
            qs.get("vtranscode") == ["1"]
            and self.server.has_ffmpeg
            and audio_probe.is_video(fname)
        ):
            q = (qs.get("quality") or ["720"])[0].strip()
            try:
                start_sec = float((qs.get("start") or ["0"])[0])
            except (TypeError, ValueError):
                start_sec = 0.0
            self._serve_transcoded_video(full, quality=q, start_sec=start_sec)
            return

        if (
            qs.get("transcode") == ["1"]
            and self.server.has_ffmpeg
            and audio_probe.is_audio(fname)
        ):
            br = _parse_int((qs.get("bitrate") or ["128"])[0], 128)
            codec_fmt = (qs.get("format") or ["mp3"])[0].strip().lower()
            try:
                start_sec = float((qs.get("start") or ["0"])[0])
            except (TypeError, ValueError):
                start_sec = 0.0
            self._serve_transcoded_audio(
                full, bitrate_kbps=br, start_sec=start_sec, codec_fmt=codec_fmt
            )
            return

        dl_name = fname if qs.get("download") == ["1"] else None
        is_img = audio_probe.classify(fname) == audio_probe.KIND_IMAGE
        if is_img and not dl_name and qs.get("thumb") == ["1"]:
            w = _parse_int((qs.get("w") or ["360"])[0], 360)
            thumb_path = self.server.thumb_cache.get_or_create(full, max_w=w)
            if thumb_path:
                self._serve_file(thumb_path, cache_control="public, max-age=604800")
                return
        cc = (
            "public, max-age=86400"
            if is_img
            else "private, max-age=3600"
        )
        self._serve_file(full, cache_control=cc, download_name=dl_name)

    def _handle_admin_users(self, method: str) -> None:
        if method == "GET":
            self._send_json(200, {"users": self.server.store.list_users()})
            return
        if method == "POST":
            body, err = self._read_json()
            if err or body is None:
                self._send_json(400, {"error": err or "请求格式错误"})
                return
            try:
                pw_hash = hash_password(str(body.get("password", "")))
                is_admin = _parse_bool_strict(body.get("is_admin", False), "is_admin")
                created = self.server.store.create_user(
                    str(body.get("username", "")),
                    pw_hash,
                    is_admin,
                )
            except ValueError as e:
                self._send_json(400, {"error": str(e)})
                return
            self._send_json(200, {"ok": True, "user": created})
            return
        self._send_json(405, {"error": "method not allowed"})

    def _handle_admin_user_by_id(
        self, method: str, path: str, current: dict[str, Any]
    ) -> None:
        uid = _parse_int(path[len("/api/admin/users/") :].strip("/"), -1)
        if uid <= 0:
            self._send_json(400, {"error": "无效的用户 ID"})
            return

        if method == "PUT":
            body, err = self._read_json()
            if err or body is None:
                self._send_json(400, {"error": err or "请求格式错误"})
                return
            pw_hash = None
            if "password" in body and str(body["password"]).strip():
                try:
                    pw_hash = hash_password(str(body["password"]))
                except ValueError as e:
                    self._send_json(400, {"error": str(e)})
                    return
            try:
                is_admin_val = None
                if "is_admin" in body and body.get("is_admin") is not None:
                    is_admin_val = _parse_bool_strict(body["is_admin"], "is_admin")
                updated = self.server.store.update_user(
                    user_id=uid,
                    username=str(body["username"]) if "username" in body and body["username"] is not None else None,
                    password_hash=pw_hash,
                    is_admin=is_admin_val,
                )
            except ValueError as e:
                self._send_json(400, {"error": str(e)})
                return
            extra = []
            resp: dict[str, Any] = {"ok": True, "user": self._public_user(updated)}
            if updated["id"] == current["id"]:
                tok = self.server.auth_svc.sign_token(updated)
                extra.append(("Set-Cookie", AuthService.build_set_cookie(tok)))
                resp["token"] = tok
            self._send_json(200, resp, extra)
            return

        if method == "DELETE":
            if uid == current["id"]:
                self._send_json(400, {"error": "不能删除当前正在登录的账号"})
                return
            try:
                self.server.store.delete_user(uid)
            except ValueError as e:
                self._send_json(400, {"error": str(e)})
                return
            self._send_json(200, {"ok": True})
            return

        self._send_json(405, {"error": "method not allowed"})

    @staticmethod
    def _sanitize_admin_settings(cfg: dict[str, Any]) -> dict[str, Any]:
        out = dict(cfg)
        out.pop("jwt_secret", None)
        has_pwd = bool(out.get("mail_password", ""))
        out["mail_password"] = ""
        out["mail_has_password"] = has_pwd
        out["mail_relay_env_configured"] = bool(os.environ.get("MAIL_RELAY_HOST", "").strip())
        out["mail_from_env_configured"] = bool(os.environ.get("MAIL_FROM", "").strip())
        return out

    def _handle_admin_settings(self, method: str) -> None:
        if method == "GET":
            cfg = self.server.store.get_settings()
            self._send_json(200, {"settings": self._sanitize_admin_settings(cfg)})
            return
        if method == "PUT":
            body, err = self._read_json()
            if err or body is None:
                self._send_json(400, {"error": err or "配置格式错误"})
                return
            try:
                ntfy.validate_topic(str(body.get("ntfy_topic", "")))
                saved = self.server.store.save_settings(body)
            except (ValueError, TypeError) as e:
                self._send_json(400, {"error": str(e)})
                return
            self.server.thumb_cache.set_max_bytes(
                int(saved.get("cache_limit_mb", 512)) * 1024 * 1024
            )
            self._send_json(200, {"ok": True, "settings": self._sanitize_admin_settings(saved)})
            return
        self._send_json(405, {"error": "method not allowed"})

    def _handle_static(self, path: str) -> None:
        rel = path.lstrip("/") or "index.html"
        full = safe_join(self.server.web_dir, rel)
        if not full or not os.path.isfile(full):
            ext = os.path.splitext(rel)[1].lower()
            if ext and ext not in (".html", ".htm"):
                self._send_text(404, "not found")
                return
            full = os.path.join(self.server.web_dir, "index.html")
            self._serve_file(full, cache_control="no-cache, must-revalidate")
            return
        if rel.startswith("assets/") and "-" in os.path.basename(rel):
            cc = "public, max-age=31536000, immutable"
        else:
            cc = "no-cache, must-revalidate"
        self._serve_file(full, cache_control=cc)
