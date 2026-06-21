"""
Basic structured logging; replaces ad-hoc print in critical paths over time.
"""
import logging
import os
import sys


def _configure_stdio_utf8() -> None:
    """Avoid UnicodeEncodeError on Windows cp1252 consoles (emoji in print/log)."""
    for stream in (sys.stdout, sys.stderr):
        if stream is not None and hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


def setup_logging() -> None:
    _configure_stdio_utf8()
    level = (os.environ.get("LOG_LEVEL") or "INFO").upper()
    numeric = getattr(logging, level, logging.INFO)
    root = logging.getLogger()
    if root.handlers:
        return
    root.setLevel(numeric)
    h = logging.StreamHandler(sys.stdout)
    h.setFormatter(
        logging.Formatter("%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    )
    root.addHandler(h)
