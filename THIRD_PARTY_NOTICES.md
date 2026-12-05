# Third-party notices and attribution audit

Audited offline on 2026-12-05 against Cortex revision `5518959e6339d078322254ad9c9ab0a529b661e1`. This file records the source, dependency, grammar, fixture and reference-project decisions for issue #68. Issue #81 adds upstream grammar LICENSE references and an automated drift check; the existing TypeScript compiler is now declared as a benchmark runtime dependency. No installed package version changes.

## Evidence and pins

The root `package-lock.json` (lockfile v3) is the shared lock for all six npm workspaces; there are no workspace-local lockfiles. Every workspace `package.json` and every lock entry was read. Runtime dependency names, exact versions and licence fields were cross-checked against installed `node_modules/**/package.json`; installed LICENSE/licence/notice files are the local legal evidence. Semver ranges in manifests are constraints, while the lockfile's exact version, resolved tarball and integrity pin the audited distribution. Use `npm ci` with this lockfile to reproduce the pins. No online source or model API was used.

112 runtime install paths collapse to 107 distinct name/version pairs below. Nested duplicates retain their own lock entries; legal-text sections record all installed paths. Full licence texts and copyright notices ship in each package's `THIRD_PARTY_NOTICES.md`, including its transitive runtime closure, rather than requiring recipients to find this root file.

| Workspace (0.0.0)                  | Direct runtime dependencies                                                                                                                                         | Shipped notices                                        |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `@singhharsh1708/cortex-core`      | `better-sqlite3@^13.2.0`, `@types/better-sqlite3@^9.6.0`, `@types/node@^22.20.7`                                                                                    | [core](packages/core/THIRD_PARTY_NOTICES.md)           |
| `@singhharsh1708/cortex-cli`       | `@singhharsh1708/cortex-conductor@0.0.0`, `@singhharsh1708/cortex-core@0.0.0`, `@singhharsh1708/cortex-graph@0.0.0`, `@types/node@^22.20.7`                         | [cli](packages/cli/THIRD_PARTY_NOTICES.md)             |
| `@singhharsh1708/cortex-mcp`       | `@singhharsh1708/cortex-core@0.0.0`, `@singhharsh1708/cortex-graph@0.0.0`, `@modelcontextprotocol/sdk@1.32.2`, `zod@4.6.7`                                          | [mcp](packages/mcp/THIRD_PARTY_NOTICES.md)             |
| `@singhharsh1708/cortex-graph`     | `@singhharsh1708/cortex-core@0.0.0`, `@vscode/tree-sitter-wasm@0.3.1`, `better-sqlite3@^13.2.0`, `@types/better-sqlite3@9.6.0`, `@types/node@^22.20.7`              | [graph](packages/graph/THIRD_PARTY_NOTICES.md)         |
| `@singhharsh1708/cortex-bench`     | `@anthropic-ai/sdk@1.17.0`, `@singhharsh1708/cortex-core@0.0.0`, `@singhharsh1708/cortex-graph@0.0.0`, `@singhharsh1708/cortex-conductor@0.0.0`, `typescript@6.0.3` | [bench](packages/bench/THIRD_PARTY_NOTICES.md)         |
| `@singhharsh1708/cortex-conductor` | `@singhharsh1708/cortex-core@0.0.0`, `@types/node@^22.20.7`                                                                                                         | [conductor](packages/conductor/THIRD_PARTY_NOTICES.md) |

## Runtime dependency decisions

Retain means the installed licence permits the existing use with the accompanying notices preserved. The inventory conservatively covers the complete installed runtime closure, including HTTP/authentication paths in the MCP SDK and webhook support in the Anthropic SDK that Cortex may never call. It does not imply those transports or API calls run automatically. No runtime dependency has an unidentified licence.

