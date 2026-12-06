import { execFileSync } from "node:child_process";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
  type Server,
} from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Readable, Writable } from "node:stream";
import { DevinAgentAdapter } from "./devin.js";
import { quotaFailure } from "./quota.js";

let cwd: string;
let server: Server;
let baseUrl: string;
let requests: {
  method: string;
  url: string;
  auth?: string;
  body: Record<string, unknown>;
}[];
let handler: (req: IncomingMessage, res: ServerResponse) => void;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "devin-adapter-"));
  execFileSync("git", ["init", "--quiet"], { cwd });
  await writeFile(join(cwd, "value.txt"), "old\n");
  execFileSync("git", ["add", "."], { cwd });
  requests = [];
  handler = (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.method === "POST")
      res.end(JSON.stringify({ session_id: "session-test" }));
    else if (req.method === "DELETE") res.end("{}");
    else
      res.end(
        JSON.stringify({
          session_id: "session-test",
          status_enum: "finished",
          structured_output: {
            message: "Completed",
            patch:
              "diff --git a/value.txt b/value.txt\n--- a/value.txt\n+++ b/value.txt\n@@ -1 +1 @@\n-old\n+new\n",
          },
        }),
      );
  };
  server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    requests.push({
      method: req.method!,
      url: req.url!,
      auth: req.headers.authorization,
      body: text ? JSON.parse(text) : {},
    });
    handler(req, res);
  });
  // Dispatch HTTP requests through the fake server without opening sockets.
  // This works under network-denying sandboxes as well as in CI.
  baseUrl = "http://127.0.0.1:43123";
  vi.stubGlobal(
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const body = await request.text();
      return new Promise<Response>((resolve, reject) => {
        if (request.signal.aborted) {
          reject(new Error("Aborted"));
          return;
        }
        const abort = () => reject(new Error("Aborted"));
        request.signal.addEventListener("abort", abort, { once: true });
        const req = Object.assign(Readable.from(body ? [body] : []), {
          method: request.method,
          url: new URL(request.url).pathname,
          headers: Object.fromEntries(request.headers),
        });
        const chunks: Buffer[] = [];
        const headers = new Headers();
        const res = Object.assign(
          new Writable({
            write(chunk, _encoding, done) {
              chunks.push(Buffer.from(chunk));
              done();
            },
            final(done) {
              request.signal.removeEventListener("abort", abort);
              resolve(
                new Response(Buffer.concat(chunks), {
                  status: res.statusCode,
                  headers,
                }),
              );
              done();
            },
          }),
          {
            statusCode: 200,
            setHeader(name: string, value: string) {
              headers.set(name, value);
            },
          },
        );
        server.emit("request", req, res);
      });
    },
  );
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(cwd, { recursive: true, force: true });
});
const env = { DEVIN_API_KEY: "fake-devin-secret" };
const run = { cwd: "", prompt: "Fix the value", role: "implement" as const };
function adapter() {
  return new DevinAgentAdapter({
    experimental: true,
    env,
    baseUrl,
    pollIntervalMs: 1,
  });
}

