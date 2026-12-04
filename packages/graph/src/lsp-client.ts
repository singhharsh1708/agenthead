import { spawn, type ChildProcess } from "node:child_process";
import type { Socket } from "node:net";

/** Why a language server gave no answer. */
export type LspFailure = "unavailable" | "timeout" | "crashed" | "error";

export class LspError extends Error {
  override readonly name = "LspError";
  constructor(
    readonly reason: LspFailure,
    message: string,
  ) {
    super(message);
  }
}

// A real header is a few dozen bytes. The body limit bounds what a misbehaving
// server can make the client buffer.
const maxHeaderBytes = 8 * 1024;
const maxMessageBytes = 32 * 1024 * 1024;

interface Pending {
  resolve(result: unknown): void;
  reject(error: LspError): void;
  timer: NodeJS.Timeout;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function contentLength(header: string): number | undefined {
  let length: number | undefined;
  for (const line of header.split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon < 0) return undefined;
    if (line.slice(0, colon).trim().toLowerCase() !== "content-length")
      continue;
    const value = line.slice(colon + 1).trim();
    if (!/^\d{1,9}$/.test(value)) return undefined;
    length = Number(value);
  }
  return length;
}

/** Settle when `promise` does or after `ms`, clearing the timer either way. */
function within(promise: Promise<void>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    void promise.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * One language server process, spoken to with JSON-RPC 2.0 and Content-Length
 * framing over stdio. A request that misses its deadline fails with "timeout"
 * and is cancelled with `$/cancelRequest`; the server stays. A server must
 * still answer a cancelled request, so one that has not within another
 * deadline has hung. That, an exit or a broken frame stops the server's whole
 * process group and fails every pending and later request. The client answers
 * requests from the server with MethodNotFound and ignores its notifications.
 */
export class LspClient {
  private readonly child: ChildProcess;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private chunks: Buffer[] = [];
  private size = 0;
  private needed = 0;
  private failure: LspError | undefined;
  /** Settles when the process exits or fails to start. */
  readonly exited: Promise<void>;

  constructor(
    command: string,
    args: readonly string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
  ) {
    this.child = spawn(command, args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "ignore"],
      // Lead a process group, so stopping the server also stops helpers it
      // started, such as tsserver.
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    this.exited = new Promise((resolve) => {
      this.child.once("exit", () => resolve());
      this.child.once("error", () => resolve());
    });
    this.child.on("error", (error) =>
      this.fail(
        this.child.pid === undefined ? "unavailable" : "crashed",
        `Language server failed: ${error.message}`,
      ),
    );
    this.child.on("exit", (code, signal) =>
      this.fail("crashed", `Language server exited (${signal ?? code})`),
    );
    const stdin = this.child.stdin as Socket;
    const stdout = this.child.stdout as Socket;
    stdin.on("error", () =>
      this.fail("crashed", "Language server input closed"),
    );
    stdout.on("data", (chunk: Buffer) => this.receive(chunk));
    // Unhandled stream errors would be thrown in the caller's process.
    for (const event of ["end", "error"])
      stdout.on(event, () =>
        this.fail("crashed", "Language server output ended"),
      );
    // An idle server never keeps Node running. If the process exits without
    // close(), the server reads end of input and exits too.
    this.child.unref();
    stdin.unref();
    stdout.unref();
  }

  request(
    method: string,
    params: unknown,
    timeoutMs: number,
  ): Promise<unknown> {
    if (this.failure) return Promise.reject(this.failure);
    const id = this.nextId++;
    const result = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(
        () => this.cancel(id, method, timeoutMs),
        timeoutMs,
      );
      this.pending.set(id, { resolve, reject, timer });
    });
    this.send({ jsonrpc: "2.0", id, method, params });
    return result;
  }

  /** True once the process is stopped: every request fails at once. */
  get stopped(): boolean {
    return this.failure !== undefined;
  }

  notify(method: string, params?: unknown): void {
    if (!this.failure) this.send({ jsonrpc: "2.0", method, params });
  }

  /** Stop the process group now and fail every pending request. */
  kill(): void {
    this.fail("crashed", "Language server stopped");
  }

  /** Ask for a clean shutdown, then stop the process group regardless. */
  async stop(timeoutMs: number): Promise<void> {
    if (!this.failure) {
      try {
        await this.request("shutdown", undefined, timeoutMs);
        this.notify("exit");
        (this.child.stdin as Socket).end();
        await within(this.exited, timeoutMs);
      } catch {
        // It timed out or exited; it is stopped below either way.
      }
    }
    this.kill();
    await within(this.exited, timeoutMs);
  }

  /** Fail a late request now, then stop the server if it never answers. */
  private cancel(id: number, method: string, timeoutMs: number): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    pending.reject(
      new LspError("timeout", `${method} got no answer within ${timeoutMs} ms`),
    );
    this.notify("$/cancelRequest", { id });
    // The entry stays to take the answer; settling the promise again is a no-op.
    pending.timer = setTimeout(
      () =>
        this.fail(
          "timeout",
          `${method} was cancelled and got no answer within another ${timeoutMs} ms`,
        ),
      timeoutMs,
    );
  }

  private send(message: Record<string, unknown>): void {
    const body = Buffer.from(JSON.stringify(message), "utf8");
    const stdin = this.child.stdin as Socket;
    stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    stdin.write(body);
  }

  private fail(reason: LspFailure, message: string): void {
    if (this.failure) return;
    this.failure = new LspError(reason, message);
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(this.failure);
    }
    this.pending.clear();
    const pid = this.child.pid;
    if (pid === undefined) return;
    try {
      if (process.platform === "win32") this.child.kill("SIGKILL");
      else process.kill(-pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }

  private receive(chunk: Buffer): void {
    if (this.failure) return;
    this.chunks.push(chunk);
    this.size += chunk.length;
    // Join chunks only once a whole header or message can have arrived.
    if (this.size < this.needed) return;
    let data = Buffer.concat(this.chunks, this.size);
    for (;;) {
      const end = data.indexOf("\r\n\r\n");
      if (end < 0 || end > maxHeaderBytes) {
        if (data.length > maxHeaderBytes)
          return this.fail("crashed", "Invalid message header");
        this.needed = data.length + 1;
        break;
      }
      const length = contentLength(data.subarray(0, end).toString("latin1"));
      if (length === undefined || length > maxMessageBytes)
        return this.fail("crashed", "Invalid message header");
      const total = end + 4 + length;
      if (data.length < total) {
        this.needed = total;
        break;
      }
      const body = data.subarray(end + 4, total).toString("utf8");
      data = data.subarray(total);
      let message: unknown;
      try {
        message = JSON.parse(body);
      } catch {
        return this.fail("crashed", "Invalid message body");
      }
      this.handle(message);
      if (this.failure) return;
    }
    this.chunks = [data];
    this.size = data.length;
  }

  private handle(message: unknown): void {
    if (!isRecord(message)) return;
    const { id, method } = message;
    if (typeof method === "string") {
      // This client registers no methods: answer requests, ignore notifications.
      if (typeof id === "number" || typeof id === "string")
        this.send({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Unsupported method ${method}` },
        });
      return;
    }
    const pending = typeof id === "number" && this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id as number);
    clearTimeout(pending.timer);
    if (message.error !== undefined && message.error !== null)
      pending.reject(
        new LspError("error", "Language server returned an error"),
      );
    else pending.resolve(message.result);
  }
}
