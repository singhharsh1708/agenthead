# @agenthead/graph

A persistent, incremental **syntactic** code graph for one project. Requires
Node 22 or newer. It parses `.ts`, `.mts`, `.cts`, `.tsx`, `.js`, `.jsx`, `.mjs`,
`.cjs` and `.py` using Tree-sitter WebAssembly grammars. No Python interpreter,
compiler service or native parser build is required.

```ts
import { GraphStore } from "@agenthead/graph";

const graph = new GraphStore("/path/to/project", {
  excludedPaths: [/^generated\//],
});
try {
  const report = await graph.index();
  console.log(`${report.reusePercentage.toFixed(1)}% files reused`);
  console.log(graph.definitions("parse"));
  console.log(graph.references("parse", "src/main.ts")); // optional file filter
  console.log(graph.calls("parse")); // terminal callee name; omit to list all
  console.log(graph.imports("src/main.ts"));
  console.log(graph.importers("src/parser.ts")); // unique sorted file paths
  console.log(graph.nameAt("src/main.ts", 3, 10)); // name recorded at a position
  console.log(graph.snapshot()); // complete graph, ordered by file/source order
} finally {
  graph.close();
}
```

The project directory must already exist. Await `index()` before closing or
indexing again on the same store. Queries return the last committed snapshot;
run `index()` again to observe edits and deletions. Paths returned by the API are
canonical, project-relative and slash separated. File query arguments accept
relative or absolute paths within the project. Results have one-based lines and
UTF-16 columns, with exclusive end positions.

## Context pack ranking

`GraphStore.signals()` returns a detached implementation of core's optional
`GraphSignals` interface. It resolves task-named paths, basenames, and exact
case-sensitive symbol names (including qualified names such as `Counter.run`).
All matching definitions become anchors when a symbol name is ambiguous.
`distance(fromFiles, toFile)` returns the shortest directed import distance:
0 for the same indexed file, 1 for a direct dependency, and `undefined` for
unknown or unreachable files. Resolved imports, re-exports, literal `require()`
and dynamic imports supply edges; unresolved modules and textual call names do
not. `impacted(files)` follows those edges in reverse, returning changed files
and all transitive importers in sorted order. Traversal handles cycles and
duplicate imports; distances are cached for each supplied root array.

```ts
import { buildPack } from "@agenthead/core";
import { loadGraphSignals } from "@agenthead/graph";

const pack = buildPack({
  task: "Refactor Counter.run",
  candidates,
  budget: 4_000,
  graphSignals: loadGraphSignals(project),
  changedFiles: ["src/counter.ts"], // optional explicit change roots
});
```

`loadGraphSignals(project, options?)` opens an existing `.agenthead/graph.db`, takes
a ranking/outline snapshot and closes the connection. It returns `undefined` when no
index exists, without creating a database or reading source contents. Existing
graph boundary/exclusion and storage-symlink checks apply. Signals remain usable
after the connection closes and reflect the last index, so refresh the graph
after source changes. CLI and MCP pack commands load these signals on each
request when the index exists; no index preserves their graph-free behavior.
Signals rerank supplied evidence and do not create additional evidence records.
The optional `outline(file, hash)` returns cached declaration signatures and
structure only for matching full-file evidence. `mapPath` in the loader options
maps prefixed evidence paths consistently across all provider methods; see
[code graph](../../docs/graph.md) and [packing](../../docs/packing.md).

## Localization

