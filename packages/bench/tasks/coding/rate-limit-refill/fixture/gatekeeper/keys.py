"""API key checks against the hashed key store."""
from __future__ import annotations

import hashlib
import hmac
import re
from dataclasses import dataclass

_KEY = re.compile(r"^gk_(live|test)_[0-9a-f]{32}$")


@dataclass(frozen=True)
class Client:
    name: str
    groups: frozenset[str]


def hash_key(key: str) -> str:
    return hashlib.sha256(key.encode("ascii")).hexdigest()


class KeyStore:
    def __init__(self, hashed: dict[str, Client]) -> None:
        self._hashed = hashed

    def authenticate(self, key: str | None) -> Client | None:
        if not key or not _KEY.match(key):
            return None
        digest = hash_key(key)
        for stored, client in self._hashed.items():
            if hmac.compare_digest(stored, digest):
                return client
        return None
