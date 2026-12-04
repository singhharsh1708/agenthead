"""load_settings: defaults, then the environment's file, then variables."""
from __future__ import annotations

import json
import os
from functools import lru_cache
from pathlib import Path
from typing import Any, Mapping

from .env import env_overrides
from .merge import merge_layers
from .secrets import resolve_secrets

CONFIG_DIR = Path(__file__).resolve().parent.parent / "config"
ENVIRONMENTS = ("development", "staging", "production")


@lru_cache(maxsize=None)
def _read_layer(name: str) -> dict[str, Any]:
    path = CONFIG_DIR / f"{name}.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def load_settings(environment: str, environ: Mapping[str, str] | None = None) -> dict[str, Any]:
    if environment not in ENVIRONMENTS:
        raise ValueError(f"unknown environment {environment!r}; expected one of {', '.join(ENVIRONMENTS)}")
    environ = os.environ if environ is None else environ
    settings = merge_layers(_read_layer("defaults"), _read_layer(environment), env_overrides(environ))
    return resolve_secrets(settings, environ)
