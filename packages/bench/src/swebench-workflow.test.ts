import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { parseBenchRouting } from "./routing-config.js";
import { parsePricingTable } from "./pricing.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const workflow = await readFile(
  join(root, ".github/workflows/swebench.yml"),
  "utf8",
);
/** The text of one top-level block, from its key to the next top-level key. */
const block = (key: string) =>
  new RegExp(`^${key}:\\n((?:[ #].*\\n|\\n)*)`, "m").exec(workflow)?.[1] ?? "";

it("runs only when dispatched by hand, never on a push or a pull request", () => {
  expect(block("on")).toMatch(/^ {2}workflow_dispatch:/m);
  // Nothing else is a trigger.
  expect([...block("on").matchAll(/^ {2}(\w+):/gm)].map((m) => m[1])).toEqual([
    "workflow_dispatch",
  ]);
});

it("holds read-only permissions and one run at a time", () => {
  expect(block("permissions").match(/^ {2}\S.*$/gm)).toEqual([
    "  contents: read",
  ]);
  expect(block("concurrency")).toMatch(/group: swebench\b/);
  expect(block("concurrency")).toMatch(/cancel-in-progress: false/);
  // No job asks for more than the workflow gives.
  expect(workflow).not.toMatch(/^ +permissions:/m);
});

it("offers the agreed inputs with their defaults", () => {
  const inputs = block("on");
  for (const [name, value] of [
    ["required_checks", "false"],
    ["sample", "20"],
    ["seed", "3"],
    ["repeats", "2"],
    ["shards", "5"],
    ["routing", "bench-results/routing/claude-team.json"],
    ["budget_usd_per_shard", "24"],
    ["budget_tokens", "2000000"],
    ["arms", "both"],
    ["pack_layout", "ranked"],
    ["localize", '"off"'],
    ["pack_roles", '"plan,implement"'],
    ["pack_size", "adaptive"],
    ["reuse_session", '"on"'],
    ["verifier_sandbox", "auto"],
    ["image_exec", "true"],
  ] as const)
    expect(inputs, name).toMatch(
      new RegExp(
        `^ {6}${name}:\\n(?: {8}.*\\n)*? {8}default: ${value}\\n`,
        "m",
      ),
    );
});

it("uses the committed Claude routing and the price file that covers every model in it", async () => {
  const routing = parseBenchRouting(
    JSON.parse(
      await readFile(
        join(root, "bench-results/routing/claude-team.json"),
        "utf8",
      ),
    ),
  );
  const prices = parsePricingTable(
    JSON.parse(
      await readFile(
        join(root, "bench-results/prices/claude-5-5.json"),
        "utf8",
      ),
    ),
  );
  expect(workflow).toMatch(/PRICES: bench-results\/prices\/claude-5-5\.json/);
  for (const target of Object.values(routing))
    expect(prices[target.model], target.model).toBeDefined();
});

it("splits the sample over a matrix of shards with the time limit and a disk clean-up", () => {
  expect(workflow).toMatch(
    /matrix:\n\s+shard: \$\{\{ fromJSON\(needs\.plan\.outputs\.shards\) \}\}/,
  );
  expect(workflow).toMatch(/--shard "\$SHARD\/\$SHARDS"/);
  expect(workflow).toMatch(/^ {4}timeout-minutes: 340$/m);
  for (const path of [
    "/usr/share/dotnet",
    "/opt/ghc",
    "/usr/local/lib/android",
  ])
    expect(workflow).toContain(path);
  expect(workflow).toContain("docker image prune");
  // The run step ends early enough to leave time to grade and upload.
  expect(workflow).toMatch(/timeout-minutes: 270\n\s+continue-on-error: true/);
});

