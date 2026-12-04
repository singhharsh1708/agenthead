"""Heading anchors, as GitHub generates them."""
from __future__ import annotations

import re

_REMOVE = re.compile(r"[^\w\- ]", re.UNICODE)


def anchor_for(title: str) -> str:
    """Lowercase, drop punctuation other than - and _, and turn spaces into -."""
    text = re.sub(r"`([^`]*)`", r"\1", title)
    return _REMOVE.sub("", text.strip().lower()).replace(" ", "-")
