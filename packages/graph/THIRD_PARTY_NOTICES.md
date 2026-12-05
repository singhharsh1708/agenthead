# Third-party notices — @agenthead/graph

Offline audit: 2026-12-05, AgentHead revision `5518959e6339d078322254ad9c9ab0a529b661e1`. These notices accompany this package and its complete third-party runtime dependency closure. Exact versions are from the shared root package-lock.json and were matched to installed package metadata and supplied legal files. Dependencies remain separately installed npm packages; these notices also preserve the applicable terms for redistributed copies.

## AgentHead and fixture terms

AgentHead workspace packages are first-party code at version `0.0.0`, revision `5518959e6339d078322254ad9c9ab0a529b661e1`, under the repository's Apache-2.0 licence. Workspace links stay first-party; their third-party runtime closures are included here.

The fixture repositories are synthetic AgentHead test material, recorded in this repository's history, rather than downloads of similarly named npm or Python projects. Fixture code, sample data, documentation, logs, changelogs, expected outputs, checks and reference fixes are covered by Apache-2.0 unless an embedded manifest explicitly declares MIT. Those MIT declarations are retained below. Names, example URLs and tool-output formats do not add dependencies.

## Runtime inventory

| Locked component                 | Licence | Use                                                                                     | Decision                          |
| -------------------------------- | ------- | --------------------------------------------------------------------------------------- | --------------------------------- |
| `@types/better-sqlite3@9.6.0`    | MIT     | Type declarations for the shipped SQLite API; installed via core and graph              | Retain; preserve supplied notices |
| `@types/node@22.20.7`            | MIT     | Node.js type declarations used by shipped package declarations                          | Retain; preserve supplied notices |
| `@vscode/tree-sitter-wasm@0.3.1` | MIT     | Precompiled parser runtime and TypeScript, TSX, JavaScript and Python grammars in graph | Retain; preserve supplied notices |
| `better-sqlite3@13.2.0`          | MIT     | Native SQLite connection, transactions and FTS5 for core evidence and graph stores      | Retain; preserve supplied notices |
| `node-addon-api@8.5.0`           | MIT     | Node.js API (Node-API); installed via `better-sqlite3`                                  | Retain; preserve supplied notices |
| `undici-types@6.21.0`            | MIT     | Fetch API type declarations; installed via `@types/node`                                | Retain; preserve supplied notices |

## Fixtures and reference projects

| Path within package                 | Git object at audited revision             | Licence    | Use                                                                                    | Decision                    |
| ----------------------------------- | ------------------------------------------ | ---------- | -------------------------------------------------------------------------------------- | --------------------------- |
| `test-fixtures/repo`                | `6e71c8ee9b88d56a0d5bb21e12e5a7626a499a21` | Apache-2.0 | Seven synthetic TS, TSX, JS and Python source files; graph extraction and import tests | Retain; first-party fixture |
| `test-fixtures/expected.json`       | `2bee432050548795cb4186b33742b87f47e74f68` | Apache-2.0 | Hand-checked graph inventory; exact regression expectations                            | Retain; first-party fixture |
| `test-fixtures/fake-lsp-server.mjs` | `ed54d4accb24eedc53035562cfa0d929e008461c` | Apache-2.0 | Scripted local JSON-RPC peer; LSP protocol and lifecycle tests                         | Retain; first-party fixture |
| `test-fixtures/README.md`           | `d590753eb1425f863f2e3d7923c1c226d984f103` | Apache-2.0 | Fixture relationship and position notes                                                | Retain; first-party fixture |

No external reference-project source or checkout is included. Reference solutions and the fake LSP server are AgentHead-owned.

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

Graph loads the CommonJS bindings and four grammars from the unchanged, exact-pinned `@vscode/tree-sitter-wasm@0.3.1` npm distribution. No grammar is copied into AgentHead source or downloaded at install time. The dependency also ships the unused grammars listed below.

Licence decision for every artifact: retain under the distribution's declared MIT licence and its supplied Microsoft copyright/permission notice (reproduced in the legal texts). This is the licence evidence available locally for these distributable binaries; upstream source ranges are not asserted as exact versions or revisions.

`node_modules/@vscode/tree-sitter-wasm/cgmanifest.json` identifies Tree-sitter runtime `0.25.1` at `fc15f621334a262039ffaded5937e2844f88da61`, MIT. The grammar source ranges come from `node_modules/@vscode/tree-sitter-wasm/package.json`. Every artifact is pinned by distribution version, lockfile integrity and the SHA-256 below. The JavaScript binding `wasm/tree-sitter.js` has SHA-256 `874f4a37c4beddef04d8eb9a8dbd28a65b63111f2d2123a38fd3f5333ee046dd`.

