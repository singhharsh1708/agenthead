# settler

Loads an application's settings in layers: `config/defaults.json`, then
`config/<environment>.json`, then environment variables. Later layers win.

```python
from settler.loader import load_settings

settings = load_settings("production")
settings["database"]["host"]
```

See `docs/layers.md` for how layers combine and `docs/environment.md` for the
variable naming scheme.
