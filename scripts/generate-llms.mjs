// Generates docs/llms.txt and docs/llms-full.txt from the documentation pages.
//
//   node scripts/generate-llms.mjs          write both files
//   node scripts/generate-llms.mjs --check  exit 1 if either file is stale
//
// GitHub Pages builds docs/ with Jekyll only, so these two files are committed
// and CI runs --check (and the docs test calls the same functions). A page
// that exists but is missing from llms.txt therefore fails the build.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, posix, relative } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const docs = join(root, "docs");
const site = "https://singhharsh1708.github.io/agenthead";
const repo = "https://github.com/singhharsh1708/agenthead";

const files = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  });

/** Every documentation page, as a path relative to docs/. */
export function pagePaths() {
  return files(docs)
    .filter(
      (path) => path.endsWith(".md") && basename(path) !== "PUBLISHING.md",
    )
    .map((path) => relative(docs, path).replaceAll("\\", "/"))
    .sort();
}

/** Navigation groups in sidebar order: [{ title, pages }]. */
export function navigation() {
  const groups = [];
  for (const line of readFileSync(
    join(docs, "_data/navigation.yml"),
    "utf8",
  ).split("\n")) {
    const title = line.match(/^- title: (.+)$/);
    const page = line.match(/^ {4}- (\S+)$/);
    if (title) groups.push({ title: title[1], pages: [] });
    else if (page) groups.at(-1).pages.push(page[1]);
  }
  return groups;
}

export const pageUrl = (path) =>
  path === "index.md"
    ? `${site}/`
    : `${site}/${path.replace(/\.md$/, ".html")}`;

function split(path) {
  const text = readFileSync(join(docs, path), "utf8");
  const match = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  const front = match[1];
  const field = (name) => front.match(new RegExp(`^${name}: (.+)$`, "m"))?.[1];
  return {
    title: field("title"),
    description: field("description"),
    body: match[2],
  };
}

const plain = (text) =>
  text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`|\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** The front-matter description, else the first paragraph after the heading. */
function summary({ description, body }) {
  if (description) return plain(description);
  const paragraph = body
    .replace(/\{%[\s\S]*?%\}/g, "")
    .split(/\n\n+/)
    .map((block) => block.trim())
    .find((block) => block && !/^(#|```|\||<|-|\d+\.)/.test(block));
  const text = plain(paragraph ?? "");
  if (text.length <= 200) return text;
  const cut = text.slice(0, 197).replace(/\s+\S*$/, "");
  return `${cut}...`;
}

export function llmsTxt() {
  const all = pagePaths();
  const listed = new Set();
  const section = (title, pages) =>
    `## ${title}\n\n${pages
      .map((path) => {
        listed.add(path);
        const page = split(path);
        const text = summary(page);
        return `- [${page.title}](${pageUrl(path)})${text ? `: ${text}` : ""}`;
      })
      .join("\n")}\n`;
  const groups = navigation().map((group) => section(group.title, group.pages));
  const rest = all.filter((path) => !listed.has(path));
  if (rest.length) groups.push(section("Other", rest));
  return `# AgentHead

> A local context layer and conductor for coding agents: focused context per task, recoverable originals and independent review, on your machine. No API key and no model calls of its own. Apache-2.0, early development (version 0.3.0).

AgentHead ships as the \`agenthead\` CLI and the \`agenthead-mcp\` stdio server (npm packages \`@agenthead/cli\` and \`@agenthead/mcp\`). Node 22, 24 or 26 is required. Pages are listed in documentation order; each link is plain HTML.

## For agents

- [AGENT_SETUP.md](${repo}/blob/main/AGENT_SETUP.md): step-by-step install, setup and checks for a coding agent; read it before changing the user's files
- [MCP tools](${site}/mcp.html): every tool the stdio server registers and its inputs
- [llms-full.txt](${site}/llms-full.txt): every page below as plain Markdown in one file

${groups.join("\n")}
## Optional

- [README](${repo}/blob/main/README.md): overview, quick start and benchmark summary
- [Benchmark reports](${repo}/tree/main/bench-results): raw JSON and Markdown reports behind every number
- [Changelog](${repo}/blob/main/CHANGELOG.md): what changed in each release
`;
}

/** A relative link in a page, as an absolute URL on the site or the repository. */
function absolute(from, target) {
  const resolved = posix.normalize(posix.join(posix.dirname(from), target));
  if (resolved.endsWith(".md") && !resolved.startsWith(".."))
    return pageUrl(resolved);
  return `${repo}/blob/main/${posix.normalize(posix.join("docs", posix.dirname(from), target))}`;
}

/** Apply each pattern until the text stops changing, so removals cannot reassemble a tag. */
function stripUntilStable(text, patterns) {
  let previous;
  do {
    previous = text;
    for (const pattern of patterns) text = text.replace(pattern, "");
  } while (text !== previous);
  return text;
}

/** A page as plain Markdown: front matter, Liquid and HTML removed. */
function flatten(path) {
  const { title, body } = split(path);
  let fenced = false;
  const lines = body
    .replace(/\{%[\s\S]*?%\}/g, "")
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
      if (fenced || /^\s*(```|~~~)/.test(line)) return line;
      line = line
        .replace(
          /\]\((?!https?:|mailto:|#|\/)([^)#\s]+)(#[^)\s]*)?\)/g,
          (_, target, hash = "") => `](${absolute(path, target)}${hash})`,
        )
        .replace(/<img[^>]*\balt="([^"]*)"[^>]*>/g, "[Image: $1]")
        .replace(/\{\{[^}]*\}\}/g, "");
      return stripUntilStable(line, [
        /<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi,
        /<\/?(?:div|p|span|section|details|summary|script)\b[^>]*>/gi,
      ]);
    });
  return `# ${title}\n\nSource: ${pageUrl(path)}\n\n${lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()}\n`;
}

export function llmsFullTxt() {
  const all = pagePaths();
  const order = navigation().flatMap((group) => group.pages);
  const pages = [...order, ...all.filter((path) => !order.includes(path))];
  return `${pages.map(flatten).join("\n---\n\n")}`;
}

const outputs = () => [
  ["llms.txt", llmsTxt()],
  ["llms-full.txt", llmsFullTxt()],
];

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const check = process.argv.includes("--check");
  let stale = false;
  for (const [name, content] of outputs()) {
    const path = join(docs, name);
    let current;
    try {
      current = readFileSync(path, "utf8");
    } catch {
      current = undefined;
    }
    if (check) {
      if (current !== content) {
        stale = true;
        process.stderr.write(
          `docs/${name} is out of date; run node scripts/generate-llms.mjs\n`,
        );
      }
    } else writeFileSync(path, content);
  }
  if (check && stale) process.exitCode = 1;
}
