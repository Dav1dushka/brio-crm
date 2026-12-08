"""Sliding-window rate limiter kept in memory. With several API instances the counters
would move to Redis (INCR + EXPIRE); the interface stays the same."""

import time
from collections import deque

from fastapi import HTTPException

from .config import settings


class RateLimiter:
    def __init__(self, clock=time.monotonic, enabled: bool | None = None):
        self._hits: dict[str, deque[float]] = {}
        self._clock = clock
        self.enabled = settings.rate_limits if enabled is None else enabled

    def hit(self, key: str, limit: int, window: float) -> None:
        if not self.enabled:
            return
        now = self._clock()
        hits = self._hits.setdefault(key, deque())
        while hits and hits[0] <= now - window:
            hits.popleft()
        if len(hits) >= limit:
            retry = int(hits[0] + window - now) + 1
            raise HTTPException(429, f"too many attempts, try again in {retry} s", headers={"Retry-After": str(retry)})
        hits.append(now)
        if len(self._hits) > 10_000:
            self._hits = {k: v for k, v in self._hits.items() if v and v[-1] > now - window}


limiter = RateLimiter()
