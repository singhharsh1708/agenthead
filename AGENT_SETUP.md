# Set up AgentHead

1. Use Node 22 or newer. AgentHead needs no API keys. Ask the user before
   installing anything globally; prefer a project-local install.
2. From the user's project, install the matching CLI and MCP packages:

   ```sh
   npm install @agenthead/cli@0.3.0 @agenthead/mcp@0.3.0
   ```

   The CLI pulls in core, graph, conductor and security automatically. Put the
   project's absolute `node_modules/.bin` directory on the terminal and MCP
   client's PATH. With the user's approval, a global install is also available:
   `npm install --global @agenthead/cli @agenthead/mcp`.
   With the user's approval, Homebrew is another option:

   ```sh
   brew install singhharsh1708/agenthead/agenthead
   ```

   Homebrew installs the npm packages and needs Node, which it pulls in.
   See [Install](docs/install.md) for the six-package release tarball and source
   alternatives. Use matching CLI and MCP versions.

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
