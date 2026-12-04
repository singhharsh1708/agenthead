import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { withWorkspace } from "../ts-harness.mjs";

function bucket(flag, user) {
  let hash = 0x811c9dc5;
  for (const byte of Buffer.from(`${flag}:${user}`, "utf8")) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % 100;
}

await withWorkspace(["src/index.ts"], ({ bucketFor, evaluate }) => {
  const users = Array.from({ length: 5000 }, (_, index) => `u_${index * 7919}`);
  for (const flag of ["new-checkout", "search-v2", "ünïcode-flag"]) {
    for (const user of users.slice(0, 400))
      assert.equal(
        bucketFor(flag, user),
        bucket(flag, user),
        `${flag} ${user}`,
      );
  }
  for (const user of users) {
    const value = bucketFor("new-checkout", user);
    assert.ok(
      Number.isInteger(value) && value >= 0 && value < 100,
      `bucket ${value}`,
    );
  }
  const rollout = { key: "new-checkout", enabled: true, rollout: 10 };
  const share =
    users.filter((userId) => evaluate(rollout, { userId })).length /
    users.length;
  assert.ok(share > 0.08 && share < 0.12, `share ${share}`);
  assert.equal(
    users.filter((userId) => evaluate({ ...rollout, rollout: 0 }, { userId }))
      .length,
    0,
  );
  assert.equal(
    users.filter((userId) => evaluate({ ...rollout, rollout: 100 }, { userId }))
      .length,
    users.length,
  );
  // Growing a rollout keeps everyone who already had the flag.
  for (const userId of users) {
    if (evaluate(rollout, { userId }))
      assert.ok(evaluate({ ...rollout, rollout: 30 }, { userId }));
  }
  const flag = {
    ...rollout,
    rollout: 0,
    allowUsers: ["u_allow"],
    denyUsers: ["u_deny"],
    rules: [
      { attribute: "plan", op: "in", values: ["enterprise"], serve: true },
    ],
  };
  assert.equal(evaluate(flag, { userId: "u_allow" }), true);
  assert.equal(
    evaluate({ ...flag, allowUsers: ["u_deny"] }, { userId: "u_deny" }),
    false,
  );
  assert.equal(
    evaluate(flag, { userId: "u_x", attributes: { plan: "enterprise" } }),
    true,
  );
  assert.equal(
    evaluate({ ...flag, enabled: false }, { userId: "u_allow" }),
    false,
  );
});
