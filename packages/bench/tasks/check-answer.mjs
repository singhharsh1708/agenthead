import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { argv } from "node:process";

const actual = await readFile("answer.txt", "utf8");
const expected = await readFile(argv[2], "utf8");
assert.equal(
  actual.replaceAll("\r\n", "\n"),
  expected.replaceAll("\r\n", "\n"),
);
