"""The nightly stock report."""
from __future__ import annotations

from decimal import Decimal

from .catalogue import Sku
from .inventory import Inventory


def stock_rows(inventory: Inventory, catalogue: dict[str, Sku]) -> list[dict]:
    rows = []
    for code in inventory.skus():
        sku = catalogue.get(code)
        on_hand = inventory.on_hand(code)
        rows.append({
            "sku": code,
            "name": sku.name if sku else "?",
            "on_hand": on_hand,
            "available": inventory.available(code),
            "value": (sku.cost * on_hand) if sku else Decimal(0),
            "reorder": bool(sku and on_hand <= sku.reorder_point),
        })
    return rows


def render(rows: list[dict]) -> str:
    lines = [f"{'SKU':<10} {'On hand':>8} {'Avail':>8} {'Value':>12}  Reorder"]
    for row in rows:
        lines.append(
            f"{row['sku']:<10} {row['on_hand']:>8} {row['available']:>8} {row['value']:>12.2f}  {'yes' if row['reorder'] else ''}"
        )
    total = sum((row["value"] for row in rows), Decimal(0))
    lines.append(f"Total stock value {total:.2f}")
    return "\n".join(lines)
