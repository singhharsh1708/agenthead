"""A deliberately small Markdown subset: headings, paragraphs, emphasis, links, code."""
from __future__ import annotations

import html
import re

_LINK = re.compile(r"\[([^\]]+)\]\(([^)\s]+)\)")
_STRONG = re.compile(r"\*\*(.+?)\*\*")
_EM = re.compile(r"\*(.+?)\*")
_CODE = re.compile(r"`([^`]+)`")


def inline(text: str) -> str:
    text = html.escape(text, quote=False)
    text = _CODE.sub(r"<code>\1</code>", text)
    text = _STRONG.sub(r"<strong>\1</strong>", text)
    text = _EM.sub(r"<em>\1</em>", text)
    return _LINK.sub(r'<a href="\2">\1</a>', text)


def render_markdown(source: str) -> str:
    blocks = []
    for block in re.split(r"\n\s*\n", source.strip()):
        if block.startswith("```"):
            code = block.strip("`").split("\n", 1)[-1]
            blocks.append(f"<pre><code>{html.escape(code)}</code></pre>")
        elif match := re.match(r"^(#{1,6})\s+(.*)", block):
            level = len(match.group(1))
            blocks.append(f"<h{level}>{inline(match.group(2))}</h{level}>")
        else:
            blocks.append(f"<p>{inline(' '.join(block.split()))}</p>")
    return "\n".join(blocks)
