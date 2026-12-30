#!/usr/bin/env python3
"""VOICE HUB entrypoint — self-hosted ASMR & gallery server."""

from __future__ import annotations

import os
import signal
import sys
import threading
import time

from voice_hub.auth import AuthService
from voice_hub.db import Store
from voice_hub.scanner import ScanManager
from voice_hub.server import VoiceHubServer


def _env_or(key: str, default: str) -> str:
    val = os.environ.get(key, "").strip()
    return val if val else default


def main() -> None:
    host = _env_or("VH_HOST", "0.0.0.0")
    port = int(_env_or("VH_PORT", "11020"))
    data_dir = _env_or("VH_DATA_DIR", "/data")
    web_dir = _env_or(
        "VH_WEB_DIR",
        os.path.join(os.path.dirname(os.path.abspath(__file__)), "web"),
    )
    workers = max(1, int(_env_or("VH_SCAN_WORKERS", "8")))

    store = Store(data_dir)
    auth_svc = AuthService(store)
    if store.count_users() == 0:
        print(
            "VOICE HUB awaiting first-boot setup: open WebUI to create the initial administrator account.",
            flush=True,
        )

    scan_mgr = ScanManager(store, workers=workers)
    stop_event = threading.Event()

    def _auto_scan_loop() -> None:
        last_run = time.monotonic()
        while not stop_event.wait(60.0):
            try:
                cfg = store.get_settings()
                interval_min = int(cfg.get("watch_interval_min", 0))
                if interval_min > 0 and (time.monotonic() - last_run) >= interval_min * 60:
                    last_run = time.monotonic()
                    scan_mgr.start_scan(scrape_missing=False)
            except Exception:
                pass

    threading.Thread(target=_auto_scan_loop, daemon=True).start()

    srv = VoiceHubServer((host, port), store, auth_svc, scan_mgr, web_dir)

    def _shutdown(signum: int, _frame: object) -> None:
        stop_event.set()
        threading.Thread(target=srv.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _shutdown)
    signal.signal(signal.SIGINT, _shutdown)

    st = store.get_stats(0)
    print(
        f"VOICE HUB listening on http://{host}:{port} "
        f"(engine=Python {sys.version.split()[0]}, data={data_dir}, "
        f"works={st['works']}, ffmpeg={srv.has_ffmpeg})",
        flush=True,
    )
    try:
        srv.serve_forever(poll_interval=0.5)
    finally:
        stop_event.set()
        srv.server_close()
        store.close()


if __name__ == "__main__":
    main()
