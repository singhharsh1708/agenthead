import os
import sys
from datetime import date

sys.path.insert(0, os.getcwd())

from quill.posts import Post, assign_slugs  # noqa: E402
from quill.slugs import slugify  # noqa: E402

cases = {
    "Crème brûlée at Café Zoë": "creme-brulee-at-cafe-zoe",
    "Señor Piñata, jalapeño naïveté": "senor-pinata-jalapeno-naivete",
    "Über München, über Köln": "uber-munchen-uber-koln",
    "ÉCOLE ÀÇÊ Ô": "ecole-ace-o",
    "Ångström units & Ünïcödé": "angstrom-units-unicode",
    "  --Hello,   World!--  ": "hello-world",
    "Résumé: 10 tips (2026)": "resume-10-tips-2026",
    "日本語": "untitled",
    "!!!": "untitled",
}
for title, expected in cases.items():
    assert slugify(title) == expected, (title, slugify(title), expected)

long_title = "Très " * 30
slug = slugify(long_title)
assert len(slug) <= 80 and slug.startswith("tres-tres") and not slug.endswith("-"), slug
assert all(part == "tres" for part in slug.split("-")), slug

posts = assign_slugs([
    Post("Café notes", date(2026, 3, 2), ""),
    Post("Cafe notes", date(2026, 3, 9), ""),
    Post("Café notes", date(2026, 4, 1), ""),
])
assert [post.url for post in posts] == [
    "/2026/03/cafe-notes/",
    "/2026/03/cafe-notes-2/",
    "/2026/04/cafe-notes/",
], [post.url for post in posts]
