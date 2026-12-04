"""Combining layers of settings."""
from __future__ import annotations

from typing import Any


def deep_merge(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    """Settings from `base` with `override` applied on top."""
    result = base
    for key, value in override.items():
        result[key] = value
    return result


def merge_layers(*layers: dict[str, Any]) -> dict[str, Any]:
    merged: dict[str, Any] = {}
    for layer in layers:
        merged = deep_merge(merged, layer)
    return merged