| Locked component                   | Licence      | Use                                                                                                                                                                                                                                  | Decision                          |
| ---------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| `@anthropic-ai/sdk@1.17.0`         | Apache-2.0   | Optional Claude benchmark adapter; tests inject mocked clients                                                                                                                                                                       | Retain; preserve supplied notices |
| `@babel/runtime@7.29.17`           | MIT          | babel's modular runtime helpers; installed via `json-schema-to-ts`                                                                                                                                                                   | Retain; preserve supplied notices |
| `@hono/node-server@2.1.11`         | MIT          | Node.js Adapter for Hono; installed via `@modelcontextprotocol/sdk`                                                                                                                                                                  | Retain; preserve supplied notices |
| `@modelcontextprotocol/sdk@1.32.2` | MIT          | MCP stdio server, transports and protocol/schema support in mcp                                                                                                                                                                      | Retain; preserve supplied notices |
| `@opentelemetry/api@1.10.0`        | Apache-2.0   | Public API for OpenTelemetry; installed via `@anthropic-ai/sdk`                                                                                                                                                                      | Retain; preserve supplied notices |
| `@stablelib/base64@1.0.1`          | MIT          | Base64 encoding and decoding; installed via `standardwebhooks`                                                                                                                                                                       | Retain; preserve supplied notices |
| `@types/better-sqlite3@9.6.0`      | MIT          | Type declarations for the shipped SQLite API; installed via core and graph                                                                                                                                                           | Retain; preserve supplied notices |
| `@types/node@22.20.7`              | MIT          | Node.js type declarations used by shipped package declarations                                                                                                                                                                       | Retain; preserve supplied notices |
| `@vscode/tree-sitter-wasm@0.3.1`   | MIT          | Precompiled parser runtime and TypeScript, TSX, JavaScript and Python grammars in graph                                                                                                                                              | Retain; preserve supplied notices |
| `accepts@2.0.0`                    | MIT          | Higher-level content negotiation; installed via `express`                                                                                                                                                                            | Retain; preserve supplied notices |
| `ajv-formats@3.0.1`                | MIT          | Format validation for Ajv v7+; installed via `@modelcontextprotocol/sdk`                                                                                                                                                             | Retain; preserve supplied notices |
| `ajv@8.20.0`                       | MIT          | Another JSON Schema Validator; installed via `@modelcontextprotocol/sdk`, `ajv-formats`                                                                                                                                              | Retain; preserve supplied notices |
| `better-sqlite3@13.2.0`            | MIT          | Native SQLite connection, transactions and FTS5 for core evidence and graph stores                                                                                                                                                   | Retain; preserve supplied notices |
| `body-parser@2.4.0`                | MIT          | Node.js body parsing middleware; installed via `express`                                                                                                                                                                             | Retain; preserve supplied notices |
| `bytes@3.1.2`                      | MIT          | Utility to parse a string bytes to bytes and vice-versa; installed via `body-parser`, `raw-body`                                                                                                                                     | Retain; preserve supplied notices |
| `call-bind-apply-helpers@1.0.2`    | MIT          | Helper functions around Function call/apply/bind, for use in `call-bind`; installed via `call-bound`, `dunder-proto`, `get-intrinsic`                                                                                                | Retain; preserve supplied notices |
| `call-bound@1.0.4`                 | MIT          | Robust call-bound JavaScript intrinsics, using `call-bind` and `get-intrinsic`.; installed via `side-channel-map`, `side-channel-weakmap`                                                                                            | Retain; preserve supplied notices |
| `content-disposition@2.0.1`        | MIT          | Create and parse Content-Disposition header; installed via `express`                                                                                                                                                                 | Retain; preserve supplied notices |
| `content-type@1.0.5`               | MIT          | Create and parse HTTP Content-Type header; installed via `@modelcontextprotocol/sdk`                                                                                                                                                 | Retain; preserve supplied notices |
| `content-type@2.1.0`               | MIT          | Create and parse HTTP Content-Type header; installed via `body-parser`, `express`, `negotiator`, `type-is`                                                                                                                           | Retain; preserve supplied notices |
| `cookie-signature@1.2.2`           | MIT          | Sign and unsign cookies; installed via `express`                                                                                                                                                                                     | Retain; preserve supplied notices |
| `cookie@0.7.2`                     | MIT          | HTTP server cookie parsing and serialization; installed via `express`                                                                                                                                                                | Retain; preserve supplied notices |
| `cors@2.8.6`                       | MIT          | Node.js CORS middleware; installed via `@modelcontextprotocol/sdk`                                                                                                                                                                   | Retain; preserve supplied notices |
| `cross-spawn@7.1.2`                | MIT          | Cross platform child_process#spawn and child_process#spawnSync; installed via `@modelcontextprotocol/sdk`                                                                                                                            | Retain; preserve supplied notices |
| `debug@4.4.3`                      | MIT          | Lightweight debugging utility for Node.js and the browser; installed via `body-parser`, `express`, `express-rate-limit`, `finalhandler`, `router`, `send`                                                                            | Retain; preserve supplied notices |
| `depd@2.0.0`                       | MIT          | Deprecate all the things; installed via `express`, `http-errors`, `router`                                                                                                                                                           | Retain; preserve supplied notices |
| `dunder-proto@1.0.1`               | MIT          | If available, the `Object.prototype.__proto__` accessor and mutator, call-bound; installed via `get-proto`                                                                                                                           | Retain; preserve supplied notices |
| `ee-first@1.1.1`                   | MIT          | return the first event in a set of ee/event pairs; installed via `on-finished`                                                                                                                                                       | Retain; preserve supplied notices |
| `encodeurl@2.0.3`                  | MIT          | Encode a URL to a percent-encoded form, excluding already-encoded sequences; installed via `express`, `finalhandler`, `send`, `serve-static`                                                                                         | Retain; preserve supplied notices |
| `es-define-property@1.0.1`         | MIT          | `Object.defineProperty`, but not IE 8's broken one.; installed via `get-intrinsic`, `qs`                                                                                                                                             | Retain; preserve supplied notices |
| `es-errors@1.3.0`                  | MIT          | A simple cache for a few of the JS Error constructors.; installed via `call-bind-apply-helpers`, `dunder-proto`, `es-object-atoms`, `get-intrinsic`, `side-channel`, `side-channel-list`, `side-channel-map`, `side-channel-weakmap` | Retain; preserve supplied notices |
| `es-object-atoms@1.1.2`            | MIT          | ES Object-related atoms: Object, ToObject, RequireObjectCoercible; installed via `get-intrinsic`, `get-proto`                                                                                                                        | Retain; preserve supplied notices |
| `escape-html@1.0.3`                | MIT          | Escape string for use in HTML; installed via `express`, `finalhandler`, `send`, `serve-static`                                                                                                                                       | Retain; preserve supplied notices |
| `etag@1.8.1`                       | MIT          | Create simple HTTP ETags; installed via `express`, `send`                                                                                                                                                                            | Retain; preserve supplied notices |
| `eventsource-parser@3.1.1`         | MIT          | Streaming, source-agnostic EventSource/Server-Sent Events parser; installed via `@modelcontextprotocol/sdk`, `eventsource`                                                                                                           | Retain; preserve supplied notices |
| `eventsource@3.0.7`                | MIT          | WhatWG/W3C compliant EventSource client for Node.js and browsers; installed via `@modelcontextprotocol/sdk`                                                                                                                          | Retain; preserve supplied notices |
| `express-rate-limit@8.7.5`         | MIT          | Basic IP rate-limiting middleware for Express. Use to limit repeated requests to public APIs and/or endpoints such as password reset.; installed via `@modelcontextprotocol/sdk`                                                     | Retain; preserve supplied notices |
| `express@5.3.0`                    | MIT          | Fast, unopinionated, minimalist web framework; installed via `@modelcontextprotocol/sdk`, `express-rate-limit`                                                                                                                       | Retain; preserve supplied notices |
| `fast-deep-equal@3.1.3`            | MIT          | Fast deep equal; installed via `ajv`                                                                                                                                                                                                 | Retain; preserve supplied notices |
| `fast-sha256@1.3.0`                | Unlicense    | SHA-256, HMAC and PBKDF2 implementation with typed arrays for modern browsers and Node.js; installed via `standardwebhooks`                                                                                                          | Retain; preserve supplied notices |
| `fast-uri@3.1.9`                   | BSD-3-Clause | Dependency-free RFC 3986 URI toolbox; installed via `ajv`                                                                                                                                                                            | Retain; preserve supplied notices |
| `finalhandler@2.1.1`               | MIT          | Node.js final http responder; installed via `express`                                                                                                                                                                                | Retain; preserve supplied notices |
| `forwarded@0.2.0`                  | MIT          | Parse HTTP X-Forwarded-For header; installed via `proxy-addr`                                                                                                                                                                        | Retain; preserve supplied notices |
| `fresh@2.0.0`                      | MIT          | HTTP response freshness testing; installed via `express`, `send`                                                                                                                                                                     | Retain; preserve supplied notices |
| `function-bind@1.1.2`              | MIT          | Implementation of Function.prototype.bind; installed via `call-bind-apply-helpers`, `get-intrinsic`, `hasown`                                                                                                                        | Retain; preserve supplied notices |
| `get-intrinsic@1.3.0`              | MIT          | Get and robustly cache all JS language-level intrinsics at first require time; installed via `call-bound`, `side-channel-map`, `side-channel-weakmap`                                                                                | Retain; preserve supplied notices |
| `get-proto@1.0.1`                  | MIT          | Robustly get the [[Prototype]] of an object; installed via `get-intrinsic`                                                                                                                                                           | Retain; preserve supplied notices |
| `gopd@1.2.0`                       | MIT          | `Object.getOwnPropertyDescriptor`, but accounts for IE's broken implementation.; installed via `dunder-proto`, `get-intrinsic`                                                                                                       | Retain; preserve supplied notices |
| `has-symbols@1.1.0`                | MIT          | Determine if the JS environment has Symbol support. Supports spec, or shams.; installed via `get-intrinsic`                                                                                                                          | Retain; preserve supplied notices |
| `hasown@2.0.4`                     | MIT          | A robust, ES3 compatible, "has own property" predicate.; installed via `get-intrinsic`                                                                                                                                               | Retain; preserve supplied notices |
| `hono@4.13.23`                     | MIT          | Web framework built on Web Standards; installed via `@hono/node-server`, `@modelcontextprotocol/sdk`                                                                                                                                 | Retain; preserve supplied notices |
| `http-errors@2.0.1`                | MIT          | Create HTTP error objects; installed via `body-parser`, `express`, `raw-body`, `send`                                                                                                                                                | Retain; preserve supplied notices |
| `iconv-lite@0.7.3`                 | MIT          | Convert character encodings in pure javascript.; installed via `body-parser`, `raw-body`                                                                                                                                             | Retain; preserve supplied notices |
| `inherits@2.0.4`                   | ISC          | Browser-friendly inheritance fully compatible with standard node.js inherits(); installed via `http-errors`                                                                                                                          | Retain; preserve supplied notices |
| `ip-address@10.7.7`                | MIT          | A library for parsing IPv4 and IPv6 IP addresses in node and the browser.; installed via `express-rate-limit`                                                                                                                        | Retain; preserve supplied notices |
| `ipaddr.js@1.9.1`                  | MIT          | A library for manipulating IPv4 and IPv6 addresses in JavaScript.; installed via `proxy-addr`                                                                                                                                        | Retain; preserve supplied notices |
| `is-promise@4.0.0`                 | MIT          | Test whether an object looks like a promises-a+ promise; installed via `router`                                                                                                                                                      | Retain; preserve supplied notices |
| `isexe@2.0.0`                      | ISC          | Minimal module to check if a file is executable.; installed via `which`                                                                                                                                                              | Retain; preserve supplied notices |
| `jose@6.2.19`                      | MIT          | JWA, JWS, JWE, JWT, JWK, JWKS for Node.js, Browser, Cloudflare Workers, Deno, Bun, and other Web-interoperable runtimes; installed via `@modelcontextprotocol/sdk`                                                                   | Retain; preserve supplied notices |
| `json-schema-to-ts@3.1.1`          | MIT          | Infer typescript types from your JSON schemas!; installed via `@anthropic-ai/sdk`                                                                                                                                                    | Retain; preserve supplied notices |
| `json-schema-traverse@1.0.0`       | MIT          | Traverse JSON Schema passing each schema object to callback; installed via `ajv`                                                                                                                                                     | Retain; preserve supplied notices |
| `json-schema-typed@8.0.2`          | BSD-2-Clause | JSON Schema TypeScript definitions with complete inline documentation.; installed via `@modelcontextprotocol/sdk`                                                                                                                    | Retain; preserve supplied notices |
| `math-intrinsics@1.1.0`            | MIT          | ES Math-related intrinsics and helpers, robustly cached.; installed via `get-intrinsic`                                                                                                                                              | Retain; preserve supplied notices |
| `media-typer@1.1.1`                | MIT          | Simple RFC 6838 media type parser and formatter; installed via `type-is`                                                                                                                                                             | Retain; preserve supplied notices |
| `merge-descriptors@2.0.0`          | MIT          | Merge objects using their property descriptors; installed via `express`                                                                                                                                                              | Retain; preserve supplied notices |
| `mime-db@1.54.0`                   | MIT          | Media Type Database; installed via `mime-types`                                                                                                                                                                                      | Retain; preserve supplied notices |
| `mime-types@3.0.2`                 | MIT          | The ultimate javascript content-type utility.; installed via `accepts`, `express`, `send`, `type-is`                                                                                                                                 | Retain; preserve supplied notices |
| `ms@2.1.3`                         | MIT          | Tiny millisecond conversion utility; installed via `debug`, `send`                                                                                                                                                                   | Retain; preserve supplied notices |
| `negotiator@1.1.0`                 | MIT          | HTTP content negotiation; installed via `accepts`                                                                                                                                                                                    | Retain; preserve supplied notices |
| `node-addon-api@8.5.0`             | MIT          | Node.js API (Node-API); installed via `better-sqlite3`                                                                                                                                                                               | Retain; preserve supplied notices |
| `object-assign@4.1.1`              | MIT          | ES2015 `Object.assign()` ponyfill; installed via `cors`                                                                                                                                                                              | Retain; preserve supplied notices |
| `object-inspect@1.14.0`            | MIT          | string representations of objects in node and the browser; installed via `side-channel`, `side-channel-list`, `side-channel-map`, `side-channel-weakmap`                                                                             | Retain; preserve supplied notices |
| `on-finished@2.4.2`                | MIT          | Execute a callback when a request closes, finishes, or errors; installed via `body-parser`, `express`, `finalhandler`, `send`                                                                                                        | Retain; preserve supplied notices |
| `once@1.4.0`                       | ISC          | Run a function exactly one time; installed via `express`                                                                                                                                                                             | Retain; preserve supplied notices |
| `parseurl@1.3.3`                   | MIT          | parse a url with memoization; installed via `express`, `finalhandler`, `router`, `serve-static`                                                                                                                                      | Retain; preserve supplied notices |
| `path-key@3.1.1`                   | MIT          | Get the PATH environment variable key cross-platform; installed via `cross-spawn`                                                                                                                                                    | Retain; preserve supplied notices |
| `path-to-regexp@8.4.2`             | MIT          | Express style path to RegExp utility; installed via `router`                                                                                                                                                                         | Retain; preserve supplied notices |
| `pkce-challenge@5.0.2`             | MIT          | Generate or verify a Proof Key for Code Exchange (PKCE) challenge pair; installed via `@modelcontextprotocol/sdk`                                                                                                                    | Retain; preserve supplied notices |
| `proxy-addr@2.0.8`                 | MIT          | Determine address of proxied request; installed via `express`                                                                                                                                                                        | Retain; preserve supplied notices |
| `qs@6.17.1`                        | BSD-3-Clause | A querystring parser that supports nesting and arrays, with a depth limit; installed via `body-parser`, `express`                                                                                                                    | Retain; preserve supplied notices |
| `range-parser@1.3.0`               | MIT          | Range header field string parser; installed via `express`, `send`                                                                                                                                                                    | Retain; preserve supplied notices |
| `raw-body@3.0.2`                   | MIT          | Get and validate the raw body of a readable stream.; installed via `@modelcontextprotocol/sdk`, `body-parser`                                                                                                                        | Retain; preserve supplied notices |
| `require-from-string@2.0.2`        | MIT          | Require module from string; installed via `ajv`                                                                                                                                                                                      | Retain; preserve supplied notices |
| `router@2.3.0`                     | MIT          | Simple middleware-style router; installed via `express`                                                                                                                                                                              | Retain; preserve supplied notices |
| `safer-buffer@2.1.2`               | MIT          | Modern Buffer API polyfill without footguns; installed via `iconv-lite`                                                                                                                                                              | Retain; preserve supplied notices |
| `send@1.2.1`                       | MIT          | Better streaming static file server with Range and conditional-GET support; installed via `express`, `serve-static`                                                                                                                  | Retain; preserve supplied notices |
| `serve-static@2.2.1`               | MIT          | Serve static files; installed via `express`                                                                                                                                                                                          | Retain; preserve supplied notices |
| `setprototypeof@1.2.0`             | ISC          | A small polyfill for Object.setprototypeof; installed via `http-errors`                                                                                                                                                              | Retain; preserve supplied notices |
| `shebang-command@2.0.0`            | MIT          | Get the command from a shebang; installed via `cross-spawn`                                                                                                                                                                          | Retain; preserve supplied notices |
| `shebang-regex@3.0.0`              | MIT          | Regular expression for matching a shebang line; installed via `shebang-command`                                                                                                                                                      | Retain; preserve supplied notices |
| `side-channel-list@1.0.1`          | MIT          | Store information about any JS value in a side channel, using a linked list; installed via `side-channel`                                                                                                                            | Retain; preserve supplied notices |
| `side-channel-map@1.0.1`           | MIT          | Store information about any JS value in a side channel, using a Map; installed via `side-channel`, `side-channel-weakmap`                                                                                                            | Retain; preserve supplied notices |
| `side-channel-weakmap@1.0.2`       | MIT          | Store information about any JS value in a side channel. Uses WeakMap if available.; installed via `side-channel`                                                                                                                     | Retain; preserve supplied notices |
| `side-channel@1.1.1`               | MIT          | Store information about any JS value in a side channel. Uses WeakMap if available.; installed via `qs`                                                                                                                               | Retain; preserve supplied notices |
| `standardwebhooks@1.3.0`           | MIT          | Standard Webhooks for TypeScript; installed via `@anthropic-ai/sdk`                                                                                                                                                                  | Retain; preserve supplied notices |
| `statuses@2.0.2`                   | MIT          | HTTP status utility; installed via `express`, `finalhandler`, `http-errors`, `send`                                                                                                                                                  | Retain; preserve supplied notices |
| `toidentifier@1.0.1`               | MIT          | Convert a string of words to a JavaScript identifier; installed via `http-errors`                                                                                                                                                    | Retain; preserve supplied notices |
| `ts-algebra@2.0.0`                 | MIT          | Types on steroids 💊; installed via `json-schema-to-ts`                                                                                                                                                                              | Retain; preserve supplied notices |
| `type-is@2.1.0`                    | MIT          | Infer the content-type of a request.; installed via `body-parser`, `express`                                                                                                                                                         | Retain; preserve supplied notices |
| `typescript@6.0.3`                 | Apache-2.0   | Offline compiler imported by the bundled benchmark harness                                                                                                                                                                           | Retain; preserve supplied notices |
| `undici-types@6.21.0`              | MIT          | Fetch API type declarations; installed via `@types/node`                                                                                                                                                                             | Retain; preserve supplied notices |
| `unpipe@1.0.0`                     | MIT          | Unpipe a stream from all destinations; installed via `raw-body`                                                                                                                                                                      | Retain; preserve supplied notices |
| `vary@1.1.2`                       | MIT          | Manipulate the HTTP Vary header; installed via `cors`, `express`                                                                                                                                                                     | Retain; preserve supplied notices |
| `which@2.0.2`                      | ISC          | Like which(1) unix command. Find the first instance of an executable in the PATH.; installed via `cross-spawn`                                                                                                                       | Retain; preserve supplied notices |
| `wrappy@1.0.2`                     | ISC          | Callback wrapping utility; installed via `once`                                                                                                                                                                                      | Retain; preserve supplied notices |
| `zod-to-json-schema@3.25.2`        | ISC          | Converts Zod schemas to Json Schemas; installed via `@modelcontextprotocol/sdk`                                                                                                                                                      | Retain; preserve supplied notices |
| `zod@4.6.7`                        | MIT          | MCP tool input schemas and validation                                                                                                                                                                                                | Retain; preserve supplied notices |

