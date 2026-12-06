import { symlinkSync } from "../../../test/helpers.js";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  EvidenceStore,
  ExcludedPathError,
  OutsideProjectError,
  StorageSymlinkError,
} from "./index.js";

// Low-entropy fake credentials exercise the provider rules independently of
// entropy detection. Each marker identifies sensitive bytes and an FTS term.
const awsId = "AKIA" + "FAKE".repeat(4);
const awsSecret = "FakeAwsKey".repeat(4);
const gcp = "AIza" + "FakeGcp".repeat(5);
const azure = "FakeAzure".repeat(9) + "FAKEZ";
const github = "ghp_" + "FakeGh".repeat(6);
const slack = "FakeSlackKey".repeat(2);
const stripe = "FakeStripe".repeat(2) + "TEST";
const openai = "FakeOpenAi".repeat(6) + "TEST";
const anthropic = "FakeAnthropicKey".repeat(4);
const jwtHeader = Buffer.from('{"alg":"HS256","typ":"JWT"}').toString(
  "base64url",
);
const jwtPayload = Buffer.from('{"sub":"fake-user"}').toString("base64url");
const pemBody = Buffer.from("fake private material for tests").toString(
  "base64",
);
const password = "fakePasswordForFilterTest";
const connection = `postgres://fake:${password}@db.invalid/test`;
const entropy = "Fakeq1We2Rt3Yu4Io5Pa6Sd7Fg8Hj9Kl0Zx";

const fixtures = [
  [awsId, awsId],
  [`aws_secret_access_key=${awsSecret}`, awsSecret],
  ["AWS_SESSION_TOKEN=FakeSessionTokenForTest", "FakeSessionTokenForTest"],
  [gcp, gcp],
  ["ya29.FakeGcpOauthTokenForTest", "FakeGcpOauthTokenForTest"],
  [
    "AZURE_CLIENT_SECRET=FakeAzureApplicationSecret",
    "FakeAzureApplicationSecret",
  ],
  ["?sig=FakeAzureSignatureForTest%3D", "FakeAzureSignatureForTest"],
  [
    `DefaultEndpointsProtocol=https;AccountName=fake;AccountKey=${azure}==;`,
    azure,
  ],
  [github, github.slice(4)],
  [
    "https://hooks.slack.com/services/TFAKE/BFAKE/FakeWebhookToken",
    "FakeWebhookToken",
  ],
  [`xoxb-111111111111-222222222222-${slack}`, slack],
  [`sk_test_${stripe}`, stripe],
  [`sk-proj-${openai}`, openai],
  [`sk-ant-api03-${anthropic}`, anthropic],
  [`${jwtHeader}.${jwtPayload}.FakeSignatureForTests`, jwtPayload],
  [
    `-----BEGIN PRIVATE KEY-----\n${pemBody}\n-----END PRIVATE KEY-----`,
    pemBody.replace(/=+$/, ""),
  ],
  [connection, password],
  [entropy, entropy],
] as const;
const transcript = ["fixtureanchor", ...fixtures.map(([line]) => line)].join(
  "\n",
);

function expectRedacted(value: string) {
  for (const [, marker] of fixtures) {
    expect(value.toLowerCase()).not.toContain(marker.toLowerCase());
  }
}

const metadata = {
  provenance: "observed",
  produced_by: "fixture",
  task_id: "test",
} as const;

