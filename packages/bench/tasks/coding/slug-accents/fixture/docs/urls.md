# URLs

A post's URL is `/<year>/<month>/<slug>/`, from its date and its title.

## Slugs

- Slugs are lowercase ASCII letters and digits, with words joined by single
  hyphens and no hyphen at either end.
- Accented letters keep their letter and lose the accent: `é` becomes `e`,
  `ñ` becomes `n` and `ü` becomes `u`. Characters with no ASCII letter in them
  are dropped, and every other character (spaces, punctuation, symbols) only
  separates words.
- A slug longer than 80 characters is cut back to the last whole word.
- A title with nothing left becomes `untitled`.
- When two posts in the same month get the same slug, the later one gets
  `-2`, the next `-3`, and so on.

Tags use the same rules under `/tags/<slug>/`.
