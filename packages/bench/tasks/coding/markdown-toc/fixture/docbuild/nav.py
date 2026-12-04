"""The sidebar, from nav.json."""
from __future__ import annotations

import json
from pathlib import Path


def load_nav(path: Path) -> list[dict]:
    nav = json.loads(path.read_text(encoding="utf-8"))
    for section in nav:
        if "title" not in section or "pages" not in section:
            raise ValueError("each nav section needs a title and pages")
    return nav


def render_nav(nav: list[dict], current: str) -> str:
    parts = []
    for section in nav:
        items = "".join(
            f'<li{" class=current" if page == current else ""}><a href="/{page[:-3]}/">{page}</a></li>'
            for page in section["pages"]
        )
        parts.append(f"<h3>{section['title']}</h3><ul>{items}</ul>")
    return "".join(parts)