describe("evidence security", () => {
  let directory: string;
  let project: string;
  let store: EvidenceStore;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "agenthead-security-"));
    project = join(directory, "project");
    mkdirSync(project);
    store = new EvidenceStore(project);
  });
  afterEach(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10 });
  });

  it("filters each credential before publishing records, search terms and archive bytes", () => {
    const doc = store.put({
      ...metadata,
      kind: "doc",
      content: transcript,
      source: { type: "url", url: connection },
      produced_by: github,
      task_id: awsId,
    });
    const tool = {
      ...metadata,
      kind: "tool_output",
      source: {
        type: "command",
        command: `tool --token ${github}`,
        exit_code: 0,
      },
    } as const;
    const direct = store.put({ ...tool, raw: Buffer.from(transcript) });
    const hash = store.archiveRaw(Buffer.from(transcript));
    const byHash = store.put({ ...tool, blob_hash: hash });
    const binary = store.put({
      ...tool,
      raw: Buffer.concat([Buffer.from([255, 0]), Buffer.from(transcript)]),
    });

    expect(doc.content).toContain("[REDACTED:aws-access-key]");
    const bytes = store.readRaw(hash);
    expect(bytes.toString("utf8")).toBe(doc.content);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(hash);
    expect(direct.blob_hash).toBe(hash);
    expect(doc.content_hash).toBe(hash);
    const binaryBytes = store.readRaw(binary.blob_hash!);
    expect(binaryBytes.subarray(0, 2)).toEqual(Buffer.from([255, 0]));
    expectRedacted(binaryBytes.toString("latin1"));

    for (const record of [doc, direct, byHash, binary]) {
      expectRedacted(JSON.stringify(record));
      expect(store.get(record.id)).toEqual(record);
    }
    const indexed = new Set([doc, direct, byHash]);
    expect(new Set(store.search("fixtureanchor"))).toEqual(indexed);
    expect(new Set(store.searchRaw("fixtureanchor AND redacted"))).toEqual(
      indexed,
    );

    const agenthead = join(project, ".agenthead");
    const db = new Database(join(agenthead, "agenthead.db"), {
      readonly: true,
    });
    try {
      expectRedacted(
        JSON.stringify(db.prepare("SELECT * FROM evidence").all()),
      );
      // The contentless index returns NULL for its content column. Inspect the
      // actual indexed vocabulary, including lowercase and split token parts.
      db.exec(
        "CREATE VIRTUAL TABLE temp.terms USING fts5vocab(main, evidence_fts, row)",
      );
      const terms = db.prepare("SELECT term FROM temp.terms").pluck().all();
      expect(terms).toContain("fixtureanchor");
      expectRedacted(terms.join("\n"));
    } finally {
      db.close();
    }

    // Include the live WAL and every blob, including any orphaned original.
    for (const entry of readdirSync(agenthead, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (entry.isFile()) {
        expectRedacted(
          readFileSync(join(entry.parentPath, entry.name), "latin1"),
        );
      }
    }
  });

  it("filters base64-encoded and fullwidth credentials in evidence and the ledger", () => {
    const encoded = Buffer.from(github).toString("base64");
    const wide = awsId.replace(/[!-~]/g, (char) =>
      String.fromCodePoint(char.codePointAt(0)! + 0xfee0),
    );
    const text = `env: ${encoded}\nkey: ${wide}\n`;
    const redacted =
      "env: [REDACTED:github-token]\nkey: [REDACTED:aws-access-key]\n";
    const doc = store.put({
      ...metadata,
      kind: "doc",
      content: text,
      source: { type: "url", url: "https://example.invalid/env" },
    });
    expect(doc.content).toBe(redacted);
    const output = store.put({
      ...metadata,
      kind: "tool_output",
      raw: Buffer.from(text),
      source: { type: "command", command: "printenv", exit_code: 0 },
    });
    expect(store.readRaw(output.blob_hash!).toString("utf8")).toBe(redacted);
    expect(store.ledgerAdd({ kind: "fact", task_id: "t", text }).text).toBe(
      redacted,
    );

    const files = readdirSync(join(project, ".agenthead"), {
      recursive: true,
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(join(entry.parentPath, entry.name)));
    for (const secret of [encoded, wide, github, awsId]) {
      for (const file of files) {
        expect(file.includes(Buffer.from(secret))).toBe(false);
      }
    }
  });

  it("filters credentials echoed in source and query diagnostics", () => {
    const path = "../" + awsId;
    expect(() => store.markStale(path)).toThrow(
      expect.objectContaining({
        name: "OutsideProjectError",
        path: "../[REDACTED:aws-access-key]",
      }),
    );
    expect(() => store.searchRaw(awsId + ":unknown")).toThrow(
      expect.objectContaining({
        query: "[REDACTED:aws-access-key]:unknown",
        message: expect.not.stringContaining(awsId),
        cause: expect.objectContaining({
          message: expect.not.stringContaining(awsId),
        }),
      }),
    );
  });

  it("rejects excluded file sources and their aliases before archiving", () => {
    writeFileSync(join(project, ".env.local"), "fake fixture");
    symlinkSync(".env.local", join(project, "settings"));
    const raw = Buffer.from("rejected command output");
    for (const path of [".env.local", "settings"]) {
      expect(() =>
        store.put({
          ...metadata,
          kind: "tool_output",
          raw,
          source: { type: "file", path, start_line: 1, end_line: 1 },
        }),
      ).toThrow(ExcludedPathError);
      expect(() => store.markStale(path)).toThrow(ExcludedPathError);
    }
    expect(store.search("rejected")).toEqual([]);
    expect(() =>
      store.readRaw(createHash("sha256").update(raw).digest("hex")),
    ).toThrow();
  });

  it("keeps redacted filenames and IDs distinct for lookup and staleness", () => {
    function putFile(id: string) {
      const path = `sample-${id}.txt`;
      writeFileSync(join(project, path), "original");
      const record = store.put({
        ...metadata,
        id,
        kind: "source",
        content: "original",
        source: { type: "file", path, start_line: 1, end_line: 1 },
      });
      expect(JSON.stringify(record)).not.toContain(id);
      expect(store.get(record.id)).toEqual(record);
      expect(store.get(id)).toEqual(record);
      return { id, path, record };
    }
    const first = putFile(awsId);
    const second = putFile("AKIA" + "TEST".repeat(4));
    expect(first.record.id).not.toBe(second.record.id);
    expect(first.record.source).toEqual(second.record.source);
    writeFileSync(join(project, first.path), "changed");
    expect(store.markStale(first.path)).toBe(1);
    expect(store.markStale(second.path)).toBe(0);
    expect(store.get(first.record.id)?.stale).toBe(true);
    expect(store.get(second.record.id)?.stale).toBe(false);

    const db = new Database(join(project, ".agenthead", "agenthead.db"), {
      readonly: true,
    });
    try {
      const stored = JSON.stringify(
        db.prepare("SELECT id, source, source_path FROM evidence").all(),
      );
      expect(stored).not.toContain(first.id);
      expect(stored).not.toContain(second.id);
    } finally {
      db.close();
    }
  });

  it("applies configured patterns to older evidence and new references to its blobs", () => {
    const secret = "local-token-fake";
    const text = `legacyanchor ${secret}`;
    const filtered = "legacyanchor [REDACTED:local-token]";
    const legacy = store.put({
      ...metadata,
      id: secret,
      kind: "doc",
      content: text,
      source: { type: "command", command: text, exit_code: 0 },
    });
    const originalHash = store.archiveRaw(Buffer.from(text));
    expect(legacy.content).toBe(text);
    store.close();
    store = new EvidenceStore(project, {
      secretFilter: {
        patterns: [{ type: "local-token", pattern: /local-token-[a-z]+/ }],
      },
      excludedPaths: [/^local\.cfg$/],
    });

    const readback = store.get(legacy.id);
    expect(readback).toMatchObject({
      content: filtered,
      source: { command: filtered },
    });
    expect(readback!.id).not.toContain(secret);
    expect(store.get(readback!.id)).toEqual(readback);
    expect(store.search("legacyanchor")).toEqual([readback]);
    expect(store.readRaw(originalHash).toString("utf8")).toBe(filtered);
    const referenced = store.put({
      ...metadata,
      kind: "tool_output",
      blob_hash: originalHash,
      source: { type: "command", command: "runner", exit_code: 0 },
    });
    const filteredHash = createHash("sha256").update(filtered).digest("hex");
    expect(referenced.blob_hash).toBe(filteredHash);
    expect(store.readRaw(filteredHash).toString("utf8")).toBe(filtered);
    expect(store.searchRaw("redacted")).toContainEqual(referenced);

    writeFileSync(join(project, "local.cfg"), "local settings");
    expect(() => store.markStale("local.cfg")).toThrow(ExcludedPathError);
  });

  it("enforces the same workspace boundary when checking staleness after a file is replaced", () => {
    const source = join(project, "source.txt");
    const outside = join(directory, "outside.txt");
    writeFileSync(source, "original");
    writeFileSync(outside, "different");
    const record = store.put({
      ...metadata,
      kind: "source",
      content: "original",
      source: { type: "file", path: "source.txt", start_line: 1, end_line: 1 },
    });
    rmSync(source);
    symlinkSync(outside, source);
    for (const path of ["source.txt", "../outside.txt"]) {
      expect(() => store.markStale(path)).toThrow(OutsideProjectError);
    }
    expect(store.get(record.id)?.stale).toBe(false);
  });

  it("refuses an archive directory redirected outside the project", () => {
    const outside = join(directory, "outside-blobs");
    mkdirSync(outside);
    const blobs = join(project, ".agenthead", "blobs");
    rmSync(blobs, { recursive: true, force: true, maxRetries: 10 });
    symlinkSync(outside, blobs);
    expect(() => store.archiveRaw(Buffer.from("safe bytes"))).toThrow(
      StorageSymlinkError,
    );
    expect(readdirSync(outside)).toEqual([]);
  });
});
