# Themes

A theme is a directory with `post.html`, `index.html` and `tag.html`.
Templates use `{{ name }}` placeholders, which are HTML-escaped, and
`{{{ name }}}` for trusted HTML such as rendered post bodies.

Static files in the theme's `static/` directory are copied to the output
unchanged. The default theme lives in `themes/default/`.
