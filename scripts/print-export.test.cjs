const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const printDoc = read("pages/js/print-doc.js");
const css = read("design/base.css");
const book = read("pages/book.html");
const modulePage = read("pages/modules/module.html");

test("PDF export uses browser print only and has no broken image pipeline", () => {
  assert.doesNotMatch(printDoc, /html2canvas|jspdf|cdnjs|downloadPdf|dl-pdf-btn/i);
  assert.match(printDoc, /id="print-btn"/);
  assert.match(printDoc, /id="print-pdf-btn"/);
  assert.match(printDoc, /window\.print\(\)/);
});

test("print furniture cannot overlap lesson text", () => {
  assert.doesNotMatch(printDoc, /print-runhead/);
  assert.doesNotMatch(css, /print-runhead/);
  assert.match(css, /body \* \{ color: #000 !important; text-shadow: none !important; \}/);
});

test("print cards, tables, and wide content are normalized", () => {
  assert.match(css, /\.ayah-card \{[\s\S]*?background: none !important; border: 1px solid #000 !important;/);
  assert.match(css, /\.lesson-link__body \{[\s\S]*?background: none !important; border: none !important;/);
  assert.match(css, /table \{ page-break-inside: auto !important; break-inside: auto !important; \}/);
  assert.match(css, /\.table-scroll \{ overflow: visible !important; max-height: none !important; \}/);
  assert.match(css, /pre, code \{ white-space: pre-wrap !important; overflow-wrap: anywhere; \}/);
});

test("module print excludes interactive notes, quizzes, and assignments", () => {
  assert.match(modulePage, /id="module-note" class="no-print"/);
  assert.match(modulePage, /id="quiz-cta" class="no-print"/);
  assert.match(modulePage, /id="assignments-section" class="no-print"/);
});

test("lesson and module pages load the cache-busted print module", () => {
  assert.match(book, /print-doc\.js\?v=15/);
  assert.match(modulePage, /print-doc\.js\?v=15/);
  assert.doesNotMatch(book, /print-doc\.js\?v=14/);
  assert.doesNotMatch(modulePage, /print-doc\.js\?v=14/);
});
