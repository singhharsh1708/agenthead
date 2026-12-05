---
title: Attribution audit
nav_order: 25
---

# Offline source and attribution audit

The [root inventory](https://github.com/singhharsh1708/agenthead/blob/main/THIRD_PARTY_NOTICES.md) records the licence, exact
installed version or Git object, use and decision for the runtime dependency
closure, embedded code, grammar binaries, fixtures and reference solutions.
Each workspace ships a self-contained `THIRD_PARTY_NOTICES.md`, selected through
its package.json `files` allowlist. Those files include copyright notices and
full legal texts, including the repository's Apache-2.0 licence.

## Updating the inventory

1. Read the root and all six workspace manifests and the shared
   `package-lock.json`. Traverse dependencies, optional dependencies and installed
   peers from each workspace, following workspace links and nested `node_modules`
   resolution. Include the entire runtime closure even when AgentHead uses only a
   subset of an SDK's exports. Build-only dependencies are separate; the bundled
   benchmark harness declares its TypeScript compiler as a runtime dependency.
2. Match each lock entry's exact name/version and licence to the installed
   `package.json`. Read its LICENSE, LICENCE, COPYING and NOTICE files, including
   embedded subdirectories. Preserve all applicable texts, rather than copying
   only an SPDX identifier. Record package paths so nested versions remain
   distinguishable. Keep the lockfile's resolved tarball and integrity as the
   distribution pin; a manifest range alone is insufficient.
3. Inspect embedded payloads. For `better-sqlite3`, read the SQLite version,
   source id and public-domain statement in `deps/sqlite3/sqlite3.h`. For the
   Anthropic SDK, include `LICENSE-MIT` and `src/internal/qs/LICENSE.md` as well
   as `LICENSE`. For the TypeScript check compiler, include both `LICENSE.txt`
   and `ThirdPartyNoticeText.txt`.
4. For the Tree-sitter distribution, read `package.json`, `LICENSE` and
   `cgmanifest.json`; hash every shipped WASM file and `wasm/tree-sitter.js`
   with SHA-256. Distinguish the four loaded grammars from the other grammar
   binaries shipped inside the dependency. The exact distribution and hashes pin
   the artifacts. Grammar source dependency ranges do not establish exact source
   commits. The current retain decision uses the distributor's supplied MIT grant;
   do not invent upstream revisions or copyright statements. The four loaded
   grammars also link their upstream LICENSE files in each affected notice.
5. Inventory each fixture directory and any reference project or solution.
   Record a full Git revision and its tree/blob object. Inspect nested manifests
   and Git history before treating a project name as an external package. Preserve
   explicit fixture licence declarations; otherwise AgentHead-owned fixtures inherit
   the repository licence. Include sample data, logs, documentation and hidden
   check/reference files in the decision. Example server names, URLs and output
   formats are data, not extra dependencies.
6. Give every item an explicit decision with its evidence. The installed
   `standardwebhooks@1.3.0` declares MIT but omits a standalone licence file;
   the current notices preserve its declared author and the standard MIT
   permission/disclaimer, explicitly identifying the template rather than
   claiming it is a recovered upstream file. Do not infer an absent copyright
   holder or year. If local evidence cannot identify a licence, the item cannot
   receive a retain decision; resolve its evidence or remove it before reporting
   the audit complete.
7. Update the root inventory and each affected package's complete runtime
   closure and legal texts. Keep its notice in the `files` allowlist. Do not
   require a recipient of an individual package to access the repository root or
   the network to read the notices.

## Verification

Use installed tools and local evidence; no package install, online licence lookup
or real model call is needed for this audit.

The CI drift gate runs `npm ls --omit=dev --all --json --long` offline and compares
the exact runtime name/version and licence sets with the root and each workspace's
runtime inventory. It hashes every bundled WASM and the JavaScript binding and
checks the affected notices, including upstream LICENSE references. Additions,
removals, version/licence changes and hash changes fail the gate. A dependency
update requires a reviewed notice update; the script never rewrites the audit.
Missing optional peers represented by empty npm entries are ignored; invalid or
missing required dependencies fail through npm. No remote licences are fetched.

Run the repository gates:

```sh
npm run check:notices
npm run lint
npm run format:check
npm run typecheck
npm test
npm run build
```

Also inspect `npm pack --dry-run --json --ignore-scripts` for each workspace to
confirm its notice is in the file list. Set npm's cache to a writable temporary
directory if needed. A dry run does not publish a package or download anything.
Review manifest and lockfile changes alongside the inventory, including the
benchmark compiler runtime declaration. Check fixture Git objects and grammar
hashes after editing so notice work cannot silently change benchmark inputs.
