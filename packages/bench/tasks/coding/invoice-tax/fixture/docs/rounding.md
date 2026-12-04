# Rounding policy

Finance signed off on these rules in March 2024 (ADR-007). Every amount is an
integer number of cents.

1. A line's gross amount is its unit price times its quantity.
2. A discount applies to one line. A percentage discount is rounded half-up to
   the cent; a fixed discount never takes a line below zero.
3. Tax is charged per line on the line's net amount, after its discount, at
   the customer's regional rate, and is rounded half-up to the cent.
4. Tax-exempt lines are not taxed.
5. Invoice totals are the sums of the line amounts. Totals are never rounded
   again, so the lines always add up to the invoice.

Rates are stored in basis points (8.25% is 825). Rounding half-up means a
remainder of exactly half a cent rounds away from zero.