## Embedded SQLite

SQLite `3.54.1` is compiled into `better-sqlite3@13.2.0` for local databases.
Its source id is `2026-10-16 14:45:20 555e07ef33f69a0957d24d8e555b702464a131d6f1607f4c3c1e4551e8e6ca76`, from `node_modules/better-sqlite3/deps/sqlite3/sqlite3.h`. Licence: public domain (the source author disclaims copyright). Decision: retain and preserve the supplied blessing.

Source: `node_modules/better-sqlite3/deps/sqlite3/sqlite3.h`.

```text
** 2001-09-15

The author disclaims copyright to this source code.  In place of
a legal notice, here is a blessing:

   May you do good and not evil.
   May you find forgiveness for yourself and forgive others.
   May you share freely, never taking more than you give.
```

## Tree-sitter distribution and grammar artifacts

Graph loads the CommonJS bindings and four grammars from the unchanged, exact-pinned `@vscode/tree-sitter-wasm@0.3.1` npm distribution. No grammar is copied into Cortex source or downloaded at install time. The dependency also ships the unused grammars listed below.

Licence decision for every artifact: retain under the distribution's declared MIT licence and its supplied Microsoft copyright/permission notice (reproduced in the legal texts). This is the licence evidence available locally for these distributable binaries; upstream source ranges are not asserted as exact versions or revisions.

