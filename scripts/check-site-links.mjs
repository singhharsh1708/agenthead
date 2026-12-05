import { readFileSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { pathToFileURL, URL } from "node:url";

const origin = "https://singhharsh1708.github.io";
const baseurl = "/agenthead/";
const decode = (value) =>
  value.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt);/gi, (_, entity) => {
    if (entity.startsWith("#"))
      return String.fromCodePoint(
        entity[1].toLowerCase() === "x"
          ? parseInt(entity.slice(2), 16)
          : Number(entity.slice(1)),
      );
    return { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" }[
      entity.toLowerCase()
    ];
  });

// Inspect attributes of actual tags, excluding comments and inline JS/CSS.
function attributes(html) {
  const clean = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(
      /(<(?:script|style)\b[^>]*>)[\s\S]*?(<\/(?:script|style)>)/gi,
      "$1$2",
    );
  return [...clean.matchAll(/<[a-z][^>]*>/gi)].flatMap(([tag]) =>
    [
      ...tag.matchAll(
        /\s(href|src|id|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
      ),
    ]
      .filter(([, key]) => key.toLowerCase() !== "name" || /^<a\b/i.test(tag))
      .map(([, key, double, single, bare]) => [
        key.toLowerCase(),
        decode(double ?? single ?? bare),
      ]),
  );
}

/** Check the rendered project site offline, including relative and fragment-only links. */
export function checkSiteLinks(directory) {
  const root = resolve(directory);
  const files = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      return entry.isDirectory() ? files(path) : [path];
    });
  const pages = files(root).filter((path) => /\.html?$/i.test(path));
  if (!pages.length) throw new Error(`No HTML pages in ${root}`);
  const cache = new Map();
  const attrs = (path) => {
    if (!cache.has(path))
      cache.set(path, attributes(readFileSync(path, "utf8")));
    return cache.get(path);
  };
  const errors = [];
  let checked = 0;
  for (const page of pages) {
    const source = relative(root, page).split(sep).join("/");
    for (const [key, value] of attrs(page)) {
      if (key !== "href" && key !== "src") continue;
      try {
        const url = new URL(value, `${origin}${baseurl}${source}`);
        if (url.origin !== origin) continue;
        if (!url.pathname.startsWith(baseurl))
          throw new Error(`same-origin path is outside baseurl ${baseurl}`);
        checked++;
        const path = decodeURIComponent(url.pathname.slice(baseurl.length));
        let target = resolve(root, path);
        const rel = relative(root, target);
        if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
          throw new Error("path escapes site directory");
        if (statSync(target).isDirectory()) target = join(target, "index.html");
        if (!statSync(target).isFile()) throw new Error("not a file");
        if (url.hash) {
          const anchor = decodeURIComponent(url.hash.slice(1));
          if (
            !attrs(target).some(
              ([key, value]) =>
                (key === "id" || key === "name") && value === anchor,
            )
          )
            throw new Error(`missing anchor #${anchor}`);
        }
      } catch (error) {
        errors.push(
          `${source}: ${key}=${JSON.stringify(value)}: ${error.message}`,
        );
      }
    }
  }
  if (errors.length) throw new Error(errors.join("\n"));
  if (checked === 0) throw new Error("No internal links were checked");
  return { pages: pages.length, checked };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const result = checkSiteLinks(process.argv[2] ?? "_site");
    process.stdout.write(
      `Site links passed: ${result.checked} links in ${result.pages} pages.\n`,
    );
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
