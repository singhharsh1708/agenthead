"""Stock levels and order reservations for one warehouse."""
from __future__ import annotations

from dataclasses import dataclass

from .errors import InsufficientStock, InvalidTransition, UnknownReservation, UnknownSku
from .events import EventLog


@dataclass
class Reservation:
    order_id: str
    sku: str
    quantity: int
    state: str = "held"  # held, released or fulfilled


class Inventory:
    def __init__(self, events: EventLog | None = None) -> None:
        self._on_hand: dict[str, int] = {}
        self._reserved: dict[str, int] = {}
        self._reservations: dict[str, Reservation] = {}
        self.events = events if events is not None else EventLog()

    def receive(self, sku: str, quantity: int) -> None:
        """Book goods into stock."""
        if quantity <= 0:
            raise ValueError("received quantity must be positive")
        self._on_hand[sku] = self._on_hand.get(sku, 0) + quantity
        self._reserved.setdefault(sku, 0)
        self.events.record("received", sku=sku, quantity=quantity)

    def on_hand(self, sku: str) -> int:
        if sku not in self._on_hand:
            raise UnknownSku(sku)
        return self._on_hand[sku]

    def available(self, sku: str) -> int:
        """Stock that can still be promised to new orders."""
        return self.on_hand(sku) - self._reserved[sku]

    def reservation(self, order_id: str) -> Reservation:
        try:
            return self._reservations[order_id]
        except KeyError:
            raise UnknownReservation(order_id) from None

    def reserve(self, order_id: str, sku: str, quantity: int) -> Reservation:
        """Hold stock for an order until it ships or is cancelled."""
        if quantity <= 0:
            raise ValueError("reserved quantity must be positive")
        if order_id in self._reservations:
            existing = self._reservations[order_id]
            if (existing.sku, existing.quantity) != (sku, quantity):
                raise InvalidTransition(f"order {order_id} already holds a different reservation")
            return existing
        if self.available(sku) < quantity:
            raise InsufficientStock(sku, requested=quantity, available=self.available(sku))
        reservation = Reservation(order_id, sku, quantity)
        self._reservations[order_id] = reservation
        self._reserved[sku] += quantity
        self.events.record("reserved", sku=sku, quantity=quantity, order_id=order_id)
        return reservation

    def release(self, order_id: str) -> None:
        """Give a cancelled order's stock back."""
        reservation = self.reservation(order_id)
        if reservation.state == "released":
            return
        if reservation.state != "held":
            raise InvalidTransition(f"order {order_id} is {reservation.state} and cannot be released")
        self._reserved[reservation.sku] -= reservation.quantity
        reservation.state = "released"
        self.events.record("released", sku=reservation.sku, quantity=reservation.quantity, order_id=order_id)

    def fulfill(self, order_id: str) -> None:
        """Ship a reserved order: the stock leaves the warehouse."""
        reservation = self.reservation(order_id)
        if reservation.state == "fulfilled":
            return
        if reservation.state != "held":
            raise InvalidTransition(f"order {order_id} is {reservation.state} and cannot be fulfilled")
        self._reserved[reservation.sku] -= reservation.quantity
        self._on_hand[reservation.sku] -= reservation.quantity
        reservation.state = "fulfilled"
        self.events.record("fulfilled", sku=reservation.sku, quantity=reservation.quantity, order_id=order_id)

    def skus(self) -> list[str]:
        return sorted(self._on_hand)