`node_modules/@vscode/tree-sitter-wasm/cgmanifest.json` identifies Tree-sitter runtime `0.25.1` at `fc15f621334a262039ffaded5937e2844f88da61`, MIT. The grammar source ranges come from `node_modules/@vscode/tree-sitter-wasm/package.json`. Every artifact is pinned by distribution version, lockfile integrity and the SHA-256 below. The JavaScript binding `wasm/tree-sitter.js` has SHA-256 `874f4a37c4beddef04d8eb9a8dbd28a65b63111f2d2123a38fd3f5333ee046dd`.

| Artifact under wasm/          | Source metadata                         | Licence                                                                   | SHA-256                                                            | Use and decision                               |
| ----------------------------- | --------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------- |
| `tree-sitter-bash.wasm`       | `^0.25.0` (source range only)           | MIT (distribution)                                                        | `a14e9ed880b2c3f16cd00c796c38d237a3e9b028bdec5b4315c76976e67b01ca` | Retain in dependency payload; unused by Cortex |
| `tree-sitter-c-sharp.wasm`    | Pinned distribution 0.3.1               | MIT (distribution)                                                        | `d12d85996c25957b4c1b71e26db2d7cc8a294997b60642e9c2a3b031b2c66dd3` | Retain in dependency payload; unused by Cortex |
| `tree-sitter-cpp.wasm`        | Pinned distribution 0.3.1               | MIT (distribution)                                                        | `77a65bd42f43c2dcd69af40c12a6c32d6ed81d360c025e9feb28911f8339fd69` | Retain in dependency payload; unused by Cortex |
| `tree-sitter-css.wasm`        | `^0.25.0` (source range only)           | MIT (distribution)                                                        | `8a23977fe271357cce6f254ef88c9bebf3854602d8046605aef6a45c02135c59` | Retain in dependency payload; unused by Cortex |
| `tree-sitter-go.wasm`         | `^0.25.0` (source range only)           | MIT (distribution)                                                        | `9504573f352b20be7f2f1911754d710622aedc15afff16d5ed8fb5645681aee7` | Retain in dependency payload; unused by Cortex |
| `tree-sitter-ini.wasm`        | Pinned distribution 0.3.1               | Apache-2.0 (upstream justinmk/tree-sitter-ini); distribution declares MIT | `1e8cdf3027209100fa54a43d0faed69721ae1116428164c8ad6dcc496a9aa6af` | Retain in dependency payload; unused by Cortex |
| `tree-sitter-java.wasm`       | `^0.23.5` (source range only)           | MIT (distribution)                                                        | `4fdeac4ca6ca089f06c6f7e562abcac1733cd465728cc7031ebb73c2019122c4` | Retain in dependency payload; unused by Cortex |
| `tree-sitter-javascript.wasm` | `^0.25.0` (source range only)           | MIT (distribution)                                                        | `5fb488d0cabb4775a594bab85682de5ad6ce83c0d6ac997a9f82dd084d571240` | Retain: graph parsing                          |
| `tree-sitter-php.wasm`        | `0.24.2` (source range only)            | MIT (distribution)                                                        | `d4df6a6ff08c87c3ec4f9cbb785fe09998a0cb570e03f57d7b19b3acfb146aa7` | Retain in dependency payload; unused by Cortex |
| `tree-sitter-powershell.wasm` | Pinned distribution 0.3.1               | MIT (distribution)                                                        | `55526edd3545fb7e78ff88c39dd617d8b3c03a1d1a88209fffe5c64c7c7c8500` | Retain in dependency payload; unused by Cortex |
| `tree-sitter-python.wasm`     | `^0.25.0` (source range only)           | MIT (distribution)                                                        | `16108b50df4ee9a30168794252ab55e7c93bfc5765d7fa0aa3e335752c515f47` | Retain: graph parsing                          |
| `tree-sitter-regex.wasm`      | `^0.25.0` (source range only)           | MIT (distribution)                                                        | `e63c28e3a023614e14f2086b0d818e190239ebe5b2fcce7e64a9940091d83a79` | Retain in dependency payload; unused by Cortex |
| `tree-sitter-ruby.wasm`       | `^0.23.1` (source range only)           | MIT (distribution)                                                        | `09a96427d7c72f0613ed470cd9812223fc4a91d6a9c025c0235cc6bd59ff96f4` | Retain in dependency payload; unused by Cortex |
| `tree-sitter-rust.wasm`       | Pinned distribution 0.3.1               | MIT (distribution)                                                        | `0dac14947cb04d94466e3df659f80a4e264c216a60b3eda175eae4cf12ed7a8d` | Retain in dependency payload; unused by Cortex |
| `tree-sitter-tsx.wasm`        | `^0.23.2` (source range only)           | MIT (distribution)                                                        | `79e5da75ea62855a0cd67177685f0164eac87d5f630b3cbe1e0a099751ad30f8` | Retain: graph parsing                          |
| `tree-sitter-typescript.wasm` | `^0.23.2` (source range only)           | MIT (distribution)                                                        | `778025db5a8be0e70f8ccc3671e486dfeddd048c25d9e8a70c26de2e1bf6f97d` | Retain: graph parsing                          |
| `tree-sitter.wasm`            | Runtime 0.25.1; cgmanifest commit below | MIT (distribution)                                                        | `3a31af706ffdf4a7116b064cdd4988df6791823298615009fc5b6bccbd42909b` | Retain: parser runtime                         |

