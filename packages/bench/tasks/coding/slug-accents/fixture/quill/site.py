"""Site settings from site.json."""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Site:
    title: str
    url: str
    author: str
    theme: str = "default"
    posts_per_page: int = 10


def load_site(path: Path) -> Site:
    data = json.loads(path.read_text(encoding="utf-8"))
    unknown = set(data) - set(Site.__dataclass_fields__)
    if unknown:
        raise ValueError(f"unknown site settings: {', '.join(sorted(unknown))}")
    return Site(**data)
