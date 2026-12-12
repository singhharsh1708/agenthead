import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { waitForExit } from "../../../test/helpers.js";
import { probeProcess } from "./doctor-process.js";
import { version } from "./version.js";

let root: string;
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "agenthead-probe-")));
  writeFileSync(
    join(root, "server.cjs"),
    `
const fs = require('node:fs');
const readline = require('node:readline');
const mode = process.argv[2];
fs.writeFileSync('pid', String(process.pid));
if (mode === 'version') { console.log('0.2.0'); process.exit(0); }
if (mode === 'dev-version') { console.log('0.3.0+dev'); process.exit(0); }
if (mode === 'bad-version') { console.log('secret bad version'); process.exit(0); }
if (mode === 'exit') process.exit(1);
if (mode === 'huge') process.stdout.write('x'.repeat(1024 * 1024 + 1));
console.error('private diagnostic credential');
readline.createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  fs.appendFileSync('requests', request.method + '\\n');
  if (mode === 'hang') return;
  if (mode === 'bad') { console.log('not json'); return; }
  if (!request.id) return;
  const result = request.method === 'initialize'
    ? { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'agenthead', version: mode === 'old' ? '0.0.0' : '${version}' } }
    : { tools: mode === 'empty' ? [] : [{ name: 'pack' }, { name: 'search' }] };
  console.log(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...(mode === 'error' ? {error: {code: -32603, message: 'private diagnostic credential'}} : {result}) }));
});
`,
  );
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
});
const launch = (mode: string) => ({
  command: process.execPath,
  args: [join(root, "server.cjs"), mode],
});

it("initializes, sends initialized, lists tools, and reaps the child", async () => {
  expect(await probeProcess(launch("ok"), root, "mcp", 2000)).toContain(
    "tools/list succeeded",
  );
  expect(readFileSync(join(root, "requests"), "utf8")).toBe(
    "initialize\nnotifications/initialized\ntools/list\n",
  );
  await waitForExit([Number(readFileSync(join(root, "pid"), "utf8"))]);
});
it.each(["bad", "error", "empty", "old", "exit", "huge"])(
  "rejects %s servers without disclosing their output",
  async (mode) => {
    await expect(
      probeProcess(launch(mode), root, "mcp", 2000),
    ).rejects.not.toThrow("private diagnostic credential");
  },
);
it("times out and reaps an unresponsive server", async () => {
  await expect(probeProcess(launch("hang"), root, "mcp", 250)).rejects.toThrow(
    "timed out",
  );
  await waitForExit([Number(readFileSync(join(root, "pid"), "utf8"))]);
});
it("reports spawn failures", async () => {
  await expect(
    probeProcess(
      { command: join(root, "missing"), args: [] },
      root,
      "mcp",
      250,
    ),
  ).rejects.toThrow("could not start");
});
it("accepts only successful semantic-version output", async () => {
  expect(await probeProcess(launch("version"), root, "version", 2000)).toBe(
    "0.2.0",
  );
  await expect(
    probeProcess(launch("bad-version"), root, "version", 2000),
  ).rejects.toThrow("valid response");
});
it("accepts the +dev build marker that main carries after a release", async () => {
  expect(await probeProcess(launch("dev-version"), root, "version", 2000)).toBe(
    "0.3.0+dev",
  );
});

it("resolves npm Windows shims without a shell and refuses arbitrary batch scripts", async () => {
  mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
  const packageRoot = join(root, "node_modules/@agenthead/mcp");
  mkdirSync(join(packageRoot, "dist"), { recursive: true });
  writeFileSync(
    join(packageRoot, "package.json"),
    JSON.stringify({
      name: "@agenthead/mcp",
      bin: { "agenthead-mcp": "./dist/bin.js" },
    }),
  );
  writeFileSync(join(packageRoot, "dist/bin.js"), "console.log('0.2.0');\n");
  const shim = join(root, "node_modules/.bin/agenthead-mcp.cmd");
  writeFileSync(
    shim,
    '@echo off\n"%_prog%" "%dp0%\\..\\@agenthead\\mcp\\dist\\bin.js" %*\n',
  );
  expect(
    await probeProcess(
      { command: shim, args: ["--version"] },
      root,
      "version",
      2000,
    ),
  ).toBe("0.2.0");
  writeFileSync(shim, "@echo off\nanything %*\n");
  await expect(
    probeProcess({ command: shim, args: [] }, root, "version", 2000),
  ).rejects.toThrow("Cannot resolve npm launcher");
});
