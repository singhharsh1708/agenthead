# Flag definitions

```json
{
  "key": "new-checkout",
  "enabled": true,
  "rollout": 25,
  "allowUsers": ["u_qa_1"],
  "denyUsers": [],
  "rules": [
    { "attribute": "plan", "op": "in", "values": ["enterprise"], "serve": true }
  ]
}
```

Evaluation order for a user:

1. A disabled flag is off.
2. A user in `denyUsers` gets the flag off; one in `allowUsers` gets it on.
3. The first matching rule decides, serving its `serve` value.
4. Otherwise the percentage rollout decides: the user gets the flag when their
   bucket is below `rollout` (0 to 100).

## Buckets

A user's bucket for a flag is the FNV-1a 32-bit hash of `<flag key>:<user id>`,
taken as an unsigned integer, modulo 100. Buckets are therefore spread evenly
over 0 to 99, and a user keeps their bucket as a rollout grows, so nobody who
had a feature loses it when the percentage goes up.