it("passes the USD cap per shard, and gives the key to the preflight and the run step alone", () => {
  expect(workflow).toMatch(/--budget-usd "\$BUDGET_USD"/);
  expect(workflow).toMatch(
    /BUDGET_USD: \$\{\{ inputs\.budget_usd_per_shard \}\}/,
  );
  // The input check learns only whether the secret exists.
  expect(workflow).toMatch(
    /HAS_KEY: \$\{\{ secrets\.ANTHROPIC_API_KEY != '' \}\}/,
  );
  const uses = [...workflow.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]);
  expect(uses).toEqual([
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_API_KEY",
  ]);
  // Two steps are handed the key itself: the one-call preflight and the bench run.
  const handed = [
    ...workflow.matchAll(
      /^ +ANTHROPIC_API_KEY: \$\{\{ secrets\.ANTHROPIC_API_KEY \}\}$/gm,
    ),
  ];
  expect(handed).toHaveLength(2);
  const preflight = workflow.slice(
    workflow.indexOf("- id: preflight"),
    workflow.indexOf("- id: run"),
  );
  expect(preflight).toContain("ANTHROPIC_API_KEY: ${{ secrets");
  const run = workflow.slice(workflow.indexOf("- id: run"));
  expect(run.indexOf("ANTHROPIC_API_KEY: ${{ secrets")).toBeGreaterThan(0);
  expect(run.indexOf("ANTHROPIC_API_KEY: ${{ secrets")).toBeLessThan(
    run.indexOf("Grade what finished"),
  );
});

it("uploads run directories only, never the helper's home where grading data is unpacked", () => {
  const uploads = [
    ...workflow.matchAll(/upload-artifact@[\s\S]*?retention-days/g),
  ];
  expect(uploads).toHaveLength(2);
  for (const upload of uploads) expect(upload[0]).not.toContain("HOME_DIR");
  expect(workflow).toMatch(/\$\{\{ env\.OUT \}\}\/attempts\.jsonl/);
  expect(workflow).toMatch(/\$\{\{ env\.OUT \}\}\/records\.json/);
  expect(workflow).toMatch(/\$\{\{ env\.OUT \}\}\/predictions\//);
  expect(workflow).toMatch(/\$\{\{ env\.OUT \}\}\/grade-\*\.json/);
  expect(workflow).toMatch(/--home "\$HOME_DIR" --out-dir "\$OUT"/);
});

it("merges every shard's run directory in a final report job that writes the job summary", () => {
  expect(workflow).toMatch(/needs: \[plan, shard\]/);
  expect(workflow).toMatch(/pattern: swebench-shard-\*/);
  expect(workflow).toMatch(
    /swebench report "\$\{dirs\[@\]\}" --out combined\/report\.json/,
  );
  expect(workflow).toContain('>> "$GITHUB_STEP_SUMMARY"');
});

it("sets up Node 24, uv with Python 3.12 and the Claude Code CLI", () => {
  expect(workflow).toMatch(/node-version: 24/);
  expect(workflow).toMatch(/python-version: "3\.12"/);
  expect(workflow).toContain("npm ci --ignore-scripts");
  expect(workflow).toContain("npm install --global @anthropic-ai/claude-code");
});

it("preflights the verifier before the paid run and hands the chosen sandbox mode to it", () => {
  const preflight = workflow.indexOf("- id: preflight");
  const run = workflow.indexOf("- id: run");
  expect(preflight).toBeGreaterThan(workflow.indexOf("npm run build"));
  expect(preflight).toBeLessThan(run);
  const step = workflow.slice(preflight, run);
  // Fails the job itself (not continue-on-error), and quickly.
  expect(step).not.toContain("continue-on-error");
  expect(step).toMatch(/timeout-minutes: 10\n/);
  expect(step).toContain("verifier-preflight --verifier-sandbox");
  expect(step).toContain('--home "$HOME_DIR"');
  expect(step).toContain('echo "VERIFIER_SANDBOX=$mode" >> "$GITHUB_ENV"');
  expect(step).toMatch(/exit 1/);
  // auto tries the sandbox first and only then drops it.
  expect(step).toMatch(/if preflight on; then[\s\S]*preflight off/);
  const runStep = workflow.slice(run);
  expect(runStep).toContain('--verifier-sandbox "$VERIFIER_SANDBOX"');
  expect(runStep).toContain('--pack-roles "$PACK_ROLES"');
});

it("validates pack_size and reuse_session through env and hands them to the run, in the label too", () => {
  const plan = workflow.slice(
    workflow.indexOf("- id: shards"),
    workflow.indexOf("  shard:"),
  );
  expect(plan).toContain("PACK_SIZE: ${{ inputs.pack_size }}");
  expect(plan).toContain("REUSE_SESSION: ${{ inputs.reuse_session }}");
  expect(plan).toMatch(/case "\$PACK_SIZE" in adaptive\|fixed\|minimal\)/);
  expect(plan).toMatch(/case "\$REUSE_SESSION" in on\|off\)/);
  const run = workflow.slice(workflow.indexOf("- id: run"));
  expect(run).toContain('--pack-size "$PACK_SIZE"');
  expect(run).toContain('--reuse-session "$REUSE_SESSION"');
  // Two runs on one seed with different settings are different series in one report.
  expect(run).toContain('-$PACK_SIZE-reuse-$REUSE_SESSION"');
  // Inputs reach a script through env, never interpolated into it.
  const lines = workflow
    .split("\n")
    .filter((line) => /inputs\.(pack_size|reuse_session)/.test(line));
  expect(lines).toHaveLength(4);
  for (const line of lines)
    expect(line).toMatch(
      /^ +(PACK_SIZE|REUSE_SESSION): \$\{\{ inputs\.\w+ \}\}$/,
    );
});

