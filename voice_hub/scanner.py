"""Concurrent library scanner, subtitle matcher, and cached work media builder."""

from __future__ import annotations

import hashlib
import os
import re
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any

from . import audio_probe, ntfy
from .db import Store, now_iso
from .scraper import DLsiteScraper

_RJ_STRICT = re.compile(r"\b((?:RJ|VJ|BJ)\d{6,10})\b", re.IGNORECASE)
_RJ_LOOSE = re.compile(r"((?:RJ|VJ|BJ)\d{6,10})", re.IGNORECASE)
_NATURAL_SPLIT = re.compile(r"(\d+)")

_MEDIA_CACHE_MAX = 64
_MEDIA_CACHE_TTL = 60.0
_media_cache_lock = threading.Lock()
_media_cache: OrderedDict[str, tuple[float, float, dict[str, Any]]] = OrderedDict()


def natural_key(s: str) -> list[tuple[int, Any]]:
    parts = _NATURAL_SPLIT.split(s.lower())
    out: list[tuple[int, Any]] = []
    for p in parts:
        if not p:
            continue
        if p.isdigit():
            stripped = p.lstrip("0") or "0"
            out.append((0, (len(stripped), stripped)))
        else:
            out.append((1, p))
    return out


def rel_path_natural_key(
    rel_path: str,
) -> tuple[list[list[tuple[int, Any]]], list[tuple[int, Any]], str]:
    """Natural sort key for a relative path: directories, then stem, then extension."""
    norm = rel_path.replace("\\", "/")
    dir_part, _, base = norm.rpartition("/")
    dir_parts = [p for p in dir_part.split("/") if p] if dir_part else []
    stem, ext = os.path.splitext(base)
    return ([natural_key(p) for p in dir_parts], natural_key(stem.strip()), ext.lower())


def _should_skip_dir(name: str) -> bool:
    low = name.lower()
    return low.startswith(".") or low in ("@eadir", "#recycle", "__macosx")


def extract_rj(name: str) -> str:
    m = _RJ_STRICT.search(name) or _RJ_LOOSE.search(name)
    return m.group(1).upper() if m else ""


def _clean_circle_hint(s: str) -> str:
    s = s.strip()
    if not s or s.startswith("#"):
        return ""
    for suf in ("-合集", "_合集", "合集"):
        if s.endswith(suf):
            s = s[: -len(suf)]
    return s.strip()


def _clean_work_title(folder_name: str, rj: str) -> str:
    s = folder_name.strip()
    if rj.startswith(("RJ", "VJ", "BJ")):
        pat = re.compile(
            r"[\[\(【]?\s*" + re.escape(rj) + r"\s*[\]\)】]?\s*[-_·]?\s*",
            re.IGNORECASE,
        )
        cleaned = pat.sub("", s, count=1).strip()
        if cleaned:
            return cleaned
    return s


def _strip_all_ext(filename: str) -> str:
    stem = filename
    while True:
        base, ext = os.path.splitext(stem)
        if not ext or len(ext) > 6:
            break
        stem = base
    return stem.strip().lower()


def _score_cover_candidate(rel_path: str, size: int) -> int:
    low_full = rel_path.lower()
    low = os.path.basename(low_full)
    score = 0
    if any(k in low_full for k in ("説明", "使い方", "教程", "guide", "tutorial", "readme", "how", "manual", "注意", "宣伝", "プロモーション")):
        score -= 140
    if os.path.dirname(rel_path) in ("", "."):
        score += 40
    if any(k in low for k in ("main", "cover", "folder", "jacket", "パッケージ", "サムネ", "封面")):
        score += 90
    if low.endswith((".jpg", ".jpeg", ".webp")):
        score += 10
    if 25_000 <= size <= 6 * 1024 * 1024:
        score += 15
    return score


def _contains_playable_media(directory: str) -> bool:
    for root, dirs, files in os.walk(directory):
        dirs[:] = [d for d in dirs if not _should_skip_dir(d)]
        for fname in files:
            if os.path.islink(os.path.join(root, fname)):
                continue
            k = audio_probe.classify(fname)
            if k in (audio_probe.KIND_AUDIO, audio_probe.KIND_VIDEO):
                return True
    return False


