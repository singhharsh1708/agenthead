// A scripted language server for the LSP bridge tests. It speaks JSON-RPC with
// Content-Length framing over stdio, like a real server.
//
//   node fake-lsp-server.mjs <mode> <log file> [responses.json]
//
// Every message it receives is appended to the log as one JSON line, after a
// first line recording its pid, PATH and temporary directory, where it leaves a
// file named after its pid. The responses file maps "definition" and
// "references" to results; "ROOT" in a string becomes the client's rootUri.
// Modes:
//   ok          answer from the responses file
//   hang        answer initialize, then never answer a query, even once it is
//               cancelled; start a child process that lives until killed and
//               log its pid
//   hang-init   never answer initialize
//   slow        hold the first query until it is cancelled, then answer it
//               with RequestCancelled; answer later queries from the file
//   crash       exit when asked a query
//   crash-init  exit before reading anything
//   garbage     answer a query with an unparseable body
//   huge-header answer a query with 9 KiB of header and no blank line
//   huge-length answer a query with a Content-Length over 32 MiB
//   error       answer definition with a JSON-RPC error, references normally
//   error-init  answer initialize with a JSON-RPC error
//   utf-8       claim UTF-8 positions in its capabilities
//   bare        offer neither definitions nor references
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Buffer } from "node:buffer";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";

const [mode, log, responsesFile] = process.argv.slice(2);
const responses = responsesFile
  ? JSON.parse(readFileSync(responsesFile, "utf8"))
  : {};
const record = (value) => appendFileSync(log, JSON.stringify(value) + "\n");
record({ pid: process.pid, path: process.env.PATH, tmpdir: tmpdir() });
writeFileSync(join(tmpdir(), `fake-${process.pid}`), "");

if (mode === "crash-init") process.exit(2);
if (mode === "hang") {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e3)"], {
    stdio: "ignore",
  });
  record({ grandchild: child.pid });
}

let root = "";
let held; // The id of the query the slow mode holds.
const substitute = (value) =>
  JSON.parse(JSON.stringify(value ?? null).replaceAll("ROOT", root));

// Split every frame in two, a few milliseconds apart, so the client must
// reassemble partial reads. The queue keeps frames in order.
let queue = Promise.resolve();
function send(bytes) {
  const middle = Math.floor(bytes.length / 2);
  queue = queue.then(async () => {
    process.stdout.write(bytes.subarray(0, middle));
    await delay(5);
    process.stdout.write(bytes.subarray(middle));
  });
}

function write(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  send(
    Buffer.concat([
      Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"),
      body,
    ]),
  );
}

function handle(message) {
  record(message);
  const { id, method, params } = message;
  if (method === "initialize") {
    if (mode === "hang-init") return;
    if (mode === "error-init") {
      write({ jsonrpc: "2.0", id, error: { code: -32603, message: "boom" } });
      return;
    }
    root = params.rootUri;
    const capabilities =
      mode === "bare"
        ? {}
        : { definitionProvider: true, referencesProvider: true };
    if (mode === "utf-8") capabilities.positionEncoding = "utf-8";
    write({ jsonrpc: "2.0", id, result: { capabilities } });
  } else if (method === "shutdown") {
    write({ jsonrpc: "2.0", id, result: null });
  } else if (method === "exit") {
    process.exit(0);
  } else if (method === "$/cancelRequest") {
    if (mode === "slow" && params.id === held)
      write({
        jsonrpc: "2.0",
        id: held,
        error: { code: -32800, message: "cancelled" },
      });
  } else if (method?.startsWith("textDocument/") && id !== undefined) {
    if (mode === "hang") return;
    if (mode === "slow" && held === undefined) {
      held = id;
      return;
    }
    if (mode === "crash") process.exit(3);
    if (mode === "garbage") {
      send(Buffer.from("Content-Length: 5\r\n\r\n{bad}"));
      return;
    }
    if (mode === "huge-header") {
      send(Buffer.from(`X-Padding: ${"x".repeat(9 * 1024)}\r\n`));
      return;
    }
    if (mode === "huge-length") {
      send(Buffer.from(`Content-Length: ${32 * 1024 * 1024 + 1}\r\n\r\n{`));
      return;
    }
    // A real server interleaves notifications and its own requests.
    write({ jsonrpc: "2.0", method: "window/logMessage", params: {} });
    write({ jsonrpc: "2.0", id: "s1", method: "workspace/configuration" });
    const kind = method.slice("textDocument/".length);
    write(
      mode === "error" && kind === "definition"
        ? { jsonrpc: "2.0", id, error: { code: -32603, message: "boom" } }
        : { jsonrpc: "2.0", id, result: substitute(responses[kind]) },
    );
  }
}

let buffer = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const end = buffer.indexOf("\r\n\r\n");
    if (end < 0) return;
    const length = Number(
      /content-length: *(\d+)/i.exec(buffer.subarray(0, end).toString())[1],
    );
    if (buffer.length < end + 4 + length) return;
    const body = buffer.subarray(end + 4, end + 4 + length).toString("utf8");
    buffer = buffer.subarray(end + 4 + length);
    handle(JSON.parse(body));
  }
});
process.stdin.on("end", () => process.exit(1));
