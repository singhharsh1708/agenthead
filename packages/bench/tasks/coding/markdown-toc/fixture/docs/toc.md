# Table of contents

Every page gets a table of contents built from its ATX headings (`#` to
`######`), down to `max_level` (3 unless the page sets `toc_depth`).

- Lines inside fenced code blocks are code, not headings. A fence opens with
  three or more backticks or tildes (indented by at most three spaces) and
  closes with a line of the same character, at least as long as the opening
  one; a different or shorter fence inside it is just code.
- Anchors match the ids GitHub gives headings: lowercase, with punctuation
  other than `-` and `_` removed and spaces turned into `-`.
- When an anchor occurs again on the same page, the second occurrence gets
  `-1`, the third `-2`, and so on. Every heading on the page counts, including
  those deeper than `max_level`, because the rendered page gives all headings
  ids.
