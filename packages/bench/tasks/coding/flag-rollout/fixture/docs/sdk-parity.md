# SDK parity

The Node, Go and Python SDKs must give every user the same answer for the same
definitions. The parity suite in the main repository runs 50,000 recorded
evaluations against each SDK on release.

Things that must match exactly:

- the bucket of every (flag, user) pair, see `flags.md`;
- rule operators: `equals`, `in`, `startsWith`, `semverAtLeast`;
- how missing attributes behave: a rule on a missing attribute never matches.

Things that may differ: logging, metrics, and how definitions are synced.
