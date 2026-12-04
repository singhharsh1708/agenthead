# docbuild

Builds the documentation site in `site/` into static HTML: renders pages,
adds a table of contents to each, checks links and writes the search index.

```sh
python -m docbuild build site/ --out public/
```

The table of contents rules are in `docs/toc.md`.
