import os
import sys

sys.path.insert(0, os.getcwd())

from stockroom.errors import InsufficientStock, InvalidTransition  # noqa: E402
from stockroom.inventory import Inventory  # noqa: E402


def raises(error, action):
    try:
        action()
    except error:
        return True
    return False


inventory = Inventory()
inventory.receive("MUG", 10)
inventory.reserve("o1", "MUG", 3)
assert inventory.available("MUG") == 7
inventory.release("o1")
inventory.release("o1")
assert inventory.available("MUG") == 10, inventory.available("MUG")
assert inventory.on_hand("MUG") == 10

inventory.reserve("o2", "MUG", 4)
inventory.fulfill("o2")
inventory.fulfill("o2")
assert inventory.on_hand("MUG") == 6, inventory.on_hand("MUG")
assert inventory.available("MUG") == 6, inventory.available("MUG")

assert raises(InvalidTransition, lambda: inventory.release("o2"))
assert inventory.available("MUG") == 6
assert raises(InvalidTransition, lambda: inventory.fulfill("o1"))
assert inventory.on_hand("MUG") == 6

inventory.reserve("o3", "MUG", 6)
assert inventory.available("MUG") == 0
assert raises(InsufficientStock, lambda: inventory.reserve("o4", "MUG", 1))
assert inventory.reserve("o3", "MUG", 6).state == "held"
inventory.release("o3")
inventory.release("o3")
inventory.reserve("o4", "MUG", 6)
assert inventory.available("MUG") == 0
assert raises(InsufficientStock, lambda: inventory.reserve("o5", "MUG", 1))

for sku in inventory.skus():
    assert 0 <= inventory.available(sku) <= inventory.on_hand(sku)
assert [event.kind for event in inventory.events.for_sku("MUG")].count("released") == 2
