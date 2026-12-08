import { expect, it } from "vitest";
import { verifierCouldNotRunCommands } from "./verifier-health.js";

const result = (finalMessage: string, stderrTail = "") => ({
  finalMessage,
  stderrTail,
});

it.each([
  "Every shell command, including `echo hi`, fails with `apply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted; caller must provide CAP_SYS_ADMIN): Permission denied`.",
  "I'm blocking this only because I couldn't run anything: bwrap: No permissions to create new namespace",
  "I couldn't run any checks.\nnested userns is capability-restricted\nVERDICT: BLOCK",
])(
  "recognises a sandbox failure signature in a verifier that ran nothing: %s",
  (message) => {
    expect(verifierCouldNotRunCommands(result(message))).toBe(true);
  },
);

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
  // A verifier's own words are not evidence about the environment.
  "I could not run the tests because pytest is not installed (ModuleNotFoundError: numpy). VERDICT: BLOCK",
  "Unable to run the test suite: the C extensions are not built. VERDICT: BLOCK",
  "The patch changes subprocess handling so it runs without a shell. VERDICT: BLOCK",
  "I couldn't run any checks because every shell command fails before it starts, so the verdict has to be BLOCK.",
  "The sandbox helper is mentioned in the docs, and bubblewrap is a dependency.\nVERDICT: BLOCK",
  'The fix is wrong.\nCHECK: {"command":"pytest","exitCode":1,"output":"1 failed"}\nVERDICT: BLOCK',
  // A verifier that ran something is working, whatever else it could not do.
  'I could not run the full suite (too slow), but this passes.\nCHECK: {"command":"pytest tests/a.py","exitCode":0,"output":"ok"}\nVERDICT: SHIP',
  "The patch removes the guard, so the regression test would fail. The logic is wrong.\nVERDICT: BLOCK",
  "",
])(
  "does not flag a verifier whose output has no sandbox signature: %s",
  (message) => {
    expect(verifierCouldNotRunCommands(result(message))).toBe(false);
  },
);
