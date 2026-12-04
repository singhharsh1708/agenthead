from gatekeeper.routing import Route, match


def test_longest_prefix_wins():
    routes = [Route("/v1/orders/export", "exports", "bulk"), Route("/v1/orders", "orders", "default")]
    assert match(routes, "/v1/orders/export/123").upstream == "exports"
    assert match(routes, "/v1/orders/9").upstream == "orders"
    assert match(routes, "/v2/x") is None
