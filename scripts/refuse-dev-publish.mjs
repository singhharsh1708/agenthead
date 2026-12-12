// Runs as prepublishOnly in every package: npm cleans "0.3.0+dev" to "0.3.0" on
// publish, so a +dev build would otherwise go out as the release version.
import { readFileSync } from "node:fs";
import process from "node:process";

const { name, version } = JSON.parse(readFileSync("package.json", "utf8"));
if (typeof version !== "string" || version.includes("+")) {
  process.stderr.write(
    `${name}@${version}: refusing to publish a build of main; set the release version first (docs/contributing.md).\n`,
  );
  process.exit(1);
}
