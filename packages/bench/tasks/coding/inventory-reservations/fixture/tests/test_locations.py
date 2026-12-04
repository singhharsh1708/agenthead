from stockroom.locations import parse_location, pick_order


def test_parse():
    assert parse_location("B-12-3") == ("B", 12, 3)


def test_pick_order_snakes():
    assert pick_order(["B-01-1", "A-02-1", "B-03-1", "A-01-1"]) == ["A-01-1", "A-02-1", "B-03-1", "B-01-1"]
