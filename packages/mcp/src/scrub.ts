import { resolve } from "node:path";
import { inspect } from "node:util";

// A drive or a slash that does not continue a word, a URL or a scrubbed root,
// so the path inside the project stays readable after `<project>`.
const start = String.raw`(?<![\w.:-]|<project>)(?:[A-Za-z]:(?=[\\/])|\/)`;

// Inside quotes an absolute path runs to the closing quote, spaces and escapes
// included, or to the end where Node truncated a long one. Unquoted, it stops
// at whitespace or a quote.
const absolutePath = new RegExp(
  String.raw`(['"\`])${start}(?:\\[\s\S]|(?!\1)[^\\])*\1?|${start}[^\s'"\`]*`,
  "g",
);

/**
 * Error text for the agent without the host's directory layout: each project
 * root becomes `<project>` and any other absolute path `<path>`. Node's fs
 * errors print paths raw, core's errors through JSON.stringify and Node's
 * argument errors through util.inspect. A root with a backslash (every Windows
 * path), a quote or a control character differs in each, so all three are
 * replaced, longest first.
 */
export function pathScrubber(
  roots: readonly string[],
): (message: string) => string {
  const spellings = [
    ...new Set(
      roots
        .flatMap((root) => [
          root,
          ...(process.platform === "win32"
            ? [root.replaceAll("/", "\\"), resolve(root)]
            : []),
        ])
        .flatMap((root) => [
          root,
          JSON.stringify(root).slice(1, -1),
          inspect(root).slice(1, -1),
        ]),
    ),
  ].sort((a, b) => b.length - a.length);
  return (message) =>
    spellings
      .reduce((text, root) => text.replaceAll(root, "<project>"), message)
      .replace(absolutePath, "$1<path>$1");
}
