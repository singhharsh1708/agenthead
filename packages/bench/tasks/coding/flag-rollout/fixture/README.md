# @flagpole/node

Evaluates feature flags locally from definitions synced from the flagpole
service. Evaluation is synchronous and never calls the network.

```ts
import { FlagStore, evaluate } from "@flagpole/node";

const store = FlagStore.fromDefinitions(await loadDefinitions());
const flag = store.get("new-checkout");
if (flag && evaluate(flag, { userId: "u_123", attributes: { plan: "pro" } })) {
  // ...
}
```

See `docs/flags.md` for the definition format and the evaluation order, and
`docs/sdk-parity.md` for what must match the Go and Python SDKs.
