"""Tables of contents for documentation pages."""
from __future__ import annotations

import re
from dataclasses import dataclass

from .anchors import anchor_for

_HEADING = re.compile(r"^(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$")
_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")


@dataclass(frozen=True)
class TocEntry:
    level: int
    title: str
    anchor: str


def build_toc(markdown: str, max_level: int = 3) -> list[TocEntry]:
    """The page's headings down to `max_level`, with the anchors they render with."""
    entries = []
    seen: dict[str, int] = {}
    fence = ""
    for line in markdown.splitlines():
        opening = _FENCE.match(line)
        if fence:
            if opening and opening.group(1)[0] == fence[0] and len(opening.group(1)) >= len(fence) \
                    and not line.strip().strip(fence[0]):
                fence = ""
            continue
        if opening:
            fence = opening.group(1)
            continue
        match = _HEADING.match(line)
        if not match:
            continue
        level = len(match.group(1))
        title = match.group(2).strip()
        anchor = anchor_for(title)
        if anchor in seen:
            seen[anchor] += 1
            anchor = f"{anchor}-{seen[anchor]}"
        else:
            seen[anchor] = 0
        if level <= max_level:
            entries.append(TocEntry(level, title, anchor))
    return entries


def render_toc(entries: list[TocEntry]) -> str:
    """Nested Markdown list of links."""
    if not entries:
        return ""
    top = min(entry.level for entry in entries)
    return "\n".join(f"{'  ' * (entry.level - top)}- [{entry.title}](#{entry.anchor})" for entry in entries)
