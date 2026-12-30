"""Disk-backed WebP thumbnail generator & cache for VOICE HUB."""

from __future__ import annotations

import hashlib
import os
import threading
import time
from typing import Optional

try:
    from PIL import Image, ImageOps, features as pil_features

    _HAS_WEBP = bool(pil_features.check("webp"))
except Exception:
    Image = None  # type: ignore[assignment]
    ImageOps = None  # type: ignore[assignment]
    _HAS_WEBP = False


class ThumbnailCache:
    """Thread-safe disk cache producing downscaled WebP thumbnails."""

    _LOCK_STRIPES = 64

    def __init__(self, cache_dir: str, quality: int = 82, max_bytes: int = 512 * 1024 * 1024) -> None:
        self.cache_dir = os.path.abspath(cache_dir)
        self.quality = max(40, min(95, int(quality)))
        self.max_bytes = max(32 * 1024 * 1024, int(max_bytes))
        self.enabled = _HAS_WEBP
        self._locks = tuple(threading.Lock() for _ in range(self._LOCK_STRIPES))
        self._evict_lock = threading.Lock()
        self._writes_since_evict = 0
        os.makedirs(self.cache_dir, exist_ok=True)

    def set_max_bytes(self, max_bytes: int) -> None:
        self.max_bytes = max(32 * 1024 * 1024, int(max_bytes))
        threading.Thread(target=self.evict_if_needed, daemon=True).start()

    def stats(self) -> dict[str, int]:
        files = 0
        total = 0
        for root, _, fns in os.walk(self.cache_dir):
            for fn in fns:
                if not fn.endswith(".webp"):
                    continue
                try:
                    total += os.path.getsize(os.path.join(root, fn))
                    files += 1
                except OSError:
                    pass
        return {"files": files, "bytes": total}

    def clear(self) -> dict[str, int]:
        removed = 0
        freed = 0
        with self._evict_lock:
            for root, _, fns in os.walk(self.cache_dir):
                for fn in fns:
                    if not (fn.endswith(".webp") or ".tmp." in fn):
                        continue
                    fp = os.path.join(root, fn)
                    try:
                        sz = os.path.getsize(fp)
                        os.remove(fp)
                        removed += 1
                        freed += sz
                    except OSError:
                        pass
            self._writes_since_evict = 0
        return {"removed": removed, "freed_bytes": freed}

    def evict_if_needed(self) -> int:
        if not self._evict_lock.acquire(blocking=False):
            return 0
        try:
            entries: list[tuple[float, int, str]] = []
            total = 0
            for root, _, fns in os.walk(self.cache_dir):
                for fn in fns:
                    if not fn.endswith(".webp"):
                        continue
                    fp = os.path.join(root, fn)
                    try:
                        st = os.stat(fp)
                        entries.append((st.st_atime, st.st_size, fp))
                        total += st.st_size
                    except OSError:
                        pass
            if total <= self.max_bytes:
                return 0
            target = int(self.max_bytes * 0.8)
            entries.sort(key=lambda x: x[0])
            removed = 0
            for _, sz, fp in entries:
                if total <= target:
                    break
                try:
                    os.remove(fp)
                    total -= sz
                    removed += 1
                except OSError:
                    pass
            return removed
        finally:
            self._evict_lock.release()

    def _acquire_key_lock(self, key: str) -> threading.Lock:
        try:
            idx = int(key[:8], 16) % len(self._locks)
        except ValueError:
            idx = hash(key) % len(self._locks)
        return self._locks[idx]

    @staticmethod
    def _touch_access(path: str) -> None:
        try:
            st = os.stat(path)
            os.utime(path, ns=(time.time_ns(), st.st_mtime_ns))
        except OSError:
            pass

    def get_or_create(self, src_path: str, max_w: int = 480) -> Optional[str]:
        """Return path to cached WebP thumbnail, or None if Pillow/WebP unavailable or failed."""
        if not self.enabled or Image is None or ImageOps is None:
            return None
        try:
            st = os.stat(src_path)
            if not os.path.isfile(src_path) or st.st_size <= 0:
                return None
        except OSError:
            return None

        clamped_w = max(120, min(960, int(max_w)))
        # Bucket widths to keep cache hit rate high
        if clamped_w <= 240:
            clamped_w = 240
        elif clamped_w <= 360:
            clamped_w = 360
        elif clamped_w <= 480:
            clamped_w = 480
        else:
            clamped_w = 720

        real_src = os.path.realpath(src_path)
        sig = f"{real_src}|{st.st_mtime_ns}|{st.st_size}|{clamped_w}".encode("utf-8")
        digest = hashlib.sha1(sig).hexdigest()
        shard_dir = os.path.join(self.cache_dir, digest[:2])
        dst_path = os.path.join(shard_dir, f"{digest}.webp")

        if os.path.isfile(dst_path):
            self._touch_access(dst_path)
            return dst_path

        lk = self._acquire_key_lock(digest)
        with lk:
            if os.path.isfile(dst_path):
                self._touch_access(dst_path)
                return dst_path
            tmp_path = f"{dst_path}.tmp.{os.getpid()}.{threading.get_ident()}"
            try:
                os.makedirs(shard_dir, exist_ok=True)
                with Image.open(real_src) as raw_im:
                    im = ImageOps.exif_transpose(raw_im)
                    if im is None:
                        im = raw_im
                    im.thumbnail((clamped_w, clamped_w * 2), Image.Resampling.LANCZOS)
                    has_alpha = im.mode in ("RGBA", "LA") or (
                        im.mode == "P" and "transparency" in im.info
                    )
                    out_im = im.convert("RGBA" if has_alpha else "RGB")
                    out_im.save(tmp_path, format="WEBP", quality=self.quality, method=4)
                os.replace(tmp_path, dst_path)
                self._writes_since_evict += 1
                if self._writes_since_evict >= 200:
                    self._writes_since_evict = 0
                    threading.Thread(target=self.evict_if_needed, daemon=True).start()
                return dst_path
            except Exception:
                try:
                    if os.path.exists(tmp_path):
                        os.remove(tmp_path)
                except OSError:
                    pass
                return None
