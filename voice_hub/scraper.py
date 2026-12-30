"""DLsite product.json metadata scraper & local cover downloader."""

from __future__ import annotations

import json
import os
import re
import time
import urllib.error
import urllib.request
from typing import Any
from urllib.parse import urlsplit

_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)


def _validate_cover_url(url: str) -> None:
    try:
        u = urlsplit(url)
        host = (u.hostname or "").lower()
        port = u.port
    except ValueError:
        raise ValueError("非法封面地址")
    if u.scheme not in ("http", "https") or not host:
        raise ValueError("封面地址必须为 http/https")
    if u.username or u.password or (port is not None and port not in (80, 443)):
        raise ValueError("非法封面地址")
    allowed = ("dlsite.com", "dlsite.jp", "dlsite.net")
    if not any(host == d or host.endswith("." + d) for d in allowed):
        raise ValueError("封面地址域名不受信任")


class _CoverRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Validate every DLsite redirect hop before urllib issues the next request."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        _validate_cover_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class DLsiteScraper:
    def __init__(self, proxy_url: str = ""):
        self.proxy_url = (proxy_url or "").strip()
        proxy_handler = urllib.request.ProxyHandler(
            {"http": self.proxy_url, "https": self.proxy_url}
            if self.proxy_url
            else {}
        )
        self._opener = urllib.request.build_opener(
            proxy_handler,
            _CoverRedirectHandler(),
        )
        self._cover_opener = urllib.request.build_opener(
            urllib.request.ProxyHandler(
                {"http": self.proxy_url, "https": self.proxy_url}
                if self.proxy_url
                else {}
            ),
            _CoverRedirectHandler(),
        )

    @staticmethod
    def _validate_cover_url(url: str) -> None:
        _validate_cover_url(url)

    def _get(self, url: str, timeout: int = 20, *, cover: bool = False) -> bytes:
        if cover:
            self._validate_cover_url(url)
        last_err: Exception | None = None
        for attempt in range(3):
            req = urllib.request.Request(
                url,
                headers={
                    "User-Agent": _USER_AGENT,
                    "Accept": "application/json, text/plain, */*",
                    "Accept-Language": "ja,zh-CN;q=0.9,en;q=0.8",
                    "Cookie": "adultchecked=1; locale=ja-jp",
                },
            )
            try:
                opener = self._cover_opener if cover else self._opener
                with opener.open(req, timeout=timeout) as resp:
                    if cover:
                        self._validate_cover_url(str(resp.geturl() or url))
                    return resp.read()
            except urllib.error.HTTPError as e:
                if e.code == 404:
                    raise
                last_err = e
            except Exception as e:
                last_err = e
            if attempt < 2:
                time.sleep(0.6 * (attempt + 1))
        raise RuntimeError(str(last_err) if last_err else "request failed")

    def fetch_dlsite(self, rj_code: str) -> dict[str, Any]:
        code = rj_code.strip().upper()
        if not re.match(r"^(RJ|VJ|BJ)\d{6,10}$", code):
            raise ValueError(f"非法的 DLsite 编号: {code}")

        if code.startswith("VJ"):
            sites = ("pro", "soft", "maniax")
        elif code.startswith("BJ"):
            sites = ("books", "maniax", "home")
        else:
            sites = ("maniax", "home", "girls", "bl")

        endpoints = tuple(
            f"https://www.dlsite.com/{s}/api/=/product.json?workno={code}&locale=ja_JP"
            for s in sites
        )
        data = None
        last_err: Exception | None = None
        for url in endpoints:
            try:
                raw = self._get(url, timeout=20)
                parsed = json.loads(raw.decode("utf-8", errors="replace"))
                if isinstance(parsed, list) and parsed and isinstance(parsed[0], dict):
                    data = parsed[0]
                    break
            except Exception as e:
                last_err = e
        if not data:
            raise RuntimeError(f"DLsite 未找到作品 {code}: {last_err}")

        title = str(data.get("work_name") or "").strip()
        circle = str(data.get("maker_name") or "").strip()
        series = str(data.get("title_name") or "").strip()
        release = str(data.get("regist_date") or "").strip()[:10]

        age_cat = data.get("age_category")
        site_id = str(data.get("site_id") or "").lower()
        if age_cat == 3 or str(age_cat) == "3":
            age_rating = "r18"
        elif age_cat == 1 or str(age_cat) == "1":
            age_rating = "all_ages"
        elif age_cat == 2 or str(age_cat) == "2":
            age_rating = "r15"
        elif site_id in ("home", "soft"):
            age_rating = "all_ages"
        else:
            age_rating = "r18"

        vas: list[str] = []
        creaters = data.get("creaters")
        if isinstance(creaters, dict):
            items = creaters.get("voice_by") or []
            if isinstance(items, list):
                for item in items:
                    if isinstance(item, dict):
                        name = str(item.get("name") or "").strip()
                        if name and name not in vas:
                            vas.append(name)

        tags: list[str] = []
        genres = data.get("genres") or []
        if isinstance(genres, list):
            for g in genres:
                if isinstance(g, dict):
                    name = str(g.get("name") or "").strip()
                    if name and name not in tags:
                        tags.append(name)

        cover_url = ""
        img_main = data.get("image_main")
        if isinstance(img_main, dict) and img_main.get("url"):
            cover_url = str(img_main["url"]).strip()
        elif isinstance(data.get("work_image"), str):
            cover_url = data["work_image"].strip()
        if cover_url.startswith("//"):
            cover_url = "https:" + cover_url

        return {
            "rj_code": code,
            "title": title,
            "circle": circle,
            "vas": vas,
            "tags": tags,
            "series": series,
            "release_date": release,
            "age_rating": age_rating,
            "cover_url": cover_url,
        }

    def download_cover(self, cover_url: str, covers_dir: str, rj_code: str) -> str:
        if not cover_url:
            return ""
        os.makedirs(covers_dir, exist_ok=True)
        raw = self._get(cover_url, timeout=25, cover=True)
        if len(raw) < 512:
            raise RuntimeError("cover image too small")
        ext = ".jpg"
        low = cover_url.lower().split("?", 1)[0]
        for cand in (".png", ".webp", ".jpeg", ".jpg"):
            if low.endswith(cand):
                ext = ".jpg" if cand == ".jpeg" else cand
                break
        target = os.path.join(covers_dir, f"{rj_code.upper()}{ext}")
        tmp = target + ".tmp"
        with open(tmp, "wb") as f:
            f.write(raw)
        os.replace(tmp, target)
        return target
