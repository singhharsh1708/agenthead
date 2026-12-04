# Link checking

`docbuild check` follows every relative link in `site/` and reports links to
missing pages or missing anchors. External links are only checked with
`--external`, which sends HEAD requests with a five second timeout.
