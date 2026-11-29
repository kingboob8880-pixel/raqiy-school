const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parseRubric } = require("../functions/tg-admin.js");

const student = fs.readFileSync(path.join(__dirname, "../functions/tg-student.js"), "utf8");
const admin = fs.readFileSync(path.join(__dirname, "../functions/tg-admin.js"), "utf8");

test("Telegram exams use the shared academic service", () => {
  assert.match(student, /deps\.academic\.startExam/);
  assert.match(student, /deps\.academic\.submitExam/);
  assert.doesNotMatch(student, /async function loadExam/);
  assert.doesNotMatch(student, /q\.correct/);
  assert.doesNotMatch(student, /progress\.books\.\$\{ex\.key\}/);
});

test("Telegram commercial access never bypasses mastery or static-content closure", () => {
  assert.doesNotMatch(student, /function isModuleUnlocked[\s\S]*?if \(s\.fullAccess\) return true/);
  assert.match(student, /if \(!body && !full\)/, "entitled Telegram lessons must not fall back to static content");
});

test("Telegram state is versioned and old answer-bearing states are dropped", () => {
  assert.match(student, /schemaVersion === "academic-v1"/);
  assert.match(student, /schemaVersion: "academic-v1"/);
  assert.match(student, /taskLogs: rawState\.taskLogs/);
});

test("Telegram assignments and cases are server-mediated", () => {
  assert.match(student, /deps\.academic\.submitAssignment/);
  assert.match(student, /deps\.academic\.saveCase/);
  assert.doesNotMatch(student, /logPath\(/);
  assert.doesNotMatch(student, /doneAssignments.*FieldValue\.arrayUnion/);
});

test("Telegram mentor verdict uses structured assessment", () => {
  assert.match(admin, /deps\.academic\.createAssessment/);
  assert.doesNotMatch(admin, /status: accept \? "accepted" : "returned"/);
  assert.doesNotMatch(admin, /ag: \["certificateGranted"/);
  assert.doesNotMatch(admin, /collection\(`students\/\$\{uid\}\/notifications`\)\.add/, "Telegram must not duplicate service notifications");
  assert.match(admin, /deps\.academic\.issueLegacyException/, "legacy exceptions must use the audited service");
  assert.doesNotMatch(admin, /certificateGranted/, "Telegram must not grant the legacy mastery flag");
});

test("mentor rubric parser accepts only eight scores and four gates", () => {
  const parsed = parseRubric("2 2 2 2 2 2 2 2 | 1 1 1 1 — Все поля разбора проверены, замечаний нет.");
  assert.equal(Object.keys(parsed.scores).length, 8);
  assert.equal(Object.keys(parsed.criticalGates).length, 4);
  assert.equal(parsed.criticalGates.safety, true);
  assert.equal(parsed.findings, "Все поля разбора проверены, замечаний нет.");
  assert.equal(parseRubric("2 2 2 2 2 2 2 2 | 1 1 1 1 — Коротко"), null);
  assert.equal(parseRubric("2 2 2 | 1 1 1 1"), null);
  assert.equal(parseRubric("4 2 2 2 2 2 2 2 | 1 1 1 1"), null);
});
