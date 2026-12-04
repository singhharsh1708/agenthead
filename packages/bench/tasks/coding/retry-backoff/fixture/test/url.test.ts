import assert from "node:assert/strict";
import { test } from "node:test";
import { joinUrl, withQuery } from "../src/url.js";

test("joins a base and a path", () => {
  assert.equal(joinUrl("https://a.test/", "/v1/x"), "https://a.test/v1/x");
  assert.equal(
    joinUrl("https://a.test", "https://b.test/y"),
    "https://b.test/y",
  );
});

test("appends a query string", () => {
  assert.equal(
    withQuery("https://a.test/x", { page: 2, q: undefined }),
    "https://a.test/x?page=2",
  );
});
