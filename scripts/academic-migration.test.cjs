const { test } = require("node:test");
const assert = require("node:assert/strict");

async function loadMigration() {
  return import("./migrate-academic-v1.mjs");
}

const NOW = "2026-01-01T00:00:00.000Z";

test("academic migration is idempotent", async () => {
  const { planMigration, ACADEMIC_MIGRATION_VERSION } = await loadMigration();
  const student = { uid: "u1", progress: { books: { b: { status: "done" } } } };
  const first = planMigration(student, null, NOW);
  assert.equal(first.skip, false);
  assert.equal(first.profileUpdate.migrationVersion, ACADEMIC_MIGRATION_VERSION);
  assert.equal(planMigration({ ...student, academicMigrationVersion: ACADEMIC_MIGRATION_VERSION }).skip, true);
  assert.equal(planMigration(student, { migrationVersion: ACADEMIC_MIGRATION_VERSION }).skip, true);
});

test("legacy scores never become verified passes", async () => {
  const { planMigration } = await loadMigration();
  const plan = planMigration({
    uid: "u1",
    progress: {
      1: { status: "done", quizScore: 1, doneAssignments: ["a1"] },
      books: { b1: { status: "done", quizScore: 0.9 } },
    },
  }, null, NOW);
  assert.equal(plan.profileUpdate.legacyUnverified.moduleScores, 1);
  assert.equal(plan.profileUpdate.legacyUnverified.bookScores, 1);
  assert.equal(plan.profileUpdate.legacyUnverified.assignmentFlags, 1);
  assert.equal(plan.report.verifiedPassesCreated, 0);
  assert.equal(plan.report.unverified.moduleScores, 1);
  assert.equal(plan.profileUpdate.bookPasses, undefined);
  assert.equal(plan.profileUpdate.modules, undefined);
});

test("legacy cases are marked individually without rewriting text or verdicts", async () => {
  const { planMigration, ACADEMIC_MIGRATION_VERSION } = await loadMigration();
  const cases = [
    { id: "c1", status: "accepted", fields: { consent: "private case text" }, verdict: { text: "Принято" } },
    { id: "c2", status: "returned", fields: { consent: "other private text" }, verdict: { text: "Доработать", reviewedBy: "mentor-1" } },
    { id: "c3", status: "submitted", contentHash: "new-server-case", legacyUnverified: false },
  ];
  const plan = planMigration({ uid: "u1", supervision: { accepted: 1 } }, null, NOW, { cases });
  assert.equal(plan.caseUpdates.length, 2);
  assert.equal(plan.caseUpdates[0].data.legacyUnverified, true);
  assert.equal(plan.caseUpdates[0].data.migrationVersion, ACADEMIC_MIGRATION_VERSION);
  assert.equal(plan.caseUpdates[0].data.legacyReviewerResolution, "unknown");
  assert.equal(plan.caseUpdates[1].data.legacyReviewerResolution, "known");
  assert.equal(plan.caseUpdates[1].data.legacyReviewerUid, "mentor-1");
  assert.equal(plan.caseUpdates[0].data.fields, undefined);
  assert.equal(plan.caseUpdates[0].data.verdict, undefined);
  assert.equal(plan.profileUpdate.legacyUnverified.acceptedCases, 1);
  assert.equal(plan.profileUpdate.legacyUnverified.unknownReviewerCases, 1);
  assert.ok(plan.report.skipped.includes("case:c3:authoritative"));
  assert.deepEqual(plan.report.conflicting, []);
});

test("supervision count mismatches are reported rather than silently trusted", async () => {
  const { planMigration } = await loadMigration();
  const plan = planMigration({ uid: "u1", supervision: { accepted: 3 } }, null, NOW, {
    cases: [{ id: "c1", status: "accepted", verdict: { reviewedBy: "mentor-1" } }],
  });
  assert.equal(plan.profileUpdate.legacyUnverified.acceptedCases, 1);
  assert.ok(plan.report.conflicting.some((item) => item.includes("supervision-count")));
});

test("new authoritative profiles and credentials are preserved", async () => {
  const { planMigration } = await loadMigration();
  const profile = { schemaVersion: 1, policyVersion: "academic-v1", modules: { 1: { done: true } } };
  const plan = planMigration({ uid: "u1", certificateGranted: true, progress: { 1: { status: "done" } } }, profile, NOW, {
    credentials: [{ id: "independent", type: "independent_practitioner", status: "active" }],
  });
  assert.equal(plan.profileUpdate, null);
  assert.equal(plan.credential, null);
  assert.ok(plan.report.skipped.includes("profile:authoritative-preserved"));
  assert.ok(plan.report.skipped.includes("credential:active-server-credential-preserved"));
  assert.ok(plan.report.conflicting.some((item) => item.includes("conflicts-with-server-credential")));
});

test("legacy certificate becomes an expiring historical credential, not mastery", async () => {
  const { planMigration } = await loadMigration();
  const plan = planMigration({ uid: "u1", certificateGranted: true, paid: true, fullAccess: true }, null, NOW);
  assert.equal(plan.credential.data.type, "legacy_exception");
  assert.ok(Date.parse(plan.credential.data.expiresAt) > Date.parse(NOW));
  assert.equal(plan.credential.data.evidenceSnapshot.masteryVerified, false);
  assert.equal(plan.update.paid, undefined);
  assert.equal(plan.update.fullAccess, undefined);
  assert.equal(plan.profileUpdate.stage, undefined);
});

test("students without legacy certificate do not receive a credential", async () => {
  const { planMigration } = await loadMigration();
  assert.equal(planMigration({ uid: "u1", progress: {} }).credential, null);
});

test("applyMigration backs up before writing and never touches commercial fields", async () => {
  const { planMigration, applyMigration } = await loadMigration();
  const student = { uid: "u1", paid: true, fullAccess: true, tgChatId: "123", progress: {} };
  const plan = planMigration(student, null, NOW, { cases: [{ id: "c1", status: "accepted", fields: { consent: "backup case text" } }] });
  const operations = [];
  const db = {
    collection(name) {
      return {
        doc(id) {
          return {
            id,
            collectionName: name,
            set: async (data, settings) => operations.push({ kind: "set", name, id, data, settings }),
            collection: (child) => db.collection(`${name}/${id}/${child}`),
          };
        },
      };
    },
    batch() {
      return {
        update: (ref, data) => operations.push({ kind: "update", name: "students", id: "u1", data }),
        set: (ref, data, settings) => operations.push({ kind: "set", name: ref.collectionName || "cases", id: ref.id, data, settings }),
        commit: async () => operations.push({ kind: "commit" }),
      };
    },
  };
  const result = await applyMigration(db, "u1", student, plan);
  assert.equal(result.casesUpdated, 1);
  assert.equal(operations[0].kind, "set");
  assert.equal(operations[0].name, "migrationBackups");
  assert.equal(operations[0].data.student.paid, true);
  assert.equal(operations[0].data.sourceCases[0].fields.consent, "backup case text");
  const studentWrite = operations.find((item) => item.kind === "update" && item.name === "students");
  assert.deepEqual(Object.keys(studentWrite.data).sort(), ["academicMigratedAt", "academicMigrationVersion"]);
  const caseWrite = operations.find((item) => item.kind === "set" && item.data.legacyUnverified === true);
  assert.equal(caseWrite.data.fields, undefined);
  assert.equal(caseWrite.data.verdict, undefined);
});
