import os
import sys
from fractions import Fraction

sys.path.insert(0, os.getcwd())

from gatekeeper.clock import FakeClock  # noqa: E402
from gatekeeper.limiter import TokenBucket  # noqa: E402
from gatekeeper.limits import Limiter  # noqa: E402


def reference(capacity, rate, steps):
    """Exact continuous refill, capped at capacity."""
    tokens = Fraction(capacity)
    allowed = []
    for elapsed, cost in steps:
        tokens = min(Fraction(capacity), tokens + Fraction(elapsed) * Fraction(rate))
        if tokens >= cost:
            tokens -= cost
            allowed.append(True)
        else:
            allowed.append(False)
    return allowed


def run(capacity, rate, steps):
    clock = FakeClock()
    bucket = TokenBucket(capacity, rate, clock)
    allowed = []
    for elapsed, cost in steps:
        clock.advance(elapsed)
        allowed.append(bucket.allow(cost))
    return allowed


# Every 125 ms against 4 per second: half a token per request, exact in binary.
steady = [(0, 1)] + [(0.125, 1)] * 63
assert run(4, 4, steady) == reference(4, 4, steady), run(4, 4, steady)

# Fractional refills add up across requests.
quarter = [(0.25, 1)] * 40
assert run(2, 2, [(0, 2)] + quarter) == reference(2, 2, [(0, 2)] + quarter)

# A long idle period refills to capacity and no further.
idle = [(0, 1)] * 8 + [(600, 1)] + [(0, 1)] * 20
result = run(8, 4, idle)
assert result == reference(8, 4, idle), result
assert sum(result[8:]) == 8, sum(result[8:])

# Costs above one token, and retry_after from the same state.
clock = FakeClock()
bucket = TokenBucket(5, 0.5, clock)
assert bucket.allow(5)
assert not bucket.allow(1)
assert bucket.retry_after(1) == 2.0
clock.advance(1)
assert bucket.retry_after(1) == 1.0
clock.advance(1)
assert bucket.allow(1)

limiter = Limiter(FakeClock())
assert [limiter.check("c1", "bulk")[0] for _ in range(6)] == [True] * 5 + [False]
assert limiter.check("c1", "bulk")[1] == 2.0