def _contains_direct_playable_media(directory: str) -> bool:
    try:
        with os.scandir(directory) as it:
            for e in it:
                if e.is_file(follow_symlinks=False):
                    k = audio_probe.classify(e.name)
                    if k in (audio_probe.KIND_AUDIO, audio_probe.KIND_VIDEO):
                        return True
    except OSError:
        return False
    return False


def _has_rj_subdir(directory: str) -> bool:
    try:
        with os.scandir(directory) as it:
            for e in it:
                if not _should_skip_dir(e.name) and e.is_dir(follow_symlinks=False):
                    if extract_rj(e.name):
                        return True
    except OSError:
        return False
    return False


def discover_works(root: str, max_depth: int, seen: set[str] | None = None) -> list[dict[str, str]]:
    if seen is None:
        seen = set()
    out: list[dict[str, str]] = []
    depth_limit = max(1, min(int(max_depth or 2), 5))

    def _register_dir_work(full: str, name: str, circle_hint: str) -> None:
        code = "DIR_" + hashlib.sha1(full.encode("utf-8")).hexdigest()[:8].upper()
        if code not in seen:
            seen.add(code)
            out.append(
                {
                    "rj_code": code,
                    "dir_path": full,
                    "folder_name": name,
                    "circle_hint": _clean_circle_hint(circle_hint),
                }
            )

    def walk(directory: str, depth: int, circle_hint: str) -> None:
        try:
            with os.scandir(directory) as it:
                entries = sorted(
                    (e for e in it if e.is_dir(follow_symlinks=False)),
                    key=lambda e: e.name,
                )
        except OSError:
            return

        for entry in entries:
            name = entry.name
            if _should_skip_dir(name):
                continue
            full = entry.path
            rj = extract_rj(name)
            if rj:
                if rj not in seen:
                    seen.add(rj)
                    out.append(
                        {
                            "rj_code": rj,
                            "dir_path": full,
                            "folder_name": name,
                            "circle_hint": _clean_circle_hint(circle_hint),
                        }
                    )
                continue
            if depth < depth_limit:
                if _contains_direct_playable_media(full) and not _has_rj_subdir(full):
                    _register_dir_work(full, name, circle_hint)
                    continue
                next_hint = name if depth == 1 else circle_hint
                walk(full, depth + 1, next_hint)
            elif _contains_playable_media(full):
                _register_dir_work(full, name, circle_hint)

    walk(root, 1, "")
    return out


def discover_works_multi(roots: list[str], max_depth: int) -> list[dict[str, str]]:
    seen: set[str] = set()
    out: list[dict[str, str]] = []
    for root in roots:
        clean = str(root or "").strip()
        if not clean or not os.path.isdir(clean):
            continue
        out.extend(discover_works(clean, max_depth, seen=seen))
    return out


def _score_audio_folder(folder_name: str, files: list[str]) -> int:
    score = len(files) * 10
    low = folder_name.lower()
    if any(k in low for k in ("mp3", "flac", "se有", "本編")):
        score += 20
    if any(k in low for k in ("se無", "se无", "おまけ", "特典")):
        score -= 15
    for p in files:
        ext = os.path.splitext(p)[1].lower()
        if ext in (".mp3", ".flac", ".m4a"):
            score += 2
    return score


def _compute_dir_mtime(dir_path: str) -> float:
    """Directory tree fingerprint using the max mtime of contained dirs and files."""
    max_mt = 0.0
    try:
        max_mt = os.stat(dir_path).st_mtime
    except OSError:
        return 0.0
    try:
        for root, dirs, files in os.walk(dir_path):
            dirs[:] = [d for d in dirs if not _should_skip_dir(d)]
            try:
                mt = os.stat(root).st_mtime
                if mt > max_mt:
                    max_mt = mt
            except OSError:
                pass
            for fname in files:
                full = os.path.join(root, fname)
                if os.path.islink(full):
                    continue
                try:
                    mt = os.stat(full).st_mtime
                    if mt > max_mt:
                        max_mt = mt
                except OSError:
                    pass
    except OSError:
        pass
    return round(max_mt, 3)


