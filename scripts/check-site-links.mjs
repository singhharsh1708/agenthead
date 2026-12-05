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

// Tokenize tags without rewriting HTML. Quoted values may contain '<' or '>',
// and raw script/style text ends only at its matching, case-insensitive end tag.
function attributes(html) {
  const result = [];
  const space = (char) => char !== undefined && /[\t\n\f\r ]/.test(char);
  let position = 0;
  let raw;
  while (position < html.length) {
    const start = html.indexOf("<", position);
    if (start === -1) break;
    position = start + 1;
    if (raw) {
      const end = html.slice(position, position + raw.length + 1);
      const boundary = html[position + raw.length + 1];
      if (
        end.toLowerCase() !== `/${raw}` ||
        !(space(boundary) || boundary === ">" || boundary === "/")
      )
        continue;
    } else if (html.startsWith("!--", position)) {
      const end = html.indexOf("-->", position + 3);
      position = end === -1 ? html.length : end + 3;
      continue;
    } else if (html[position] === "!" || html[position] === "?") {
      let quote;
      while (position < html.length) {
        const char = html[position++];
        if (quote) {
          if (char === quote) quote = undefined;
        } else if (char === '"' || char === "'") quote = char;
        else if (char === ">") break;
      }
      continue;
    }
    const closing = html[position] === "/";
    if (closing) position++;
    const nameStart = position;
    if (!/[a-z]/i.test(html[position] ?? "")) continue;
    while (
      position < html.length &&
      !space(html[position]) &&
      html[position] !== "/" &&
      html[position] !== ">"
    )
      position++;
    const tag = html.slice(nameStart, position).toLowerCase();
    const found = [];
    const seen = new Set();
    while (position < html.length && html[position] !== ">") {
      if (space(html[position]) || html[position] === "/") {
        position++;
        continue;
      }
      const keyStart = position;
      while (
        position < html.length &&
        !space(html[position]) &&
        !"=/>".includes(html[position])
      )
        position++;
      const key = html.slice(keyStart, position).toLowerCase();
      while (space(html[position])) position++;
      let value = "";
      if (html[position] === "=") {
        position++;
        while (space(html[position])) position++;
        const quote = html[position];
        if (quote === '"' || quote === "'") {
          const valueStart = ++position;
          while (position < html.length && html[position] !== quote) position++;
          value = html.slice(valueStart, position);
          if (position < html.length) position++;
        } else {
          const valueStart = position;
          while (
            position < html.length &&
            !space(html[position]) &&
            html[position] !== ">"
          )
            position++;
          value = html.slice(valueStart, position);
        }
      }
      if (
        !seen.has(key) &&
        (["href", "src", "id"].includes(key) || (key === "name" && tag === "a"))
      )
        found.push([key, decode(value)]);
      seen.add(key);
    }
    if (position === html.length) break;
    position++;
    if (closing) raw = undefined;
    else {
      result.push(...found);
      if (tag === "script" || tag === "style") raw = tag;
    }
  }
  return result;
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
