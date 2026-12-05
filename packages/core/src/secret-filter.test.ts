import { describe, expect, it } from "vitest";
import { SecretFilter } from "./secret-filter.js";

describe("SecretFilter", () => {
  it.each([
    ["aws-access-key", "ASIA" + "FAKE".repeat(4)],
    ["aws-secret-key", "aws_secret_access_key=" + "Fake/".repeat(8)],
    ["aws-session-token", "AWS_SESSION_TOKEN=" + "OnlyFake".repeat(8)],
    ["gcp-api-key", "AIza" + "FakeKey".repeat(5)],
    ["gcp-access-token", "ya29." + "OnlyFake".repeat(4)],
    ["azure-storage-key", "AccountKey=" + "Fake".repeat(21) + "AA=="],
    ["azure-client-secret", "AZURE_CLIENT_SECRET=obviously.fake~secret"],
    ["azure-client-secret", "FAK8Q~" + "OnlyFake".repeat(4) + "00"],
    ["azure-sas-token", "&sig=" + "OnlyFake".repeat(4) + "%3D"],
    ["github-token", "github_pat_" + "FAKE_TEST".repeat(8)],
    ["slack-token", "xoxb-1234567890-" + "Fake".repeat(6)],
    ["slack-webhook", "https://hooks.slack.com/services/TFAKE/BFAKE/fake"],
    ["stripe-key", "rk_test_" + "OnlyFake".repeat(3)],
    ["anthropic-api-key", "sk-ant-api03-" + "OnlyFake".repeat(5)],
    ["openai-api-key", "sk-proj-" + "OnlyFake".repeat(5)],
    ["jwt", "eyJub3QtYS1yZWFsLWtleQ.eyJmYWtlIjp0cnVlfQ.fake"],
    ["connection-string", "postgresql://fake:fake-pass@invalid.test/fake"],
    ["connection-string", ";Pwd={fake;password}"],
    ["high-entropy", "FakeOnly_Xw9R3mc8VL6JjT1soB2pCED7vhN4"],
  ])("replaces %s wherever it occurs", (type, value) => {
    const filter = new SecretFilter();
    expect(filter.redact(`first ${value}\nsecond ${value}\n`)).toBe(
      `first [REDACTED:${type}]\nsecond [REDACTED:${type}]\n`,
    );
  });

  it.each([
    [
      "Pwd={fake; pass}}word};Server=localhost",
      "[REDACTED:connection-string];Server=localhost",
    ],
    [
      `Password="fake;""quoted";Data Source=db`,
      "[REDACTED:connection-string];Data Source=db",
    ],
    [
      String.raw`host=test user=fake password='f\'ake with spaces'`,
      "host=test [REDACTED:connection-string]",
    ],
    [
      String.raw`password=fake\ password dbname=test`,
      "[REDACTED:connection-string] dbname=test",
    ],
    ["const password = getConfig();", "const password = getConfig();"],
  ])("handles keyword-style connection syntax", (input, expected) => {
    expect(new SecretFilter().redact(input)).toBe(expected);
  });

  it("redacts an entire multiline PEM and preserves the following lines", () => {
    const pem = [
      "-----BEGIN RSA PRIVATE KEY-----",
      "Fake PEM line 1",
      "Fake PEM line 2",
      "-----END RSA PRIVATE KEY-----",
    ].join("\r\n");
    expect(new SecretFilter().redact(pem + "\r\ndone")).toBe(
      "[REDACTED:pem-private-key]\r\ndone",
    );
  });

  it("preserves ordinary code, hashes, UUIDs and low-entropy values", () => {
    const code = [
      'import { createHash } from "node:crypto";',
      'const lookupWorkspaceConfiguration = () => "résumé";',
      "function findQuickBrownFoxWithLazyDogsJumpingOverBoxes() {}",
      'const source = "/private/var/folders/l2/4j1xv7ht1xj64l5lxp6lrhd40000gn/T/agenthead-project-AbC123/source.txt";',
      'const path = "packages/core/src/01234567-89ab-cdef-0123-456789abcdef/sources";',
      'const tool = "https://docs.invalid.test/packages/Configuration/Index/FindEntries";',
      'const digest = "' + "0123456789abcdef".repeat(4) + '";',
      'const id = "01234567-89AB-CDEF-0123-456789ABCDEF";',
      'const separator = "' + "-".repeat(50) + '";',
    ].join("\n");
    expect(new SecretFilter().redact(code)).toBe(code);
  });

  it("finds generic tokens embedded in URLs and handles slash-containing Base64", () => {
    const filter = new SecretFilter();
    const token = "FakeOnlyXw9R3mc8VL6JjT1soB2pCED7vhN4";
    expect(
      filter.redact(`https://docs.invalid.test/lookup/${token}/entry`),
    ).toBe("https://docs.invalid.test/lookup/[REDACTED:high-entropy]/entry");
    expect(filter.redact("FakeOnly+Xw9/R3mc8VL6JjT1/soB2pCED7vhN4=")).toBe(
      "[REDACTED:high-entropy]",
    );
  });

  it("always exempts hex digests and UUIDs from the entropy fallback", () => {
    const references = [
      "abcdef0123456789".repeat(4),
      "01234567-89AB-CDEF-0123-456789ABCDEF",
    ].join(" ");
    expect(new SecretFilter({ entropyThreshold: 1 }).redact(references)).toBe(
      references,
    );
  });

  it("honors entropy threshold, minimum length and disabled detector names", () => {
    const value = "FakeTest1234";
    expect(new SecretFilter().redact(value)).toBe(value);
    expect(
      new SecretFilter({ minEntropyLength: 8, entropyThreshold: 2 }).redact(
        value,
      ),
    ).toBe("[REDACTED:high-entropy]");
    expect(
      new SecretFilter({ minEntropyLength: 8, entropyThreshold: 5 }).redact(
        value,
      ),
    ).toBe(value);
    const key = "AKIA" + "FAKE".repeat(4);
    expect(
      new SecretFilter({ disabledTypes: ["aws-access-key"] }).redact(key),
    ).toBe(key);
  });

  it("adds custom patterns globally, coalesces overlaps, and preserves its own markers", () => {
    const pattern = /first|custom/iy;
    pattern.lastIndex = 3;
    const filter = new SecretFilter({
      patterns: [
        { type: "custom", pattern },
        { type: "extended", pattern: /st-tail/ },
      ],
    });
    const clean = filter.redact("first-tail FIRST");
    expect(clean).toBe("[REDACTED:custom] [REDACTED:custom]");
    expect(filter.redact(clean)).toBe(clean);
    expect(pattern.lastIndex).toBe(3);
  });

  it("retains unmatched binary bytes, byte offsets and UTF-8 text", () => {
    const filter = new SecretFilter();
    const key = "AKIA" + "FAKE".repeat(4);
    const prefix = Buffer.from([0xff, 0, 0xc0]);
    const suffix = Buffer.from([0, 0xfe]);
    const bytes = Buffer.concat([
      Buffer.from([0]),
      prefix,
      Buffer.from(key),
      suffix,
    ]).subarray(1);
    expect(filter.redactBytes(bytes)).toEqual(
      Buffer.concat([prefix, Buffer.from("[REDACTED:aws-access-key]"), suffix]),
    );
    const title = "⚙️  résumé: ";
    expect(filter.redactBytes(Buffer.from(title + key))).toEqual(
      Buffer.from(title + "[REDACTED:aws-access-key]"),
    );
  });

  describe("long connection-string passwords", () => {
    const filter = new SecretFilter();
    const marker = "[REDACTED:connection-string]";

    it.each([300, 1000])(
      "redacts ODBC Pwd values of %i characters to their real end",
      (length) => {
        const body = "Fake1".repeat(length / 5);
        const cases: [string, string][] = [
          [
            `Server=db;Pwd=${body};Database=app`,
            `Server=db${marker};Database=app`,
          ],
          [`Pwd=${body};Server=db`, `${marker};Server=db`],
          [
            `Server=db;Pwd="${body};x""${body}";Database=app`,
            `Server=db${marker};Database=app`,
          ],
          [`Pwd="${body};x";Server=db`, `${marker};Server=db`],
          [
            `Server=db;Pwd={${body};}}${body}};Database=app`,
            `Server=db${marker};Database=app`,
          ],
          [`Pwd={${body};x};Server=db`, `${marker};Server=db`],
          [
            `Server=db;Password='${body} it''s';Database=app`,
            `Server=db${marker};Database=app`,
          ],
        ];
        for (const [input, expected] of cases) {
          expect(filter.redact(input)).toBe(expected);
        }
      },
    );

    it("redacts an ADO value with a space after the bound", () => {
      const value = "A".repeat(255) + " tail words, more tail";
      expect(filter.redact(`Server=db;Password=${value};Database=app`)).toBe(
        `Server=db${marker};Database=app`,
      );
      expect(filter.redact(`Password=${value};Server=db`)).toBe(
        `${marker};Server=db`,
      );
    });

    it("redacts long libpq passwords completely", () => {
      // The ADO rule also reads "password=" and may take the rest of the line,
      // so assert on what must go, not on what else goes with it.
      const body = "Fake1".repeat(60);
      for (const input of [
        `host=a password=${body} dbname=x`,
        `host=a password='${body} two words\\'q' dbname=x`,
        `password=${body}\\ more dbname=x`,
        `password=${body}`,
      ]) {
        const output = filter.redact(input);
        expect(output).toContain(marker);
        expect(output).not.toMatch(/Fake1|two words|more/);
      }
    });

    it("treats pwd as a key but not the working directory", () => {
      expect(filter.redact("pwd: FakePass1")).toBe(
        "pwd: [REDACTED:credential]",
      );
      const safe = "PWD=/home/dev/project\nOLDPWD=/tmp/x\nPWD=C:\\work\\p";
      expect(filter.redact(safe)).toBe(safe);
    });

    it("does not redact a signature that defaults a password parameter", () => {
      const code = [
        "def __init__(self, passwd=None):",
        "def connect(passwd=default_pw):",
        "def f(self, password=None, token=None,",
        "connect(host, passwd=None)",
      ].join("\n");
      expect(filter.redact(code)).toBe(code);
    });
  });

  describe("sk- prefix", () => {
    const filter = new SecretFilter();

    it.each([
      "task-queue-manager-service",
      "risk-assessment-pipeline-v2",
      "desk-booking-system-frontend",
      "disk-usage-monitor-daemon-x",
      "mask-image-processor-worker",
      "mask-box-image-source",
      "mask-border-outset",
      "mask-border-repeat",
      "-webkit-mask-box-image-source",
      "task-ant-queue-manager-service",
    ])("leaves the name %s alone", (name) => {
      const text = `${name}: value; .${name} { }\nimport "${name}"`;
      expect(filter.redact(text)).toBe(text);
    });

    it("still redacts keys at the start of a token", () => {
      const openai = "sk-proj-" + "OnlyFake".repeat(5);
      const anthropic = "sk-ant-api03-" + "OnlyFake".repeat(5);
      expect(filter.redact(`OPENAI_API_KEY=${openai}`)).toBe(
        "OPENAI_API_KEY=[REDACTED:openai-api-key]",
      );
      expect(filter.redact(`"${openai}" '${anthropic}' (${anthropic})`)).toBe(
        `"[REDACTED:openai-api-key]" '[REDACTED:anthropic-api-key]' ([REDACTED:anthropic-api-key])`,
      );
      expect(filter.redact(`Bearer ${openai}`)).toBe(
        "Bearer [REDACTED:openai-api-key]",
      );
    });
  });

  describe("digests and data URIs", () => {
    const filter = new SecretFilter();

    it("leaves a package-lock.json snippet unchanged", () => {
      const lock = `{
  "node_modules/@types/node": {
    "version": "22.20.7",
    "resolved": "https://registry.npmjs.org/@types/node/-/node-22.20.7.tgz",
    "integrity": "sha512-F/Mcc4pD3YwXQCG50hb8BjB5RmrOere6hge7n2XHf0V8tpkZOVEjwYv9Ql7n0MpMn8Bv7+q12P9w6UHsBm0Sfw==",
    "dev": true
  },
  "node_modules/vitest": {
    "version": "5.1.2",
    "integrity": "sha512-VIa2wXV208WraXUbzH+dQUrGcFpPuaiRA8HlhXS8R6/sy9cynw6OMqGj8fmAlH1hot7huTCtWUE14+FdXU3eLw==",
    "license": "MIT"
  }
}`;
      expect(filter.redact(lock)).toBe(lock);
    });

    it.each([
      "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
      "sha384-oqVuAfXRKap7fdgcCY5uykM6+R9GqQ8K/uxy9rx7HNQlGYl1kPzQho1wx4JwY8wC",
      "sha256=9OjcaM3wpMDUhPPHZhPDx5zk2sAEmTYxdkJbzc8LKjw",
    ])("exempts the digest %s", (digest) => {
      const input = `<script integrity="${digest}" x="${digest}">`;
      expect(filter.redact(input)).toBe(input);
    });

    it("exempts a data: PNG but still scans around it", () => {
      const pixels = Buffer.from(
        Array.from({ length: 120 }, (_, i) => (i * 167 + 13) % 256),
      );
      const png =
        "data:image/png;base64," +
        Buffer.concat([
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          pixels,
        ]).toString("base64");
      const html = `<img src="${png}"> url(${png}) data:,plain`;
      expect(filter.redact(html)).toBe(html);
      const key = "AKIA" + "FAKE".repeat(4);
      expect(filter.redact(`${png} ${key}`)).toBe(
        `${png} [REDACTED:aws-access-key]`,
      );
    });

    it("does not exempt the same text without a digest or data prefix", () => {
      const token = "FakeOnly+Xw9/R3mc8VL6JjT1/soB2pCED7vhN4=";
      expect(filter.redact(`value ${token}`)).toBe(
        "value [REDACTED:high-entropy]",
      );
      expect(filter.redact(`sha256 ${token}`)).toBe(
        "sha256 [REDACTED:high-entropy]",
      );
    });
  });

  describe("key-value secrets", () => {
    const filter = new SecretFilter();

    it("redacts only the value in printenv-style output", () => {
      const env = [
        "HOME=/home/dev",
        "PATH=/usr/local/bin:/usr/bin",
        "PWD=/home/dev/project",
        "SORT_KEY=name",
        "PUBLIC_KEY=ssh-rsa-FakePublicMaterial",
        "DB_PASSWORD=Fake-Pass-1234",
        "export APP_SECRET=fakesecret99",
        "GITHUB_TOKEN=FakeToken_abc123",
        "STRIPE_API_KEY=FakeKey42",
        "SERVICE_PASSWORD=changeme",
        "OLD_TOKEN=",
        "EMPTY_SECRET=''",
      ].join("\n");
      expect(filter.redact(env)).toBe(
        [
          "HOME=/home/dev",
          "PATH=/usr/local/bin:/usr/bin",
          "PWD=/home/dev/project",
          "SORT_KEY=name",
          "PUBLIC_KEY=ssh-rsa-FakePublicMaterial",
          "DB_PASSWORD=[REDACTED:credential]",
          "export APP_SECRET=[REDACTED:credential]",
          "GITHUB_TOKEN=[REDACTED:credential]",
          "STRIPE_API_KEY=[REDACTED:credential]",
          "SERVICE_PASSWORD=changeme",
          "OLD_TOKEN=",
          "EMPTY_SECRET=''",
        ].join("\n"),
      );
    });

    it("handles JSON, YAML and colon forms", () => {
      expect(
        filter.redact(
          '{"password":"FakePass1","api_key": "Fake Key 2","token":null,"secret":"","passwd":"<your password>","access_token":"${TOKEN}"}',
        ),
      ).toBe(
        '{"password":"[REDACTED:credential]","api_key": "[REDACTED:credential]","token":null,"secret":"","passwd":"<your password>","access_token":"${TOKEN}"}',
      );
      const yaml = [
        "db:",
        "  password: FakePass1",
        '  token: "FakeTok2"',
        "  apikey: 'FakeKey3'",
        "  secret: xxxxxxxx",
        "  api_key: ${API_KEY}",
        "  passphrase: ***",
      ].join("\n");
      expect(filter.redact(yaml)).toBe(
        [
          "db:",
          "  password: [REDACTED:credential]",
          '  token: "[REDACTED:credential]"',
          "  apikey: '[REDACTED:credential]'",
          "  secret: xxxxxxxx",
          "  api_key: ${API_KEY}",
          "  passphrase: ***",
        ].join("\n"),
      );
      expect(filter.redact("auth.password = FakePass9; next")).toBe(
        "auth.password = [REDACTED:credential]; next",
      );
    });

    it("redacts the credential in Authorization headers", () => {
      const header = "Authorization: Bearer FakeToken123abc";
      expect(filter.redact(`curl -H "${header}" https://x.test`)).toBe(
        'curl -H "Authorization: Bearer [REDACTED:authorization]" https://x.test',
      );
      expect(filter.redact("authorization: Basic RmFrZTpGYWtl")).toBe(
        "authorization: Basic [REDACTED:authorization]",
      );
      expect(filter.redact('{"Authorization":"Bearer FakeToken123abc"}')).toBe(
        '{"Authorization":"Bearer [REDACTED:authorization]"}',
      );
      for (const safe of [
        "Authorization: Bearer ${token}",
        "Authorization: Bearer <token>",
        "Authorization: Bearer YOUR_TOKEN",
        "Authorization: Bearer token",
        'headers["Authorization"] = "Bearer " + token;',
        "Authorization: Negotiate",
      ]) {
        expect(filter.redact(safe)).toBe(safe);
      }
    });

    it("does not touch ordinary code and prose", () => {
      const code = [
        "const password = getConfig();",
        "const token = process.env.TOKEN;",
        "let apiKey = config.apiKey;",
        "password: string;",
        "token: Optional[str] = None",
        'secret_key = os.environ["SECRET_KEY"]',
        'password = input("Password: ")',
        'if (password == "hunter2") {}',
        "if password != confirm_password:",
        "max_tokens: 1000",
        "token_count = 5",
        "password_hash = hash(value)",
        "const { password, token } = req.body;",
        "password: z.string().min(8),",
        "primary_key = true",
        "the secret is out, and so is the token.",
        "tokens: 5",
        "foreign_key: user_id",
        "SECRET_KEY = settings.SECRET_KEY",
        "secrets: write-all",
        '// e.g. password=..., "api_key": "..." in docs',
        "const pgPassword = /\\bpassword\\s*=\\s*/.source + pgValue;",
        "function entropy(token: string): number {",
        '"path-key": "^3.1.0",',
        '"jsonwebtoken": "^9.0.0",',
        '"@types/jsonwebtoken": "~9.0.10"',
        "const csrf_token = request.cookies.get(name) ?? null;",
      ].join("\n");
      expect(filter.redact(code)).toBe(code);
    });

    it("is idempotent and can be disabled by label", () => {
      const once = filter.redact("password=FakePass1 token: FakeTok2");
      expect(filter.redact(once)).toBe(once);
      expect(
        new SecretFilter({ disabledTypes: ["credential"] }).redact(
          "password=FakePass1",
        ),
      ).toBe("password=FakePass1");
      expect(
        new SecretFilter({ disabledTypes: ["authorization"] }).redact(
          "Authorization: Bearer FakeToken123abc",
        ),
      ).toBe("Authorization: Bearer FakeToken123abc");
    });

    it("lets specific detectors name a credential they already cover", () => {
      expect(filter.redact("AWS_SESSION_TOKEN=" + "OnlyFake".repeat(8))).toBe(
        "[REDACTED:aws-session-token]",
      );
      expect(filter.redact("Server=db;Password=Fake1;Database=app")).toBe(
        "Server=db[REDACTED:connection-string];Database=app",
      );
    });
  });

  describe("escaped forms", () => {
    const filter = new SecretFilter();
    const key = "AKIA" + "FAKE".repeat(4);

    it("redacts a Slack webhook with escaped slashes", () => {
      const json = String.raw`{"text":"done","url":"https:\/\/hooks.slack.com\/services\/TFAKE\/BFAKE\/fake","ok":true}`;
      expect(filter.redact(json)).toBe(
        '{"text":"done","url":"[REDACTED:slack-webhook]","ok":true}',
      );
    });

    it("redacts a URL-encoded connection string", () => {
      const query =
        "GET /cb?dsn=postgresql%3A%2F%2Ffake%3Afake-pass%40invalid.test%2Ffake HTTP/1.1";
      expect(filter.redact(query)).toBe(
        "GET /cb?dsn=[REDACTED:connection-string] HTTP/1.1",
      );
      expect(
        filter.redact("redirect=postgresql://fake:fake%2Dpass@invalid.test/x"),
      ).toBe("redirect=[REDACTED:connection-string]");
    });

    it("redacts values spelled with \\u and \\x escapes, even with escaped quotes", () => {
      expect(filter.redact(String.raw`{"k":"AK\u0049A${key.slice(4)}"}`)).toBe(
        '{"k":"[REDACTED:aws-access-key]"}',
      );
      expect(filter.redact(String.raw`"\x41KIA${key.slice(4)}" and more`)).toBe(
        '"[REDACTED:aws-access-key]" and more',
      );
      expect(
        filter.redact(
          String.raw`{"body":"{\"url\":\"https:\u002f\u002fhooks.slack.com\u002fservices\u002fTFAKE\u002fBFAKE\u002ffake\"}"}`,
        ),
      ).toBe(String.raw`{"body":"{\"url\":\"[REDACTED:slack-webhook]\"}"}`);
    });

    it("leaves ordinary escapes, percent signs and plain text alone", () => {
      const text = String.raw`100%25 sure, 50% off, %zz, a\/b, "q\"uote", \u00e9 \n`;
      expect(filter.redact(text)).toBe(text);
    });

    it("keeps plain matches and escaped ones in the same text", () => {
      expect(filter.redact(`${key} AK%49A${key.slice(4)}`)).toBe(
        "[REDACTED:aws-access-key] [REDACTED:aws-access-key]",
      );
    });
  });

  describe("base64-encoded credentials", () => {
    const filter = new SecretFilter();
    const key = "AKIA" + "FAKE".repeat(4);
    const b64 = (text: string) => Buffer.from(text).toString("base64");
    const pem = [
      "-----BEGIN RSA PRIVATE KEY-----",
      "Fake PEM line 1",
      "-----END RSA PRIVATE KEY-----",
      "",
    ].join("\n");

    it.each([
      ["aws-access-key", b64(key)],
      ["aws-access-key", b64(`key ${key} rotated`)],
      ["pem-private-key", b64(pem)],
      ["credential", b64("DB_PASSWORD=Fake-Pass-1234\n")],
      ["github-token", b64("github_pat_" + "FAKE_TEST".repeat(8))],
      [
        "slack-webhook",
        Buffer.from(
          "https://hooks.slack.com/services/TFAKE/BFAKE/fake",
        ).toString("base64url"),
      ],
    ])("redacts a run that decodes to %s, padding and all", (type, run) => {
      expect(filter.redact(`data:\n  value: ${run}\n  next: 1`)).toBe(
        `data:\n  value: [REDACTED:${type}]\n  next: 1`,
      );
    });

    it("redacts Kubernetes secret and kubeconfig values", () => {
      const manifest = [
        "kind: Secret",
        "data:",
        `  AWS_ACCESS_KEY_ID: ${b64(key)}`,
        `  client-key-data: ${b64(pem)}`,
        `  greeting: ${b64("hello, nothing secret here")}`,
      ].join("\n");
      expect(filter.redact(manifest)).toBe(
        [
          "kind: Secret",
          "data:",
          "  AWS_ACCESS_KEY_ID: [REDACTED:aws-access-key]",
          "  client-key-data: [REDACTED:pem-private-key]",
          `  greeting: ${b64("hello, nothing secret here")}`,
        ].join("\n"),
      );
    });

    it("decodes base64 behind JSON escapes and inside data: URIs", () => {
      const run = b64("u:password=FakePass1?");
      expect(run).toContain("/");
      const escaped = run.replaceAll("/", "\\/");
      expect(filter.redact(`{"auth":"${escaped}"}`)).toBe(
        '{"auth":"[REDACTED:credential]"}',
      );
      expect(
        filter.redact(`<a href="data:text/plain;base64,${b64(key)}">`),
      ).toBe('<a href="data:text/plain;base64,[REDACTED:aws-access-key]">');
    });

    it("keeps base64 that decodes to binary, ordinary text or nothing it recognises", () => {
      const binary = Buffer.from(
        Array.from({ length: 48 }, (_, i) => (i * 97 + 5) % 256),
      ).toString("base64");
      const map = b64(
        JSON.stringify({
          version: 3,
          mappings: "AAAA,SAASA,IAAIC;Xw9R3mc8VL6JjT1soB2pCED7vhN4abcdef",
          sourcesContent: ["export const answer = 42;"],
        }),
      );
      const text = [
        `bytes: ${binary.slice(0, 30)}`,
        `note: ${b64("the build passed")}`,
        `short: ${b64("password=abc")}`,
        `//# sourceMappingURL=data:application/json;base64,${map}`,
        "lookupWorkspaceConfigurationEntries findQuickBrownFoxWithLazyDogs",
      ].join("\n");
      expect(filter.redact(text)).toBe(text);
    });

    it("decodes runs of 16 to 65,536 characters, and leaves longer runs to the entropy rule", () => {
      const noEntropy = new SecretFilter({ disabledTypes: ["high-entropy"] });
      const under = b64("AKIA" + "FAKE".repeat(2)).slice(0, 15);
      expect(noEntropy.redact(under)).toBe(under);
      const padding = "the build log says nothing secret. ".repeat(1500);
      const near = b64(padding.slice(0, 49_000) + key);
      expect(near.length).toBeLessThanOrEqual(65_536);
      expect(noEntropy.redact(`x ${near} y`)).toBe(
        "x [REDACTED:aws-access-key] y",
      );
      const long = b64(padding + key);
      expect(long.length).toBeGreaterThan(65_536);
      expect(noEntropy.redact(long)).toBe(long);
    });

    it("is idempotent and honours disabled detectors in decoded text", () => {
      const once = filter.redact(`a ${b64(key)} b ${b64("token=FakeTok42")}`);
      expect(once).toBe("a [REDACTED:aws-access-key] b [REDACTED:credential]");
      expect(filter.redact(once)).toBe(once);
      const run = b64(key);
      expect(
        new SecretFilter({ disabledTypes: ["aws-access-key"] }).redact(run),
      ).toBe(run);
    });
  });

  describe("Unicode compatibility forms", () => {
    const filter = new SecretFilter();
    const key = "AKIA" + "FAKE".repeat(4);
    const fullwidth = (text: string) =>
      text.replace(/[!-~]/g, (char) =>
        String.fromCodePoint(char.codePointAt(0)! + 0xfee0),
      );
    // Mathematical monospace letters are astral: two UTF-16 units each.
    const monospace = (text: string) =>
      text.replace(/[A-Za-z]/g, (char) => {
        const code = char.codePointAt(0)!;
        return String.fromCodePoint(
          code < 0x61 ? 0x1d670 + code - 0x41 : 0x1d68a + code - 0x61,
        );
      });

    it("redacts fullwidth and mathematical letters as their ASCII", () => {
      expect(filter.redact(`key ${fullwidth(key)} done`)).toBe(
        "key [REDACTED:aws-access-key] done",
      );
      expect(filter.redact(`AKIA${fullwidth("FAKE".repeat(4))}`)).toBe(
        "[REDACTED:aws-access-key]",
      );
      const token = "ghp_" + "FakeGh".repeat(6);
      expect(filter.redact(`${monospace(token)} tail`)).toBe(
        "[REDACTED:github-token] tail",
      );
      expect(filter.redact(fullwidth("password=FakePass1") + " end")).toBe(
        `${fullwidth("password=")}[REDACTED:credential] end`,
      );
    });

    it("reads wide spaces as spaces and escaped compatibility forms too", () => {
      expect(filter.redact("Authorization: Bearer　FakeToken123abc!")).toBe(
        "Authorization: Bearer　[REDACTED:authorization]!",
      );
      expect(filter.redact(`{"k":"\\uff21KIA${key.slice(4)}"}`)).toBe(
        '{"k":"[REDACTED:aws-access-key]"}',
      );
      expect(filter.redact("sk-ant-api03-" + "ﬁ".repeat(8))).toBe(
        "[REDACTED:anthropic-api-key]",
      );
    });

    it("leaves ordinary non-ASCII text alone", () => {
      const text = [
        "日本語のテキスト：１２３、ＡＢＣ。全角スペース　も普通です。",
        "Ｗｉ－Ｆｉ の設定を確認してください（ＳＳＩＤ：ｈｏｍｅ）。",
        "We ﬁnd the conﬁg ﬁle ﬂagged… see §2.",
        "x² + yₖ = Ⅻ ① ⑽ ㎏ ™ №5 ½ résumé naïve Ångström",
        "∂u/∂t = α∇²u  # Julia: f(xᵢ, θ₁) = θ₁ * xᵢ^²",
        "emoji 🙂👍🏽 and a lone \ud800 surrogate",
      ].join("\n");
      expect(filter.redact(text)).toBe(text);
    });

    it("maps offsets back through astral characters and expansions", () => {
      const before = "Ⅻ 𝐀 ﬃ ";
      const after = " ⑽ 𝐳 tail";
      expect(filter.redact(before + fullwidth(key) + after)).toBe(
        `${before}[REDACTED:aws-access-key]${after}`,
      );
      const once = filter.redact(`${fullwidth(key)} ${monospace(key)}`);
      expect(once).toBe("[REDACTED:aws-access-key] [REDACTED:aws-access-key]");
      expect(filter.redact(once)).toBe(once);
    });
  });

  describe("UTF-16 output", () => {
    const key = "AKIA" + "FAKE".repeat(4);
    const text = `PowerShell says key: ${key} done\r\n`;
    const marked = `PowerShell says key: [REDACTED:aws-access-key] done\r\n`;
    const be = (value: string) => Buffer.from(value, "utf16le").swap16();
    const bom = {
      le: Buffer.from([0xff, 0xfe]),
      be: Buffer.from([0xfe, 0xff]),
    };

    it("redacts UTF-16LE with and without a byte order mark", () => {
      const filter = new SecretFilter();
      expect(filter.redactBytes(Buffer.from(text, "utf16le"))).toEqual(
        Buffer.from(marked, "utf16le"),
      );
      expect(
        filter.redactBytes(
          Buffer.concat([bom.le, Buffer.from(text, "utf16le")]),
        ),
      ).toEqual(Buffer.concat([bom.le, Buffer.from(marked, "utf16le")]));
    });

    it("redacts UTF-16BE with and without a byte order mark", () => {
      const filter = new SecretFilter();
      expect(filter.redactBytes(be(text))).toEqual(be(marked));
      expect(filter.redactBytes(Buffer.concat([bom.be, be(text)]))).toEqual(
        Buffer.concat([bom.be, be(marked)]),
      );
    });

    it("keeps non-ASCII text, lone surrogates and a trailing odd byte", () => {
      const filter = new SecretFilter();
      const input = Buffer.concat([
        bom.le,
        Buffer.from(`résumé ⚙ ${key} \ud800 end`, "utf16le"),
        Buffer.from([0x7f]),
      ]);
      expect(filter.redactBytes(input)).toEqual(
        Buffer.concat([
          bom.le,
          Buffer.from(
            "résumé ⚙ [REDACTED:aws-access-key] \ud800 end",
            "utf16le",
          ),
          Buffer.from([0x7f]),
        ]),
      );
    });

    it("returns untouched UTF-16 and ignores sparse NUL bytes in binary", () => {
      const filter = new SecretFilter();
      const clean = Buffer.from("nothing to see here\n", "utf16le");
      expect(filter.redactBytes(clean)).toEqual(clean);
      const binary = Buffer.concat([
        Buffer.alloc(64),
        Buffer.from("AKIA" + "FAKE".repeat(4)),
        Buffer.alloc(64),
      ]);
      expect(filter.redactBytes(binary)).toEqual(
        Buffer.concat([
          Buffer.alloc(64),
          Buffer.from("[REDACTED:aws-access-key]"),
          Buffer.alloc(64),
        ]),
      );
    });
  });

  describe("adversarial input", () => {
    // Each prefix repeats to 1 MB, bare and whitespace-separated, so a failed
    // match at every occurrence would rescan the rest of the input.
    const prefixes = [
      "eyJ",
      "eyJa",
      "eyJa.",
      "eyJa.b",
      ";Password=",
      "Password=",
      "Pwd=",
      // Values that reach the bound are extended to their end in code.
      `Pwd="${"a".repeat(300)}`,
      `Pwd={${"a".repeat(300)}`,
      `;Pwd=${"a".repeat(300)}`,
      `Pwd='${"a ".repeat(150)}''`,
      `host=a password=${"a".repeat(300)}`,
      `host=a password='${"a".repeat(300)}`,
      ";Pwd={",
      "Pwd={",
      'Password="',
      "Password='",
      "password=",
      "host=a password=",
      "host=a ",
      "host=a password='",
      "-----BEGIN ",
      "-----BEGIN A ",
      "-----BEGIN PRIVATE KEY-----\n",
      "a://:",
      "ab.",
      "AKIA",
      "ASIA",
      "aws_secret_access_key=",
      "aws_session_token=",
      "AIza",
      "ya29.",
      "AccountKey=",
      "AZURE_CLIENT_SECRET=",
      "a1Q~",
      "&sig=",
      "ghp_",
      "github_pat_",
      "xoxb-",
      "xapp-",
      "https://hooks.slack.com/services/",
      "sk_live_",
      "sk-ant-",
      "sk-",
      "\\/",
      '\\"',
      "%2F",
      "%41",
      "\\u0041",
      "\\x41",
      "AK%49A",
      "https:\\/\\/hooks.slack.com\\/services\\/",
      "token=",
      "api_key: ",
      "DB_PASSWORD=",
      'secret: "',
      "Authorization: Bearer ",
      "authorization=basic ",
      "a-key=",
      "_key=",
      "data:a/b,",
      "data:;a",
      "sha512-",
      "A",
      "a/",
      "-",
    ];
    const filter = new SecretFilter();
    const size = 1_000_000;
    // Allow contention in the full suite while still catching pathological rescanning.
    const deadlineMs = 5000;

    it.each(prefixes)(
      "redacts 1 MB of %j within the load-tolerant deadline",
      (prefix) => {
        for (const separator of ["", " ", "\n"]) {
          const unit = prefix + separator;
          const input = unit.repeat(Math.ceil(size / unit.length));
          const start = performance.now();
          filter.redact(input);
          expect(performance.now() - start).toBeLessThan(deadlineMs);
        }
      },
      20_000,
    );

    // Decoded views add work per character, never per pair: base64 runs are
    // decoded once each and their text is not decoded again, escapes shrink,
    // and a compatibility character expands to at most four characters.
    const fill = (unit: string) => unit.repeat(Math.ceil(size / unit.length));
    const b64 = (text: string) => Buffer.from(text).toString("base64");
    const lines = (text: string) => text.match(/.{1,76}/g)!.join("\n");
    const wide = (text: string) =>
      text.replace(/[!-~]/g, (char) =>
        String.fromCodePoint(char.codePointAt(0)! + 0xfee0),
      );
    const printable = b64(
      fill("token = 'abc' and some prose, ").slice(0, 49_152),
    );
    const decoded: [string, string][] = [
      ...["eyJa.", "Password=", "host=a password=", "-----BEGIN ", "AKIA"].map(
        (prefix): [string, string] => [
          `base64 lines of ${prefix}`,
          lines(b64(fill(prefix))),
        ],
      ),
      ["short runs of password=abc", fill(b64("password=abc") + " ")],
      ["runs that decode to keys", fill(b64("AKIA" + "FAKE".repeat(4)) + " ")],
      ["runs of 15 characters", fill("QUtJQUZBS0VGQUt ")],
      ["runs at the bound", fill(printable.slice(0, 65_536) + " ")],
      ["runs past the bound", fill(printable.slice(0, 65_536) + "AAAA ")],
      ["runs split by escapes", fill("QUtJ%2B")],
      ...[
        "eyJa.",
        "Password=",
        "host=a password=",
        "AKIA",
        "token=",
        "data:a/b,",
      ].map((prefix): [string, string] => [
        `fullwidth ${prefix}`,
        fill(wide(prefix) + "　"),
      ]),
      ["fullwidth A", fill("Ａ")],
      ["four-letter expansions", fill("Ⅷ")],
      ["ligatures", fill("ﬃ")],
      ["non-ASCII expansions", fill("ﷺ")],
      ["no-break spaces", fill("password: ")],
      ["escaped fullwidth", fill("\\uFF21")],
      ["astral letters", fill("𝐀𝐊𝐈𝐀")],
      ["lone surrogates", fill("\ud800a")],
      [
        "distinct astral characters",
        Array.from({ length: size / 2 }, (_, i) =>
          String.fromCodePoint(0x1d400 + (i % 1000)),
        ).join(""),
      ],
    ];

    it.each(decoded)(
      "redacts 1 MB of %s within the load-tolerant deadline",
      (_name, input) => {
        const start = performance.now();
        filter.redact(input);
        expect(performance.now() - start).toBeLessThan(deadlineMs);
      },
      20_000,
    );

    it("still redacts anchored tokens that follow a long run", () => {
      const jwt = "eyJub3QtYS1yZWFsLWtleQ.eyJmYWtlIjp0cnVlfQ.fake";
      expect(filter.redact("eyJ".repeat(1000) + " " + jwt)).toBe(
        "eyJ".repeat(1000) + " [REDACTED:jwt]",
      );
      expect(filter.redact(`token=${jwt}`)).toBe("token=[REDACTED:jwt]");
      expect(
        filter.redact(
          ";Password=;Password=\n".repeat(50) + ";Password=fake;Server=db",
        ),
      ).toBe(
        ";Password=;Password=\n".repeat(50) +
          "[REDACTED:connection-string];Server=db",
      );
    });
  });
});