def inspect_work_dir(dw: dict[str, str], dir_mtime: float | None = None) -> dict[str, Any]:
    dir_path = dw["dir_path"]
    rj_code = dw["rj_code"]
    title = _clean_work_title(dw["folder_name"], rj_code)
    computed_mtime = _compute_dir_mtime(dir_path) if dir_mtime is None else float(dir_mtime)

    track_count = 0
    video_count = 0
    image_count = 0
    subtitle_count = 0
    audio_stems: set[str] = set()
    subtitle_stems: set[str] = set()
    best_cover = ""
    best_cover_score = -1
    folder_audio: dict[str, list[str]] = {}

    for root, dirs, files in os.walk(dir_path):
        dirs[:] = [d for d in dirs if not _should_skip_dir(d)]
        rel_dir = os.path.relpath(root, dir_path).replace(os.sep, "/")
        for fname in files:
            full = os.path.join(root, fname)
            if os.path.islink(full):
                continue
            kind = audio_probe.classify(fname)
            if kind == audio_probe.KIND_OTHER:
                continue
            if kind == audio_probe.KIND_AUDIO:
                track_count += 1
                audio_stems.add(_strip_all_ext(fname))
                folder_audio.setdefault(rel_dir, []).append(full)
            elif kind == audio_probe.KIND_VIDEO:
                video_count += 1
            elif kind == audio_probe.KIND_SUBTITLE:
                subtitle_count += 1
                subtitle_stems.add(_strip_all_ext(fname))
            elif kind == audio_probe.KIND_IMAGE:
                try:
                    sz = os.path.getsize(full)
                except OSError:
                    continue
                if sz >= 4096:
                    image_count += 1
                    rel = fname if rel_dir == "." else f"{rel_dir}/{fname}"
                    sc = _score_cover_candidate(rel, sz)
                    if sc > best_cover_score:
                        best_cover_score = sc
                        best_cover = full

    # Only probe audio durations in the single highest-scoring track folder
    duration_sec = 0
    if folder_audio:
        best_folder = max(
            folder_audio.keys(),
            key=lambda fn: _score_audio_folder(fn, folder_audio[fn]),
        )
        for audio_path in folder_audio[best_folder]:
            duration_sec += audio_probe.probe_duration(audio_path)

    return {
        "rj_code": rj_code,
        "title": title,
        "circle": dw["circle_hint"],
        "dir_path": dir_path,
        "cover_path": best_cover,
        "duration_sec": duration_sec,
        "track_count": track_count,
        "image_count": image_count,
        "video_count": video_count,
        "subtitle_count": subtitle_count,
        "has_subtitle": bool(audio_stems & subtitle_stems),
        "dir_mtime": computed_mtime,
    }


_NO_SE_KEYS = (
    "seなし", "se無し", "se无", "se無", "seカット", "secut",
    "効果音なし", "効果音無し", "効果音无", "効果音カット",
    "クチュ無し", "クチュなし", "水音なし", "水音無し",
    "無se", "无se", "no_se", "nose", "no se",
)
_LOW_SE_KEYS = ("se控えめ", "se弱", "se小", "効果音控えめ", "効果音弱")
_WITH_SE_KEYS = ("seあり", "se有り", "se有", "効果音あり", "効果音有り", "通常")
_BONUS_KEYS = ("おまけ", "omake", "特典", "フリートーク", "freetalk", "free talk", "bonus", "extra")


