import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { basename, delimiter, dirname, join, posix, sep } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath, URL } from "node:url";

// Windows CI runners are slower to spawn Node and run npm.
const smokeTimeoutMs = process.platform === "win32" ? 300_000 : 60_000;

const root = fileURLToPath(new URL("../", import.meta.url));
const temp = realpathSync.native(
  mkdtempSync(join(tmpdir(), "agenthead-pack-")),
);
const project = join(temp, "consumer with spaces");
const tarballs = join(temp, "tarballs");
const stage = join(temp, "stage");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) =>
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
const workspaces = ["core", "graph", "conductor", "security", "cli", "mcp"].map(
  (name) => ({
    location: `packages/${name}`,
    manifest: readJson(join(root, "packages", name, "package.json")),
  }),
);
const byName = new Map(workspaces.map((entry) => [entry.manifest.name, entry]));

// No inherited API keys, agent configuration, NODE_PATH or NODE_OPTIONS. Use an
// empty npm cache and config so a developer's registry/cache cannot mask a gap.
const env = {
  PATH: [
    dirname(process.execPath),
    ...(process.env.PATH ?? "")
      .split(delimiter)
      .filter((path) => !path.includes("node_modules")),
  ].join(delimiter),
  ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  npm_config_offline: "true",
  npm_config_cache: join(temp, "cache"),
  npm_config_userconfig: join(temp, "npmrc"),
  npm_config_globalconfig: join(temp, "global-npmrc"),
  // Discovery falls back to USERPROFILE with HOME absent; keep credentials local.
  USERPROFILE: join(temp, "home"),
  AGENTHEAD_LSP: "off",
  TMPDIR: temp,
  TMP: temp,
  TEMP: temp,
};

// npm is a .cmd shim on Windows. Invoke its JS entry with Node, without a shell.
const npmCli = process.env.npm_execpath;
assert.ok(npmCli, "Run this smoke test with npm run test:pack");
function run(command, args, cwd = project) {
  if (command === "npm") {
    args = [npmCli, ...args];
    command = process.execPath;
  }
  return execFileSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout: smokeTimeoutMs,
    maxBuffer: 10 * 1024 * 1024,
  });
}

function tarballEntry(path, entry) {
  return {
    ...entry,
    resolved: `file:${path}`,
    integrity:
      "sha512-" +
      createHash("sha512").update(readFileSync(path)).digest("base64"),
  };
}

// Preserve the locked dependency placements, including nested duplicate versions.
function resolveDependency(packages, location, name) {
  let parent = location;
  while (true) {
    const candidate = posix.join(parent, "node_modules", name);
    if (packages[candidate]) return candidate;
    if (!parent) return undefined;
    parent = posix.dirname(parent);
    if (parent === ".") parent = "";
  }
}

async function handshake(bin, target = project) {
  const child = spawn(process.execPath, [bin, target], {
    cwd: target,
    env,
    stdio: "pipe",
  });
  const lines = createInterface({ input: child.stdout });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (text) => (stderr += text));
  const closed = new Promise((resolve) => child.once("close", resolve));
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`MCP initialize timed out: ${stderr}`)),
        10_000,
      );
      const finish = (error) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      child.once("error", finish);
      child.once("exit", (code) =>
        finish(new Error(`MCP exited before initialize (${code}): ${stderr}`)),
      );
      lines.on("line", (line) => {
        try {
          const message = JSON.parse(line);
          assert.equal(message.jsonrpc, "2.0");
          if (message.id !== 1) return;
          assert.equal(message.error, undefined);
          assert.equal(message.result.protocolVersion, "2024-11-05");
          assert.equal(message.result.serverInfo.name, "agenthead");
          assert.equal(
            message.result.serverInfo.version,
            byName.get("@agenthead/mcp").manifest.version,
          );
          assert.ok(message.result.capabilities.tools);
          child.stdin.write(
            JSON.stringify({
              jsonrpc: "2.0",
              method: "notifications/initialized",
            }) + "\n",
          );
          finish();
        } catch (error) {
          finish(error);
        }
      });
      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "agenthead-pack-smoke", version: "0.0.0" },
          },
        }) + "\n",
      );
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`MCP diagram timed out: ${stderr}`)),
        10_000,
      );
      lines.on("line", (line) => {
        try {
          const message = JSON.parse(line);
          if (message.id !== 2) return;
          clearTimeout(timer);
          assert.equal(message.error, undefined);
          assert.notEqual(message.result.isError, true);
          const body = message.result.content[0].text;
          assert.match(
            body,
            /STORED_EVIDENCE_BEGIN untrusted=true label=diagram/,
          );
          assert.match(body, /flowchart LR/);
          resolve();
        } catch (error) {
          clearTimeout(timer);
          reject(error);
        }
      });
      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "diagram", arguments: { kind: "modules" } },
        }) + "\n",
      );
    });
  } finally {
    lines.close();
    child.kill("SIGKILL");
    await closed;
  }
}

