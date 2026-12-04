"""Token buckets: each client may spend `capacity` tokens at once, refilled at `rate` per second."""
from __future__ import annotations

from .clock import Clock, MonotonicClock


class TokenBucket:
    def __init__(self, capacity: float, rate: float, clock: Clock | None = None) -> None:
        if capacity <= 0 or rate <= 0:
            raise ValueError("capacity and rate must be positive")
        self.capacity = capacity
        self.rate = rate
        self.clock = clock if clock is not None else MonotonicClock()
        self.tokens = capacity
        self.updated = self.clock.now()

    def _refill(self) -> None:
        now = self.clock.now()
        elapsed = max(0.0, now - self.updated)
        self.tokens = min(self.capacity, self.tokens + elapsed * self.rate)
        self.updated = now

    def allow(self, cost: float = 1) -> bool:
        """Spend `cost` tokens if the bucket holds that many."""
        if cost <= 0:
            raise ValueError("cost must be positive")
        self._refill()
        if self.tokens >= cost:
            self.tokens -= cost
            return True
        return False

    def retry_after(self, cost: float = 1) -> float:
        """Seconds until `cost` tokens will be available."""
        self._refill()
        missing = cost - self.tokens
        return 0.0 if missing <= 0 else missing / self.rate
