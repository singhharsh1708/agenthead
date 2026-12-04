"""Tables of contents for documentation pages."""
from __future__ import annotations

import re
from dataclasses import dataclass

from .anchors import anchor_for

_HEADING = re.compile(r"^(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$")


@dataclass(frozen=True)
class TocEntry:
    level: int
    title: str
    anchor: str


def build_toc(markdown: str, max_level: int = 3) -> list[TocEntry]:
    """The page's headings down to `max_level`, with the anchors they render with."""
    entries = []
    for line in markdown.splitlines():
        match = _HEADING.match(line)
        if not match:
            continue
        level = len(match.group(1))
        title = match.group(2).strip()
        if level <= max_level:
            entries.append(TocEntry(level, title, anchor_for(title)))
    return entries


def render_toc(entries: list[TocEntry]) -> str:
    """Nested Markdown list of links."""
    if not entries:
        return ""
    top = min(entry.level for entry in entries)
    return "\n".join(f"{'  ' * (entry.level - top)}- [{entry.title}](#{entry.anchor})" for entry in entries)
