import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { checkSiteLinks } from "./check-site-links.mjs";

let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agenthead-site-"));
  mkdirSync(join(root, "guide"));
  writeFileSync(
    join(root, "guide/index.html"),
    '<h1 id="hello world">Hi</h1><a name="legacy"></a>',
  );
  writeFileSync(join(root, "image.svg"), '<svg><g id="icon"/></svg>');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("resolves baseurl, directory indexes, relative URLs, assets, encoded anchors and queries offline", () => {
  writeFileSync(
    join(root, "index.html"),
    `
    <a href='/agenthead/guide/?q=x&amp;y=z#hello%20world'>Guide</a>
    <a href="guide/#legacy">Legacy</a>
    <a href="#local">Local</a><h2 id="local">Local</h2>
    <img src=/agenthead/image.svg#icon>
    <a href="https://example.com/agenthead/missing">External</a>
    <!-- <a href="/agenthead/comment"> -->
    <script>const html = '<a href="/agenthead/script">';</script>
  `,
  );
  expect(checkSiteLinks(root)).toEqual({ pages: 2, checked: 4 });
});

it.each([
  '<!-- <a href="missing"> <!-- nested opener -->',
  '<ScRiPt src="image.svg">const html = \'<a href="missing">\';</sCrIpT >',
  "<STYLE>body::after { content: '<img src=\"missing\">'; }</style\n >",
  '<script>"</scripture><a href=missing>"</script >',
  '<style>"</stylesheet><a href=missing>"</STYLE >',
  '<script>"<script></style><a href=missing>"</script>',
  "<!DOCTYPE html PUBLIC '<a href=\"missing\">'>",
  '<div title=\'<a href="missing">\' data-example="x > y"></div>',
])("ignores non-link HTML content without stripping it: %s", (html) => {
  writeFileSync(
    join(root, "index.html"),
    `${html}<A title="x > y" HREF = 'guide/#legacy'>Guide</A>`,
  );
  expect(checkSiteLinks(root)).toEqual({
    pages: 2,
    checked: html.startsWith("<ScRiPt") ? 2 : 1,
  });
});

it.each([
  '<!-- <a href="missing">',
  '<SCRIPT>"<a href=missing>"',
  '<style>"<a href=missing>"',
])("ignores unterminated comments and raw text: %s", (html) => {
  writeFileSync(join(root, "index.html"), `<a href="guide/">Guide</a>${html}`);
  expect(checkSiteLinks(root)).toEqual({ pages: 2, checked: 1 });
});

it("does not synthesize tags across removed comments or raw text", () => {
  writeFileSync(
    join(root, "index.html"),
    '<!-- <a href="missing" --><a href="guide/">Guide</a>' +
      '<script>"<a id=hidden>"</script ><a href="#hidden">Broken</a>',
  );
  expect(() => checkSiteLinks(root)).toThrow("missing anchor #hidden");
});

it.each([
  ['<a href="/agenthead/missing.html">Broken</a>', "missing.html"],
  ['<img src="/agenthead/missing.png">', "missing.png"],
  [
    '<meta name="metadata"><a href="#metadata">Broken</a>',
    "missing anchor #metadata",
  ],
  ['<a href="/agenthead/guide/#missing">Broken</a>', "missing anchor #missing"],
  ['<a href="/agenthead/%2e%2e%2foutside">Escape</a>', "escapes site"],
  ['<a href="/install/">Missing baseurl</a>', "outside baseurl /agenthead/"],
  [
    '<a href="https://singhharsh1708.github.io/install.html">Missing baseurl</a>',
    "outside baseurl /agenthead/",
  ],
])("fails broken rendered links: %s", (html, error) => {
  writeFileSync(join(root, "index.html"), html);
  expect(() => checkSiteLinks(root)).toThrow(error);
});

it.each([
  "<h1>No links</h1>",
  '<a href="https://example.com/">External only</a>',
])("fails when zero internal links were checked: %s", (html) => {
  writeFileSync(join(root, "index.html"), html);
  expect(() => checkSiteLinks(root)).toThrow("No internal links were checked");
});
