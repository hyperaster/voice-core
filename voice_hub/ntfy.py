"""Built-in notification publisher: NTFY (with same-origin redirect guard) and SMTP Email."""

from __future__ import annotations

import html
import json
import os
import re
import smtplib
import ssl
import urllib.error
import urllib.parse
import urllib.request
from email.message import EmailMessage
from typing import Any


class _SameOriginRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Reject cross-host, non-http(s), HTTPS->HTTP downgrade, or credentialed redirects."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> urllib.request.Request | None:
        resolved = urllib.parse.urljoin(req.full_url, newurl)
        orig = urllib.parse.urlsplit(req.full_url)
        dest = urllib.parse.urlsplit(resolved)

        dest_scheme = dest.scheme.lower()
        orig_scheme = orig.scheme.lower()
        if dest_scheme not in ("http", "https"):
            raise urllib.error.HTTPError(
                resolved, code, f"拒绝重定向到非 HTTP/HTTPS 协议: {dest_scheme}", headers, fp
            )
        if dest.username is not None or dest.password is not None or "@" in dest.netloc:
            raise urllib.error.HTTPError(
                resolved, code, "拒绝包含凭据的重定向目标", headers, fp
            )
        if orig_scheme == "https" and dest_scheme != "https":
            raise urllib.error.HTTPError(
                resolved, code, "拒绝从 HTTPS 降级到 HTTP 的重定向", headers, fp
            )

        orig_host = (orig.hostname or "").lower()
        dest_host = (dest.hostname or "").lower()
        orig_port = orig.port or (443 if orig_scheme == "https" else 80)
        dest_port = dest.port or (443 if dest_scheme == "https" else 80)
        if dest_host != orig_host or dest_port != orig_port:
            raise urllib.error.HTTPError(
                resolved, code, f"拒绝跨主机重定向: {orig_host}:{orig_port} -> {dest_host}:{dest_port}", headers, fp
            )

        return super().redirect_request(req, fp, code, msg, headers, resolved)


_DIRECT_OPENER = urllib.request.build_opener(
    urllib.request.ProxyHandler({}),
    _SameOriginRedirectHandler(),
)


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


def _clean_header(val: Any) -> str:
    """Strip CR, LF, and NUL bytes to prevent SMTP header injection."""
    return str(val or "").replace("\r", "").replace("\n", "").replace("\x00", "").strip()


def _parse_smtp_host_port(raw: str, security: str) -> tuple[str, int]:
    default_port = 465 if security == "ssl" else (587 if security == "starttls" else 25)
    text = _clean_header(raw)
    if not text:
        raise ValueError("未配置邮件中继 / SMTP 地址")
    if "://" in text:
        parsed = urllib.parse.urlsplit(text)
        host = (parsed.hostname or "").strip()
        port = parsed.port or default_port
    elif text.startswith("["):
        m = re.match(r"^\[([^\]]+)\](?::(\d+))?$", text)
        if not m:
            raise ValueError("SMTP 地址格式无效")
        host = m.group(1).strip()
        port = int(m.group(2)) if m.group(2) else default_port
    elif ":" in text:
        host_part, port_part = text.rsplit(":", 1)
        host = host_part.strip()
        try:
            port = int(port_part.strip())
        except ValueError:
            raise ValueError("SMTP 端口必须为数字")
    else:
        host = text
        port = default_port
    if not host:
        raise ValueError("未配置有效的邮件中继 / SMTP 主机")
    if not (1 <= port <= 65535):
        raise ValueError("SMTP 端口必须在 1-65535 之间")
    return host, port


def _parse_recipients(raw: Any) -> list[str]:
    text = _clean_header(raw)
    if not text:
        raise ValueError("未配置通知接收邮箱")
    out: list[str] = []
    seen: set[str] = set()
    for part in re.split(r"[,;\s]+", text):
        addr = _clean_header(part)
        if not addr:
            continue
        if "@" not in addr or addr.startswith("@") or addr.endswith("@"):
            raise ValueError(f"接收邮箱格式无效: {addr}")
        if addr not in seen:
            seen.add(addr)
            out.append(addr)
    if not out:
        raise ValueError("未配置通知接收邮箱")
    return out


def _render_email_html(subject: str, message: str, click_url: str) -> str:
    esc_subject = html.escape(subject)
    lines_html = "".join(
        f'<div style="margin:0 0 6px 0;color:#d6dbe4;font-size:13px;line-height:1.6;">{html.escape(line)}</div>'
        for line in (message or "").splitlines()
        if line.strip()
    ) or '<div style="color:#9aa4b2;font-size:13px;">(无正文内容)</div>'

    btn_html = ""
    safe_click = _clean_header(click_url)
    if safe_click.startswith(("http://", "https://")):
        esc_click = html.escape(safe_click, quote=True)
        btn_html = (
            f'<div style="margin-top:18px;">'
            f'<a href="{esc_click}" style="display:inline-block;padding:9px 16px;'
            f'background:#f3c704;color:#14171c;text-decoration:none;font-weight:700;'
            f'font-size:12px;letter-spacing:0.06em;">OPEN // 查看详情</a></div>'
        )

    return (
        '<!doctype html><html><body style="margin:0;padding:20px;background:#0b0d10;'
        'font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;">'
        '<div style="max-width:560px;margin:0 auto;background:#14171c;border:1px solid #2b313c;'
        'border-top:4px solid #f3c704;">'
        '<div style="padding:14px 18px;border-bottom:1px solid #2b313c;background:#181c23;">'
        '<div style="font-family:monospace;font-size:10px;letter-spacing:0.12em;color:#f3c704;font-weight:700;">'
        'VOICE HUB // NOTIFICATION</div>'
        f'<div style="margin-top:4px;font-size:16px;font-weight:700;color:#f4f6f9;">{esc_subject}</div>'
        '</div>'
        f'<div style="padding:18px;">{lines_html}{btn_html}</div>'
        '<div style="padding:10px 18px;border-top:1px solid #2b313c;font-family:monospace;'
        'font-size:10px;color:#748091;">ENDFIELD // ACOUSTIC ARCHIVE TERMINAL</div>'
        '</div></body></html>'
    )


