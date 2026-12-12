import process from "node:process";
import { agents } from "./agents-command.js";
import { UsageError, type Context } from "./context.js";
import { ingest, init, pack, recover, stats } from "./commands.js";
import { definitions, graph, references } from "./graph-command.js";
import { localize } from "./localize-command.js";
import { hook } from "./hook-command.js";
import { ledger } from "./ledger-command.js";
import { decision, links, task } from "./memory-command.js";
import { setup } from "./setup-command.js";
import { route } from "./route-command.js";
import { conductorRun } from "./run-command.js";
import { security } from "./security-command.js";
import { parallel } from "./parallel-command.js";
import { doctor } from "./doctor-command.js";
import { local } from "./local-command.js";
import { diagram } from "./diagram-command.js";
import { version } from "./version.js";
import { start } from "./start-command.js";

export const help = `Usage: agenthead <command> [options]

  start [--yes] [--dry-run]                Preview detected clients and storage, confirm, then set up and run doctor
  security scope init | show              Initialize or view defensive security scope
  security scan                           Run installed static security scanners (--tools a,b)
  security findings                       List recorded findings (--severity high)
  security sbom                           Store a Syft CycloneDX SBOM as evidence
  security verify-artifact <file>          Offline cosign verification (--bundle, --identity, --issuer; optional --attestation)
  security show <finding-id-or-fingerprint> Show a finding and its evidence recovery handle
  security ingest <report.sarif>           Archive and ingest a scoped SARIF report
  security suppress <finding-id>           Propose suppression (--reason required)
  security audit                           List append-only security audit events
  security approve <request-id>            Review and confirm a code on /dev/tty; stdin/stdout must be TTYs
  security deny <request-id>               Revoke with confirmation on /dev/tty; stdin/stdout must be TTYs
  security fix <finding-id>                Verify a patch; --approve consumes prior TTY authorisation
  agents                                  List installed coding agents and local login status
  doctor [--fix]                          Check installation, clients, MCP, graph and routing
                                          (and local models when routing names one)
  local list [--provider ollama|lmstudio] [--url <u>]
                                          Local models: server up, installed with sizes, loaded now
  local check <model>                     Server up, model pulled, fits RAM; prints the exact
                                          pull command when it is not installed
  local warm <model>                      Load the model and keep it resident; prints load time.
                                          AgentHead never pulls a model for you
  init                                    Create .agenthead/ in the current directory
  ingest <file | ->                       Store a file, or piped output, as evidence.
                                          Secrets are redacted first. Piped input is a
                                          tool_output; a file is a source.
                                          Binary evidence is not searchable or packed;
                                          recover it by the returned handle.
      --kind <kind>                       Override the evidence kind
  pack --task "<text>" [--query-file plan.md] [--budget <tokens>] [--edit-context] [--layout ranked|edges|descending] [--recite] [--localize graph]
                                          Print the evidence for a task within a token budget.
                                          --query-file reads a plan, resolves its citations,
                                          and re-packs task plus plan at the initial budget.
                                          It can be used without --task. Unmeasured; off by default.
                                          The budget counts evidence text only, not the task,
                                          the headers or the omission notes. Without --budget,
                                          AgentHead sizes it from the evidence (1,000 to 4,000
                                          tokens), and prints no pack when the matches are
                                          all files under 6,000 tokens in total, or when all
                                          it would keep in full is files the task names.
                                          --edit-context leads with pinned failures and
                                          source files with their recorded line ranges.
                                          --layout edges puts the strongest evidence at
                                          the start and end of every pack, records each
                                          item's position, and ends with the task.
                                          Default ranked is unchanged. descending is an
                                          experimental A/B control: strict rank order,
                                          omissions last, task last. --recite then asks
                                          the agent to list the evidence items it will use.
                                          --localize graph also ranks by the code graph's
                                          file, function and line candidates (off by
                                          default; --loc-files N, --loc-symbols N set how
                                          many it keeps, 8 and 15). Without a graph, or
                                          with a stale one, ranking is unchanged.
  localize --task "<text>" [--loc-files <n>] [--loc-symbols <n>]
                                          Ranked files, functions and lines for a task, from
                                          the existing code graph; exits 1 if it is missing
                                          or stale (run graph index)
  recover <handle>                        Print the original behind a recovery handle
  stats                                   Store size, records by kind, recoveries, tokens saved
  stats tools [--run <id>]                 Local MCP pack/recover call counts and tokens
  route "<task>" [--size <size>] [--risk <risk>]
  route learn --from <report.json>... [--tolerance <0..1>] [--min-samples <n>] [--dry-run]
  route explain "<task>"
                                          Explain plan, implement and independent verify choices
                                          and fallbacks. Sizes: tiny, small, medium, large;
                                          risks: low, medium, high. Uses .agenthead/routing.json
                                          overrides; never runs an agent or calls a model
  run "<task>"                            Plan, implement and independently verify a task
      --budget-tokens <tokens>            Uncached input plus output budget (default 2000000)
      --plan-timeout <seconds>            Per planner call (default 300; routing config may override)
      --implement-timeout <seconds>       Per implementer call (default 300)
      --verify-timeout <seconds>          Per verifier call (default 900)
      --pricing <file>                    Model-keyed USD/million rates for estimated JSON cost
      --quota-cooldown <minutes>          Agent cooldown after rate/quota errors (default 5)
      --experimental-devin               Enable the Devin remote API adapter (DEVIN_API_KEY)
      --max-rounds <0|1|2>                Fix rounds after implementation (default 2)
      --implement-reserve <fraction>      0 to 0.9 (default 0): keep this share of --budget-tokens
                                          for implement and review even if the plan overspends.
                                          May spend past --budget-tokens
      --localize graph                    Give the planner ranked files and functions from the
                                          code graph (off by default; needs graph index)
      --repack-after-plan                 Re-pack task plus plan before implementation (off by default,
                                          unmeasured; needs ingested evidence and graph index)
      --layout ranked|edges|descending    Layout of the refreshed implementation pack
      --repack-iterations <n>              Positive local passes over the same plan (default 1);
                                          requires --repack-after-plan, no extra model calls
      --agents <module>                   Override native adapters with a trusted local module;
                                          AGENTHEAD_AGENTS_MODULE also sets it. See docs/conductor-run.md.
      --require-repro                     Done needs a different model's repro test that fails
                                          on the base project and passes after the change
      --required-check "<argv>"           Require a conductor-run check before SHIP (repeatable; no shell)
      --repro-command "<cmd {file}>"      How to run the repro (no shell), e.g. "npx vitest run {file}"
      --regression-command "<cmd>"        Optional suite; a pass on base must stay a pass
      --protected-tests <glob>            Test paths the implementer may not edit (repeatable;
                                          default: common test globs; runner config is always audited)
      --allow-test-edits                  Permit protected edits; they are recorded as evidence
      --assertion-pattern <regex>         Replace the built-in assertion markers (case-insensitive)
  parallel <plan.json>                    Run independent parts in isolated git worktrees,
                                          then merge serially. See docs/conductor-parallel.md.
  ledger add <kind> --task <id> ...       Record a fact, inference, change, check or claim for
                                          a task. Secrets are redacted first.
      fact | inference | claim   --text <t>   (a claim may take --check <id>, repeatable)
      change   --diff-file <path|->  or  --diff-hash <h> --handle <handle>
      check    --command <c> --exit-code <n>
               --output-file <path|->  or  --output-hash <h> [--handle <handle>]
      --provenance <observed|inferred|executed|reported|imported>   Default by kind; only an
                                          executed check can verify a task
  ledger show --task <id>                 List a task's ledger entries
  ledger status --task <id> [--require | --require-executed]
                                          Verified only if the task has a change and every
                                          command run since the last change last passed;
                                          otherwise says why and lists unverified claims.
                                          Exits 0 either way; --require exits 1 when the
                                          task is not verified. --require-executed counts only
                                          checks the conductor ran itself (executor metadata),
                                          not ones recorded with ledger add. A claim counts as
                                          backed only by the latest run of its command
  decision add "<title>"                  Record a project decision
      --body <text>  --status <proposed|accepted|rejected>   (default accepted)
      --supersedes <id>                   Replace an earlier decision, such as D1
      --link <evidence-id>                Evidence in this project (repeatable)
  decision list [--status <status>]       Decisions, oldest first; a replaced one is superseded
  decision show <id>                      One decision in full
  task add "<title>"                      Record a task: --notes <text>, --link <evidence-id>
      --status <open|in_progress|blocked|done|cancelled>   (default open)
  task list [--status <status>]           Tasks with their notes and links, oldest first
  task update <id>                        Replace --title, --status or --notes; --link adds
                                          Decisions and tasks never store credentials or model
                                          reasoning: text that looks like either is refused.
  links citing <evidence-id>              Decisions and tasks that link to the evidence, even
                                          evidence the store no longer holds
  links stale                             Links whose evidence is stale (its file changed) or
                                          missing from the store
  diagram modules                        File dependencies grouped by directory
  diagram impact <target>                Dependencies and dependents of a path or symbol
  diagram overview                       Top-level directories and their cached exports
      --format <mermaid|svg|html>         Render the existing code graph (default mermaid)
      --depth <n> --max-nodes <n>         Impact depth (default 2); cluster to node cap (default 80)
      --out <file> --evidence            Write a file; optionally annotate stored evidence counts
      --symbols                         Include impact declarations within the node budget
  graph index                             Build or update the code graph in .agenthead/graph.db,
                                          which pack also uses for ranking
  definitions <file>:<line>:<column>      Where the symbol at a position is declared
  references <file>:<line>:<column>       Uses of the symbol at a position, without its
                                          declaration. Both update the graph first and answer
                                          from name matches in it, and say which source
                                          answered. With AGENTHEAD_LSP=on they first ask an
                                          installed language server (TypeScript, JavaScript,
                                          Python). A language server can run code from the
                                          project, so they are off unless you set it.
  setup claude-code [--hooks] [--remove]  Register agenthead-mcp in .mcp.json and add the AgentHead
                                          skill and MCP tool permissions; --hooks adds hooks to .claude/settings.json.
                                          Merges with existing entries and backs files up;
                                          --remove takes out the AgentHead entries
  setup codex [--remove] [--global] [--yes] [--force]        Merge .codex/config.toml and an AGENTS.md snippet;
                                          --force rewrites a different directory or removes
                                          a customized AgentHead server with --remove;
                                          --global writes user config after confirmation (--yes for CI)
  setup cursor [--remove]                 Merge .cursor/mcp.json and add an AgentHead rule
  setup generic                           Print MCP JSON for any client; writes no files
  setup auto [--dry-run] [--remove] [--purge] Configure installed clients, initialize, index and run doctor
  hook post-tool | stop [--task <id>]     Claude Code hooks, reading the event on stdin:
                                          post-tool stores Bash output as evidence; stop, when
                                          a task is set (--task or AGENTHEAD_TASK), keeps Claude
                                          from stopping once while it is not verified.
                                          A hook never fails Claude Code: errors go to stderr

Recoveries count core recovery calls from all clients, including failed attempts.

Every command accepts --json for machine-readable output. Errors exit non-zero
(2 for usage, 3 for security approval required/denied, 1 otherwise) and print to stderr.
Doctor exits 0 for all ok, 1 for failures, 2 for warnings only. Setup accepts --dry-run.
Use agenthead --version to print the installed CLI version.
AgentHead runs locally and needs no API key. Only the real-agent benchmark needs one.
`;

