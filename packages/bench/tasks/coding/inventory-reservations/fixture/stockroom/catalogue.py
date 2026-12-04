"""The SKU catalogue: names, cost prices and reorder points."""
from __future__ import annotations

import csv
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path


@dataclass(frozen=True)
class Sku:
    code: str
    name: str
    cost: Decimal
    reorder_point: int
    location: str


def load_catalogue(path: Path) -> dict[str, Sku]:
    with path.open(newline="", encoding="utf-8") as handle:
        return {
            row["sku"]: Sku(row["sku"], row["name"], Decimal(row["cost"]), int(row["reorder_point"]), row["location"])
            for row in csv.DictReader(handle)
        }
