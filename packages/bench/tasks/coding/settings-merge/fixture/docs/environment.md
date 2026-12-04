# Environment variables

`APP__` variables override settings. Double underscores separate levels and
names are lowercased, so `APP__DATABASE__POOL__MAX=20` sets
`database.pool.max`.

Values are parsed as JSON when they look like JSON (numbers, `true`, `false`,
`null`, lists and objects); anything else is a string. `APP__LOGGING__LEVEL=debug`
is the string `"debug"`; `APP__DATABASE__PORT=6543` is the number 6543.

Variables that do not start with `APP__` are ignored.
