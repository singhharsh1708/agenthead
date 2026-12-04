import copy
import json
import os
import sys

sys.path.insert(0, os.getcwd())

from settler.loader import load_settings  # noqa: E402
from settler.merge import deep_merge  # noqa: E402

base = {"a": {"b": 1, "c": {"d": 2, "e": [1, 2]}}, "f": [1], "g": 1}
override = {"a": {"c": {"d": 3, "e": [9]}, "x": {"y": 1}}, "f": [2, 3], "g": {"h": 1}}
before = copy.deepcopy(base)
before_override = copy.deepcopy(override)
merged = deep_merge(base, override)
assert merged == {"a": {"b": 1, "c": {"d": 3, "e": [9]}, "x": {"y": 1}}, "f": [2, 3], "g": {"h": 1}}, merged
assert base == before and override == before_override
assert deep_merge({"a": {"b": 1}}, {"a": None}) == {"a": None}

with open("config/defaults.json", encoding="utf-8") as handle:
    defaults = json.load(handle)

plain = load_settings("production", environ={})
assert plain["database"] == {"host": "db.prod.internal", "port": 5432, "name": "app_prod", "user": "app",
                             "pool": {"min": 1, "max": 50, "timeout_seconds": 30}}, plain["database"]
assert plain["cache"]["namespaces"] == ["pages", "sessions", "rates"]
assert plain["email"]["from"] == "noreply@example.test"

tuned = load_settings("production", environ={"APP__DATABASE__PORT": "6543", "APP__DATABASE__POOL__MAX": "80"})
assert tuned["database"] == dict(plain["database"], port=6543, pool=dict(plain["database"]["pool"], max=80)), tuned["database"]
assert tuned["service"] == {"name": "settler-demo", "port": 8080, "workers": 16, "debug": False}

again = load_settings("production", environ={})
assert again == plain, "a later load must not see an earlier load's overrides"
dev = load_settings("development", environ={})
assert dev["database"]["host"] == "localhost" and dev["database"]["port"] == 5432, dev["database"]
assert dev["service"]["debug"] is True and dev["service"]["port"] == 8080
with open("config/defaults.json", encoding="utf-8") as handle:
    assert json.load(handle) == defaults
