import assert from "node:assert/strict";
import { test } from "node:test";
import { matches } from "../src/rules.js";

test("in matches any listed value", () => {
  const rule = {
    attribute: "plan",
    op: "in" as const,
    values: ["pro", "team"],
    serve: true,
  };
  assert.equal(
    matches(rule, { userId: "u", attributes: { plan: "team" } }),
    true,
  );
  assert.equal(matches(rule, { userId: "u" }), false);
});

test("semverAtLeast compares numerically", () => {
  const rule = {
    attribute: "app",
    op: "semverAtLeast" as const,
    values: ["2.10.0"],
    serve: true,
  };
  assert.equal(
    matches(rule, { userId: "u", attributes: { app: "2.9.9" } }),
    false,
  );
  assert.equal(
    matches(rule, { userId: "u", attributes: { app: "2.10.1" } }),
    true,
  );
});