### Upstream licences for the four loaded grammars

The distributor's Microsoft MIT notice is accompanied by these upstream
LICENSE references and inline upstream copyright lines. The links include the MIT terms. Both
TypeScript and TSX use the tree-sitter-typescript project. The links use the
lower-bound release tags from the distributor's declared source ranges; they do
not assert the exact source revision used to build these WASM binaries. The
artifact hashes and pinned distribution remain the binary identities. These
copyright lines were checked against the linked release LICENSE files.

| Loaded grammar | Upstream project and LICENSE                                                                                         | Upstream copyright               |
| -------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `typescript`   | [tree-sitter-typescript v0.23.2 LICENSE](https://github.com/tree-sitter/tree-sitter-typescript/blob/v0.23.2/LICENSE) | Copyright (c) 2017 Max Brunsfeld |
| `tsx`          | [tree-sitter-typescript v0.23.2 LICENSE](https://github.com/tree-sitter/tree-sitter-typescript/blob/v0.23.2/LICENSE) | Copyright (c) 2017 Max Brunsfeld |
| `javascript`   | [tree-sitter-javascript v0.25.0 LICENSE](https://github.com/tree-sitter/tree-sitter-javascript/blob/v0.25.0/LICENSE) | Copyright (c) 2014 Max Brunsfeld |
| `python`       | [tree-sitter-python v0.25.0 LICENSE](https://github.com/tree-sitter/tree-sitter-python/blob/v0.25.0/LICENSE)         | Copyright (c) 2016 Max Brunsfeld |

## Embedded SDK and check-tool material

| Material and pin                                                                                               | Licence                                           | Use                                            | Decision                                                                                          |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Anthropic SDK historical contributions, SDK 1.17.0                                                             | MIT                                               | Pre-Apache contributions; supplied LICENSE-MIT | Retain; reproduce LICENSE and LICENSE-MIT in bench notices                                        |
| neoqs vendored in SDK 1.17.0; licence SHA-256 d8c77eaffed7f1f874b97f66ee47a557ae24fd59bae8ae14f9b1b84f26a94d2f | BSD-3-Clause                                      | Query-string encoding                          | Retain; reproduce embedded copyright and terms in bench notices                                   |
| standardwebhooks@1.3.0                                                                                         | MIT (installed package.json)                      | SDK webhook signature support                  | Retain; preserve author metadata and standard MIT permission text; no standalone licence supplied |
| typescript@6.0.3                                                                                               | Apache-2.0 plus supplied ThirdPartyNoticeText.txt | Offline coding-task check compiler             | Retain; full licence and third-party notices in bench notices                                     |

## Cortex and fixture terms

Cortex workspace packages are first-party code at version `0.0.0`, revision `5518959e6339d078322254ad9c9ab0a529b661e1`, under the repository's Apache-2.0 licence. Workspace links stay first-party; their third-party runtime closures are included here.

The fixture repositories are synthetic Cortex test material, recorded in this repository's history, rather than downloads of similarly named npm or Python projects. Fixture code, sample data, documentation, logs, changelogs, expected outputs, checks and reference fixes are covered by Apache-2.0 unless an embedded manifest explicitly declares MIT. Those MIT declarations are retained below. Names, example URLs and tool-output formats do not add dependencies.

### @singhharsh1708/cortex-core

| Path within package                            | Git object at audited revision             | Licence    | Use                                                       | Decision                    |
| ---------------------------------------------- | ------------------------------------------ | ---------- | --------------------------------------------------------- | --------------------------- |
| `src/compressors/fixtures/large-diff.txt`      | `2d6867513092ebf6ed90ed3286d6bab1ce619f25` | Apache-2.0 | Synthetic unified diff; compressor hunk/omission tests    | Retain; first-party fixture |
| `src/compressors/fixtures/node-stack.txt`      | `0f67076974d0cd679b90f5820842c12b59348675` | Apache-2.0 | Synthetic Node recursion stack; repeated-frame folding    | Retain; first-party fixture |
| `src/compressors/fixtures/npm-install.log.txt` | `e233824b26b4e7a69f982bcf2194627aa442fcd7` | Apache-2.0 | Synthetic npm install log; timestamp and noise folding    | Retain; first-party fixture |
| `src/compressors/fixtures/pytest.txt`          | `ebe6c12626c946af34c9690d25b51484b81fbde9` | Apache-2.0 | Synthetic pytest output; passing/failing test compression | Retain; first-party fixture |
| `src/compressors/fixtures/python-stack.txt`    | `336be0a01d48a3a535ca2e06b6238550d879f219` | Apache-2.0 | Synthetic Python recursion stack; repeated-frame folding  | Retain; first-party fixture |
| `src/compressors/fixtures/vitest.txt`          | `35e0641d88ef06c4fbfddc32f30ff7a3d3074a8f` | Apache-2.0 | Synthetic Vitest output; passing/failing test compression | Retain; first-party fixture |
| `src/compressors/fixtures/worker-retry.txt`    | `ec03f22a17dbd834345f3a399351849e9679e76f` | Apache-2.0 | Synthetic retry log; duplicate and timestamp folding      | Retain; first-party fixture |
| `src/fixtures/schema-v1.sql`                   | `33dd891a666ad73bc3d84512c5f6cd16875e29a8` | Apache-2.0 | Cortex schema v1; database migration coverage             | Retain; first-party fixture |
| `src/fixtures/schema-v4.sql`                   | `ab1e0bd1568969fa0849875720b982322fc9aee1` | Apache-2.0 | Cortex schema v4; project memory/link migration coverage  | Retain; first-party fixture |

No external reference-project source or checkout is included. Reference solutions and the fake LSP server are Cortex-owned.

### @singhharsh1708/cortex-cli

| Path within package         | Git object at audited revision             | Licence    | Use                                                                               | Decision                    |
| --------------------------- | ------------------------------------------ | ---------- | --------------------------------------------------------------------------------- | --------------------------- |
| `test-fixtures/claude-code` | `b8a1fed79e281a228431e7bf5da78dcf8ee4c325` | Apache-2.0 | Six synthetic hook/configuration JSON files; setup, merge, removal and hook tests | Retain; first-party fixture |

No external reference-project source or checkout is included. Reference solutions and the fake LSP server are Cortex-owned.

### @singhharsh1708/cortex-mcp

No standalone fixture or reference-project directory. Inline test data is Cortex-owned Apache-2.0 material.

No external reference-project source or checkout is included. Reference solutions and the fake LSP server are Cortex-owned.

### @singhharsh1708/cortex-graph

| Path within package                 | Git object at audited revision             | Licence    | Use                                                                                    | Decision                    |
| ----------------------------------- | ------------------------------------------ | ---------- | -------------------------------------------------------------------------------------- | --------------------------- |
| `test-fixtures/repo`                | `6e71c8ee9b88d56a0d5bb21e12e5a7626a499a21` | Apache-2.0 | Seven synthetic TS, TSX, JS and Python source files; graph extraction and import tests | Retain; first-party fixture |
| `test-fixtures/expected.json`       | `2bee432050548795cb4186b33742b87f47e74f68` | Apache-2.0 | Hand-checked graph inventory; exact regression expectations                            | Retain; first-party fixture |
| `test-fixtures/fake-lsp-server.mjs` | `ed54d4accb24eedc53035562cfa0d929e008461c` | Apache-2.0 | Scripted local JSON-RPC peer; LSP protocol and lifecycle tests                         | Retain; first-party fixture |
| `test-fixtures/README.md`           | `d590753eb1425f863f2e3d7923c1c226d984f103` | Apache-2.0 | Fixture relationship and position notes                                                | Retain; first-party fixture |

No external reference-project source or checkout is included. Reference solutions and the fake LSP server are Cortex-owned.

### @singhharsh1708/cortex-bench

| Path within package                   | Git object at audited revision             | Licence    | Use                                                                                                                                                    | Decision                    |
| ------------------------------------- | ------------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| `tasks/coding/csv-quoted-fields`      | `f68804c7ad34b38aa14401cf7ec2a87800036087` | MIT        | tabula@0.9.3; synthetic coding repository, hidden check and reference solution; derived solution retains MIT attribution; check is Apache-2.0          | Retain; first-party fixture |
| `tasks/coding/flag-rollout`           | `34358a716f4feb7f7001655e49e8a61290679f01` | MIT        | @flagpole/node@1.12.0; synthetic coding repository, hidden check and reference solution; derived solution retains MIT attribution; check is Apache-2.0 | Retain; first-party fixture |
| `tasks/coding/inventory-reservations` | `daebf21bef834878673f4530d72f72f80b8727a2` | Apache-2.0 | stockroom@1.7.2; synthetic coding repository, hidden check and reference solution                                                                      | Retain; first-party fixture |
| `tasks/coding/invoice-tax`            | `ca6116091a7e7d25adfbbbdedec74a3ae6f77c8d` | MIT        | ledgerline@2.4.1; synthetic coding repository, hidden check and reference solution; derived solution retains MIT attribution; check is Apache-2.0      | Retain; first-party fixture |
| `tasks/coding/markdown-toc`           | `f241329a0e7b21d4730418ad728561584fb67767` | Apache-2.0 | docbuild@3.0.4; synthetic coding repository, hidden check and reference solution                                                                       | Retain; first-party fixture |
| `tasks/coding/order-pagination`       | `a99b252fdf35eaafb4b30274b254903c50c78d89` | Apache-2.0 | orderdesk-api@0.18.0; synthetic coding repository, hidden check and reference solution                                                                 | Retain; first-party fixture |
| `tasks/coding/rate-limit-refill`      | `7b127345918fe7fee9b9e063b3a69bc7675e9fd5` | Apache-2.0 | gatekeeper@0.22.1; synthetic coding repository, hidden check and reference solution                                                                    | Retain; first-party fixture |
| `tasks/coding/retry-backoff`          | `841676f200edb22448c53517855345e07d401487` | Apache-2.0 | fetchkit@3.2.0; synthetic coding repository, hidden check and reference solution                                                                       | Retain; first-party fixture |
| `tasks/coding/settings-merge`         | `f2117e9f6ee3cfb86a2696a50e9f109579dde244` | Apache-2.0 | settler@2.1.0; synthetic coding repository, hidden check and reference solution                                                                        | Retain; first-party fixture |
| `tasks/coding/slug-accents`           | `57c28908b2381c89146ffab6441054680d86a5bd` | Apache-2.0 | quill@0.14.0; synthetic coding repository, hidden check and reference solution                                                                         | Retain; first-party fixture |
| `tasks/coding/ts-harness.mjs`         | `55a417eee0433257fc8de5f6132c532be895497a` | Apache-2.0 | Cortex-owned offline TypeScript transpilation/check harness                                                                                            | Retain; first-party fixture |
| `tasks/dry-run/copy-note`             | `e935a071941f1135f6520e36595bae46626e04e2` | Apache-2.0 | Synthetic task prompt, fixture data/logs and expected answer                                                                                           | Retain; first-party fixture |
| `tasks/dry-run/incident-summary`      | `2eea12120635369297fbf6439aeeb4aaa2c24eb8` | Apache-2.0 | Synthetic task prompt, fixture data/logs and expected answer                                                                                           | Retain; first-party fixture |
| `tasks/dry-run/incident-trace`        | `4c190e3199c9d9d00e8c3e902d07cd8eb0b0c7c3` | Apache-2.0 | Task manifest reuses ../incident-summary/fixture; exercises omitted-log recovery                                                                       | Retain; first-party fixture |
| `tasks/dry-run/max-integer`           | `146c55a49f4fe3f380ed42438f66365b31c8d954` | Apache-2.0 | Synthetic task prompt, fixture data/logs and expected answer                                                                                           | Retain; first-party fixture |
| `tasks/dry-run/sort-lines`            | `78397c2fa9d9ac846967e5b30b182345b95c9950` | Apache-2.0 | Synthetic task prompt, fixture data/logs and expected answer                                                                                           | Retain; first-party fixture |
| `tasks/dry-run/sum-integers`          | `cd68d066d0ad675f0349cb67d527e466d7dfb7b0` | Apache-2.0 | Synthetic task prompt, fixture data/logs and expected answer                                                                                           | Retain; first-party fixture |
| `tasks/dry-run/unique-lines`          | `a895f9147b30b18394ab6ce37deac368e940a3b7` | Apache-2.0 | Synthetic task prompt, fixture data/logs and expected answer                                                                                           | Retain; first-party fixture |
| `tasks/dry-run/check-answer.mjs`      | `2d6c36188b1ca63c62710d94ab2c56561f56b53d` | Apache-2.0 | Cortex-owned exact-answer checker                                                                                                                      | Retain; first-party fixture |

The Git object for each coding task pins its complete fixture, manifest, check and solution. In `csv-quoted-fields`, `flag-rollout` and `invoice-tax`, the embedded fixture manifest declares MIT; the MIT permission text in the bench notices accompanies those fixtures and their derived reference fixes. `retry-backoff` explicitly declares Apache-2.0. The remaining task fixtures inherit the repository Apache-2.0 licence; their missing nested licence fields do not denote external unlicensed projects.

No external reference-project source or checkout is included. Reference solutions and the fake LSP server are Cortex-owned.

## Supplied third-party legal texts

The blocks preserve the installed copyright, permission, conditions and disclaimers; line endings are normalized to LF and trailing whitespace is removed. Identical copies for the same name/version are reproduced once. Licence evidence paths are relative to the audited monorepo root, including nested npm installs.

### @types/better-sqlite3@9.6.0

Installed at `node_modules/@types/better-sqlite3`. Declared licence: MIT.

Source: `node_modules/@types/better-sqlite3/LICENSE`.

```text
    MIT License

    Copyright (c) Microsoft Corporation.

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE
```

### @types/node@22.20.7

Installed at `node_modules/@types/node`. Declared licence: MIT.

Source: `node_modules/@types/node/LICENSE`.

```text
    MIT License

    Copyright (c) Microsoft Corporation.

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE
```

### undici-types@6.21.0

Installed at `node_modules/undici-types`. Declared licence: MIT.

Source: `node_modules/undici-types/LICENSE`.

```text
MIT License

Copyright (c) Matteo Collina and Undici contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Build-only dependencies

Other development-only transitive packages are not runtime or copied fixture dependencies and are not shipped in Cortex package payloads. The following tooling declarations are retained for local build, lint, format, types and mocked/offline tests. TypeScript is additionally covered above because the shipped task checks load it. The type packages required by shipped declarations are covered in the runtime inventory and legal texts above.

| Installed tool             | Licence from installed package.json | Evidence                                 |
| -------------------------- | ----------------------------------- | ---------------------------------------- |
| `@eslint/js@10.0.1`        | MIT                                 | `node_modules/@eslint/js/LICENSE`        |
| `eslint@10.16.0`           | MIT                                 | `node_modules/eslint/LICENSE`            |
| `prettier@3.10.2`          | MIT                                 | `node_modules/prettier/LICENSE`          |
| `typescript@6.0.3`         | Apache-2.0                          | `node_modules/typescript/LICENSE.txt`    |
| `typescript-eslint@8.74.0` | MIT                                 | `node_modules/typescript-eslint/LICENSE` |
| `vitest@5.1.2`             | MIT                                 | `node_modules/vitest/LICENSE.md`         |

## External tools and reference material

Node.js and Python are user-provided executables, not redistributed by these packages. The optional graph LSP bridge invokes a user-installed language server over stdio; Cortex installs or bundles none, so no language-server version is pinned here. The reviewed fixtures use the Cortex fake LSP server; real-server tests are optional. Claude Code, example MCP servers and URLs in CLI test JSON are integration/configuration examples, not bundled code or dependencies. Benchmark prices are factual data attributed in the source/README to the documentation read on 2026-12-04, not a copied reference implementation. No external reference project is vendored or used as a bundled fixture.

## Maintaining this audit

See [the offline attribution workflow](docs/attribution-audit.md). All current items have a retain, first-party or external/not-distributed decision; there are no unresolved licence decisions. A change to a runtime lock entry, embedded payload or fixture requires revisiting its pin, licence evidence, use and notice obligations.
