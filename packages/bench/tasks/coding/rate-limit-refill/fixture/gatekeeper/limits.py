"""Per-client buckets for each route group."""
from __future__ import annotations

from dataclasses import dataclass

from .clock import Clock
from .limiter import TokenBucket


@dataclass(frozen=True)
class Limit:
    capacity: float
    rate: float


DEFAULT_LIMITS = {
    "default": Limit(10, 5),
    "search": Limit(20, 10),
    "bulk": Limit(5, 0.5),
    "webhooks": Limit(50, 25),
}


class Limiter:
    def __init__(self, clock: Clock | None = None, limits: dict[str, Limit] | None = None) -> None:
        self.clock = clock
        self.limits = dict(DEFAULT_LIMITS if limits is None else limits)
        self._buckets: dict[tuple[str, str], TokenBucket] = {}

    def check(self, client: str, group: str, cost: float = 1) -> tuple[bool, float]:
        """Whether the request may pass, and if not, the seconds to wait."""
        limit = self.limits.get(group, self.limits["default"])
        bucket = self._buckets.get((client, group))
        if bucket is None:
            bucket = self._buckets[(client, group)] = TokenBucket(limit.capacity, limit.rate, self.clock)
        if bucket.allow(cost):
            return True, 0.0
        return False, bucket.retry_after(cost)
