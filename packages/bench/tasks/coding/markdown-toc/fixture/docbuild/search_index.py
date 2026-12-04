"""A small search index: words to the pages and sections that use them."""
from __future__ import annotations

import json
import re
from collections import defaultdict

_WORD = re.compile(r"[a-z0-9]{3,}")
STOP = {"the", "and", "for", "with", "that", "this", "you", "are", "can", "not"}


def build_index(pages: dict[str, str]) -> str:
    index: dict[str, set[str]] = defaultdict(set)
    for name, text in pages.items():
        for word in _WORD.findall(text.lower()):
            if word not in STOP:
                index[word].add(name)
    return json.dumps({word: sorted(names) for word, names in sorted(index.items())}, separators=(",", ":"))
