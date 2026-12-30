"""Authentication: scrypt password hashing + HMAC-SHA256 UID-bound tokens."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from http.cookies import SimpleCookie
from typing import Any, Optional
from urllib.parse import parse_qs, urlsplit

COOKIE_NAME = "vh_session"
TOKEN_TTL_SEC = 30 * 24 * 3600  # 30 days
_SCRYPT_N = 16384
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32


def hash_password(password: str) -> str:
    if len(password) < 6:
        raise ValueError("密码长度至少为 6 位")
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )
    return f"scrypt${_SCRYPT_N}${_SCRYPT_R}${_SCRYPT_P}${salt.hex()}${dk.hex()}"


def verify_password(stored_hash: str, password: str) -> bool:
    try:
        parts = stored_hash.split("$")
        if len(parts) != 6 or parts[0] != "scrypt":
            return False
        n, r, p = int(parts[1]), int(parts[2]), int(parts[3])
        salt = bytes.fromhex(parts[4])
        expected = bytes.fromhex(parts[5])
        derived = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=n,
            r=r,
            p=p,
            dklen=len(expected),
        )
        return hmac.compare_digest(derived, expected)
    except Exception:
        return False


def _b64u_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64u_decode(s: str) -> bytes:
    pad = "=" * ((4 - len(s) % 4) % 4)
    return base64.urlsafe_b64decode(s + pad)


class AuthService:
    def __init__(self, store: Any):
        self.store = store

    def sign_token(self, user: dict[str, Any]) -> str:
        secret = self.store.get_jwt_secret().encode("utf-8")
        payload = {
            "uid": int(user["id"]),
            "ver": int(user.get("token_version", 1)),
            "exp": int(time.time()) + TOKEN_TTL_SEC,
        }
        payload_b64 = _b64u_encode(
            json.dumps(payload, separators=(",", ":")).encode("utf-8")
        )
        sig = hmac.new(secret, payload_b64.encode("ascii"), hashlib.sha256).digest()
        return f"{payload_b64}.{_b64u_encode(sig)}"

    def verify_token(self, token: str) -> Optional[dict[str, Any]]:
        if not token or "." not in token:
            return None
        try:
            payload_b64, sig_b64 = token.split(".", 1)
            secret = self.store.get_jwt_secret().encode("utf-8")
            expected = hmac.new(
                secret, payload_b64.encode("ascii"), hashlib.sha256
            ).digest()
            provided = _b64u_decode(sig_b64)
            if not hmac.compare_digest(expected, provided):
                return None
            payload = json.loads(_b64u_decode(payload_b64).decode("utf-8"))
            if int(payload.get("exp", 0)) < int(time.time()):
                return None
            uid = int(payload["uid"])
            ver = int(payload["ver"])
        except Exception:
            return None

        user = self.store.get_user_by_id(uid, include_secrets=True)
        if not user:
            return None
        if int(user["token_version"]) != ver:
            return None
        return user

    def extract_token(self, headers: Any, raw_path: str) -> str:
        auth_hdr = headers.get("Authorization", "")
        if auth_hdr.lower().startswith("bearer "):
            tok = auth_hdr[7:].strip()
            if tok:
                return tok

        cookie_hdr = headers.get("Cookie", "")
        if cookie_hdr:
            c = SimpleCookie()
            try:
                c.load(cookie_hdr)
                if COOKIE_NAME in c and c[COOKIE_NAME].value:
                    return c[COOKIE_NAME].value
            except Exception:
                pass

        qs = parse_qs(urlsplit(raw_path).query)
        if "token" in qs and qs["token"]:
            return qs["token"][0].strip()
        return ""

    def authenticate_request(self, headers: Any, raw_path: str) -> Optional[dict[str, Any]]:
        tok = self.extract_token(headers, raw_path)
        if not tok:
            return None
        return self.verify_token(tok)

    @staticmethod
    def build_set_cookie(token: str) -> str:
        return (
            f"{COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Lax; "
            f"Max-Age={TOKEN_TTL_SEC}"
        )

    @staticmethod
    def build_clear_cookie() -> str:
        return f"{COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"
