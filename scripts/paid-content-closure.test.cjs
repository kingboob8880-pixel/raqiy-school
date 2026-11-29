const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
const build = read("scripts/build-site.mjs");
const seed = read("scripts/seed-paid-content.mjs");
const sw = read("sw.js");
const quiz = read("pages/quiz/index.html");

test("public build excludes answer-bearing exam assets", () => {
  assert.match(build, /\^content\\\/exams\\\//);
  assert.match(build, /\^pages\\\/js\\\/quiz-data\\\.js\$/);
  assert.match(build, /\^pages\\\/js\\\/exam-loader\\\.js\$/);
  assert.doesNotMatch(quiz, /quiz-data\.js/);
  assert.doesNotMatch(quiz, /exam-loader\.js/);
});

test("production build fails closed on unmigrated paid content", () => {
  assert.match(build, /DEV_UNMIGRATED/);
  assert.match(build, /ОСТАНОВЛЕНО: .*перенесены в Firestore/);
  assert.match(build, /process\.exit\(1\)/);
});

test("paid-content seed is hash-aware and refuses conflicting overwrite", () => {
  assert.match(seed, /fullContentHash/);
  assert.match(seed, /previewHash/);
  assert.match(seed, /КОНФЛИКТ/);
  assert.match(seed, /Ничего не перезаписано/);
  assert.match(seed, /content-migration-manifest\.json/);
});

test("built public contains bounded previews and no server answer bank", () => {
  const root = path.join(__dirname, "..");
  const publicDir = path.join(root, "public");
  if (!fs.existsSync(publicDir)) return;
  const registry = fs.readFileSync(path.join(root, "pages/js/modules-data.js"), "utf8");
  const docs = [...new Set([...registry.matchAll(/doc:\s*"([^"]+)"/g)].map((match) => match[1]))];
  const body = (raw) => {
    const match = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n([\s\S]*)$/);
    return (match ? match[1] : raw).trim();
  };
  const unsafe = [];
  for (const doc of docs) {
    const source = fs.readFileSync(path.join(root, doc.slice(1)), "utf8");
    const built = fs.readFileSync(path.join(publicDir, doc.slice(1)), "utf8");
    if (!/^preview:\s*true\s*$/m.test(built) || body(source) === body(built) || body(built).length > 1500) unsafe.push(doc);
  }
  assert.deepEqual(unsafe, [], "full paid text leaked into public: " + unsafe.join(", "));
  for (const forbidden of ["content/exams", "pages/js/quiz-data.js", "functions/course-data.json"]) {
    assert.equal(fs.existsSync(path.join(publicDir, forbidden)), false, `answer-bearing asset in public: ${forbidden}`);
  }
});

test("service worker purges old caches and bypasses protected content", () => {
  assert.match(sw, /const VERSION = "v5"/);
  assert.ok(sw.includes('"/content/exams/"'));
  assert.ok(sw.includes('BASE + "content/"'));
});