def _classify_audio_folder(folder_name: str, tracks: list[dict[str, Any]]) -> tuple[str, str, bool]:
    exts = {t["ext"].upper() for t in tracks if t.get("ext")}
    if len(exts) == 1:
        fmt = next(iter(exts))
    elif "MP3" in exts and "WAV" not in exts:
        fmt = "MP3"
    elif "WAV" in exts and "MP3" not in exts:
        fmt = "WAV"
    elif "FLAC" in exts:
        fmt = "FLAC"
    else:
        fmt = "MIXED"

    low = folder_name.lower()
    is_bonus = any(k in low for k in _BONUS_KEYS)
    if any(k in low for k in _NO_SE_KEYS):
        se_mode = "no_se"
    elif any(k in low for k in _LOW_SE_KEYS):
        se_mode = "low_se"
    elif any(k in low for k in _WITH_SE_KEYS):
        se_mode = "with_se"
    else:
        se_mode = "standard"
    return fmt, se_mode, is_bonus


def _group_media_by_folder(items: list[dict[str, Any]], key_name: str) -> list[dict[str, Any]]:
    buckets: dict[str, list[dict[str, Any]]] = {}
    for it in items:
        buckets.setdefault(it["folder"], []).append(it)
    out: list[dict[str, Any]] = []
    for fname in sorted(buckets.keys(), key=lambda x: (0 if x == "根目录" else 1, natural_key(x))):
        arr = buckets[fname]
        out.append({
            "folder": fname,
            "count": len(arr),
            key_name: arr,
        })
    return out


