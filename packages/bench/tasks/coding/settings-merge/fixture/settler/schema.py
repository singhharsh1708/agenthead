"""Checks that catch typos before the service starts."""
from __future__ import annotations

from typing import Any

REQUIRED = {
    ("service", "port"): int,
    ("database", "host"): str,
    ("database", "port"): int,
    ("database", "name"): str,
    ("logging", "level"): str,
}


def validate(settings: dict[str, Any]) -> list[str]:
    problems = []
    for path, kind in REQUIRED.items():
        node: Any = settings
        for part in path:
            node = node.get(part) if isinstance(node, dict) else None
        if not isinstance(node, kind) or isinstance(node, bool):
            problems.append(f"{'.'.join(path)} must be a {kind.__name__}")
    if settings.get("logging", {}).get("level") not in {"debug", "info", "warning", "error"}:
        problems.append("logging.level must be debug, info, warning or error")
    return problems
