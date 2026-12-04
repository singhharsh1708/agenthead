"""The request pipeline: authenticate, route, rate limit."""
from __future__ import annotations

from dataclasses import dataclass

from .keys import KeyStore
from .limits import Limiter
from .routing import Route, match


@dataclass
class Decision:
    status: int
    route: Route | None = None
    headers: dict[str, str] | None = None


def decide(keys: KeyStore, routes: list[Route], limiter: Limiter, path: str, api_key: str | None) -> Decision:
    client = keys.authenticate(api_key)
    if client is None:
        return Decision(401)
    route = match(routes, path)
    if route is None:
        return Decision(404)
    if route.group not in client.groups:
        return Decision(403, route)
    allowed, wait = limiter.check(client.name, route.group)
    if not allowed:
        return Decision(429, route, {"retry-after": str(max(1, round(wait)))})
    return Decision(200, route)
