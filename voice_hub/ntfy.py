"""Built-in ntfy JSON publisher with internal host -> external base fallback."""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Any

_DIRECT_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _truncate(text: Any, max_len: int) -> str:
    clean = " ".join(str(text or "").split())
    if len(clean) <= max_len:
        return clean
    if max_len <= 1:
        return clean[:max_len]
    return clean[: max_len - 1].rstrip() + "…"


def validate_topic(topic: str) -> None:
    t = topic.strip()
    if not t:
        return
    if any(ch in t for ch in (" ", "\t", "\n", "\r", "/", "?", "#")):
        raise ValueError("NTFY TOPIC 不能包含空格、斜杠或特殊字符")


def push_card(cfg: dict[str, Any], card: dict[str, Any]) -> str:
    topic = str(cfg.get("ntfy_topic", "")).strip()
    if not topic:
        raise ValueError("未配置 NTFY TOPIC")
    validate_topic(topic)

    endpoints: list[str] = []
    for key in ("ntfy_host", "ntfy_base"):
        base = str(cfg.get(key, "")).strip().rstrip("/")
        if base and base not in endpoints:
            endpoints.append(base)
    if not endpoints:
        raise ValueError("未配置 NTFY 服务地址")

    payload: dict[str, Any] = {
        "topic": topic,
        "title": card.get("title", "[VOICE HUB]"),
        "message": card.get("message", ""),
        "priority": int(card.get("priority", 3)),
    }
    if card.get("tags"):
        payload["tags"] = list(card["tags"])
    if card.get("click"):
        payload["click"] = str(card["click"])

    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    token = str(cfg.get("ntfy_token", "")).strip()

    errors: list[str] = []
    for base in endpoints:
        headers = {
            "Content-Type": "application/json; charset=utf-8",
            "User-Agent": "VOICE-HUB/1.0",
        }
        if token:
            headers["Authorization"] = f"Bearer {token}"
        req = urllib.request.Request(base + "/", data=body, headers=headers, method="POST")
        try:
            with _DIRECT_OPENER.open(req, timeout=12) as resp:
                if 200 <= resp.status < 300:
                    detail = f"已推送至 {base}/{topic} (HTTP {resp.status})"
                    if errors:
                        detail += "；已回退（" + "；".join(errors) + "）"
                    return detail
                errors.append(f"{base}: HTTP {resp.status}")
        except urllib.error.HTTPError as e:
            errors.append(f"{base}: HTTP {e.code}")
        except Exception as e:
            errors.append(f"{base}: {e}")

    raise RuntimeError("；".join(errors))


def format_single_work_card(w: dict[str, Any], pub_url: str = "") -> dict[str, Any]:
    rj = str(w.get("rj_code") or "").strip().upper()
    raw_title = " ".join(str(w.get("title") or "").split())
    title_short = _truncate(raw_title, 36)

    if rj and title_short and raw_title.upper() != rj:
        card_title = f"[VOICE HUB] 新入库：{rj} {title_short}"
    elif rj:
        card_title = f"[VOICE HUB] 新入库：{rj}"
    else:
        card_title = f"[VOICE HUB] 新入库：{title_short or '新作品'}"

    lines: list[str] = []
    if rj:
        lines.append(f"编号：{rj}")

    circle = " ".join(str(w.get("circle") or "").split())
    if circle:
        lines.append(f"社团：{circle}")

    vas = [str(v).strip() for v in (w.get("vas") or []) if str(v).strip()]
    if vas:
        lines.append(f"声优：{' / '.join(vas[:4])}")

    tags = [str(t).strip() for t in (w.get("tags") or []) if str(t).strip()]
    if tags:
        lines.append(f"标签：{' · '.join(tags[:6])}")

    if w.get("has_subtitle"):
        lines.append("字幕：含字幕")

    if not lines and raw_title:
        lines.append(raw_title)

    base = str(pub_url or "").strip().rstrip("/")
    wid = w.get("id")
    click = f"{base}/#work/{wid}" if (base and wid is not None) else ""

    return {
        "title": card_title,
        "message": "\n".join(lines),
        "priority": 3,
        "tags": ["headphones", "sparkles"],
        "click": click,
    }


def format_batch_works_card(
    works: list[dict[str, Any]],
    pub_url: str = "",
    limit: int = 8,
) -> dict[str, Any]:
    lines: list[str] = []
    for idx, w in enumerate(works[:limit], 1):
        rj = str(w.get("rj_code") or "").strip().upper()
        raw_title = " ".join(str(w.get("title") or "").split())
        title_short = _truncate(raw_title, 32)
        circle = _truncate(w.get("circle") or "", 18)

        if rj and title_short and raw_title.upper() != rj:
            entry = f"{rj} · {title_short}"
        else:
            entry = rj or title_short or "未命名作品"
        if circle:
            entry = f"{entry}（{circle}）"
        lines.append(f"{idx}. {entry}")

    remaining = len(works) - limit
    if remaining > 0:
        lines.append(f"… 其余 {remaining} 部")

    return {
        "title": f"[VOICE HUB] 新入库 {len(works)} 部作品",
        "message": "\n".join(lines),
        "priority": 3,
        "tags": ["headphones", "package"],
        "click": str(pub_url or "").strip().rstrip("/"),
    }


def push_new_works(cfg: dict[str, Any], works: list[dict[str, Any]]) -> None:
    if not cfg.get("ntfy_enabled") or not works:
        return
    pub_url = str(cfg.get("public_url", "")).strip().rstrip("/")

    if len(works) <= 3:
        for w in works:
            try:
                push_card(cfg, format_single_work_card(w, pub_url))
            except Exception:
                pass
        return

    try:
        push_card(cfg, format_batch_works_card(works, pub_url))
    except Exception:
        pass
