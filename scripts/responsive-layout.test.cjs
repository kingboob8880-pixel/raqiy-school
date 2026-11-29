const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const css = read("design/base.css");
const glossary = read("pages/glossary/index.html");
const about = read("pages/about.html");
const book = read("pages/book.html");

function htmlFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? htmlFiles(full) : entry.name.endsWith(".html") ? [full] : [];
  });
}

test("mobile header uses a two-row six-column grid without control overlap", () => {
  assert.match(css, /@media \(max-width: 55\.999rem\)[\s\S]*?grid-template-columns: repeat\(6, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.lang-switcher \{ grid-column: 1 \/ 4; grid-row: 2; justify-self: start; \}/);
  assert.match(css, /\.theme-switcher \{ grid-column: 4 \/ 7; grid-row: 2; justify-self: end; gap: 2px; \}/);
  assert.match(css, /@media \(max-width: 22rem\)[\s\S]*?\.site-header__row \{ padding-inline: var\(--rp-space-2\); column-gap: 0; \}/);
});

test("primary mobile touch targets are at least 44 pixels", () => {
  assert.match(css, /\.site-header__brand \{[^}]*min-width: 2\.75rem; min-height: 2\.75rem;/);
  assert.match(css, /\.site-header__nav a \{[^}]*min-height: 2\.75rem;/);
  assert.match(css, /\.site-header__menu-btn \{[^}]*width: 2\.75rem; height: 2\.75rem;/);
  assert.match(css, /\.lang-switcher__btn \{[^}]*min-width: 2\.75rem; min-height: 2\.75rem;/);
  assert.match(css, /\.password-toggle \{[^}]*width: 2\.75rem; height: 2\.75rem;/);
  assert.match(glossary, /\.gloss-rail--h \.gloss-rail__btn \{ flex: 0 0 auto; width: 2\.75rem; height: 2\.75rem; \}/);
});

test("lesson controls and compact buttons keep 44px targets", () => {
  assert.match(css, /\.btn-sm \{ min-height: 2\.75rem; \}/);
  assert.match(css, /\.content-ref-link \{[^}]*min-height: 2\.75rem;/);
  assert.match(css, /\.dua-block__play \{[^}]*width: 2\.75rem; height: 2\.75rem;/);
  assert.match(css, /\.quiz-dot \{[^}]*width: 2\.75rem; height: 2\.75rem;/);
  assert.match(book, /\.bookmark-panel__close \{[^}]*width: 2\.75rem; height: 2\.75rem;/);
});

test("long headings and card titles wrap instead of clipping", () => {
  assert.match(css, /\.doc-body, h1, h2, h3, h4, \.doc-body th, \.doc-body td \{ overflow-wrap: anywhere; \}/);
  assert.match(css, /\.path-step__body \{[^}]*min-width: 0;/);
  assert.match(css, /\.path-step__title \{[^}]*overflow-wrap: anywhere;/);
  assert.match(css, /\.lesson-link__title \{[^}]*overflow-wrap: anywhere;/);
});

test("about page principles do not overflow on narrow phones", () => {
  assert.match(about, /\.principles-list li \{ display: block; position: relative; padding-left: 3\.75rem; overflow-wrap: anywhere; \}/);
  assert.match(about, /\.principles-list li::before \{ position: absolute; left: var\(--rp-space-4\); top: var\(--rp-space-4\); \}/);
});

test("all pages load the same cache-busted responsive stylesheet", () => {
  const files = htmlFiles(path.join(ROOT, "pages"));
  assert.ok(files.length >= 17);
  for (const file of files) {
    const html = fs.readFileSync(file, "utf8");
    if (!html.includes("design/base.css")) continue;
    assert.match(html, /design\/base\.css\?v=81/, path.relative(ROOT, file));
    assert.doesNotMatch(html, /design\/base\.css\?v=(?:77|78|79|80)\b/, path.relative(ROOT, file));
  }
});