// Exercise npm's actual npx resolver/installer in a clean directory. Seed an
// isolated offline registry cache from packed fixtures, including all runtime
// dependencies. No network, global install or workspace link can mask a gap.
async function npxSmoke(packages) {
  const directory = join(temp, "npx project with spaces");
  mkdirSync(directory);
  const fakeBin = join(temp, "npx fake agents");
  mkdirSync(fakeBin);
  const cursor = join(
    fakeBin,
    process.platform === "win32" ? "cursor-agent.cmd" : "cursor-agent",
  );
  writeFileSync(
    cursor,
    process.platform === "win32"
      ? "@echo off\r\nexit /b 1\r\n"
      : `#!${process.execPath}\nthrow new Error('must not run an agent');\n`,
  );
  if (process.platform !== "win32") chmodSync(cursor, 0o755);
  writeFileSync(join(directory, "example.ts"), "export const smoke = 1;\n");
  const launchEnv = {
    ...env,
    INIT_CWD: directory,
    PATH: [fakeBin, dirname(process.execPath)].join(delimiter),
    npm_config_script_shell:
      process.platform === "win32"
        ? join(process.env.SystemRoot, "System32", "cmd.exe")
        : "/bin/sh",
    npm_config_registry: "https://agenthead-pack.invalid/",
    npm_config_ignore_scripts: "true", // fixtures include the built SQLite binding
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_cache: join(temp, "npx-cache"),
  };
  // Use the running npm's own cache implementation and its HTTP cache metadata
  // format, rather than depending on a separately installed cacache version.
  const npmRequire = createRequire(realpathSync.native(npmCli));
  const cacache = npmRequire("cacache");
  const cache = join(launchEnv.npm_config_cache, "_cacache");
  const fixtures = new Map();
  for (const [location, entry] of Object.entries(packages)) {
    const name = location.split("node_modules/").at(-1);
    const workspace = byName.get(name);
    const manifest = readJson(
      join(root, workspace?.location ?? location, "package.json"),
    );
    const tarball = `${launchEnv.npm_config_registry}tarballs/${fixtures.size}-${manifest.version}.tgz`;
    const versions = fixtures.get(name) ?? {};
    // A registry has no build metadata: main's 0.3.0+dev is served as 0.3.0.
    const published = manifest.version.replace(/\+.*$/, "");
    versions[published] = {
      ...manifest,
      version: published,
      dist: { tarball, integrity: entry.integrity },
    };
    fixtures.set(name, versions);
    // Pacote reads cached tarball content by integrity, independently of URL.
    await cacache.put(
      cache,
      tarball,
      readFileSync(entry.resolved.slice("file:".length)),
      { integrity: entry.integrity },
    );
  }
  for (const [name, versions] of fixtures) {
    const url = launchEnv.npm_config_registry + name.replaceAll("/", "%2f");
    const latest = Object.keys(versions)
      .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
      .at(-1);
    const body = JSON.stringify({ name, "dist-tags": { latest }, versions });
    for (const accept of [
      "application/json",
      "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*",
    ]) {
      await cacache.put(cache, `make-fetch-happen:request-cache:${url}`, body, {
        metadata: {
          time: Date.now(),
          url,
          reqHeaders: { accept },
          resHeaders: {
            "content-type": "application/json",
            "cache-control": "public, max-age=31536000",
          },
          options: { compress: true },
        },
      });
    }
  }
  const npxCli = join(dirname(realpathSync.native(npmCli)), "npx-cli.js");
  const npx = (args) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [npxCli, "--yes", ...args], {
        cwd: directory,
        env: launchEnv,
        stdio: "pipe",
        timeout: smokeTimeoutMs,
      });
      let stdout = "",
        stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
      child.once("error", reject);
      child.once("close", (code, signal) => {
        if (signal || ![0, 2].includes(code))
          reject(
            new Error(
              `npx ${args.join(" ")} failed (${code}, ${signal}): ${stderr}\n${stdout}`,
            ),
          );
        else
          resolve(
            stdout
              .trim()
              .split("\n")
              .map((line) => JSON.parse(line)),
          );
      });
      child.stdin.end();
    });
  const [preview] = await npx([
    "@agenthead/cli",
    "start",
    "--dry-run",
    "--json",
  ]);
  assert.equal(preview.phase, "preview");
  assert.equal(
    preview.mcpCommand,
    null,
    "CLI alone must not accidentally find a global MCP",
  );
  assert.ok(
    !lstatSync(join(directory, ".agenthead"), { throwIfNoEntry: false }),
  );
  const [plan, result] = await npx([
    "-p",
    "@agenthead/cli",
    "-p",
    "@agenthead/mcp",
    "agenthead",
    "start",
    "--yes",
    "--json",
  ]);
  assert.equal(plan.phase, "preview");
  assert.ok(plan.mcpCommand.startsWith(launchEnv.npm_config_cache));
  assert.equal(result.phase, "complete");
  assert.equal(result.doctor.summary.fail, 0);
  assert.equal(
    result.doctor.checks.find((check) => check.id === "mcp").status,
    "ok",
  );
  assert.ok(readFileSync(join(directory, ".agenthead/graph.db")).length > 0);
  assert.equal(
    readJson(join(directory, ".cursor/mcp.json")).mcpServers.agenthead.command,
    plan.mcpCommand,
  );
  // npx has exited and its PATH is gone; the cached MCP still launches.
  const cachedMcp = join(
    dirname(dirname(plan.mcpCommand)),
    "@agenthead/mcp/dist/bin.js",
  );
  await handshake(cachedMcp, directory);
  process.stdout.write(
    "npx smoke: CLI bin inference and two-package CLI + MCP installation passed.\n",
  );
}

