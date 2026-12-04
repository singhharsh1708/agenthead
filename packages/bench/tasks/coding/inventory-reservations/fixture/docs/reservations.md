# Reservations

A reservation holds stock for one order. Its states are:

    held --release--> released
    held --fulfill--> fulfilled

- `release` and `fulfill` are delivered at least once by the shop's
  webhooks. Repeating either on a reservation already in that state does
  nothing.
- Releasing a fulfilled reservation, or fulfilling a released one, is an
  error (`InvalidTransition`): returns go through `receive`, and a cancelled
  order must be reserved again before it ships.
- `available(sku)` is the stock on hand minus the quantities of `held`
  reservations. It is never negative and never more than the stock on hand.
- Reserving more than is available raises `InsufficientStock`. Reserving
  again for the same order with the same SKU and quantity returns the
  existing reservation.
