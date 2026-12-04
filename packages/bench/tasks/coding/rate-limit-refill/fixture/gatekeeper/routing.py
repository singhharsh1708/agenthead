"""Longest-prefix routing from routes.json."""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Route:
    prefix: str
    upstream: str
    group: str


def load_routes(path: Path) -> list[Route]:
    routes = [Route(**entry) for entry in json.loads(path.read_text(encoding="utf-8"))]
    return sorted(routes, key=lambda route: len(route.prefix), reverse=True)


def match(routes: list[Route], path: str) -> Route | None:
    for route in routes:
        if path == route.prefix or path.startswith(route.prefix.rstrip("/") + "/"):
            return route
    return None
