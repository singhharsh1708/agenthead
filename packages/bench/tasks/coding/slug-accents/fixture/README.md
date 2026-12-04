# quill

A static blog generator for people who write in Markdown and publish to a
plain web server.

```sh
quill build --site site.json --out public/
```

Posts live in `content/posts/` with a small front matter block. URLs follow
`docs/urls.md`; themes are Jinja-free HTML templates with `{{ placeholders }}`.
