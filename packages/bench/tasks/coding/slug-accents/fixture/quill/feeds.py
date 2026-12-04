"""An RSS 2.0 feed of the latest posts."""
from __future__ import annotations

from email.utils import format_datetime
from datetime import datetime, time, timezone
from xml.sax.saxutils import escape

from .posts import Post


def rss(posts: list[Post], site_url: str, title: str, limit: int = 20) -> str:
    items = []
    for post in sorted(posts, key=lambda post: post.published, reverse=True)[:limit]:
        stamp = datetime.combine(post.published, time(9, 0), tzinfo=timezone.utc)
        link = site_url.rstrip("/") + post.url
        items.append(
            f"<item><title>{escape(post.title)}</title><link>{escape(link)}</link>"
            f"<guid>{escape(link)}</guid><pubDate>{format_datetime(stamp)}</pubDate></item>"
        )
    return (
        '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>'
        f"<title>{escape(title)}</title><link>{escape(site_url)}</link>{''.join(items)}</channel></rss>"
    )
