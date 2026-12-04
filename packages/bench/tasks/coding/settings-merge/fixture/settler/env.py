"""Settings overrides from APP__ environment variables."""
from __future__ import annotations

import json
from typing import Any, Mapping

PREFIX = "APP__"


def parse_value(raw: str) -> Any:
    try:
        return json.loads(raw)
    except ValueError:
        return raw


def env_overrides(environ: Mapping[str, str], prefix: str = PREFIX) -> dict[str, Any]:
    """Nested settings from variables such as APP__DATABASE__PORT=6543."""
    overrides: dict[str, Any] = {}
    for name, raw in sorted(environ.items()):
        if not name.startswith(prefix):
            continue
        path = [part.lower() for part in name[len(prefix):].split("__") if part]
        if not path:
            continue
        node = overrides
        for part in path[:-1]:
            node = node.setdefault(part, {})
        node[path[-1]] = parse_value(raw)
    return overrides