`signals.localize(task, options?)` ranks files, symbols and lines for a task from
import and dependent edges, symbol names, call edges, identifiers the task writes
as code and stack frames. It returns `undefined` when nothing matches or when the
graph is stale against the `fileHashes` the caller supplies. `buildPack({ localize:
"graph" })` uses it as a ranking feature, `localizeProject(project, task)` runs it
against a project's existing graph and reports a fallback reason instead of
throwing, and `loadGraphSignals` forwards it with `mapPath`. See
[code graph](../../docs/graph.md#localization).

## Extraction and queries

Definitions include functions, classes, methods, variable/assignment bindings
(including destructuring), TS interfaces, type aliases and enums. Function-valued
variables are functions. Parameters are excluded from definitions. A qualified
name records enclosing declarations, such as `Counter.run` or `run.result`.

Imports retain the literal module specifier and ESM/Python aliases. JS re-exports,
literal `require()` and literal dynamic `import()` also create import edges.
CJS variable declarations record namespace bindings and direct object-destructured
bindings, including aliases and defaults. Dynamic-import bindings are empty;
TS import-equals records its alias. Calls record the textual callee, its terminal
name, the enclosing named function, and `call` or `new`. References
record identifier, type and property occurrences, including JSX names, excluding
recorded declaration names, parameters, import clauses, object keys, comments
and strings. Python assignments are syntactic definition occurrences, including
reassignments.

`definitions(name)` and `references(name)` match exact, case-sensitive **names**;
an optional file narrows the results. They do not resolve shadowing, follow
aliases across files, infer receiver types or distinguish unrelated same-named
bindings. Calls are syntax edges with textual targets, not a resolved runtime
call graph. Dynamic dispatch, computed module specifiers and compiler-level
language semantics require a later semantic layer. Parse errors are tolerated:
valid portions of the tree are indexed and `filesWithErrors` reports affected
files on every run.

Relative JS imports resolve against the permitted source inventory using direct
files, extensionless files and `index` files. NodeNext emitted `.js`, `.jsx`,
`.mjs` and `.cjs` specifiers also map to their TS source extensions. Python dotted
absolute imports are rooted at the project; leading dots resolve relative to the
importing package, including `__init__.py`. Absolute imports also try ancestors
reached through the importer's `__init__.py` package chain, then top-level `src/`.
Each Python `from` binding has an import edge and can resolve to a child module.
Bare JS packages, tsconfig aliases, package exports, Python `sys.path` and
namespace-package search paths are not interpreted. External/unresolved imports
remain in the graph with `target: null`; they are never read. Escaped module
specifiers and nonliteral imports are skipped.

## Storage and incremental indexing

Graph data lives in the project's **`.agenthead/graph.db`**, with SQLite WAL and
foreign keys. This separate, rebuildable cache keeps graph schema/parser releases
independent of immutable evidence migrations and avoids coupling parser tables to
`EvidenceStore`'s private connection. Schema migration 1 creates file hashes,
parser versions and indexed symbol/import/call/reference rows. Unknown future
schema versions fail rather than overwrite data. Evidence remains in `agenthead.db`.
Close all graph connections before deleting `graph.db` and its sidecars to rebuild.

Every run reads every supported file and SHA-256 hashes valid UTF-8 sources.
Only a new file, a
changed content hash or an invalidated extractor version causes parsing. Size and
mtime do not decide reuse. Changed-file entries are replaced; deleted, newly
excluded or skipped files cascade-delete their entries. All imports are cheaply relinked
against the new inventory, so adding/deleting targets updates edges from reused
files without parsing them. No parser state is needed across process restarts.

`IndexReport` contains `totalFiles`, `parsedFiles`, `reusedFiles`, `removedFiles`,
`reusePercentage` (0–100), `filesWithErrors` and `changes`. `totalFiles` includes skipped
sources; `parsedFiles` and `reusedFiles` exclude them. `changes` lists the paths
behind the counts, each list sorted: `added` (parsed files new to the graph),
`changed` (parsed files it already had, including those an extractor version
change reparsed) and `removed`. Reuse is
`100 * reusedFiles / totalFiles`; an empty project reports 100%. Source bytes and
parse results are staged before an atomic database update. Read failures preserve
the previous graph. Invalid UTF-8 and NUL-containing sources are skipped and
reported in `filesWithErrors` on every run; their old entries are removed and
imports targeting them become unresolved.
Tree-sitter trees and parsers are freed after each parse; grammars are shared.

All source enumeration and reads use core `WorkspaceBoundary.listSourceFiles()`
and `readSource()`. Its default secret-path exclusions and caller exclusions apply
to both supplied and canonical paths. `.agenthead` is never a source. The graph also
skips `.git`, `node_modules`, `dist`, `build`, `.next`, `out`, `coverage`,
`__pycache__`, `.venv` and `venv` components, plus `*.min.js` files. This does not
interpret `.gitignore`. File symlinks within the boundary
are deduplicated by canonical path; directory symlinks are not traversed. Queries
also apply the current exclusions to stored rows. Storage and SQLite sidecars
reject symlinks. The boundary's documented hard-link and concurrent directory
replacement limitations still apply. Graph data contains source-derived names and
callee expressions; it does not pass through evidence's text redaction filter.

## Language servers

`LspBridge` asks an installed language server for the definitions of, and
references to, the symbol at a position. When no server is available or healthy,
it answers from the graph instead. It is optional: nothing starts until a query
needs a server. It lives in this package because it answers from `GraphStore`
and checks every path with the graph's boundary. It has its own entry point,
`@agenthead/graph/lsp`, so importing the package root never loads the code
that starts processes.

The CLI's `agenthead definitions` and `agenthead references` and the MCP server's
`definitions` and `references` tools use it. Because a language server can run
code from the project (see Trust), they start servers only when their
environment has `AGENTHEAD_LSP=on`; then they use the default servers.
`lspOptionsFromEnv(env)`, exported here, is that switch: `on` gives `{}`, and
unset, empty or `off` disables both servers, so the graph answers with reason
`disabled`. Any other value throws. Each command or tool indexes the graph
first, so the fallback and the files opened for references are current. The
CLI starts a bridge per command and closes it before exiting; the MCP server
keeps one for its lifetime, passes it every index report, and closes it on
shutdown.

```ts
import { GraphStore } from "@agenthead/graph";
import { LspBridge } from "@agenthead/graph/lsp";

const graph = new GraphStore("/path/to/project");
await graph.index();
const lsp = new LspBridge(graph, {
  startupTimeoutMs: 30_000,
  timeoutMs: 30_000,
});
try {
  // After edits, index again and tell the running servers what changed.
  lsp.filesChanged(await graph.index());
  // Any graph location is a position: one-based line, UTF-16 column.
  for (const call of graph.references("parse", "src/main.ts")) {
    const found = await lsp.definitions(call);
    // { source: "lsp", locations: [{ file: "src/parser.ts", line: 3, ... }] }
    // or { source: "graph", reason: "unavailable", locations: [...] }
    for (const definition of found.locations)
      console.log(await lsp.references(definition));
  }
} finally {
  await lsp.close();
  graph.close();
}
```

**Servers.** `.ts`, `.mts`, `.cts`, `.tsx`, `.js`, `.mjs`, `.cjs` and `.jsx` files
use `typescript-language-server --stdio`; `.py` files use
`pyright-langserver --stdio`. Each of the two starts at most once, on its first
query. Replace one with `typescript` or `python` set to `{ command, args }`, for
example `{ command: "basedpyright-langserver", args: ["--stdio"] }`, or disable it
with `false`. `command` is an absolute path, used as given, or a bare name looked
up on `PATH`. The lookup skips relative entries, and directories and executables
that resolve inside the project, so it never picks an executable the project
provides; configure an absolute path to use one from the project. The server runs
in the project root with AgentHead's environment, minus relative `PATH` entries,
which would resolve inside the project, and with `TMPDIR`, `TMP` and `TEMP` set to
the bridge's own temporary directory. The bridge makes that directory, readable
only by you, in the system temporary directory when its first server starts, and
`close()` removes it with whatever the servers left there, such as the files of a
server that was killed. If Node exits without `close()`, it stays. That is not
isolation (see Trust).
AgentHead never installs a server and makes no network requests. It starts the
server without a shell and discards its stderr.

**Protocol.** The client speaks JSON-RPC 2.0 over stdio with `Content-Length`
framing. It sends `initialize` with its `processId`, the project as `rootUri` and
as the only `workspaceFolders` entry (pyright ignores `rootUri`), UTF-16
positions, definition links and watched-file changes that the client sends
without registration, then `initialized`. It passes
typescript-language-server two options: `disableAutomaticTypingAcquisition`, so
tsserver does not download `@types` packages, and
`tsserver.useSyntaxServer: "never"`, because the syntax server answers while the
project loads and knows only the open files. Queries are
`textDocument/definition` and `textDocument/references` with
`includeDeclaration: false`, matching graph references, which exclude declaration
names. Requests from the server are answered with MethodNotFound and its
notifications are ignored. From a `LocationLink` the bridge keeps the target
selection range, the declared name.

**Open files.** A server searches only the files it knows. Pyright lists the
project's files in the background after it starts and reports the end only in a
log message, and tsserver without a `tsconfig.json` knows only open files and what they
import. So before asking for references, the bridge opens every file of the same
language where the graph records the name at the position, and every importer of
a file that defines it. A file outside that set can still be missed, such as one
that only uses the symbol under another name imported through a re-export.

**Freshness.** A server reads an open file from its client, not from disk. Before
each query the bridge reads again, through the boundary, every file it has opened
on that server. It sends `textDocument/didChange` with the full text of a file
that changed, and `textDocument/didClose` for one that is gone or no longer UTF-8.
Then it opens the files the query needs with `textDocument/didOpen`. Files stay
open, so each query reads every file the bridge has opened so far. Files the
bridge never opened are the server's to read: tsserver watches them for changes,
but pyright relies on its client to report changes. So pass the report of every
`graph.index()` to `lsp.filesChanged(report)`. The bridge sends each running
server `workspace/didChangeWatchedFiles` for the files of its language in
`report.changes`: added files as created, changed ones as changed, and removed
ones as deleted, or as changed if the file is still there (one that is no
longer UTF-8, say). A server that has not started yet gets nothing; it reads the
files when it starts. Pyright sees an edit to a file the bridge has not opened
only after an index run reports it.

**Results.** A location is kept only if its URI is a `file:` URI whose path passes
the graph's `WorkspaceBoundary`. Locations outside the project, in excluded files
(credential files, generated directories such as `node_modules`, and
`excludedPaths`), in `.agenthead`, or with malformed ranges are dropped. Kept paths
are canonical (symlinks followed), project-relative and slash separated, and
locations are deduplicated and sorted. An empty answer from a healthy server is
returned as it is. A position outside the project or in an excluded file throws
the boundary's error, as graph queries do.

**Fallback.** Otherwise the result is `{ source: "graph", reason, locations }`:
`graph.definitions(name)` or `graph.references(name)` for the name the graph
recorded at the position (`nameAt`), kept to files of the same language
(TypeScript and JavaScript, or Python), with the name matching described above.
A position with no recorded name gives no locations.

| `reason`      | When                                                                                                                                | The server afterwards                    |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `disabled`    | The server for the file type is configured `false`                                                                                  | Not started                              |
| `unavailable` | No server for the file type, not found or failed to start; it does not offer the request or UTF-16 positions; the file is not UTF-8 | Not started or kept                      |
| `timeout`     | It did not answer `initialize` within `startupTimeoutMs` (default 30,000)                                                           | Stopped                                  |
| `timeout`     | It did not answer the query within `timeoutMs` (default 30,000)                                                                     | Kept; stopped if it has hung (see below) |
| `crashed`     | It exited, closed its streams or sent a malformed or oversized message                                                              | Stopped                                  |
| `error`       | It answered the query with an error                                                                                                 | Kept                                     |

A query that misses `timeoutMs` is cancelled with `$/cancelRequest` and answered
from the graph, and the server keeps working. The protocol requires an answer
even to a cancelled request, so a server that sends none within another
`timeoutMs` has hung and is stopped. A slow server is never stopped for being
slow: the first TypeScript request waits until tsserver has loaded the project,
which can take many seconds on a large one, and later queries get answers once
it has. A stopped server is not restarted: later queries for its files use the
graph. Create a new bridge to try again. Stopping kills the server's process
group, so helpers such as tsserver stop with it. A pending or cancelled request
keeps Node running until it is answered or its server is stopped. An idle
bridge does not keep Node running; if Node
exits without `close()`, the servers read end of input and exit. `close()` sends
`shutdown` and `exit`, waits within `timeoutMs` for each step, then kills the
group; later queries throw.

**Trust.** A language server is a separate program that runs with your
permissions. It reads the project itself, beyond what the boundary lets AgentHead
read and return, and it may run code from the project. typescript-language-server
prefers the project's own `node_modules/typescript`, whose tsserver loads the
plugins `tsconfig.json` names from that `node_modules`. Pyright runs `python3` or
`python` from `PATH`, and a server script starting `#!/usr/bin/env node` runs the
first `node` on `PATH`; either can be the project's if `PATH` has an absolute
entry inside the project, such as an activated virtual environment or
`node_modules/.bin` under `npm run`. Use the bridge only on projects you trust. On Windows, which CI does not test, npm's
`.cmd` shims cannot start without a shell: configure `node` as the command with
the server's script as an argument. There, only the server process itself is
stopped.

## Dependencies and licences

The runtime and all four grammar artifacts come from the exact pinned
[`@vscode/tree-sitter-wasm@0.3.1`](https://github.com/microsoft/vscode-tree-sitter-wasm/tree/v0.3.1)
distribution, which builds the web-tree-sitter bindings and bundles precompiled
WASM. Pinning the distribution pins the shipped runtime/grammar bytes together;
there are no install-time grammar downloads or native builds. A small internal
TypeScript interface describes the CommonJS runtime API because the distribution's
upstream types are not consistently shipped.

The installed distribution declares MIT and supplies a Microsoft MIT notice.
Its `cgmanifest.json` identifies the Tree-sitter runtime as `0.25.1` at commit
`fc15f621334a262039ffaded5937e2844f88da61`. Grammar dependencies in its
`package.json` are source ranges (`^0.23.2` for TypeScript/TSX and `^0.25.0`
for JavaScript and Python), not exact source revisions.

The [package notices](THIRD_PARTY_NOTICES.md) record the distribution's licence
evidence, every shipped WASM artifact's SHA-256, which four grammars AgentHead loads,
and the retain decision for the unused grammar payload. They also reproduce
all supplied runtime dependency legal texts and SQLite's public-domain statement.
The [root audit](../../THIRD_PARTY_NOTICES.md) covers the other workspaces,
fixtures and reference solutions.

## Verification

`test-fixtures/repo` has seven small source files spanning all four grammars.
`test-fixtures/expected.json` is the hand-checked inventory of definitions, aliases,
resolved imports, call sites and reference locations. The fixture README explains
its expected relationships. Tests compare every entry and check end ranges, reopen
persistence, 100% unchanged reuse (exceeding 95%), single-file changes, deletions,
relinking, exclusions, symlinks, version invalidation, schema rollback and failures.
There are no timing assertions.

`src/lsp-bridge.test.ts` runs `test-fixtures/fake-lsp-server.mjs`, a scripted
server that speaks the protocol, splits its frames and sends its own requests and
notifications. It covers answers, the files opened for references, document sync
across files, change notifications after indexing, one server per language, the
fallback when no server is available
or it cannot serve, `PATH` lookup and the server's `PATH`, a missed start-up
deadline, a slow request it cancels while keeping the server, a server that
leaves a cancelled request unanswered (stopped with its child process), each
bridge's temporary directory, crashes, malformed and
oversized messages, error answers, dropped locations outside the project, in
excluded files or malformed, Node exiting with the bridge left open, and the
entry point. When `typescript-language-server` and `pyright-langserver` are both
on `PATH`, which CI does not arrange, one more test asks the real servers
cross-file questions, references first, and again after edits.

From the monorepo root, CI runs the same checks:

```sh
npm run lint
npm run format:check
npm run typecheck
npm test
npm run build
```

The root project references include this package; the shared typecheck and test
patterns include its source and tests. To run just graph tests after building:
`npx vitest run packages/graph/src`.

## Architecture diagrams

`buildDiagram(graph.snapshot(), { kind: "modules", maxNodes: 80 })` returns a
pure, deterministic view. Other kinds are `overview` and `impact` (with `target`
and optional `depth`). Render the same view with `renderMermaid`, `renderSvg` or
`renderHtml`. Optional `evidence` metadata comes from core's
`EvidenceStore.fileEvidenceCounts(paths)`. See
[architecture diagrams](../../docs/diagrams.md) for CLI/MCP usage and limits.
