import assert from "node:assert/strict";
import { test } from "node:test";
import { divideHalfUp, formatCents, toCents } from "../src/money.js";

test("parses amounts", () => {
  assert.equal(toCents("19.99"), 1999);
  assert.equal(toCents("3.5"), 350);
  assert.equal(toCents("-0.01"), -1);
});

test("rounds half away from zero", () => {
  assert.equal(divideHalfUp(5, 10), 1);
  assert.equal(divideHalfUp(-5, 10), -1);
  assert.equal(divideHalfUp(4, 10), 0);
});

test("formats amounts", () => {
  assert.equal(formatCents(123456), "$1,234.56");
  assert.equal(formatCents(-5, "EUR"), "-EUR 0.05");
});
