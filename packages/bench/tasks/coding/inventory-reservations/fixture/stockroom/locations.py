"""Bin locations such as A-03-2 (aisle, bay, shelf)."""
from __future__ import annotations

import re

_PATTERN = re.compile(r"^(?P<aisle>[A-Z])-(?P<bay>\d{2})-(?P<shelf>\d)$")


def parse_location(text: str) -> tuple[str, int, int]:
    match = _PATTERN.match(text)
    if not match:
        raise ValueError(f"not a bin location: {text!r}")
    return match["aisle"], int(match["bay"]), int(match["shelf"])


def pick_order(locations: list[str]) -> list[str]:
    """Walk aisles in order, snaking through bays so pickers never double back."""
    def key(location: str) -> tuple:
        aisle, bay, shelf = parse_location(location)
        aisle_index = ord(aisle) - ord("A")
        return (aisle_index, bay if aisle_index % 2 == 0 else -bay, shelf)

    return sorted(locations, key=key)
