"""Fast pure-Python header-only audio duration parser and media classifier."""

from __future__ import annotations

import json
import math
import os
import re
import shutil
import struct
import subprocess
import threading
from typing import Any, BinaryIO

KIND_AUDIO = "audio"
KIND_VIDEO = "video"
KIND_IMAGE = "image"
KIND_SUBTITLE = "subtitle"
KIND_TEXT = "text"
KIND_PDF = "pdf"
KIND_OTHER = "other"

AUDIO_EXTS = {".mp3", ".wav", ".flac", ".m4a", ".ogg", ".opus", ".aac", ".wma"}
VIDEO_EXTS = {".mp4", ".webm", ".mkv", ".mov"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".bmp"}
SUBTITLE_EXTS = {".vtt", ".lrc", ".srt"}
TEXT_EXTS = {".txt", ".md"}
IGNORED_EXTS = {
    ".rpgmvo", ".rpgmvp", ".pak", ".dll", ".exe", ".ini", ".db", ".url", ".lnk",
}

_MP3_BITRATES_V1_L3 = (0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0)
_MP3_BITRATES_V2_L3 = (0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0)
_MP3_SR_V1 = (44100, 48000, 32000, 0)
_MP3_SR_V2 = (22050, 24000, 16000, 0)
_MP3_SR_V25 = (11025, 12000, 8000, 0)


def classify(filename: str) -> str:
    low = filename.lower()
    if low.startswith(".") or low in ("thumbs.db", "desktop.ini"):
        return KIND_OTHER
    _, ext = os.path.splitext(low)
    if ext in IGNORED_EXTS:
        return KIND_OTHER
    if ext in AUDIO_EXTS:
        return KIND_AUDIO
    if ext in VIDEO_EXTS:
        return KIND_VIDEO
    if ext in IMAGE_EXTS:
        return KIND_IMAGE
    if ext in SUBTITLE_EXTS:
        return KIND_SUBTITLE
    if ext in TEXT_EXTS:
        return KIND_TEXT
    if ext == ".pdf":
        return KIND_PDF
    return KIND_OTHER


def is_audio(filename: str) -> bool:
    return classify(filename) == KIND_AUDIO


def is_video(filename: str) -> bool:
    return classify(filename) == KIND_VIDEO


_VIDEO_INFO_LOCK = threading.Lock()
_VIDEO_INFO_CACHE: dict[tuple[str, int, int], dict[str, Any]] = {}


def probe_video_info(path: str) -> dict[str, Any]:
    """Probe video duration and dimensions via ffprobe (cached by file stat)."""
    try:
        st = os.stat(path)
        key = (path, st.st_mtime_ns, st.st_size)
    except OSError:
        return {"duration_sec": 0.0, "width": 0, "height": 0}

    with _VIDEO_INFO_LOCK:
        cached = _VIDEO_INFO_CACHE.get(key)
        if cached is not None:
            return dict(cached)

    info = {"duration_sec": 0.0, "width": 0, "height": 0}
    ffprobe = shutil.which("ffprobe")
    if ffprobe:
        try:
            res = subprocess.run(
                [
                    ffprobe,
                    "-v",
                    "error",
                    "-show_entries",
                    "format=duration:stream=width,height,codec_type",
                    "-of",
                    "json",
                    path,
                ],
                capture_output=True,
                text=True,
                timeout=8,
                check=False,
            )
            if res.returncode == 0 and res.stdout:
                data = json.loads(res.stdout)
                fmt = data.get("format") or {}
                try:
                    d = float(fmt.get("duration") or 0)
                    if math.isfinite(d) and d > 0:
                        info["duration_sec"] = round(d, 2)
                except (TypeError, ValueError):
                    pass
                for s in data.get("streams") or []:
                    if s.get("codec_type") == "video":
                        try:
                            info["width"] = int(s.get("width") or 0)
                            info["height"] = int(s.get("height") or 0)
                        except (TypeError, ValueError):
                            pass
                        break
        except (OSError, ValueError, json.JSONDecodeError, subprocess.TimeoutExpired):
            pass

    if info["duration_sec"] <= 0:
        d_fallback = probe_duration(path)
        if d_fallback > 0:
            info["duration_sec"] = float(d_fallback)

    with _VIDEO_INFO_LOCK:
        if len(_VIDEO_INFO_CACHE) > 512:
            _VIDEO_INFO_CACHE.clear()
        _VIDEO_INFO_CACHE[key] = dict(info)
    return info