def build_work_media(work_dir: str) -> dict[str, Any]:
    empty = {
        "recommended_folder": "",
        "folders": [],
        "images": [],
        "image_folders": [],
        "videos": [],
        "video_folders": [],
        "docs": [],
        "doc_folders": [],
    }
    if not work_dir or not os.path.isdir(work_dir):
        return empty

    try:
        dir_mtime = _compute_dir_mtime(work_dir)
    except OSError:
        return empty

    now = time.monotonic()
    with _media_cache_lock:
        hit = _media_cache.get(work_dir)
        if hit and hit[0] == dir_mtime and (now - hit[1]) < _MEDIA_CACHE_TTL:
            _media_cache.move_to_end(work_dir)
            return hit[2]

    subtitles: dict[str, str] = {}
    all_files: list[tuple[str, str, str, str, str, int, str]] = []

    for root, dirs, files in os.walk(work_dir):
        dirs[:] = [d for d in dirs if not _should_skip_dir(d)]
        rel_dir = os.path.relpath(root, work_dir).replace(os.sep, "/")
        folder = "根目录" if rel_dir == "." else rel_dir
        for fname in files:
            full = os.path.join(root, fname)
            if os.path.islink(full):
                continue
            kind = audio_probe.classify(fname)
            if kind == audio_probe.KIND_OTHER:
                continue
            try:
                sz = os.path.getsize(full)
            except OSError:
                continue
            rel = fname if rel_dir == "." else f"{rel_dir}/{fname}"
            ext = os.path.splitext(fname)[1].lower()
            all_files.append((full, rel, folder, fname, ext, sz, kind))
            if kind == audio_probe.KIND_SUBTITLE:
                stem = _strip_all_ext(fname)
                subtitles[f"{folder.lower()}|{stem}"] = rel
                subtitles[f"*|{stem}"] = rel

    folder_tracks: dict[str, list[dict[str, Any]]] = {}
    images: list[dict[str, Any]] = []
    videos: list[dict[str, Any]] = []
    docs: list[dict[str, Any]] = []

    for full, rel, folder, fname, ext, sz, kind in all_files:
        if kind == audio_probe.KIND_AUDIO:
            title = os.path.splitext(fname)[0]
            norm_stem = _strip_all_ext(fname)
            sub = subtitles.get(f"{folder.lower()}|{norm_stem}") or subtitles.get(
                f"*|{norm_stem}", ""
            )
            item: dict[str, Any] = {
                "title": title,
                "rel_path": rel,
                "folder": folder,
                "ext": ext.lstrip("."),
                "size": sz,
                "duration_sec": audio_probe.probe_duration(full),
            }
            if sub:
                item["subtitle_rel"] = sub
            folder_tracks.setdefault(folder, []).append(item)
        elif kind == audio_probe.KIND_IMAGE:
            if sz >= 4096:
                images.append(
                    {
                        "name": fname,
                        "rel_path": rel,
                        "folder": folder,
                        "ext": ext.lstrip("."),
                        "size": sz,
                        "kind": "image",
                    }
                )
        elif kind == audio_probe.KIND_VIDEO:
            videos.append(
                {
                    "name": fname,
                    "rel_path": rel,
                    "folder": folder,
                    "ext": ext.lstrip("."),
                    "size": sz,
                    "kind": "video",
                }
            )
        elif kind in (audio_probe.KIND_TEXT, audio_probe.KIND_PDF):
            docs.append(
                {
                    "name": fname,
                    "rel_path": rel,
                    "folder": folder,
                    "ext": ext.lstrip("."),
                    "size": sz,
                    "kind": kind,
                }
            )

    images.sort(key=lambda x: rel_path_natural_key(x["rel_path"]))
    videos.sort(key=lambda x: rel_path_natural_key(x["rel_path"]))
    docs.sort(key=lambda x: rel_path_natural_key(x["rel_path"]))

    # Classify audio folders by Format (MP3/WAV/FLAC/...) & SE mode (with_se / low_se / no_se / standard)
    raw_classified: list[tuple[str, list[dict[str, Any]], str, str, bool]] = []
    has_se_variants = False
    for fname, tracks in folder_tracks.items():
        tracks.sort(key=lambda x: rel_path_natural_key(x["rel_path"]))
        fmt, se_mode, is_bonus = _classify_audio_folder(fname, tracks)
        if se_mode in ("no_se", "low_se", "with_se"):
            has_se_variants = True
        raw_classified.append((fname, tracks, fmt, se_mode, is_bonus))

    se_labels = {
        "with_se": "有 SE",
        "low_se": "弱 SE",
        "no_se": "无 SE",
        "standard": "标准",
    }

    scored_folders: list[tuple[int, dict[str, Any]]] = []
    best_folder = ""
    best_score = -10**9

    for fname, tracks, fmt, se_mode, is_bonus in raw_classified:
        if has_se_variants and se_mode == "standard" and not is_bonus:
            se_mode = "with_se"
        has_sub = False
        score = len(tracks) * 10
        for t in tracks:
            if t.get("subtitle_rel"):
                has_sub = True
                score += 25
        if fmt in ("MP3", "FLAC", "M4A"):
            score += 18
        if se_mode == "with_se":
            score += 20
        elif se_mode == "low_se":
            score += 5
        elif se_mode == "no_se":
            score -= 15
        if is_bonus:
            score -= 25
        if score > best_score:
            best_score = score
            best_folder = fname
        scored_folders.append(
            (
                score,
                {
                    "folder": fname,
                    "recommended": False,
                    "format": fmt,
                    "se_mode": se_mode,
                    "se_label": se_labels.get(se_mode, "标准"),
                    "is_bonus": is_bonus,
                    "track_count": len(tracks),
                    "has_subtitle": has_sub,
                    "tracks": tracks,
                },
            )
        )

    scored_folders.sort(key=lambda pair: (-pair[0], natural_key(pair[1]["folder"])))
    folders: list[dict[str, Any]] = []
    for _, fobj in scored_folders:
        if fobj["folder"] == best_folder:
            fobj["recommended"] = True
        folders.append(fobj)

    result = {
        "recommended_folder": best_folder,
        "folders": folders,
        "images": images,
        "image_folders": _group_media_by_folder(images, "images"),
        "videos": videos,
        "video_folders": _group_media_by_folder(videos, "videos"),
        "docs": docs,
        "doc_folders": _group_media_by_folder(docs, "docs"),
    }
    with _media_cache_lock:
        _media_cache[work_dir] = (dir_mtime, now, result)
        while len(_media_cache) > _MEDIA_CACHE_MAX:
            _media_cache.popitem(last=False)
    return result


