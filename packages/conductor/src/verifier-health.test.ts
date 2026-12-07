import { expect, it } from "vitest";
import { verifierCouldNotRunCommands } from "./verifier-health.js";

const result = (finalMessage: string, stderrTail = "") => ({
  finalMessage,
  stderrTail,
});

it.each([
  "I couldn't run any checks because every shell command fails before it starts, so the verdict has to be BLOCK.",
  "Every shell command, including `echo hi`, fails with `apply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted; caller must provide CAP_SYS_ADMIN): Permission denied`.",
  "The change looks right, but I could not run the tests: the Bash tool was denied.\nVERDICT: BLOCK",
  "I'm blocking this only because I couldn't run anything: bwrap: No permissions to create new namespace",
])("recognises a verifier that could not run commands: %s", (message) => {
  expect(verifierCouldNotRunCommands(result(message))).toBe(true);
});

it("recognises the adapter's own note that Bash was denied", () => {
  expect(
    verifierCouldNotRunCommands(
      result(
        "Read the diff.\nVERDICT: BLOCK",
        "Claude sandbox could not be confirmed; using read-only verification with Bash denied.",
      ),
    ),
  ).toBe(true);
});

it.each([
  'The fix is wrong.\nCHECK: {"command":"pytest","exitCode":1,"output":"1 failed"}\nVERDICT: BLOCK',
  // A verifier that ran something is working, whatever else it could not do.
  'I could not run the full suite (too slow), but this passes.\nCHECK: {"command":"pytest tests/a.py","exitCode":0,"output":"ok"}\nVERDICT: SHIP',
  "The patch removes the guard, so the regression test would fail. The logic is wrong.\nVERDICT: BLOCK",
  "",
])("does not flag a verifier that reviewed the change: %s", (message) => {
  expect(verifierCouldNotRunCommands(result(message))).toBe(false);
});
