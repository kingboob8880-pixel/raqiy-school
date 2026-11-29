const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const rules = fs.readFileSync(path.join(__dirname, "../integration/firestore.rules"), "utf8");

function block(name) {
  const start = rules.indexOf(`match /${name}`);
  assert.ok(start >= 0, `нет блока ${name}`);
  const next = rules.indexOf("\n    match /", start + 1);
  return rules.slice(start, next >= 0 ? next : rules.length);
}

test("academic collections are server-write-only", () => {
  for (const name of [
    "academicProfiles/{uid}",
    "examLocks/{lockId}",
    "examKeys/{attemptId}",
    "migrationBackups/{backupId}",
    "credentials/{credentialId}",
    "masterTracks/{uid}",
    "staff/{uid}",
    "mentorProfiles/{uid}",
    "calibrationSets/{setId}",
    "calibrationReviews/{reviewId}",
    "reviewQueue/{itemId}",
    "auditLog/{eventId}",
  ]) {
    assert.match(block(name), /allow (?:write|read, write): if false;/, `${name} можно записать клиентом`);
  }
});

test("student academic evidence is read-only for clients", () => {
  for (const name of [
    "examAttempts/{attemptId}",
    "examSubmissions/{attemptId}",
    "submissions/{submissionId}",
    "practiceRecords/{recordId}",
    "assessments/{assessmentId}",
    "capstones/{capstoneId}",
    "repetitionItems/{itemId}",
    "masterCases/{caseId}",
    "cases/{caseId}",
  ]) {
    const text = block(name);
    assert.match(text, /allow read: if isOwner\(uid\) \|\| isStaff\(\);/, `${name} не читается владельцем/наставником`);
    assert.match(text, /allow write: if false;/, `${name} можно записать клиентом`);
  }
});

test("self-checks are isolated from academic progress", () => {
  const text = block("understanding/{bookId}");
  assert.match(text, /allow read: if isOwner\(uid\) \|\| isStaff\(\);/, "self-checks must be readable by owner and staff");
  assert.match(text, /request\.resource\.data\.keys\(\)\.hasOnly\(\['value', 'updatedAt'\]\)/, "self-check fields must be bounded");
  assert.doesNotMatch(text, /progress\.books/, "self-checks must not write legacy progress");
});

test("commercial grants remain protected", () => {
  assert.match(rules, /'certificateGranted'/);
  assert.match(rules, /'rukyaProAccess'/);
  assert.match(rules, /'supervision'/);
  assert.match(rules, /function isStaff\(\)/);
});