class ScanManager:
    def __init__(self, store: Store, workers: int = 8):
        self.store = store
        self.workers = max(1, workers)
        self._lock = threading.Lock()
        self._status: dict[str, Any] = {
            "running": False,
            "phase": "idle",
            "discovered": 0,
            "processed": 0,
            "skipped": 0,
            "added": 0,
            "scraped": 0,
            "scrape_failed": 0,
            "pruned": 0,
            "current_item": "",
            "last_started_at": "",
            "last_done_at": "",
            "last_error": "",
        }

    def status(self) -> dict[str, Any]:
        with self._lock:
            return dict(self._status)

    def start_scan(self, scrape_missing: bool = False, force_full: bool = False) -> bool:
        with self._lock:
            if self._status["running"]:
                return False
            self._status = {
                "running": True,
                "phase": "discovering",
                "discovered": 0,
                "processed": 0,
                "skipped": 0,
                "added": 0,
                "scraped": 0,
                "scrape_failed": 0,
                "pruned": 0,
                "current_item": "",
                "last_started_at": now_iso(),
                "last_done_at": "",
                "last_error": "",
            }
        t = threading.Thread(
            target=self._run_scan, args=(bool(scrape_missing), bool(force_full)), daemon=True
        )
        t.start()
        return True

    def start_scrape_missing(self, include_missing_rating: bool = True, force_all: bool = False) -> bool:
        with self._lock:
            if self._status["running"]:
                return False
            self._status = {
                "running": True,
                "phase": "scraping",
                "discovered": 0,
                "processed": 0,
                "added": 0,
                "scraped": 0,
                "scrape_failed": 0,
                "pruned": 0,
                "current_item": "",
                "last_started_at": now_iso(),
                "last_done_at": "",
                "last_error": "",
            }
        t = threading.Thread(
            target=self._run_scrape_only,
            args=(bool(include_missing_rating), bool(force_all)),
            daemon=True,
        )
        t.start()
        return True

    def _set_error(self, msg: str) -> None:
        with self._lock:
            self._status["last_error"] = msg

    def _finish(self) -> None:
        with self._lock:
            self._status["running"] = False
            self._status["phase"] = "idle"
            self._status["current_item"] = ""
            self._status["last_done_at"] = now_iso()

    def _run_scan(self, scrape_missing: bool, force_full: bool = False) -> None:
        try:
            cfg = self.store.get_settings()
            raw_roots = cfg.get("library_roots")
            roots: list[str] = []
            if isinstance(raw_roots, list):
                for item in raw_roots:
                    s = str(item or "").strip()
                    if s and s not in roots:
                        roots.append(s)
            if not roots:
                fallback = str(cfg.get("library_root", "")).strip()
                if fallback:
                    roots = [fallback]
            if not roots:
                self._set_error("未配置音声库路径 (library_roots)")
                return

            valid_roots = [r for r in roots if os.path.isdir(r)]
            missing_roots = [r for r in roots if not os.path.isdir(r)]
            if not valid_roots:
                self._set_error(f"音声库目录不存在或不可访问：{', '.join(roots)}")
                return

            works = discover_works_multi(valid_roots, int(cfg.get("scan_depth", 2)))
            with self._lock:
                self._status["discovered"] = len(works)
                self._status["phase"] = "indexing"

            valid_rjs = {dw["rj_code"] for dw in works}
            new_ids: list[int] = []
            fingerprints = {} if force_full else self.store.get_scan_fingerprints()

            to_inspect: list[tuple[dict[str, str], float]] = []
            skipped_count = 0
            for dw in works:
                mt = _compute_dir_mtime(dw["dir_path"])
                fp = fingerprints.get(dw["rj_code"])
                if (
                    fp is not None
                    and fp[0] == dw["dir_path"]
                    and fp[1] > 0
                    and abs(fp[1] - mt) <= 1e-3
                    and (not fp[2] or os.path.isfile(fp[2]))
                ):
                    skipped_count += 1
                    continue
                to_inspect.append((dw, mt))

            if skipped_count:
                with self._lock:
                    self._status["skipped"] = skipped_count
                    self._status["processed"] = skipped_count

            if to_inspect:
                with ThreadPoolExecutor(max_workers=self.workers) as pool:
                    futures = [pool.submit(inspect_work_dir, dw, mt) for dw, mt in to_inspect]
                    for fut in as_completed(futures):
                        try:
                            w = fut.result()
                        except Exception:
                            continue
                        with self._lock:
                            self._status["current_item"] = w["rj_code"]
                        try:
                            wid, is_new = self.store.upsert_scanned_work(w)
                            if is_new:
                                new_ids.append(wid)
                        except Exception as e:
                            is_new = False
                            self._set_error(f"{w['rj_code']}: {e}")
                        with self._lock:
                            self._status["processed"] += 1
                            if is_new:
                                self._status["added"] += 1

            # Only prune missing works when all configured roots are online/accessible
            if not missing_roots:
                pruned = self.store.prune_missing_works(valid_rjs)
                with self._lock:
                    self._status["pruned"] = pruned
            elif missing_roots:
                self._set_error(f"部分音声库目录不可访问（已跳过清理）：{', '.join(missing_roots)}")

            if scrape_missing or (cfg.get("auto_scrape") and new_ids):
                self._scrape_pending(cfg, scrape_missing, new_ids)

            if new_ids and cfg.get("ntfy_enabled"):
                fresh = []
                for wid in new_ids:
                    w = self.store.get_work_by_id(wid, 0)
                    if w:
                        fresh.append(w)
                ntfy.push_new_works(cfg, fresh)
        except Exception as e:
            self._set_error(str(e))
        finally:
            self._finish()

    def _run_scrape_only(self, include_missing_rating: bool = True, force_all: bool = False) -> None:
        try:
            cfg = self.store.get_settings()
            self._scrape_pending(
                cfg,
                True,
                [],
                include_missing_rating=include_missing_rating,
                force_all=force_all,
            )
        except Exception as e:
            self._set_error(str(e))
        finally:
            self._finish()

    def _scrape_pending(
        self,
        cfg: dict[str, Any],
        all_unscraped: bool,
        only_ids: list[int],
        include_missing_rating: bool = True,
        force_all: bool = False,
    ) -> None:
        if all_unscraped:
            targets = self.store.list_unscraped_works(
                include_missing_rating=include_missing_rating,
                force_all=force_all,
            )
        else:
            targets = []
            for wid in only_ids:
                w = self.store.get_work_by_id(wid, 0)
                if w and not w["scraped"] and w["rj_code"].startswith(("RJ", "VJ", "BJ")):
                    targets.append(w)
        if not targets:
            return

        with self._lock:
            self._status["phase"] = "scraping"
            self._status["discovered"] = len(targets)
            self._status["processed"] = 0

        eff_proxy = str(cfg.get("proxy_url", "")) if cfg.get("proxy_enabled", True) else ""
        sc = DLsiteScraper(eff_proxy)
        covers_dir = os.path.join(self.store.data_dir, "covers")
        for w in targets:
            with self._lock:
                self._status["current_item"] = w["rj_code"]
            try:
                meta = sc.fetch_dlsite(w["rj_code"])
                cover_path = ""
                # Only re-download cover if not already cached in covers_dir or force_all
                if meta.get("cover_url") and (force_all or not w["cover_path"].startswith(covers_dir) or not os.path.isfile(w["cover_path"])):
                    try:
                        cover_path = sc.download_cover(
                            meta["cover_url"], covers_dir, w["rj_code"]
                        )
                    except Exception:
                        cover_path = ""
                self.store.update_work_metadata(
                    work_id=w["id"],
                    title=meta["title"],
                    circle=meta["circle"],
                    vas=meta["vas"],
                    tags=meta["tags"],
                    series=meta["series"],
                    release_date=meta["release_date"],
                    cover_path=cover_path,
                    mark_scraped=True,
                    age_rating=meta.get("age_rating", ""),
                )
                with self._lock:
                    self._status["processed"] += 1
                    self._status["scraped"] += 1
            except Exception:
                with self._lock:
                    self._status["processed"] += 1
                    self._status["scrape_failed"] += 1