_FFMPEG_DUR_RE = re.compile(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)")


def _probe_ffprobe(path: str) -> int:
    ffprobe = shutil.which("ffprobe")
    if ffprobe:
        try:
            res = subprocess.run(
                [
                    ffprobe,
                    "-v",
                    "error",
                    "-show_entries",
                    "format=duration",
                    "-of",
                    "default=noprint_wrappers=1:nokey=1",
                    path,
                ],
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
            if res.returncode == 0 and res.stdout:
                first = res.stdout.strip().splitlines()[0].strip()
                val = float(first)
                if math.isfinite(val) and val > 0:
                    return int(val)
        except (OSError, ValueError, IndexError, subprocess.TimeoutExpired):
            return 0
        return 0

    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg:
        try:
            res = subprocess.run(
                [ffmpeg, "-hide_banner", "-i", path],
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
            m = _FFMPEG_DUR_RE.search(res.stderr or "")
            if m:
                sec = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
                if math.isfinite(sec) and sec > 0:
                    return int(sec)
        except (OSError, ValueError, subprocess.TimeoutExpired):
            return 0
    return 0


def probe_duration(path: str) -> int:
    """Estimate audio duration in seconds via header-only parsing, with ffprobe fallback."""
    ext = os.path.splitext(path)[1].lower()
    dur = 0
    try:
        file_size = os.path.getsize(path)
        if file_size < 16:
            return 0
        with open(path, "rb") as f:
            if ext == ".wav":
                dur = _probe_wav(f, file_size)
            elif ext == ".flac":
                dur = _probe_flac(f)
            elif ext == ".mp3":
                dur = _probe_mp3(f, file_size)
            elif ext in (".m4a", ".mp4"):
                dur = _probe_mp4(f, file_size)
    except OSError:
        return 0
    if dur > 0:
        return dur
    if ext in AUDIO_EXTS:
        return _probe_ffprobe(path)
    return 0


def _probe_wav(f: BinaryIO, file_size: int) -> int:
    hdr = f.read(12)
    if len(hdr) < 12 or hdr[0:4] != b"RIFF" or hdr[8:12] != b"WAVE":
        return 0
    byte_rate = 0
    data_size = 0
    for _ in range(64):
        ch = f.read(8)
        if len(ch) < 8:
            break
        cid = ch[0:4]
        sz = struct.unpack("<I", ch[4:8])[0]
        if cid == b"fmt " and sz >= 16:
            buf = f.read(16)
            if len(buf) < 16:
                break
            byte_rate = struct.unpack("<I", buf[8:12])[0]
            if sz > 16:
                f.seek(sz - 16, os.SEEK_CUR)
        elif cid == b"data":
            data_size = sz
            break
        else:
            skip = sz + (sz & 1)
            f.seek(skip, os.SEEK_CUR)
    if byte_rate <= 0:
        return 0
    if data_size == 0 and file_size > 44:
        data_size = file_size - 44
    return int(data_size // byte_rate)


def _probe_flac(f: BinaryIO) -> int:
    buf = f.read(42)
    if len(buf) < 42 or buf[0:4] != b"fLaC":
        return 0
    if (buf[4] & 0x7F) != 0:
        return 0
    b = buf[18:26]
    sample_rate = (b[0] << 12) | (b[1] << 4) | (b[2] >> 4)
    total_samples = (
        ((b[3] & 0x0F) << 32)
        | (b[4] << 24)
        | (b[5] << 16)
        | (b[6] << 8)
        | b[7]
    )
    if sample_rate <= 0:
        return 0
    return int(total_samples // sample_rate)


def _probe_mp3(f: BinaryIO, file_size: int) -> int:
    offset = 0
    id3 = f.read(10)
    if len(id3) == 10 and id3[0:3] == b"ID3":
        sz = (
            ((id3[6] & 0x7F) << 21)
            | ((id3[7] & 0x7F) << 14)
            | ((id3[8] & 0x7F) << 7)
            | (id3[9] & 0x7F)
        )
        offset = 10 + sz
    if offset >= file_size:
        return 0
    f.seek(offset, os.SEEK_SET)
    buf = f.read(16384)
    n = len(buf)
    i = 0
    while i + 4 < n:
        if buf[i] != 0xFF or (buf[i + 1] & 0xE0) != 0xE0:
            i += 1
            continue
        ver = (buf[i + 1] >> 3) & 0x03
        layer = (buf[i + 1] >> 1) & 0x03
        br_idx = (buf[i + 2] >> 4) & 0x0F
        sr_idx = (buf[i + 2] >> 2) & 0x03
        if ver == 1 or layer != 1 or br_idx in (0, 15) or sr_idx == 3:
            i += 1
            continue
        if ver == 3:
            br = _MP3_BITRATES_V1_L3[br_idx]
            sr = _MP3_SR_V1[sr_idx]
            spf = 1152
        else:
            br = _MP3_BITRATES_V2_L3[br_idx]
            sr = _MP3_SR_V2[sr_idx] if ver == 2 else _MP3_SR_V25[sr_idx]
            spf = 576
        if br == 0 or sr == 0:
            i += 1
            continue

        mono = ((buf[i + 3] >> 6) & 0x03) == 3
        if ver == 3:
            side_info = 17 if mono else 32
        else:
            side_info = 9 if mono else 17
        x_off = i + 4 + side_info
        if x_off + 12 <= n and buf[x_off : x_off + 4] in (b"Xing", b"Info"):
            flags = struct.unpack(">I", buf[x_off + 4 : x_off + 8])[0]
            if flags & 0x01:
                frames = struct.unpack(">I", buf[x_off + 8 : x_off + 12])[0]
                return int((frames * spf) // sr)

        audio_bytes = file_size - offset - i
        if audio_bytes <= 0:
            return 0
        return int((audio_bytes * 8) // (br * 1000))
    return 0


def _probe_mp4(f: BinaryIO, file_size: int) -> int:
    return _scan_mp4_atoms(f, 0, file_size, depth=0)


def _scan_mp4_atoms(f: BinaryIO, start: int, end: int, depth: int) -> int:
    if depth > 6:
        return 0
    pos = start
    while pos + 8 <= end:
        f.seek(pos, os.SEEK_SET)
        hdr = f.read(8)
        if len(hdr) < 8:
            return 0
        size = struct.unpack(">I", hdr[0:4])[0]
        atom = hdr[4:8]
        hdr_len = 8
        if size == 1:
            ext = f.read(8)
            if len(ext) < 8:
                return 0
            size = struct.unpack(">Q", ext)[0]
            hdr_len = 16
        elif size == 0:
            size = end - pos
        if size < hdr_len or pos + size > end:
            return 0

        if atom == b"moov":
            dur = _scan_mp4_atoms(f, pos + hdr_len, pos + size, depth + 1)
            if dur > 0:
                return dur
        elif atom == b"mvhd":
            body = f.read(min(32, size - hdr_len))
            if len(body) >= 20:
                version = body[0]
                if version == 0 and len(body) >= 20:
                    timescale, duration = struct.unpack(">II", body[12:20])
                    if timescale > 0:
                        return int(duration // timescale)
                elif version == 1 and len(body) >= 32:
                    timescale, duration = struct.unpack(">IQ", body[20:32])
                    if timescale > 0:
                        return int(duration // timescale)
        pos += size
    return 0
