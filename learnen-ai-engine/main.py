"""Compatibility entrypoint.

Prefer running ``uvicorn app.main:app``. This module is kept only so the
historical ``uvicorn main:app`` command keeps working and cannot drift from
the real application factory.
"""

from app.main import app

__all__ = ["app"]
