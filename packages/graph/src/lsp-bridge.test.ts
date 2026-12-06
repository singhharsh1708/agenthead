import {
  executablePath,
  waitForExit,
  writeNodeLauncher,
} from "../../../test/helpers.js";
import { symlinkSync } from "../../../test/helpers.js";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  binaryCandidates,
  ExcludedPathError,
  OutsideProjectError,
} from "@agenthead/core";
import { GraphStore, type Location } from "./index.js";
import {
  LspBridge,
  lspOptionsFromEnv,
  type LspBridgeOptions,
  type LspServerConfig,
} from "./lsp-bridge.js";

const fixture = fileURLToPath(
  new URL("../test-fixtures/repo", import.meta.url),
);
const fakeServer = fileURLToPath(
  new URL("../test-fixtures/fake-lsp-server.mjs", import.meta.url),
);

// In ts/math.ts, `double` is declared at 5:17 and called at 10:12.
const call = { file: "ts/math.ts", line: 10, column: 12 };
const declaration = { file: "ts/math.ts", line: 5, column: 17 };
const range = (line: number, start: number, end: number) => ({
  start: { line, character: start },
  end: { line, character: end },
});
const plain = (entries: Location[]) =>
  entries.map(({ file, line, column, endLine, endColumn }) => ({
    file,
    line,
    column,
    endLine,
    endColumn,
  }));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("LSP bridge", () => {
  let directory: string;
  let project: string;
  let graph: GraphStore;
  let bridges: LspBridge[];

  beforeEach(async () => {
    directory = realpathSync.native(
      mkdtempSync(join(tmpdir(), "agenthead-lsp-")),
    );
    project = join(directory, "repo");
    cpSync(fixture, project, { recursive: true });
    graph = new GraphStore(project);
    await graph.index();
    bridges = [];
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const bridge of bridges) await bridge.close();
    graph.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10 });
  });

  const log = (name = "server") => join(directory, `${name}.log`);
  const fake = (
    mode: string,
    responses: object = {},
    name = "server",
  ): LspServerConfig => {
    const file = join(directory, `${name}.json`);
    writeFileSync(file, JSON.stringify(responses));
    return {
      command: process.execPath,
      args: [fakeServer, mode, log(name), file],
    };
  };
  const open = (options: LspBridgeOptions) => {
    const bridge = new LspBridge(graph, { python: false, ...options });
    bridges.push(bridge);
    return bridge;
  };
  const received = (name = "server"): Record<string, unknown>[] =>
    readFileSync(log(name), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  const pids = (name = "server") =>
    received(name).flatMap((line) =>
      [line.pid, line.grandchild].filter(
        (pid): pid is number => typeof pid === "number",
      ),
    );
  // Name matches for `double`, from TypeScript and JavaScript files only.
  const fallback = (reason: string, kind: "definitions" | "references") => ({
    source: "graph",
    reason,
    locations: plain(graph[kind]("double")).filter(
      (entry) => !entry.file.endsWith(".py"),
    ),
  });

  it("answers definitions and references from the language server", async () => {
    const bridge = open({
      typescript: fake("ok", {
        definition: [
          {
            targetUri: "ROOT/ts/math.ts",
            targetRange: range(4, 0, 6),
            targetSelectionRange: range(4, 16, 22),
          },
        ],
        references: [
          { uri: "ROOT/ts/math.ts", range: range(9, 11, 17) },
          { uri: "ROOT/ts/legacy.cjs", range: range(2, 9, 15) },
          { uri: "ROOT/ts/legacy.cjs", range: range(2, 9, 15) },
        ],
      }),
    });
    expect(
      await Promise.all([
        bridge.definitions(call),
        bridge.references(declaration),
      ]),
    ).toEqual([
      {
        source: "lsp",
        locations: [
          {
            file: "ts/math.ts",
            line: 5,
            column: 17,
            endLine: 5,
            endColumn: 23,
          },
        ],
      },
      {
        source: "lsp",
        locations: [
          {
            file: "ts/legacy.cjs",
            line: 3,
            column: 10,
            endLine: 3,
            endColumn: 16,
          },
          {
            file: "ts/math.ts",
            line: 10,
            column: 12,
            endLine: 10,
            endColumn: 18,
          },
        ],
      },
    ]);
    // Edit the open math.ts, then ask about main.ts: the server must get the
    // new math.ts first. Once math.ts is gone, the server must close it.
    const path = join(project, "ts/math.ts");
    const original = readFileSync(path, "utf8");
    writeFileSync(path, original + "// edited\n");
    const twice = { file: "ts/main.ts", line: 2, column: 16 };
    expect(await bridge.definitions(twice)).toMatchObject({ source: "lsp" });
    rmSync(path);
    expect(await bridge.references(twice)).toMatchObject({ source: "lsp" });
    await bridge.close();

    const uri = pathToFileURL(path).href;
    const main = pathToFileURL(join(project, "ts/main.ts")).href;
    const messages = received();
    expect(messages.flatMap((line) => line.method ?? [])).toEqual([
      "initialize",
      "initialized",
      "textDocument/didOpen",
      "textDocument/definition",
      "textDocument/didOpen",
      "textDocument/didOpen",
      "textDocument/references",
      "textDocument/didChange",
      "textDocument/definition",
      "textDocument/didClose",
      "textDocument/references",
      "shutdown",
      "exit",
    ]);
    const params = (method: string) =>
      messages.find((line) => line.method === method)?.params;
    expect(params("initialize")).toMatchObject({
      processId: process.pid,
      rootUri: pathToFileURL(project).href,
      workspaceFolders: [{ uri: pathToFileURL(project).href, name: "repo" }],
      capabilities: {
        general: { positionEncodings: ["utf-16"] },
        workspace: { didChangeWatchedFiles: { dynamicRegistration: false } },
      },
      initializationOptions: {
        disableAutomaticTypingAcquisition: true,
        tsserver: { useSyntaxServer: "never" },
      },
    });
    expect(params("textDocument/didOpen")).toEqual({
      textDocument: {
        uri,
        languageId: "typescript",
        version: 1,
        text: original,
      },
    });
    expect(params("textDocument/definition")).toEqual({
      textDocument: { uri },
      position: { line: 9, character: 11 },
    });
    expect(params("textDocument/references")).toEqual({
      textDocument: { uri },
      position: { line: 4, character: 16 },
      context: { includeDeclaration: false },
    });
    expect(params("textDocument/didChange")).toEqual({
      textDocument: { uri, version: 2 },
      contentChanges: [{ text: original + "// edited\n" }],
    });
    // References first opened the other files that can use `double`.
    expect(
      messages
        .filter((line) => line.method === "textDocument/didOpen")
        .map((line) => line.params),
    ).toMatchObject([
      { textDocument: { uri } },
      {
        textDocument: {
          uri: pathToFileURL(join(project, "ts/legacy.cjs")).href,
          languageId: "javascript",
        },
      },
      { textDocument: { uri: main, languageId: "typescript", version: 1 } },
    ]);
    expect(params("textDocument/didClose")).toEqual({ textDocument: { uri } });
    // The fake's own requests were refused rather than left unanswered.
    expect(messages).toContainEqual({
      jsonrpc: "2.0",
      id: "s1",
      error: {
        code: -32601,
        message: "Unsupported method workspace/configuration",
      },
    });
    // One server served every query and exited on shutdown.
    expect(pids()).toHaveLength(1);
    await waitForExit([pids()[0]!]);
  });

  it("starts a server per language family", async () => {
    const bridge = open({
      typescript: fake("ok", {}, "typescript"),
      python: fake(
        "ok",
        {
          definition: [
            { uri: "ROOT/py/shop/helpers.py", range: range(0, 4, 10) },
          ],
        },
        "python",
      ),
    });
    expect(
      await bridge.definitions({ file: "py/shop/app.py", line: 6, column: 14 }),
    ).toEqual({
      source: "lsp",
      locations: [
        {
          file: "py/shop/helpers.py",
          line: 1,
          column: 5,
          endLine: 1,
          endColumn: 11,
        },
      ],
    });
    expect(
      await bridge.references({ file: "ts/view.tsx", line: 1, column: 1 }),
    ).toEqual({ source: "lsp", locations: [] });
    const opened = (name: string) =>
      received(name).find((line) => line.method === "textDocument/didOpen");
    expect(opened("python")).toMatchObject({
      params: { textDocument: { languageId: "python" } },
    });
    expect(opened("typescript")).toMatchObject({
      params: { textDocument: { languageId: "typescriptreact" } },
    });
    const initialize = received("python").find(
      (line) => line.method === "initialize",
    );
    expect(initialize?.params).not.toHaveProperty("initializationOptions");
  });

  it("tells running servers which files an index run changed", async () => {
    const bridge = open({
      typescript: fake("ok", {}, "typescript"),
      python: fake("ok", {}, "python"),
    });
    const helpers = { file: "py/shop/helpers.py", line: 1, column: 5 };
    const uri = (file: string) => pathToFileURL(join(project, file)).href;
    const watched = (name: string) =>
      received(name)
        .filter((line) => line.method === "workspace/didChangeWatchedFiles")
        .map((line) => line.params);
    // Only the TypeScript server is running.
    await bridge.definitions(call);
    writeFileSync(join(project, "ts/new.ts"), "export const fresh = 1;\n");
    writeFileSync(join(project, "ts/main.ts"), "export const edited = 1;\n");
    rmSync(join(project, "ts/view.tsx"));
    // Dropped from the graph, but still on disk.
    writeFileSync(
      join(project, "ts/legacy.cjs"),
      Buffer.from("// café\n", "latin1"),
    );
    writeFileSync(join(project, "py/shop/app.py"), "edited = 1\n");
    bridge.filesChanged(await graph.index());
    // The next query reaches the server after the notification.
    await bridge.definitions(call);
    expect(watched("typescript")).toEqual([
      {
        changes: [
          { uri: uri("ts/new.ts"), type: 1 },
          { uri: uri("ts/main.ts"), type: 2 },
          { uri: uri("ts/legacy.cjs"), type: 2 },
          { uri: uri("ts/view.tsx"), type: 3 },
        ],
      },
    ]);
    expect(existsSync(log("python"))).toBe(false);
    // A server that starts later reads the files itself. Each server hears
    // only of its own language's files, and nothing when none changed.
    await bridge.definitions(helpers);
    writeFileSync(join(project, "py/shop/helpers.py"), "def double(): ...\n");
    bridge.filesChanged(await graph.index());
    await bridge.definitions(helpers);
    expect(watched("python")).toEqual([
      { changes: [{ uri: uri("py/shop/helpers.py"), type: 2 }] },
    ]);
    expect(watched("typescript")).toHaveLength(1);
    await bridge.close();
    writeFileSync(join(project, "ts/new.ts"), "export const later = 1;\n");
    bridge.filesChanged(await graph.index());
    expect(watched("typescript")).toHaveLength(1);
  });

  it("falls back to graph name matches when no server is available", async () => {
    vi.stubEnv("PATH", join(directory, "empty"));
    const disabled = open({ typescript: false });
    expect(await disabled.definitions(call)).toEqual(
      fallback("disabled", "definitions"),
    );
    expect(await disabled.references(call)).toEqual(
      fallback("disabled", "references"),
    );
    for (const options of [
      {}, // typescript-language-server is not on PATH
      { typescript: { command: join(directory, "missing") } },
      { typescript: fake("utf-8") }, // offers no UTF-16 positions
      { typescript: fake("error-init") },
      { typescript: fake("bare") }, // offers neither request
    ]) {
      const bridge = open(options);
      expect(await bridge.definitions(call)).toEqual(
        fallback("unavailable", "definitions"),
      );
      expect(await bridge.references(call)).toEqual(
        fallback("unavailable", "references"),
      );
    }
    // Servers that cannot serve are stopped, except the bare one, which the
    // bridge keeps until close() and never asks.
    const [bare, ...stopped] = pids().reverse();
    await vi.waitFor(() => expect(stopped.filter(alive)).toEqual([]), {
      timeout: 5000,
    });
    expect(alive(bare!)).toBe(true);
    expect(
      received().filter((line) =>
        /definition|references/.test(`${line.method}`),
      ),
    ).toEqual([]);
    // A file that is not UTF-8 is never sent.
    writeFileSync(
      join(project, "ts/latin1.ts"),
      Buffer.from("// café\n", "latin1"),
    );
    expect(
      await open({ typescript: fake("ok", {}, "latin1") }).definitions({
        file: "ts/latin1.ts",
        line: 1,
        column: 1,
      }),
    ).toEqual({ source: "graph", reason: "unavailable", locations: [] });
    expect(
      received("latin1").filter(
        (line) => line.method === "textDocument/didOpen",
      ),
    ).toEqual([]);
    const python = open({ python: undefined });
    expect(
      await python.definitions({ file: "py/shop/app.py", line: 6, column: 14 }),
    ).toEqual({ source: "graph", reason: "unavailable", locations: [] });
    // `tools.double`: the Python definition, not the TypeScript ones.
    expect(
      await python.definitions({ file: "py/shop/app.py", line: 8, column: 18 }),
    ).toEqual({
      source: "graph",
      reason: "unavailable",
      locations: [
        {
          file: "py/shop/helpers.py",
          line: 1,
          column: 5,
          endLine: 1,
          endColumn: 11,
        },
      ],
    });
    // Neither files without a server nor positions the graph does not know.
    expect(
      await python.definitions({ file: "README.md", line: 1, column: 1 }),
    ).toEqual({ source: "graph", reason: "unavailable", locations: [] });
    expect(
      await python.references({ file: "ts/math.ts", line: 1, column: 1 }),
    ).toEqual({ source: "graph", reason: "unavailable", locations: [] });
  });

  it("looks servers up on PATH but never runs one from the project", async () => {
    const install = (directory: string) => {
      mkdirSync(directory, { recursive: true });
      const path = executablePath(
        join(directory, "typescript-language-server"),
      );
      writeNodeLauncher(path, fakeServer, ["ok", log()]);
      chmodSync(path, 0o755);
    };
    const name =
      process.platform === "win32"
        ? "typescript-language-server.cmd"
        : "typescript-language-server";
    install(join(directory, "bin"));
    install(join(project, "tools"));
    mkdirSync(join(project, "node_modules/.bin"), { recursive: true });
    mkdirSync(join(directory, "links"));
    mkdirSync(join(directory, "folder", name), { recursive: true });
    symlinkSync(
      join(directory, "bin", name),
      join(project, "node_modules/.bin", name),
    );
    symlinkSync(join(project, "tools", name), join(directory, "links", name));
    // Keep the simulated caller on the fixture's drive. path.relative returns
    // an absolute path between drives on Windows, which would be allowed.
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(directory);
    try {
      // Each entry would find a working server; one rule refuses each: a
      // relative entry, a directory in the project, an executable in it.
      vi.stubEnv(
        "PATH",
        [
          relative(process.cwd(), join(directory, "bin")),
          join(project, "node_modules/.bin"),
          join(directory, "links"),
        ].join(delimiter),
      );
      expect(await open({}).definitions(call)).toEqual(
        fallback("unavailable", "definitions"),
      );
      // A directory named like the server is not the server.
      const valid = [
        join(directory, "missing"),
        join(directory, "folder"),
        join(directory, "bin"),
      ];
      vi.stubEnv("PATH", ["relative", ...valid].join(delimiter));
      expect(await open({}).definitions(call)).toEqual({
        source: "lsp",
        locations: [],
      });
      // The server runs in the project root, so it gets no relative entries.
      expect(received()[0]).toMatchObject({ path: valid.join(delimiter) });
    } finally {
      cwd.mockRestore();
    }
  });

  it("falls back when the server does not start in time and stops its process group", async () => {
    const bridge = open({
      typescript: fake("hang-init"),
      startupTimeoutMs: 1000,
    });
    expect(await bridge.definitions(call)).toEqual(
      fallback("timeout", "definitions"),
    );
    // Not restarted: later queries use the graph without asking again.
    expect(await bridge.references(call)).toEqual(
      fallback("timeout", "references"),
    );
    expect(
      received().filter((line) => line.method === "initialize"),
    ).toHaveLength(1);
    await vi.waitFor(() => expect(pids().filter(alive)).toEqual([]), {
      timeout: 5000,
    });
  });

  it("cancels a slow request and keeps the server", async () => {
    const bridge = open({
      typescript: fake("slow", {
        references: [{ uri: "ROOT/ts/legacy.cjs", range: range(2, 9, 15) }],
      }),
      timeoutMs: 500,
    });
    expect(await bridge.definitions(call)).toEqual(
      fallback("timeout", "definitions"),
    );
    expect(await bridge.references(call)).toEqual({
      source: "lsp",
      locations: [
        {
          file: "ts/legacy.cjs",
          line: 3,
          column: 10,
          endLine: 3,
          endColumn: 16,
        },
      ],
    });
    // The cancellation named the slow request, which still got its answer.
    const messages = received();
    const definition = messages.find(
      (line) => line.method === "textDocument/definition",
    );
    expect(messages).toContainEqual({
      jsonrpc: "2.0",
      method: "$/cancelRequest",
      params: { id: definition?.id },
    });
    // Within another deadline, so the server was not taken for hung.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(pids().filter(alive)).toHaveLength(1);
    expect(await bridge.definitions(call)).toEqual({
      source: "lsp",
      locations: [],
    });
  });

  it("stops a server that leaves a cancelled request unanswered, with its process group", async () => {
    const bridge = open({ typescript: fake("hang"), timeoutMs: 1000 });
    expect(await bridge.definitions(call)).toEqual(
      fallback("timeout", "definitions"),
    );
    // Returning the fallback does not wait for the server to read its stdin.
    await vi.waitFor(
      () => {
        expect(received().map((line) => line.method)).toContain(
          "$/cancelRequest",
        );
        // The fake records its child separately; wait for both log entries.
        expect(pids()).toHaveLength(2);
      },
      { timeout: 5000 },
    );
    // The hang mode's own child process is stopped with it.
    await vi.waitFor(() => expect(pids().filter(alive)).toEqual([]), {
      timeout: 5000,
    });
    // Not restarted: later queries use the graph without asking again.
    expect(await bridge.references(call)).toEqual(
      fallback("timeout", "references"),
    );
    expect(
      received().filter((line) => line.method === "textDocument/references"),
    ).toEqual([]);
  }, 15_000);

  it.each(["crash", "crash-init", "garbage", "huge-header", "huge-length"])(
    "falls back when the server fails (%s) and does not restart it",
    async (mode) => {
      const bridge = open({ typescript: fake(mode) });
      expect(await bridge.definitions(call)).toEqual(
        fallback("crashed", "definitions"),
      );
      expect(await bridge.references(call)).toEqual(
        fallback("crashed", "references"),
      );
      expect(pids()).toHaveLength(1);
      await vi.waitFor(() => expect(pids().filter(alive)).toEqual([]), {
        timeout: 5000,
      });
    },
  );

  it("keeps a server that answers one request with an error", async () => {
    const bridge = open({
      typescript: fake("error", {
        references: [{ uri: "ROOT/ts/legacy.cjs", range: range(2, 9, 15) }],
      }),
    });
    expect(await bridge.definitions(call)).toEqual(
      fallback("error", "definitions"),
    );
    expect(await bridge.references(call)).toEqual({
      source: "lsp",
      locations: [
        {
          file: "ts/legacy.cjs",
          line: 3,
          column: 10,
          endLine: 3,
          endColumn: 16,
        },
      ],
    });
  });

  it("drops results outside the project, in excluded files or malformed", async () => {
    writeFileSync(join(directory, "outside.ts"), "export const outside = 1;\n");
    symlinkSync(join(directory, "outside.ts"), join(project, "escape.ts"));
    symlinkSync("ts/math.ts", join(project, "alias.ts"));
    mkdirSync(join(project, "node_modules/pkg"), { recursive: true });
    writeFileSync(join(project, "node_modules/pkg/index.d.ts"), "");
    mkdirSync(join(project, "private"));
    writeFileSync(join(project, "private/keys.ts"), "");
    writeFileSync(join(project, ".env.local"), "");
    graph.close();
    graph = new GraphStore(project, { excludedPaths: [/^private\//] });
    await graph.index();
    const name = range(4, 16, 22);
    const bridge = open({
      typescript: fake("ok", {
        definition: [
          {
            uri: pathToFileURL(join(directory, "outside.ts")).href,
            range: name,
          },
          { uri: "ROOT/../outside.ts", range: name },
          { uri: "ROOT/escape.ts", range: name },
          { uri: "ROOT/.env.local", range: name },
          { uri: "ROOT/private/keys.ts", range: name },
          { uri: "ROOT/node_modules/pkg/index.d.ts", range: name },
          { uri: "ROOT/.agenthead/graph.db", range: name },
          { uri: "ROOT", range: name },
          { uri: "untitled:Untitled-1", range: name },
          { uri: "https://example.com/ts/math.ts", range: name },
          {
            uri: "ROOT/ts/math.ts",
            range: { start: { line: -1, character: 0 }, end: name.end },
          },
          { uri: "ROOT/ts/math.ts", range: range(4, 22, 16) },
          { uri: "ROOT/ts/math.ts" },
          "ROOT/ts/math.ts",
          // Both name ts/math.ts once canonical.
          { uri: "ROOT/alias.ts", range: name },
          { targetUri: "ROOT/ts/math.ts", targetSelectionRange: name },
        ],
      }),
    });
    expect(await bridge.definitions(call)).toEqual({
      source: "lsp",
      locations: [
        { file: "ts/math.ts", line: 5, column: 17, endLine: 5, endColumn: 23 },
      ],
    });
  });

  it("refuses positions outside the project, invalid options and use after close", async () => {
    const bridge = open({ typescript: false });
    await expect(
      bridge.definitions({ file: "../outside.ts", line: 1, column: 1 }),
    ).rejects.toThrow(OutsideProjectError);
    await expect(
      bridge.references({ file: ".env.local", line: 1, column: 1 }),
    ).rejects.toThrow(ExcludedPathError);
    await expect(bridge.definitions({ ...call, column: 0 })).rejects.toThrow(
      RangeError,
    );
    await bridge.close();
    await expect(bridge.definitions(call)).rejects.toThrow("closed");
    expect(() => new LspBridge(graph, { timeoutMs: 0 })).toThrow(RangeError);
    expect(() => new LspBridge(graph, { startupTimeoutMs: 1.5 })).toThrow(
      RangeError,
    );
    expect(() => new LspBridge(graph, { timeoutMs: 2 ** 31 })).toThrow(
      RangeError,
    );
    expect(
      () => new LspBridge(graph, { python: { command: "bin/pyright" } }),
    ).toThrow(TypeError);
  });

  it("lets Node exit while the bridge and its server are still open", async () => {
    // Built output, as `npm test` builds first; the child never calls close().
    const dist = (name: string) =>
      JSON.stringify(new URL(`../dist/${name}`, import.meta.url).href);
    const script = [
      `import { GraphStore } from ${dist("index.js")};`,
      `import { LspBridge } from ${dist("lsp-bridge.js")};`,
      `const graph = new GraphStore(${JSON.stringify(project)});`,
      `const options = ${JSON.stringify({ python: false, typescript: fake("ok") })};`,
      `const bridge = new LspBridge(graph, options);`,
      `console.log((await bridge.definitions(${JSON.stringify(call)})).source);`,
    ].join("\n");
    const child = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      { encoding: "utf8", timeout: 15_000 },
    );
    expect([child.stdout, child.status]).toEqual(["lsp\n", 0]);
    // The orphaned server reads end of input and exits by itself. Without
    // close(), its temporary directory stays.
    await vi.waitFor(() => expect(pids().filter(alive)).toEqual([]), {
      timeout: 5000,
    });
    const temporary = received()[0]!.tmpdir as string;
    expect(existsSync(temporary)).toBe(true);
    rmSync(temporary, { recursive: true, force: true, maxRetries: 10 });
  }, 30_000);

  it("gives each bridge its own temporary directory and removes it on close", async () => {
    const first = open({ typescript: fake("ok", {}, "first") });
    const second = open({ typescript: fake("ok", {}, "second") });
    await Promise.all([first.definitions(call), second.definitions(call)]);
    const temporary = (name: string) => received(name)[0]!.tmpdir as string;
    const [one, two] = [temporary("first"), temporary("second")];
    expect(one).not.toBe(two);
    for (const name of ["first", "second"]) {
      expect(dirname(temporary(name))).toBe(tmpdir());
      // What the server leaves there goes with the directory.
      expect(readdirSync(temporary(name))).toEqual([`fake-${pids(name)[0]}`]);
    }
    await first.close();
    expect(existsSync(one)).toBe(false);
    expect(existsSync(two)).toBe(true);
    await second.close();
    expect(existsSync(two)).toBe(false);
  });

  it("reads AGENTHEAD_LSP: servers only when it is on", () => {
    const off = { typescript: false, python: false };
    expect(lspOptionsFromEnv({})).toEqual(off);
    expect(lspOptionsFromEnv({ AGENTHEAD_LSP: "" })).toEqual(off);
    expect(lspOptionsFromEnv({ AGENTHEAD_LSP: "off" })).toEqual(off);
    expect(lspOptionsFromEnv({ AGENTHEAD_LSP: "on" })).toEqual({});
    for (const value of ["ON", "1", "yes", "of"])
      expect(() => lspOptionsFromEnv({ AGENTHEAD_LSP: value })).toThrow(
        "AGENTHEAD_LSP must be on or off",
      );
  });

  it("is exported from the lsp entry point, not the package root", async () => {
    expect((await import("@agenthead/graph/lsp")).LspBridge).toBe(
      (await import(new URL("../dist/lsp-bridge.js", import.meta.url).href))
        .LspBridge,
    );
    expect(await import("@agenthead/graph")).not.toHaveProperty("LspBridge");
  });
});

const installed = (name: string) =>
  [
    ...binaryCandidates(
      name,
      {
        ...process.env,
        PATH: (process.env.PATH ?? "")
          .split(delimiter)
          .filter(isAbsolute)
          .join(delimiter),
      },
      process.cwd(),
    ),
  ].some((path) => existsSync(path));

// The fake cannot show how real servers route, index and cache; these run
// only where both servers are installed, which CI does not do.
describe.runIf(
  installed("typescript-language-server") && installed("pyright-langserver"),
)("LSP bridge with installed servers", () => {
  it("answers cross-file questions on the first request and after edits", async () => {
    const directory = realpathSync.native(
      mkdtempSync(join(tmpdir(), "agenthead-lsp-real-")),
    );
    const project = join(directory, "repo");
    cpSync(fixture, project, { recursive: true });
    const graph = new GraphStore(project);
    const bridge = new LspBridge(graph);
    try {
      await graph.index();
      const at = (file: string, line: number, endColumn: number) => ({
        file,
        line,
        column: endColumn - 6,
        endLine: line,
        endColumn,
      });
      // References first, on fresh servers: neither has listed the project's
      // files yet, and without a tsconfig tsserver knows only open files.
      const uses = await bridge.references(declaration);
      expect(uses.source).toBe("lsp");
      expect(uses.locations).toEqual(
        expect.arrayContaining([
          at("ts/math.ts", 10, 18),
          { ...at("ts/main.ts", 2, 21), column: 16 },
        ]),
      );
      expect(
        await bridge.references({
          file: "py/shop/helpers.py",
          line: 1,
          column: 5,
        }),
      ).toEqual({
        source: "lsp",
        locations: [
          at("py/shop/app.py", 1, 28),
          at("py/shop/app.py", 8, 24),
          at("py/shop/helpers.py", 7, 22),
        ],
      });
      // `twice` in main.ts is math.ts's `double`, through an import alias.
      const twice = { file: "ts/main.ts", line: 2, column: 16 };
      expect(await bridge.definitions(twice)).toEqual({
        source: "lsp",
        locations: [at("ts/math.ts", 5, 23)],
      });
      // `tools.double` in app.py, through `import py.shop.helpers as tools`.
      const tools = { file: "py/shop/app.py", line: 8, column: 18 };
      expect(await bridge.definitions(tools)).toEqual({
        source: "lsp",
        locations: [at("py/shop/helpers.py", 1, 11)],
      });
      // Both declarations move down after the servers have opened their files.
      for (const file of ["ts/math.ts", "py/shop/helpers.py"]) {
        const path = join(project, file);
        const comment = file.endsWith(".py") ? "#" : "//";
        writeFileSync(
          path,
          `${comment} a\n${comment} b\n` + readFileSync(path, "utf8"),
        );
      }
      expect(await bridge.definitions(twice)).toEqual({
        source: "lsp",
        locations: [at("ts/math.ts", 7, 23)],
      });
      expect(await bridge.definitions(tools)).toEqual({
        source: "lsp",
        locations: [at("py/shop/helpers.py", 3, 11)],
      });
    } finally {
      await bridge.close();
      graph.close();
      rmSync(directory, { recursive: true, force: true, maxRetries: 10 });
    }
  }, 120_000);
});