| Artifact under wasm/          | Source metadata                         | Licence                                                                   | SHA-256                                                            | Use and decision                                  |
| ----------------------------- | --------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------- |
| `tree-sitter-bash.wasm`       | `^0.25.0` (source range only)           | MIT (distribution)                                                        | `a14e9ed880b2c3f16cd00c796c38d237a3e9b028bdec5b4315c76976e67b01ca` | Retain in dependency payload; unused by AgentHead |
| `tree-sitter-c-sharp.wasm`    | Pinned distribution 0.3.1               | MIT (distribution)                                                        | `d12d85996c25957b4c1b71e26db2d7cc8a294997b60642e9c2a3b031b2c66dd3` | Retain in dependency payload; unused by AgentHead |
| `tree-sitter-cpp.wasm`        | Pinned distribution 0.3.1               | MIT (distribution)                                                        | `77a65bd42f43c2dcd69af40c12a6c32d6ed81d360c025e9feb28911f8339fd69` | Retain in dependency payload; unused by AgentHead |
| `tree-sitter-css.wasm`        | `^0.25.0` (source range only)           | MIT (distribution)                                                        | `8a23977fe271357cce6f254ef88c9bebf3854602d8046605aef6a45c02135c59` | Retain in dependency payload; unused by AgentHead |
| `tree-sitter-go.wasm`         | `^0.25.0` (source range only)           | MIT (distribution)                                                        | `9504573f352b20be7f2f1911754d710622aedc15afff16d5ed8fb5645681aee7` | Retain in dependency payload; unused by AgentHead |
| `tree-sitter-ini.wasm`        | Pinned distribution 0.3.1               | Apache-2.0 (upstream justinmk/tree-sitter-ini); distribution declares MIT | `1e8cdf3027209100fa54a43d0faed69721ae1116428164c8ad6dcc496a9aa6af` | Retain in dependency payload; unused by AgentHead |
| `tree-sitter-java.wasm`       | `^0.23.5` (source range only)           | MIT (distribution)                                                        | `4fdeac4ca6ca089f06c6f7e562abcac1733cd465728cc7031ebb73c2019122c4` | Retain in dependency payload; unused by AgentHead |
| `tree-sitter-javascript.wasm` | `^0.25.0` (source range only)           | MIT (distribution)                                                        | `5fb488d0cabb4775a594bab85682de5ad6ce83c0d6ac997a9f82dd084d571240` | Retain: graph parsing                             |
| `tree-sitter-php.wasm`        | `0.24.2` (source range only)            | MIT (distribution)                                                        | `d4df6a6ff08c87c3ec4f9cbb785fe09998a0cb570e03f57d7b19b3acfb146aa7` | Retain in dependency payload; unused by AgentHead |
| `tree-sitter-powershell.wasm` | Pinned distribution 0.3.1               | MIT (distribution)                                                        | `55526edd3545fb7e78ff88c39dd617d8b3c03a1d1a88209fffe5c64c7c7c8500` | Retain in dependency payload; unused by AgentHead |
| `tree-sitter-python.wasm`     | `^0.25.0` (source range only)           | MIT (distribution)                                                        | `16108b50df4ee9a30168794252ab55e7c93bfc5765d7fa0aa3e335752c515f47` | Retain: graph parsing                             |
| `tree-sitter-regex.wasm`      | `^0.25.0` (source range only)           | MIT (distribution)                                                        | `e63c28e3a023614e14f2086b0d818e190239ebe5b2fcce7e64a9940091d83a79` | Retain in dependency payload; unused by AgentHead |
| `tree-sitter-ruby.wasm`       | `^0.23.1` (source range only)           | MIT (distribution)                                                        | `09a96427d7c72f0613ed470cd9812223fc4a91d6a9c025c0235cc6bd59ff96f4` | Retain in dependency payload; unused by AgentHead |
| `tree-sitter-rust.wasm`       | Pinned distribution 0.3.1               | MIT (distribution)                                                        | `0dac14947cb04d94466e3df659f80a4e264c216a60b3eda175eae4cf12ed7a8d` | Retain in dependency payload; unused by AgentHead |
| `tree-sitter-tsx.wasm`        | `^0.23.2` (source range only)           | MIT (distribution)                                                        | `79e5da75ea62855a0cd67177685f0164eac87d5f630b3cbe1e0a099751ad30f8` | Retain: graph parsing                             |
| `tree-sitter-typescript.wasm` | `^0.23.2` (source range only)           | MIT (distribution)                                                        | `778025db5a8be0e70f8ccc3671e486dfeddd048c25d9e8a70c26de2e1bf6f97d` | Retain: graph parsing                             |
| `tree-sitter.wasm`            | Runtime 0.25.1; cgmanifest commit below | MIT (distribution)                                                        | `3a31af706ffdf4a7116b064cdd4988df6791823298615009fc5b6bccbd42909b` | Retain: parser runtime                            |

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

### @vscode/tree-sitter-wasm@0.3.1

Installed at `node_modules/@vscode/tree-sitter-wasm`. Declared licence: MIT.

Source: `node_modules/@vscode/tree-sitter-wasm/LICENSE`.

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

### better-sqlite3@13.2.0

Installed at `node_modules/better-sqlite3`. Declared licence: MIT.

Source: `node_modules/better-sqlite3/LICENSE`.

```text
The MIT License (MIT)

Copyright (c) 2017 Joshua Wise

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

### node-addon-api@8.5.0

Installed at `node_modules/node-addon-api`. Declared licence: MIT.

Source: `node_modules/node-addon-api/LICENSE.md`.

```text
The MIT License (MIT)

Copyright (c) 2017 [Node.js API collaborators](https://github.com/nodejs/node-addon-api#collaborators)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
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

## AgentHead Apache-2.0 licence

Source: `LICENSE`.

```text
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   APPENDIX: How to apply the Apache License to your work.

      To apply the Apache License to your work, attach the following
      boilerplate notice, with the fields enclosed by brackets "[]"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. We also recommend that a
      file or class name and description of purpose be included on the
      same "printed page" as the copyright notice for easier
      identification within third-party archives.

   Copyright [yyyy] [name of copyright owner]

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
```
