"""quill build --site site.json --out public/"""
from __future__ import annotations

import argparse
from pathlib import Path

from .feeds import rss
from .posts import load_posts
from .render import render_markdown
from .site import load_site


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="quill")
    parser.add_argument("command", choices=["build"])
    parser.add_argument("--site", type=Path, default=Path("site.json"))
    parser.add_argument("--out", type=Path, default=Path("public"))
    parser.add_argument("--drafts", action="store_true")
    args = parser.parse_args(argv)
    site = load_site(args.site)
    posts = load_posts(Path("content/posts"), include_drafts=args.drafts)
    for post in posts:
        target = args.out / post.url.strip("/") / "index.html"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(render_markdown(post.body), encoding="utf-8")
    (args.out / "feed.xml").write_text(rss(posts, site.url, site.title), encoding="utf-8")
    return 0