const commands = {
  start,
  agents,
  security,
  doctor,
  local,
  init,
  ingest,
  pack,
  localize,
  recover,
  stats,
  route,
  run: conductorRun,
  parallel,
  ledger,
  decision,
  task,
  links,
  graph,
  diagram,
  definitions,
  references,
  setup,
  hook,
};

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Run the CLI and return the exit code. */
export async function run(argv: string[], ctx: Context): Promise<number> {
  const [name, ...args] = argv;
  if (name === "--version" && args.length === 0) {
    ctx.stdout.write(version + "\n");
    return 0;
  }
  if (name === "--help" || name === "-h" || name === "help") {
    ctx.stdout.write(help);
    return 0;
  }
  const json = args.includes("--json");
  try {
    if (name === undefined) throw new UsageError("Missing command");
    if (!Object.hasOwn(commands, name)) {
      throw new UsageError(`Unknown command ${JSON.stringify(name)}`);
    }
    if (args.includes("--help") || args.includes("-h")) {
      ctx.stdout.write(help);
      return 0;
    }
    const code = await commands[name as keyof typeof commands](args, ctx);
    return typeof code === "number" ? code : 0;
  } catch (error) {
    const message = describe(error);
    const usage = error instanceof UsageError;
    ctx.stderr.write(
      json
        ? JSON.stringify({ error: message }) + "\n"
        : `agenthead: ${message}\n` +
            (usage ? "Run `agenthead --help` for usage.\n" : ""),
    );
    return error instanceof Error && error.name === "ApprovalRequired"
      ? 3
      : usage
        ? 2
        : 1;
  }
}

export function main(argv: string[]): Promise<number> {
  return run(argv, {
    cwd: process.cwd(),
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
  });
}
