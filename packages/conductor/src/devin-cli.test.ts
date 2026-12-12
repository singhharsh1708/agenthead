import { realpathSync } from "node:fs";
import {
  executablePath,
  readStdin,
  writeNodeExecutable,
} from "../../../test/helpers.js";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DevinCliAdapter,
  DEVIN_LOGIN_MESSAGE,
  parseAtif,
} from "./devin-cli.js";

const exec = promisify(execFile);
let root: string;
let cwd: string;
let binary: string;
let env: NodeJS.ProcessEnv;

/**
 * A fake `devin`: `auth status` prints what the test set up; any other call
 * records its argv, cwd, environment and the prompt file, writes an ATIF export
 * to the --export path when asked to, and prints a reply.
 */
function fakeDevin(options: {
  /** true, false, or the exact text `devin auth status` prints. */
  loggedIn: boolean | string;
  atif?: unknown;
  reply?: string;
  exit?: number;
}) {
  writeNodeExecutable(
    binary,
    `const fs = require('node:fs'); const path = require('node:path');
const dir = ${JSON.stringify(root)};
const args = process.argv.slice(2);
if (args[0] === 'auth' && args[1] === 'status') {
  fs.appendFileSync(path.join(dir, 'auth-calls'), 'x');
  console.log(${JSON.stringify(typeof options.loggedIn === "string" ? options.loggedIn : options.loggedIn ? "Logged in as someone@example.invalid" : "Not logged in.\\n  Credentials path: /x\\nRun `devin auth login` to authenticate.")});
  process.exit(0);
}
(async () => { ${readStdin}
  const at = (flag) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
  const promptFile = at('--prompt-file');
  fs.writeFileSync(path.join(dir, 'record.json'), JSON.stringify({
    args, cwd: process.cwd(), env: process.env, stdin, promptFile,
    prompt: promptFile ? fs.readFileSync(promptFile, 'utf8') : null,
    promptMode: promptFile ? (fs.statSync(promptFile).mode & 0o777) : null,
    configFile: at('--config') ?? null,
    configContent: args.includes('--config') ? fs.readFileSync(at('--config'), 'utf8') : null,
  }));
  const exportPath = at('--export');
  ${options.atif === undefined ? "" : `fs.writeFileSync(exportPath, ${JSON.stringify(JSON.stringify(options.atif))});`}
  console.log(${JSON.stringify(options.reply ?? "stdout reply")});
  process.exit(${options.exit ?? 0});
})();`,
  );
}
async function recording() {
  return JSON.parse(await readFile(join(root, "record.json"), "utf8")) as {
    args: string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
    stdin: string;
    promptFile: string;
    prompt: string;
    promptMode: number;
    configFile: string | null;
    configContent: string | null;
  };
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "devin-cli-"));
  cwd = join(root, "workspace");
  binary = executablePath(join(root, "devin"));
  await mkdir(cwd);
  env = {
    PATH: process.env.PATH,
    HOME: join(root, "home"),
    DEVIN_MODEL: "users-own-model",
    DEVIN_PERMISSION_MODE: "dangerous",
    DEVIN_SANDBOX: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  };
  await exec("git", ["init", "-q"], { cwd, env });
});
afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 10 }));

const atif = {
  schema_version: "ATIF-v1.4",
  agent: { name: "devin", model_name: "swe-1.5" },
  steps: [
    { step_id: 1, source: "user", message: "task" },
    {
      step_id: 2,
      source: "agent",
      message: "thinking",
      metrics: {
        prompt_tokens: 1000,
        completion_tokens: 50,
        cached_tokens: 400,
      },
    },
    {
      step_id: 3,
      source: "agent",
      message: "The fix is in add.js.",
      metrics: {
        prompt_tokens: 1200,
        completion_tokens: 80,
        cached_tokens: 900,
      },
    },
  ],
};