it("creates and polls the documented session shape, then checks and applies a patch locally", async () => {
  const result = await adapter().run({ ...run, cwd });
  expect(result).toMatchObject({
    exitCode: 0,
    finalMessage: "Completed",
    changedFiles: ["value.txt"],
    timedOut: false,
  });
  expect(result.usage).toBeUndefined();
  expect(await readFile(join(cwd, "value.txt"), "utf8")).toBe("new\n");
  expect(requests.map((r) => [r.method, r.url])).toEqual([
    ["POST", "/v1/sessions"],
    ["GET", "/v1/sessions/session-test"],
  ]);
  expect(requests[0]?.auth).toBe("Bearer fake-devin-secret");
  expect(requests[0]?.body).toMatchObject({
    structured_output_schema: { type: "object" },
    prompt: expect.stringContaining("role: implement"),
  });
});
it("supports plan without modifying local files", async () => {
  const result = await adapter().run({
    ...run,
    cwd,
    role: "plan",
    permissions: "read-only",
  });
  expect(result.exitCode).toBe(0);
  expect(result.changedFiles).toEqual([]);
  expect(await readFile(join(cwd, "value.txt"), "utf8")).toBe("old\n");
});
it("requires explicit experimental opt-in, authentication and supported roles before networking", async () => {
  await expect(
    new DevinAgentAdapter({ env, baseUrl }).run({ ...run, cwd }),
  ).rejects.toThrow(/experimental/);
  await expect(
    new DevinAgentAdapter({ experimental: true, env: {}, baseUrl }).run({
      ...run,
      cwd,
    }),
  ).rejects.toThrow(/auth-missing/);
  await expect(adapter().run({ ...run, cwd, role: "verify" })).rejects.toThrow(
    /never verification/,
  );
  await expect(adapter().run({ ...run, cwd, role: undefined })).rejects.toThrow(
    /explicit/,
  );
  await expect(
    adapter().run({ ...run, cwd, permissions: "read-only" }),
  ).rejects.toThrow(/workspace-write/);
  expect(requests).toEqual([]);
});
it.each([429, 402, 401])(
  "handles HTTP %i without echoing response secrets",
  async (code) => {
    handler = (_, res) => {
      res.statusCode = code;
      res.end("fake-devin-secret");
    };
    const result = await adapter().run({ ...run, cwd });
    expect(result.exitCode).toBe(1);
    expect(result.stderrTail).toContain(`HTTP ${code}`);
    expect(JSON.stringify(result)).not.toContain(env.DEVIN_API_KEY);
    expect(quotaFailure(result)).toBe(
      code === 429 ? "rate-limit" : code === 402 ? "quota" : undefined,
    );
  },
);
it.each([
  "blocked",
  "expired",
  "missing-output",
  "protected-patch",
  "rename-patch",
  "bad-patch",
])("fails closed for %s and terminates the remote session", async (mode) => {
  const original = handler;
  handler = (req, res) => {
    if (req.method !== "GET") return original(req, res);
    res.end(
      JSON.stringify({
        status_enum: ["blocked", "expired"].includes(mode) ? mode : "finished",
        structured_output:
          mode === "missing-output"
            ? {}
            : {
                message: "fake-devin-secret",
                patch:
                  mode === "protected-patch"
                    ? "diff --git a/.agenthead/routing.json b/.agenthead/routing.json\nnew file mode 100644\n--- /dev/null\n+++ b/.agenthead/routing.json\n@@ -0,0 +1 @@\n+bad\n"
                    : mode === "rename-patch"
                      ? "diff --git a/.agenthead/routing.json b/moved.json\nsimilarity index 100%\nrename from .agenthead/routing.json\nrename to moved.json\n"
                      : "not a patch",
              },
      }),
    );
  };
  const result = await adapter().run({ ...run, cwd });
  expect(result.exitCode).toBe(1);
  if (mode === "rename-patch")
    expect(result.stderrTail).toContain("delete/add");
  expect(requests.at(-1)?.method).toBe("DELETE");
  expect(JSON.stringify(result)).not.toContain(env.DEVIN_API_KEY);
  expect(await readFile(join(cwd, "value.txt"), "utf8")).toBe("old\n");
});
it.each(["timeout", "abort"])(
  "bounds polling and terminates on %s",
  async (mode) => {
    const original = handler;
    handler = (req, res) => {
      if (req.method !== "GET") return original(req, res);
      res.end('{"status_enum":"working"}');
    };
    const controller = new AbortController();
    const pending = adapter().run({
      ...run,
      cwd,
      timeoutMs: mode === "timeout" ? 100 : 5000,
      signal: controller.signal,
    });
    const timer =
      mode === "abort" ? setTimeout(() => controller.abort(), 100) : undefined;
    try {
      const result = await pending;
      expect(result.exitCode).toBe(1);
      expect(result.timedOut).toBe(mode === "timeout");
      expect(requests.at(-1)?.method).toBe("DELETE");
    } finally {
      clearTimeout(timer);
    }
  },
);
