"""Posts: front matter, dates and URLs."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

from .slugs import slugify, unique_slug


@dataclass
class Post:
    title: str
    published: date
    body: str
    tags: list[str] = field(default_factory=list)
    draft: bool = False
    slug: str = ""

    @property
    def url(self) -> str:
        return f"/{self.published.year:04d}/{self.published.month:02d}/{self.slug or slugify(self.title)}/"


def parse_post(text: str) -> Post:
    if not text.startswith("---\n"):
        raise ValueError("a post starts with a --- front matter block")
    header, _, body = text[4:].partition("\n---\n")
    meta: dict[str, str] = {}
    for line in header.splitlines():
        if line.strip():
            key, _, value = line.partition(":")
            meta[key.strip()] = value.strip()
    return Post(
        title=meta["title"],
        published=date.fromisoformat(meta["date"]),
        body=body.lstrip("\n"),
        tags=[tag.strip() for tag in meta.get("tags", "").split(",") if tag.strip()],
        draft=meta.get("draft", "false").lower() == "true",
    )


def assign_slugs(posts: list[Post]) -> list[Post]:
    """Give each post a slug unique within its month, in publication order."""
    taken: dict[tuple[int, int], set[str]] = {}
    for post in sorted(posts, key=lambda post: (post.published, post.title)):
        month = taken.setdefault((post.published.year, post.published.month), set())
        post.slug = unique_slug(slugify(post.title), month)
        month.add(post.slug)
    return posts


def load_posts(directory: Path, include_drafts: bool = False) -> list[Post]:
    posts = [parse_post(path.read_text(encoding="utf-8")) for path in sorted(directory.glob("*.md"))]
    return assign_slugs([post for post in posts if include_drafts or not post.draft])
