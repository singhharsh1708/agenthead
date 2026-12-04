import assert from "node:assert/strict";
import { withWorkspace } from "../ts-harness.mjs";

await withWorkspace(["src/index.ts"], async (kit) => {
  const policy = { ...kit.defaultPolicy, jitter: (delay) => delay };
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7, 8].map((retry) => kit.computeDelay(retry, policy)),
    [200, 400, 800, 1600, 3200, 5000, 5000, 5000],
  );
  const custom = { ...policy, baseDelayMs: 50, factor: 3, maxDelayMs: 1000 };
  assert.deepEqual(
    [1, 2, 3, 4, 5].map((retry) => kit.computeDelay(retry, custom)),
    [50, 150, 450, 1000, 1000],
  );
  // Jitter applies to computed delays only, after the cap.
  const halved = { ...policy, jitter: (delay) => delay / 2 };
  assert.equal(kit.computeDelay(7, halved), 2500);
  assert.equal(kit.computeDelay(1, policy, "2"), 2000);
  assert.equal(kit.computeDelay(1, halved, "2"), 2000);
  assert.equal(kit.computeDelay(1, policy, "3600"), 5000);
  const now = Date.parse("2026-09-01T12:00:00Z");
  assert.equal(
    kit.computeDelay(2, policy, "Tue, 01 Sep 2026 12:00:03 GMT", now),
    3000,
  );
  assert.equal(
    kit.computeDelay(2, policy, "Tue, 01 Sep 2026 13:00:00 GMT", now),
    5000,
  );

  async function run(method, responses) {
    const waits = [];
    let calls = 0;
    const client = new kit.HttpClient({
      baseUrl: "https://upstream.test",
      retry: { jitter: (delay) => delay },
      sleep: async (ms) => {
        waits.push(ms);
      },
      transport: async () => responses[Math.min(calls++, responses.length - 1)],
    });
    let status;
    try {
      status = (
        await client.request(
          method,
          "/v1/orders",
          method === "GET" ? undefined : {},
        )
      ).status;
    } catch (error) {
      status = error.status;
    }
    return { waits, calls, status };
  }
  const unavailable = { status: 503, headers: {}, body: "" };
  const ok = { status: 200, headers: {}, body: "{}" };
  assert.deepEqual(
    await run("GET", [unavailable, unavailable, unavailable, ok]),
    {
      waits: [200, 400, 800],
      calls: 4,
      status: 200,
    },
  );
  assert.deepEqual(await run("GET", [unavailable]), {
    waits: [200, 400, 800, 1600, 3200],
    calls: 6,
    status: 503,
  });
  const limited = { status: 429, headers: { "retry-after": "120" }, body: "" };
  assert.deepEqual(await run("POST", [limited, ok]), {
    waits: [5000],
    calls: 2,
    status: 200,
  });
  assert.deepEqual(await run("POST", [unavailable, ok]), {
    waits: [],
    calls: 1,
    status: 503,
  });
});