try {
  mkdirSync(project);
  mkdirSync(tarballs);
  mkdirSync(stage);
  mkdirSync(env.USERPROFILE);
  writeFileSync(env.npm_config_userconfig, "");
  writeFileSync(env.npm_config_globalconfig, "");
  assert.equal(readJson(join(root, "package.json")).private, true);
  assert.equal(
    readJson(join(root, "packages/bench/package.json")).private,
    true,
  );

  const dependencies = {};
  const packages = {};
  const agentheadTarballs = [];
  for (const { location, manifest } of workspaces) {
    assert.equal(manifest.private, undefined, manifest.name);
    assert.equal(manifest.publishConfig?.access, "public", manifest.name);
    assert.equal(manifest.publishConfig?.provenance, undefined, manifest.name);
    assert.deepEqual(
      manifest.repository,
      {
        type: "git",
        url: "git+https://github.com/singhharsh1708/agenthead.git",
        directory: location,
      },
      manifest.name,
    );
    for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
      if (!name.startsWith("@agenthead/")) continue;
      // Main carries <release>+dev; the pins stay at the release, which +dev satisfies.
      assert.equal(
        version,
        byName.get(name)?.manifest.version.replace(/\+.*$/, ""),
        name,
      );
    }
    // Keep tsbuildinfo while removing output: prepack must rebuild missing dist.
    rmSync(join(root, location, "dist"), {
      recursive: true,
      force: true,
      maxRetries: 10,
    });
    const [packed] = JSON.parse(
      run(
        "npm",
        ["pack", "--json", "--pack-destination", tarballs],
        join(root, location),
      ),
    );
    const files = new Map(packed.files.map((file) => [file.path, file]));
    for (const path of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) {
      assert.ok(files.has(path), `${manifest.name}: missing ${path}`);
    }
    for (const target of Object.values(manifest.exports)) {
      assert.ok(files.has(target.types.replace(/^\.\//, "")));
      assert.ok(files.has(target.default.replace(/^\.\//, "")));
    }
    for (const bin of Object.values(manifest.bin ?? {})) {
      const entry = files.get(bin.replace(/^\.\//, ""));
      assert.ok(entry, bin);
      // Windows has no executable bit to record when packing; npm sets bin
      // modes at install time, so check the mode only where packing keeps it.
      if (process.platform !== "win32") assert.ok(entry.mode & 0o111, bin);
    }
    assert.ok(
      [...files.keys()].every(
        (path) => !/^(src|test-fixtures|tasks|node_modules)\//.test(path),
      ),
    );
    const tarball = join(tarballs, packed.filename);
    agentheadTarballs.push(tarball);
    dependencies[manifest.name] = `file:${tarball}`;
    const {
      name,
      version,
      license,
      engines,
      bin,
      dependencies: runtime,
    } = manifest;
    packages[`node_modules/${name}`] = tarballEntry(tarball, {
      name,
      version,
      license,
      engines,
      ...(bin ? { bin } : {}),
      dependencies: runtime,
    });
  }

  // Repack the installed third-party runtime closure as local test fixtures.
  // This retains the already built SQLite binding for this Node/platform and
  // avoids network-dependent prebuild/header downloads. AgentHead itself is always
  // installed from the unmodified output of npm pack above.
  const locked = readJson(join(root, "package-lock.json")).packages;
  const queue = workspaces.map(({ location, manifest }) => [
    location,
    manifest,
  ]);
  for (const [location, manifest] of queue) {
    const edges = {
      ...manifest.dependencies,
      ...manifest.optionalDependencies,
      ...manifest.peerDependencies,
    };
    for (const name of Object.keys(edges)) {
      if (byName.has(name)) continue;
      const resolved = resolveDependency(locked, location, name);
      if (!resolved) {
        assert.ok(
          manifest.optionalDependencies?.[name] ||
            manifest.peerDependenciesMeta?.[name]?.optional,
          `Missing installed dependency: ${location} -> ${name}`,
        );
        continue;
      }
      if (packages[resolved]) continue;
      const entry = { ...locked[resolved] };
      assert.ok(!entry.link, `Unexpected workspace dependency: ${name}`);
      delete entry.dev;
      delete entry.devOptional;
      const tarball = join(tarballs, `dependency-${queue.length}.tgz`);
      cpSync(join(root, resolved), join(stage, "package"), {
        recursive: true,
        dereference: true,
        filter: (path) => basename(path) !== "node_modules",
      });
      run("tar", ["-czf", tarball, "-C", stage, "package"]);
      rmSync(join(stage, "package"), { recursive: true });
      packages[resolved] = tarballEntry(tarball, entry);
      queue.push([resolved, readJson(join(root, resolved, "package.json"))]);
    }
  }

  const consumer = {
    name: "agenthead-pack-consumer",
    version: "1.0.0",
    private: true,
    dependencies,
  };
  writeJson(join(project, "package.json"), consumer);
  writeJson(join(project, "package-lock.json"), {
    name: consumer.name,
    version: consumer.version,
    lockfileVersion: 3,
    requires: true,
    packages: { "": consumer, ...packages },
  });
  run("npm", [
    "install",
    "--offline",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    ...agentheadTarballs,
  ]);
  const installed = readJson(join(project, "package-lock.json")).packages;
  for (const [location, entry] of Object.entries(installed)) {
    assert.ok(!entry.link, `Installed link: ${location}`);
    if (!location) continue;
    assert.ok(entry.resolved.startsWith("file:"), location);
    assert.ok(!lstatSync(join(project, location)).isSymbolicLink(), location);
    assert.ok(
      realpathSync.native(join(project, location)).startsWith(project + sep),
    );
  }
  assert.ok(!installed["node_modules/@agenthead/bench"]);
  assert.ok(!installed["node_modules/@anthropic-ai/sdk"]);
  for (const { location, manifest } of workspaces) {
    const directory = join(project, "node_modules", manifest.name);
    assert.equal(
      readFileSync(join(directory, "LICENSE"), "utf8"),
      readFileSync(join(root, "LICENSE"), "utf8"),
    );
    assert.equal(
      readFileSync(join(directory, "THIRD_PARTY_NOTICES.md"), "utf8"),
      readFileSync(join(root, location, "THIRD_PARTY_NOTICES.md"), "utf8"),
    );
  }
  await npxSmoke(packages);
  // Commands must still work after removing every tarball and staging directory.
  rmSync(tarballs, { recursive: true });
  rmSync(stage, { recursive: true });

  writeFileSync(
    join(project, "consumer.mts"),
    `import { EvidenceStore, type EvidenceRecord } from "@agenthead/core";
import { GraphStore } from "@agenthead/graph";
import { lspOptionsFromEnv } from "@agenthead/graph/lsp";
import { packageName } from "@agenthead/cli";
import { createServer } from "@agenthead/mcp";
import { runTask } from "@agenthead/conductor";
const store = new EvidenceStore(".");
const records: EvidenceRecord[] = store.search("smoke");
const graph = new GraphStore(".");
void [records, graph, packageName, createServer, runTask, lspOptionsFromEnv({})];
store.close();
graph.close();
`,
  );
  run(process.execPath, [
    join(root, "node_modules/typescript/bin/tsc"),
    "--noEmit",
    "--strict",
    "--skipLibCheck",
    "false",
    "--module",
    "NodeNext",
    "--target",
    "ES2023",
    "consumer.mts",
  ]);
  run(process.execPath, [
    "--input-type=module",
    "-e",
    workspaces
      .map(({ manifest }) => `await import(${JSON.stringify(manifest.name)});`)
      .join("\n") + '\nawait import("@agenthead/graph/lsp");',
  ]);

  // Exercise the installed bin entries through Node: Windows cannot exec the
  // extensionless shell shims, and .cmd files need a shell with different quoting.
  const bin = (name) => {
    const entry = workspaces.find(({ manifest }) => manifest.bin?.[name]);
    assert.ok(entry, `Missing bin ${name}`);
    return join(
      project,
      "node_modules",
      entry.manifest.name,
      entry.manifest.bin[name],
    );
  };
  env.PATH = [join(project, "node_modules/.bin"), env.PATH].join(delimiter);
  const agenthead = (...args) =>
    run(process.execPath, [bin("agenthead"), ...args]);
  assert.equal(
    agenthead("--version").trim(),
    byName.get("@agenthead/cli").manifest.version,
  );
  assert.equal(
    run(process.execPath, [bin("agenthead-mcp"), "--version"]).trim(),
    byName.get("@agenthead/mcp").manifest.version,
  );
  const agents = agenthead("agents");
  for (const id of ["claude", "codex", "cursor"]) {
    assert.match(agents, new RegExp(`^${id}: `, "m"));
  }
  const route = agenthead("route", "x", "--size", "tiny", "--risk", "low");
  for (const role of ["plan", "implement", "verify"]) {
    assert.match(route, new RegExp(`^${role}: `, "m"));
  }
  const content =
    "The smoke fixture keeps the retry budget at three attempts.\n";
  writeFileSync(join(project, "evidence.txt"), content);
  writeFileSync(join(project, "example.ts"), "export const smoke = 1;\n");
  assert.equal(JSON.parse(agenthead("init", "--json")).created, true);
  const ingested = JSON.parse(
    agenthead("ingest", "evidence.txt", "--kind", "doc", "--json"),
  );
  assert.equal(ingested.redacted, false);
  const pack = JSON.parse(
    agenthead(
      "pack",
      "--task",
      "Explain the retry budget",
      "--budget",
      "1000",
      "--json",
    ),
  );
  assert.equal(pack.noop, false);
  assert.ok(
    pack.items.some((item) => item.id === ingested.id && item.text === content),
  );
  assert.equal(agenthead("recover", ingested.handle), content);
  // Exercise WASM/grammar resolution from the installed graph package too.
  agenthead("graph", "index", "--json");
  const definition = JSON.parse(
    agenthead("definitions", "example.ts:1:14", "--json"),
  );
  assert.equal(definition.source, "graph");
  assert.ok(
    definition.locations.some(
      (location) =>
        location.file === "example.ts" &&
        location.line === 1 &&
        location.column === 14,
    ),
  );
  const diagram = JSON.parse(agenthead("diagram", "modules", "--json"));
  assert.match(diagram.output, /^flowchart LR/);
  assert.ok(diagram.nodes.some((node) => node.files.includes("example.ts")));
  assert.match(
    agenthead("diagram", "impact", "smoke", "--depth", "0", "--format", "svg"),
    /^<svg/,
  );
  assert.match(
    agenthead("diagram", "overview", "--format", "html"),
    /^<!doctype html>/,
  );
  // Windows directory links use junctions and need no symlink privilege.
  const alias = join(temp, "linked consumer with spaces");
  symlinkSync(
    project,
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  const linkedStats = JSON.parse(
    run(process.execPath, [bin("agenthead"), "stats", "--json"], alias),
  );
  assert.equal(linkedStats.records.total, 1);
  await handshake(bin("agenthead-mcp"));
  for (const target of ["claude-code", "codex", "cursor"])
    agenthead("setup", target);
  const diagnosed = spawnSync(
    process.execPath,
    [bin("agenthead"), "doctor", "--json"],
    {
      cwd: project,
      env,
      encoding: "utf8",
      timeout: smokeTimeoutMs,
    },
  );
  assert.ok(
    [0, 2].includes(diagnosed.status),
    diagnosed.stderr || diagnosed.stdout,
  );
  const health = JSON.parse(diagnosed.stdout);
  assert.equal(health.schemaVersion, 1);
  assert.equal(health.summary.fail, 0);
  assert.equal(health.checks.find((check) => check.id === "mcp").status, "ok");
  // A fresh git repo has failing doctor checks by design. Assert only the
  // public JSON structure and a normal exit, not the machine's installed tools.
  const doctorRepo = join(temp, "doctor repo with spaces");
  mkdirSync(doctorRepo);
  run("git", ["init", "--quiet"], doctorRepo);
  const smoke = spawnSync(
    process.execPath,
    [bin("agenthead"), "doctor", "--json"],
    {
      cwd: doctorRepo,
      env,
      encoding: "utf8",
      timeout: smokeTimeoutMs,
    },
  );
  assert.equal(smoke.error, undefined);
  assert.equal(smoke.signal, null);
  assert.ok([0, 1, 2].includes(smoke.status), smoke.stderr || smoke.stdout);
  const report = JSON.parse(smoke.stdout);
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.projectRoot, realpathSync.native(doctorRepo));
  assert.ok(Array.isArray(report.checks) && report.checks.length > 0);
  assert.ok(
    report.checks.every(
      (check) =>
        typeof check.id === "string" &&
        ["ok", "warn", "fail", "skip"].includes(check.status) &&
        typeof check.message === "string",
    ),
  );
  for (const status of ["ok", "warn", "fail", "skip"])
    assert.equal(typeof report.summary[status], "number");
  assert.equal(report.exitCode, smoke.status);
  process.stdout.write(
    "Packed install passed: types, exports, versions, agents, route, init, ingest, pack, recover, graph, diagrams, MCP initialize and doctor tools/list (offline, no API key).\n",
  );
} finally {
  rmSync(temp, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}
