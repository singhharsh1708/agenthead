class StockError(Exception):
    """Base class for stockroom errors."""


class UnknownSku(StockError):
    def __init__(self, sku: str) -> None:
        super().__init__(f"unknown SKU {sku!r}")
        self.sku = sku


class UnknownReservation(StockError):
    def __init__(self, order_id: str) -> None:
        super().__init__(f"no reservation for order {order_id!r}")
        self.order_id = order_id


class InsufficientStock(StockError):
    def __init__(self, sku: str, requested: int, available: int) -> None:
        super().__init__(f"{sku}: requested {requested}, only {available} available")
        self.sku = sku
        self.requested = requested
        self.available = available


class InvalidTransition(StockError):
    """A reservation cannot move to the requested state."""
