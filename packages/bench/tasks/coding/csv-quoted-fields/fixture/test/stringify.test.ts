import assert from "node:assert/strict";
import { test } from "node:test";
import { stringifyCsv } from "../src/csv/stringify.js";

test("quotes fields that need it", () => {
  assert.equal(
    stringifyCsv([["a", "b,c", 'say "hi"']]),
    'a,"b,c","say ""hi"""\r\n',
  );
});
