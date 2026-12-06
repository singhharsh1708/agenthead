import { lstatSync, readFileSync } from "node:fs";
import {
  ExcludedPathError,
  OutsideProjectError,
  SourceNotFoundError,
} from "@agenthead/core";
import { describe, expect, it } from "vitest";
import { pathScrubber } from "./scrub.js";

/** The message Node or core produces for a call that throws. */
function messageOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("Expected the call to throw");
}

function expectHidden(text: string, fragments: readonly string[]) {
  for (const fragment of fragments) expect(text).not.toContain(fragment);
}

describe("pathScrubber", () => {
  describe("with a simulated Windows project", () => {
    const alias = "C:\\Users\\First Last\\Work\\proj";
    const real = "D:\\Data\\First Last\\proj";
    const scrub = pathScrubber([alias, real]);
    const fragments = ["Users", "Data", "First", "Last", "Work"];

    it.each([alias, real])(
      "hides %s in the spelling of core, Node fs and Node argument errors",
      (root) => {
        // Core quotes paths with JSON.stringify, which doubles each backslash.
        const core = scrub(
          new SourceNotFoundError(`${root}\\missing.txt`).message,
        );
        expect(core).toBe(
          'Source file "<project>\\\\missing.txt" does not exist',
        );
        // Node's fs errors quote the path raw.
        const fs = scrub(messageOf(() => readFileSync(`${root}\\missing.txt`)));
        expect(fs).toContain("'<project>\\missing.txt'");
        // Node's argument errors quote it through util.inspect.
        const argument = scrub(
          messageOf(() => lstatSync(`${root}\\bad\0name.txt`)),
        );
        expect(argument).toContain("'<project>\\\\bad\\x00name.txt'");
        for (const text of [core, fs, argument]) expectHidden(text, fragments);
      },
    );

    it("hides a drive path outside the project up to its closing quote", () => {
      const text = scrub(
        new OutsideProjectError("C:\\Program Files\\Secret Corp\\a.txt")
          .message,
      );
      expect(text).toBe('Source file "<path>" is outside the project');
    });
  });

  describe("with a POSIX project whose name needs escaping", () => {
    const root = '/srv/First "Quoted" Last/it\'s\\back\nline/proj';
    const scrub = pathScrubber([root]);
    const fragments = ["srv", "First", "Quoted", "Last", "back", "line"];

    it("hides the raw, JSON.stringify and util.inspect spellings", () => {
      const core = scrub(new ExcludedPathError(`${root}/.env`).message);
      expect(core).toBe('Source file "<project>/.env" is excluded');
      const fs = scrub(messageOf(() => readFileSync(`${root}/missing.txt`)));
      expect(fs).toContain(
        process.platform === "win32"
          ? "'<project>\\missing.txt'"
          : "'<project>/missing.txt'",
      );
      const argument = scrub(messageOf(() => lstatSync(`${root}/bad\0name`)));
      expect(argument).toContain("<project>/bad\\x00name");
      for (const text of [core, fs, argument]) expectHidden(text, fragments);
    });

    it("hides the whole quoted path when no spelling of the root matches", () => {
      // A backtick in the file name makes util.inspect escape the root's quote.
      const text = scrub(messageOf(() => lstatSync(`${root}/a\`b\0`)));
      expect(text).toMatch(/'<path>'$/);
      expectHidden(text, fragments);
    });
  });

  it("hides a long root that Node truncated inside its quotes", () => {
    const root = "/home/First Last/" + "nested/".repeat(20) + "proj";
    const text = pathScrubber([root])(
      messageOf(() => lstatSync(`${root}/bad\0name`)),
    );
    expect(text).toMatch(/Received '<path>'$/);
    expectHidden(text, ["home", "First", "Last", "nested"]);
  });

  it("keeps relative paths and the path inside the project readable", () => {
    const scrub = pathScrubber(["/work/proj"]);
    expect(scrub('Source file "../up.txt" is outside the project')).toBe(
      'Source file "../up.txt" is outside the project',
    );
    expect(scrub("open '/work/proj/sub dir/a.txt'")).toBe(
      "open '<project>/sub dir/a.txt'",
    );
    expect(scrub("rm returned EISDIR (is a directory) /var/tmp/x")).toBe(
      "rm returned EISDIR (is a directory) <path>",
    );
  });
});