describe("the Devin CLI adapter", () => {
  it("runs devin -p with a prompt file, the trust flag, a permission mode and an export, in the workspace", async () => {
    fakeDevin({ loggedIn: true, atif });
    const adapter = new DevinCliAdapter({ binary, env, sandbox: "off" });
    const result = await adapter.run({
      prompt: "Implement the thing",
      cwd,
      role: "implement",
      model: "swe-1.5",
    });
    expect(result.exitCode).toBe(0);
    const seen = await recording();
    // realpathSync.native expands Windows 8.3 short names (RUNNER~1) on both sides.
    expect(realpathSync.native(seen.cwd)).toBe(realpathSync.native(cwd));
    expect(seen.args).toEqual([
      "-p",
      "--prompt-file",
      seen.promptFile,
      "--respect-workspace-trust",
      "false",
      "--permission-mode",
      "smart",
      "--process-model",
      "in-process",
      "--model",
      "swe-1.5",
      "--export",
      seen.args.at(-1),
    ]);
    // The prompt goes in a private file outside the worktree, never on the command line or stdin.
    expect(seen.prompt).toBe("Implement the thing");
    expect(seen.stdin).toBe("");
    expect(seen.args.join(" ")).not.toContain("Implement the thing");
    if (process.platform !== "win32") expect(seen.promptMode).toBe(0o600);
    expect(seen.promptFile.startsWith(cwd)).toBe(false);
    await expect(stat(seen.promptFile)).rejects.toThrow();
    expect(result.changedFiles).toEqual([]);
  });

  it("gives a planner the permission mode that cannot edit, and a verifier the one that can run checks", async () => {
    fakeDevin({ loggedIn: true });
    const adapter = new DevinCliAdapter({ binary, env, sandbox: "off" });
    await adapter.run({
      prompt: "p",
      cwd,
      role: "plan",
      permissions: "read-only",
    });
    expect(
      (await recording()).args[
        (await recording()).args.indexOf("--permission-mode") + 1
      ],
    ).toBe("normal");
    await adapter.run({
      prompt: "p",
      cwd,
      role: "verify",
      permissions: "workspace-write",
      allowBash: true,
    });
    const { args } = await recording();
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("smart");
  });

  it("passes --sandbox when asked, and not when off; auto means macOS only", async () => {
    fakeDevin({ loggedIn: true });
    await new DevinCliAdapter({ binary, env, sandbox: "on" }).run({
      prompt: "p",
      cwd,
    });
    expect((await recording()).args).toContain("--sandbox");
    await new DevinCliAdapter({ binary, env, sandbox: "off" }).run({
      prompt: "p",
      cwd,
    });
    expect((await recording()).args).not.toContain("--sandbox");
    const auto = new DevinCliAdapter({ binary, env });
    expect(auto.sandboxed).toBe(process.platform === "darwin");
  });

  it("omits --model for the default model, and rejects an unsafe model name", async () => {
    fakeDevin({ loggedIn: true });
    const adapter = new DevinCliAdapter({ binary, env, sandbox: "off" });
    await adapter.run({ prompt: "p", cwd, model: "default" });
    expect((await recording()).args).not.toContain("--model");
    await adapter.run({ prompt: "p", cwd });
    expect((await recording()).args).not.toContain("--model");
    await expect(
      adapter.run({ prompt: "p", cwd, model: "--dangerous" }),
    ).rejects.toThrow("Invalid Devin model name");
  });

  it("drops the user's DEVIN_MODEL, DEVIN_PERMISSION_MODE and DEVIN_SANDBOX so the flags decide", async () => {
    fakeDevin({ loggedIn: true });
    await new DevinCliAdapter({ binary, env, sandbox: "off" }).run({
      prompt: "p",
      cwd,
    });
    const seen = (await recording()).env;
    expect(seen.DEVIN_MODEL).toBeUndefined();
    expect(seen.DEVIN_PERMISSION_MODE).toBeUndefined();
    expect(seen.DEVIN_SANDBOX).toBeUndefined();
  });

  it("does not start devin -p when logged out, and says to run devin auth login", async () => {
    fakeDevin({ loggedIn: false });
    const result = await new DevinCliAdapter({ binary, env }).run({
      prompt: "p",
      cwd,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderrTail).toBe(`${DEVIN_LOGIN_MESSAGE}\n`);
    expect(result.stderrTail).toContain("devin auth login");
    await expect(stat(join(root, "record.json"))).rejects.toThrow();
    expect(await readFile(join(root, "auth-calls"), "utf8")).toBe("x");
  });

  it("reads usage, turns and the reply from the ATIF export", async () => {
    fakeDevin({ loggedIn: true, atif, reply: "stdout is only a fallback" });
    const result = await new DevinCliAdapter({
      binary,
      env,
      sandbox: "off",
    }).run({ prompt: "p", cwd });
    expect(result.usage).toEqual({
      inputTokens: 2200,
      outputTokens: 130,
      cachedTokens: 1300,
      cacheWriteTokens: 0,
    });
    expect(result.turns).toBe(2);
    expect(result.finalMessage).toBe("The fix is in add.js.");
    // The export reports no cost, so none is invented.
    expect(result.costUsd).toBeUndefined();
  });

  it("reports the cost an export gives, and falls back to stdout with no export", async () => {
    fakeDevin({
      loggedIn: true,
      atif: {
        ...atif,
        final_metrics: {
          total_prompt_tokens: 5,
          total_completion_tokens: 6,
          total_cached_tokens: 1,
          total_cost_usd: 0.25,
        },
      },
    });
    const withCost = await new DevinCliAdapter({
      binary,
      env,
      sandbox: "off",
    }).run({ prompt: "p", cwd });
    expect(withCost.costUsd).toBe(0.25);
    expect(withCost.usage).toMatchObject({
      inputTokens: 5,
      outputTokens: 6,
      cachedTokens: 1,
    });

    fakeDevin({ loggedIn: true, reply: "plain reply" });
    const without = await new DevinCliAdapter({
      binary,
      env,
      sandbox: "off",
    }).run({ prompt: "p", cwd });
    expect(without.usage).toBeUndefined();
    expect(without.costUsd).toBeUndefined();
    expect(without.finalMessage.trim()).toBe("plain reply");
  });

  it("keeps a non-zero exit as a failure, with the export still read", async () => {
    fakeDevin({ loggedIn: true, atif, exit: 2 });
    const result = await new DevinCliAdapter({
      binary,
      env,
      sandbox: "off",
    }).run({ prompt: "p", cwd });
    expect(result.exitCode).toBe(2);
  });

  it("has no local-model mode", async () => {
    fakeDevin({ loggedIn: true });
    await expect(
      new DevinCliAdapter({ binary, env }).run({
        prompt: "p",
        cwd,
        model: "m",
        provider: "ollama",
      }),
    ).rejects.toThrow("no local-model mode");
  });

  it("supports every role", () => {
    expect(new DevinCliAdapter({ binary, env }).roles).toEqual([
      "plan",
      "implement",
      "verify",
    ]);
  });
});

describe("safety of the Devin CLI adapter", () => {
  const adapter = () => new DevinCliAdapter({ binary, env, sandbox: "off" });

  it("runs every role in-process, so a timeout kills the agent and not just the client", async () => {
    fakeDevin({ loggedIn: true });
    for (const role of ["plan", "implement", "verify"] as const) {
      await adapter().run({ prompt: "p", cwd, role });
      const { args } = await recording();
      expect(args[args.indexOf("--process-model") + 1]).toBe("in-process");
    }
  });

  it("gives a planner an empty config so a user's allow rules cannot let it edit", async () => {
    fakeDevin({ loggedIn: true });
    await adapter().run({
      prompt: "p",
      cwd,
      role: "plan",
      permissions: "read-only",
    });
    const planner = await recording();
    expect(planner.configFile).toBeTruthy();
    expect(planner.configContent?.trim()).toBe("{}");
    // Outside the worktree, and gone afterwards.
    expect(planner.configFile!.startsWith(cwd)).toBe(false);
    await expect(stat(planner.configFile!)).rejects.toThrow();
    await adapter().run({ prompt: "p", cwd, role: "implement" });
    expect((await recording()).configFile).toBeNull();
  });

  it.each([
    ["Authenticated as someone@example.invalid"],
    [""],
    ["error: unrecognized subcommand"],
    ["Logged out"],
  ])(
    "fails closed on unrecognised `devin auth status` text %j",
    async (text) => {
      fakeDevin({ loggedIn: text });
      const result = await adapter().run({ prompt: "p", cwd });
      expect(result.exitCode).toBe(1);
      expect(result.stderrTail).toContain("Could not confirm");
      expect(result.stderrTail).toContain("devin auth login");
      await expect(stat(join(root, "record.json"))).rejects.toThrow();
    },
  );

  it("does not take 'Not logged in' for a login, and needs the text to start with 'Logged in'", async () => {
    fakeDevin({ loggedIn: "Status: Not logged in." });
    const refused = await adapter().run({ prompt: "p", cwd });
    expect(refused.stderrTail).toContain("is not logged in");
    fakeDevin({ loggedIn: "  Logged in as someone" });
    expect((await adapter().run({ prompt: "p", cwd })).exitCode).toBe(0);
    fakeDevin({ loggedIn: "You are not Logged in" });
    expect((await adapter().run({ prompt: "p", cwd })).exitCode).toBe(1);
  });

  it("treats a zero cost on a call that used tokens as not reported", async () => {
    fakeDevin({
      loggedIn: true,
      atif: {
        steps: [
          {
            source: "agent",
            message: "done",
            metrics: { prompt_tokens: 100, completion_tokens: 10, cost_usd: 0 },
          },
        ],
        final_metrics: { total_cost_usd: 0 },
      },
    });
    const result = await adapter().run({ prompt: "p", cwd });
    expect(result.usage?.inputTokens).toBe(100);
    expect(result.costUsd).toBeUndefined();
  });
});

describe("parseAtif", () => {
  it("never reports a zero cost for a call that used tokens, and keeps a positive one", () => {
    const withCost = (cost: number) =>
      parseAtif(
        JSON.stringify({
          steps: [
            {
              source: "agent",
              message: "x",
              metrics: { prompt_tokens: 5, completion_tokens: 1 },
            },
          ],
          final_metrics: { total_cost_usd: cost },
        }),
      );
    expect(withCost(0)?.costUsd).toBeUndefined();
    expect(withCost(-1)?.costUsd).toBeUndefined();
    expect(withCost(0.4)?.costUsd).toBe(0.4);
    const summed = parseAtif(
      JSON.stringify({
        steps: [
          {
            source: "agent",
            message: "a",
            metrics: { prompt_tokens: 1, completion_tokens: 1, cost_usd: 0 },
          },
          {
            source: "agent",
            message: "b",
            metrics: { prompt_tokens: 1, completion_tokens: 1, cost_usd: 0 },
          },
        ],
      }),
    );
    expect(summed?.costUsd).toBeUndefined();
  });

  it("prefers final_metrics over summing steps", () => {
    expect(
      parseAtif(
        JSON.stringify({
          ...atif,
          final_metrics: {
            total_prompt_tokens: 10,
            total_completion_tokens: 2,
          },
        }),
      )?.usage,
    ).toEqual({
      inputTokens: 10,
      outputTokens: 2,
      cachedTokens: 0,
      cacheWriteTokens: 0,
    });
  });

  it("sums step costs only when every step reports one", () => {
    const cost = (c: unknown) => ({
      steps: [
        {
          source: "agent",
          message: "a",
          metrics: { prompt_tokens: 1, completion_tokens: 1, cost_usd: 0.1 },
        },
        {
          source: "agent",
          message: "b",
          metrics: { prompt_tokens: 1, completion_tokens: 1, cost_usd: c },
        },
      ],
    });
    expect(parseAtif(JSON.stringify(cost(0.2)))?.costUsd).toBeCloseTo(0.3);
    expect(parseAtif(JSON.stringify(cost(undefined)))?.costUsd).toBeUndefined();
  });

  it("clamps cached tokens to the input and accepts message parts", () => {
    const parsed = parseAtif(
      JSON.stringify({
        steps: [
          {
            source: "agent",
            message: [{ text: "hello " }, { text: "world" }],
            metrics: {
              prompt_tokens: 5,
              completion_tokens: 1,
              cached_tokens: 9,
            },
          },
        ],
      }),
    );
    expect(parsed?.usage?.cachedTokens).toBe(5);
    expect(parsed?.finalMessage).toBe("hello world");
  });

  it("reports nothing it cannot read, never zero", () => {
    expect(parseAtif("not json")).toBeUndefined();
    expect(parseAtif("[]")).toBeUndefined();
    const empty = parseAtif(
      JSON.stringify({ steps: [{ source: "user", message: "q" }] }),
    );
    expect(empty?.usage).toBeUndefined();
    expect(empty?.turns).toBeUndefined();
    expect(empty?.finalMessage).toBeUndefined();
    expect(
      parseAtif(
        JSON.stringify({
          final_metrics: {
            total_prompt_tokens: -1,
            total_completion_tokens: 2,
          },
        }),
      )?.usage,
    ).toBeUndefined();
  });
});
