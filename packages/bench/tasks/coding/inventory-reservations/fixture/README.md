# stockroom

Stock levels, order reservations and stock reports for a single warehouse.
The shop calls `reserve` when an order is placed, `release` when it is
cancelled and `fulfill` when it ships; webhooks deliver those calls at least
once, so each of them may arrive more than once.

```python
from stockroom.inventory import Inventory

inventory = Inventory()
inventory.receive("MUG-01", 40)
inventory.reserve("order-1001", "MUG-01", 2)
inventory.fulfill("order-1001")
```

The reservation rules are in `docs/reservations.md`.
