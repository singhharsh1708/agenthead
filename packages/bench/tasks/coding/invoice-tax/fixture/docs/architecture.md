# Architecture

ledgerline is a library, not a service. It has no I/O beyond the optional
renderers, which return strings.

Pricing flows one way: `invoice` asks `discount` for each line's discount and
`tax` for each line's tax. Renderers only read finished invoices. Credit
notes reuse `priceLine` with negative quantities disabled; they are built in
the merchant's back office and are out of scope here.

Invoice numbers come from `numbering`, which keeps a per-process counter. A
merchant that needs gap-free numbers across processes passes `number`
explicitly.
