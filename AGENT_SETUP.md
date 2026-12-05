# Set up AgentHead

1. Use Node 22 or newer. AgentHead needs no API keys. Ask the user before
   installing anything globally; prefer a project-local install.
2. Download all five `agenthead-*-0.1.0.tgz` files and `SHA256SUMS` from the
   [v0.1.0 release](https://github.com/singhharsh1708/agenthead/releases/tag/v0.1.0).
   Run `shasum -a 256 -c SHA256SUMS` in that directory. From the user's project,
   install the five tarballs together:

   ```sh
   npm install /absolute/path/to/artifacts/agenthead-{core,graph,conductor,cli,mcp}-0.1.0.tgz
   ```

   Expand the five filenames explicitly in PowerShell or cmd: they do not
   support this brace expansion. To build from source, clone this repository,
   run `npm ci`, then:

   ```sh
   mkdir -p artifacts
   npm pack --workspace packages/core --workspace packages/graph --workspace packages/conductor --workspace packages/cli --workspace packages/mcp --pack-destination artifacts
   ```

   Install those tarballs in the user's project as above. Put the project's
   absolute `node_modules/.bin` directory on the terminal and MCP client's PATH.
   Use the matching CLI and MCP versions. See [Install](docs/install.md).

3. Run `agenthead setup auto --dry-run` in the project. Review the file plan,
   then run `agenthead setup auto`. Keep the `.bak` files. Restart the detected
   clients, trust the project and enable their AgentHead MCP server when prompted.
4. Run `agenthead doctor --json`. Run fixes only for checks with `status: "fail"`:
   read their `message` and run their `fix` from `projectRoot`. Report warnings
   to the user; do not run their fixes. Optional clients that are not installed
   have `status: "skip"` and need no installation or setup. Always ask the user
   before installing software, logging in, piping remote scripts or running
   `git init`, even when a failing check suggests it. Recheck with
   `agenthead doctor --json` after repairs.
   Preserve an unreadable store and report its error; never edit `.agenthead`
   by hand. Client login uses the user's account; ask the user to sign in.
5. Confirm a small task works:

   ```sh
   agenthead ingest README.md --kind doc
   agenthead pack --task "Explain AgentHead context packing" --budget 1000
   ```

   Substitute an existing small text file and task words from its content for
   another project. Confirm the pack contains the ingested evidence. Report the
   doctor exit code, remaining warnings and the pack result.

Use a build containing `setup auto` and `doctor`; if an older release lacks
them, build the current source rather than treating an unknown command as success.