it("lifts both Ubuntu restrictions that stop the sandbox's nested user namespace", () => {
  expect(workflow).toContain("kernel.apparmor_restrict_unprivileged_userns=0");
  expect(workflow).toContain(
    "apparmor_parser -R /etc/apparmor.d/bwrap-userns-restrict",
  );
  expect(workflow).toContain("/sys/kernel/security/apparmor/.remove");
  expect(workflow).toContain("apt-get install -y -qq bubblewrap socat");
});

it("runs the repository's tests in the instance image, checks that first, and needs the sandbox off for it", () => {
  const check = workflow.slice(
    workflow.indexOf("Check that the instance image runs python"),
    workflow.indexOf("- id: preflight"),
  );
  // Model-free: no key, and only when image_exec is on.
  expect(check).toContain("if: ${{ inputs.image_exec }}");
  expect(check).not.toContain("ANTHROPIC_API_KEY");
  expect(check).toContain("swebench exec-check");
  expect(check).toContain('--shard "$SHARD/$SHARDS"');
  expect(check).toContain('--home "$HOME_DIR"');
  // It writes the wrapper the preflight runs, in the shard's out dir.
  expect(check).toContain('--out-dir "$OUT"');
  // The wrapper needs the prepared instance, so it is kept until the preflight
  // is done and then cleaned (always) before the run.
  expect(check).toContain("--keep");
  const clean = workflow.slice(
    workflow.indexOf("Remove the instance the exec check kept"),
    workflow.indexOf("- id: run"),
  );
  expect(clean).toContain("if: ${{ always() && inputs.image_exec }}");
  expect(clean).toContain('swebench clean --home "$HOME_DIR" --out-dir "$OUT"');
  expect(workflow.indexOf("- id: preflight")).toBeLessThan(
    workflow.indexOf("Remove the instance the exec check kept"),
  );
  const run = workflow.slice(workflow.indexOf("- id: run"));
  expect(run).toContain('[ "$IMAGE_EXEC" = true ] && args+=(--image-exec)');
  expect(run).toContain("--require-visible-check");
  // Docker is out of the Claude Code sandbox's reach: auto picks off for it, on is refused.
  const preflight = workflow.slice(
    workflow.indexOf("- id: preflight"),
    workflow.indexOf("- id: run"),
  );
  expect(preflight).toMatch(/IMAGE_EXEC" = true \][\s\S]*preflight off/);
  expect(preflight).toContain(
    '--exec-wrapper "$OUT/exec/preflight/run-in-image"',
  );
  expect(workflow).toMatch(
    /\$IMAGE_EXEC" = true \] && \[ "\$VERIFIER_SANDBOX_INPUT" = on \]/,
  );
  // The auto fallback does not blame the sandbox alone.
  expect(workflow).toContain("possibly because of the sandbox or the API");
});

it("requires visible checks only when explicitly opted in", () => {
  const run = workflow.slice(workflow.indexOf("- id: run"));
  expect(run).toContain("REQUIRED_CHECKS: ${{ inputs.required_checks }}");
  expect(run).toContain(
    '[ "$REQUIRED_CHECKS" = true ] && args+=(--require-visible-check)',
  );
  expect(run).toContain("args=(swebench run --agent team\n");
});
