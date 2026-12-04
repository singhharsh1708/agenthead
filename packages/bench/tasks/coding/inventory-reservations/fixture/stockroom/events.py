"""An append-only log of stock movements, for audits."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone


@dataclass(frozen=True)
class Event:
    kind: str
    details: dict
    at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())


class EventLog:
    def __init__(self) -> None:
        self._events: list[Event] = []

    def record(self, kind: str, **details) -> Event:
        event = Event(kind, details)
        self._events.append(event)
        return event

    def for_sku(self, sku: str) -> list[Event]:
        return [event for event in self._events if event.details.get("sku") == sku]

    def __len__(self) -> int:
        return len(self._events)
