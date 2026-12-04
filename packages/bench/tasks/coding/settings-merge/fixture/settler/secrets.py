"""Resolve "secret:<name>" values from a directory of secret files."""
from __future__ import annotations

from pathlib import Path
from typing import Any, Mapping


def resolve_secrets(settings: Any, environ: Mapping[str, str]) -> Any:
    directory = environ.get("SETTLER_SECRETS_DIR")
    if isinstance(settings, dict):
        return {key: resolve_secrets(value, environ) for key, value in settings.items()}
    if isinstance(settings, list):
        return [resolve_secrets(value, environ) for value in settings]
    if isinstance(settings, str) and settings.startswith("secret:"):
        if not directory:
            raise RuntimeError(f"{settings} needs SETTLER_SECRETS_DIR")
        return (Path(directory) / settings[len("secret:"):]).read_text(encoding="utf-8").strip()
    return settings


def mask(settings: Any) -> Any:
    if isinstance(settings, dict):
        return {key: "****" if "password" in key or "token" in key else mask(value) for key, value in settings.items()}
    if isinstance(settings, list):
        return [mask(value) for value in settings]
    return settings
