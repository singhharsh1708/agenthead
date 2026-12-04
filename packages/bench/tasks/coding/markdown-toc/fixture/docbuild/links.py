"""Find relative links that point at missing pages."""
from __future__ import annotations

import re
from pathlib import Path

_LINK = re.compile(r"\]\(([^)#\s]+)(#[^)\s]*)?\)")


def broken_links(site: Path) -> list[tuple[str, str]]:
    problems = []
    pages = {path.relative_to(site).as_posix() for path in site.rglob("*.md")}
    for page in sorted(pages):
        text = (site / page).read_text(encoding="utf-8")
        for match in _LINK.finditer(text):
            target = match.group(1)
            if "://" in target or target.startswith("mailto:"):
                continue
            resolved = (Path(page).parent / target).as_posix()
            if resolved not in pages:
                problems.append((page, target))
    return problems