def send_email(cfg: dict[str, Any], card: dict[str, Any]) -> str:
    recipients = _parse_recipients(cfg.get("mail_to", ""))

    security = _clean_header(
        cfg.get("mail_security") or os.environ.get("MAIL_SECURITY") or "none"
    ).lower()
    if security not in ("none", "starttls", "ssl"):
        security = "none"

    raw_relay = _clean_header(cfg.get("mail_relay_host") or os.environ.get("MAIL_RELAY_HOST") or "")
    host, port = _parse_smtp_host_port(raw_relay, security)

    mail_from = _clean_header(
        cfg.get("mail_from") or os.environ.get("MAIL_FROM") or ""
    ) or recipients[0]
    if "@" not in mail_from:
        raise ValueError(f"发件人邮箱格式无效: {mail_from}")

    prefix = _clean_header(cfg.get("mail_subject_prefix") or "[VOICE HUB]")
    raw_title = _clean_header(card.get("title") or "通知")
    if prefix and not raw_title.startswith(prefix):
        subject = f"{prefix} {raw_title}".strip()
    else:
        subject = raw_title or prefix or "[VOICE HUB]"

    message_text = str(card.get("message") or "").replace("\x00", "")
    click_url = _clean_header(card.get("click") or "")
    plain_body = message_text
    if click_url:
        plain_body = f"{plain_body}\n\n查看详情：{click_url}".strip()

    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = mail_from
    msg["To"] = ", ".join(recipients)
    msg.set_content(plain_body)
    msg.add_alternative(_render_email_html(subject, message_text, click_url), subtype="html")

    username = _clean_header(cfg.get("mail_username") or "")
    password = str(cfg.get("mail_password") or "").replace("\x00", "")

    try:
        if security == "ssl":
            ctx = ssl.create_default_context()
            with smtplib.SMTP_SSL(host, port, timeout=10, context=ctx) as server:
                server.ehlo()
                if username:
                    server.login(username, password)
                server.send_message(msg, from_addr=mail_from, to_addrs=recipients)
        else:
            with smtplib.SMTP(host, port, timeout=10) as server:
                server.ehlo()
                if security == "starttls":
                    ctx = ssl.create_default_context()
                    server.starttls(context=ctx)
                    server.ehlo()
                if username:
                    server.login(username, password)
                server.send_message(msg, from_addr=mail_from, to_addrs=recipients)
    except smtplib.SMTPAuthenticationError as e:
        raise RuntimeError(f"SMTP 认证失败，请检查账号或密码/授权码：{e}") from e
    except smtplib.SMTPResponseException as e:
        err_msg = e.smtp_error.decode("utf-8", errors="replace") if isinstance(e.smtp_error, bytes) else str(e.smtp_error)
        if e.smtp_code == 501 or "mail from" in err_msg.lower():
            raise RuntimeError(
                f"SMTP 发件人校验失败 (501)：当前发件人 ({mail_from}) 与 SMTP 登录账号不一致或格式被拒绝，"
                f"请在「高级 SMTP 选项」中将自定义发件人设为与登录邮箱一致。详情：{err_msg}"
            ) from e
        raise RuntimeError(f"SMTP 服务返回错误 ({e.smtp_code})：{err_msg}") from e
    except smtplib.SMTPException as e:
        err_str = str(e)
        if "501" in err_str or "mail from" in err_str.lower():
            raise RuntimeError(
                f"SMTP 发件人校验失败 (501)：当前发件人 ({mail_from}) 与 SMTP 登录账号不一致或格式被拒绝，"
                f"请在「高级 SMTP 选项」中将自定义发件人设为与登录邮箱一致。详情：{err_str}"
            ) from e
        raise RuntimeError(f"邮件发送失败：{err_str}") from e

    return f"已发送邮件至 {', '.join(recipients)} ({host}:{port}, {security})"


def push_ntfy_card(cfg: dict[str, Any], card: dict[str, Any]) -> str:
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
            errors.append(f"{base}: HTTP {e.code} {e.reason}".strip())
        except Exception as e:
            errors.append(f"{base}: {e}")

    raise RuntimeError("；".join(errors))


def push_card(cfg: dict[str, Any], card: dict[str, Any]) -> str:
    channel = str(cfg.get("notify_channel") or "ntfy").strip().lower()
    if channel == "email":
        return send_email(cfg, card)
    return push_ntfy_card(cfg, card)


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
