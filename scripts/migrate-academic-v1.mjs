// Migrates legacy student records into the authoritative academic model.
// Legacy scores and cases remain visible but never become verified mastery.
// Dry-run is the default: node scripts/migrate-academic-v1.mjs
// Apply with backups: node scripts/migrate-academic-v1.mjs --apply
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { initializeApp, applicationDefault } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
export const ACADEMIC_MIGRATION_VERSION = "academic-v1";
const APPLY = process.argv.includes("--apply");

function hash(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function legacyCounts(student) {
  const progress = student.progress || {};
  const moduleEntries = Object.entries(progress).filter(([key]) => /^(?:[1-9]|1[0-2])$/.test(key));
  const books = Object.values(progress.books || {});
  return {
    moduleScores: moduleEntries.filter(([, value]) => typeof value?.quizScore === "number").length,
    bookScores: books.filter((value) => typeof value?.quizScore === "number").length,
    assignmentFlags: moduleEntries.reduce((sum, [, value]) => sum + (value?.doneAssignments?.length || 0), 0),
    moduleCompletions: moduleEntries.filter(([, value]) => value?.status === "done").length,
    bookCompletions: books.filter((value) => value?.status === "done").length,
  };
}

function isAuthoritativeProfile(profile) {
  return !!profile && profile.schemaVersion != null && profile.policyVersion != null;
}

function isAuthoritativeCase(item) {
  return item?.legacyUnverified === false || !!item?.assessmentId || !!item?.contentHash;
}

/** Pure migration planner. Case text and verdicts are never rewritten; only
 * explicit legacy metadata is added. New authoritative cases are left alone. */
export function planMigration(student, existingProfile = null, now = new Date().toISOString(), options = {}) {
  const uid = student.uid || "legacy";
  const cases = Array.isArray(options.cases) ? options.cases : [];
  const credentials = Array.isArray(options.credentials) ? options.credentials : [];
  if (student.academicMigrationVersion === ACADEMIC_MIGRATION_VERSION || existingProfile?.migrationVersion === ACADEMIC_MIGRATION_VERSION) {
    return {
      skip: true,
      update: null,
      profileUpdate: null,
      credential: null,
      caseUpdates: [],
      sourceCases: cases,
      sourceProfile: existingProfile,
      sourceCredentials: credentials,
      report: { status: "skipped", imported: {}, unverified: {}, conflicting: [], skipped: [uid] },
    };
  }

  const legacy = legacyCounts(student);
  const conflicting = [];
  const skipped = [];
  const caseUpdates = [];
  let acceptedCases = 0;
  let unknownReviewerCases = 0;

  for (const item of cases) {
    const caseId = item.id || item.caseId;
    if (!caseId) {
      conflicting.push(`case:missing-id:${hash(item)}`);
      continue;
    }
    if (isAuthoritativeCase(item)) {
      skipped.push(`case:${caseId}:authoritative`);
      continue;
    }
    if (item.legacyUnverified === true && item.migrationVersion === ACADEMIC_MIGRATION_VERSION) {
      skipped.push(`case:${caseId}:already-marked`);
      continue;
    }
    const reviewer = item.verdict?.reviewedBy || item.verdict?.reviewerUid || item.reviewerUid || null;
    const reviewed = ["accepted", "returned"].includes(item.status);
    if (item.status === "accepted") acceptedCases += 1;
    if (reviewed && !reviewer) unknownReviewerCases += 1;
    caseUpdates.push({
      id: caseId,
      data: {
        schemaVersion: 1,
        courseRevision: "zaxab-2026",
        policyVersion: "academic-v1",
        migrationVersion: ACADEMIC_MIGRATION_VERSION,
        migratedAt: now,
        legacyUnverified: true,
        legacyReviewerKnown: reviewed ? !!reviewer : null,
        legacyReviewerResolution: reviewed ? (reviewer ? "known" : "unknown") : "not_reviewed",
        ...(reviewer ? { legacyReviewerUid: reviewer } : {}),
      },
    });
  }

  if (!cases.length && student.supervision?.accepted) {
    acceptedCases = Number(student.supervision.accepted) || 0;
    conflicting.push("cases:not-loaded:supervision-count-used");
  } else if (Number(student.supervision?.accepted || 0) !== acceptedCases) {
    conflicting.push(`cases:supervision-count:${student.supervision?.accepted || 0}:legacy-accepted:${acceptedCases}`);
  }

  const authoritativeProfile = isAuthoritativeProfile(existingProfile);
  if (authoritativeProfile) skipped.push("profile:authoritative-preserved");
  if (authoritativeProfile && (legacy.moduleScores || legacy.bookScores || legacy.assignmentFlags || cases.length)) {
    conflicting.push("profile:legacy-evidence-exists-alongside-authoritative-profile");
  }

  let credential = null;
  if (student.certificateGranted) {
    const activeServerCredential = credentials.find((item) => item.status === "active"
      && (!item.expiresAt || Date.parse(item.expiresAt) > Date.parse(now))
      && ["independent_practitioner", "school_master"].includes(item.type));
    const existingLegacy = credentials.find((item) => item.type === "legacy_exception" && item.status === "active"
      && (!item.expiresAt || Date.parse(item.expiresAt) > Date.parse(now)));
    if (activeServerCredential) {
      skipped.push("credential:active-server-credential-preserved");
      conflicting.push("certificateGranted:conflicts-with-server-credential");
    } else if (existingLegacy) {
      skipped.push(`credential:${existingLegacy.id}:already-exists`);
    } else {
      const credentialId = hash(`${uid}:legacy_exception:${ACADEMIC_MIGRATION_VERSION}`);
      credential = {
        id: credentialId,
        data: {
          uid,
          schemaVersion: 1,
          courseRevision: "zaxab-2026",
          migrationVersion: ACADEMIC_MIGRATION_VERSION,
          type: "legacy_exception",
          status: "active",
          credentialNumber: `RUKYA-LEGACY-${hash(`${uid}:legacy_exception`).slice(0, 8).toUpperCase()}`,
          reason: "Сертификат выдан до внедрения authoritative academic-модели.",
          policyVersion: "academic-v1",
          issuedAt: now,
          issuedBy: "migration-academic-v1",
          expiresAt: new Date(Date.parse(now) + 365 * 24 * 60 * 60 * 1000).toISOString(),
          evidenceSnapshot: { legacyUnverified: true, masteryVerified: false },
        },
      };
    }
  }

  const profileUpdate = authoritativeProfile ? null : {
    migrationVersion: ACADEMIC_MIGRATION_VERSION,
    legacyUnverified: {
      ...legacy,
      acceptedCases,
      unknownReviewerCases,
      capturedAt: now,
      note: "Legacy-данные не засчитываются как verified mastery. Требуется повторная аттестация.",
    },
    updatedAt: now,
  };

  return {
    skip: false,
    update: {
      academicMigrationVersion: ACADEMIC_MIGRATION_VERSION,
      academicMigratedAt: now,
    },
    profileUpdate,
    credential,
    caseUpdates,
    sourceCases: cases,
    sourceProfile: existingProfile,
    sourceCredentials: credentials,
    report: {
      status: "pending",
      imported: {
        legacyScores: legacy.moduleScores + legacy.bookScores,
        assignmentFlags: legacy.assignmentFlags,
        legacyCases: caseUpdates.length,
        legacyCredential: credential ? 1 : 0,
      },
      unverified: {
        moduleScores: legacy.moduleScores,
        bookScores: legacy.bookScores,
        assignmentFlags: legacy.assignmentFlags,
        acceptedCases,
        unknownReviewerCases,
      },
      conflicting,
      skipped,
      verifiedPassesCreated: 0,
      credential: credential ? "legacy_exception" : null,
    },
  };
}

/** Writes a Firestore backup before any migration write. The backup collection
 * is Admin-SDK-only and is intentionally absent from client rules. */
export async function applyMigration(db, uid, student, plan) {
  if (!plan || plan.skip) return { skipped: true };
  const backupRef = db.collection("migrationBackups").doc(`${ACADEMIC_MIGRATION_VERSION}:${uid}`);
  await backupRef.set({
    uid,
    migrationVersion: ACADEMIC_MIGRATION_VERSION,
    student,
    sourceProfile: plan.sourceProfile || null,
    sourceCredentials: plan.sourceCredentials || [],
    sourceCases: plan.sourceCases || [],
    profileUpdate: plan.profileUpdate,
    credential: plan.credential,
    caseUpdates: plan.caseUpdates,
    backupHash: hash({ student, plan }),
    createdAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  const batch = db.batch();
  batch.update(db.collection("students").doc(uid), plan.update);
  if (plan.profileUpdate) batch.set(db.collection("academicProfiles").doc(uid), plan.profileUpdate, { merge: true });
  if (plan.credential) batch.set(db.collection("credentials").doc(plan.credential.id), plan.credential.data, { merge: true });
  for (const item of plan.caseUpdates) {
    batch.set(db.collection("students").doc(uid).collection("cases").doc(item.id), item.data, { merge: true });
  }
  await batch.commit();
  return { skipped: false, credential: plan.credential?.id || null, casesUpdated: plan.caseUpdates.length };
}

function writeJson(file, value) {
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n", "utf8");
}

async function main() {
  const app = initializeApp({ credential: applicationDefault() });
  const db = getFirestore(app);
  const [students, profiles, credentials] = await Promise.all([
    db.collection("students").get(),
    db.collection("academicProfiles").get(),
    db.collection("credentials").get(),
  ]);
  const profileMap = new Map(profiles.docs.map((doc) => [doc.id, doc.data()]));
  const credentialList = credentials.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  const caseMap = new Map();
  await Promise.all(students.docs.map(async (doc) => {
    const snap = await db.collection("students").doc(doc.id).collection("cases").get();
    caseMap.set(doc.id, snap.docs.map((item) => ({ id: item.id, ...item.data() })));
  }));

  const plans = students.docs.map((doc) => {
    const student = { uid: doc.id, ...doc.data() };
    return {
      uid: doc.id,
      student,
      cases: caseMap.get(doc.id) || [],
      plan: planMigration(student, profileMap.get(doc.id), new Date().toISOString(), {
        cases: caseMap.get(doc.id) || [],
        credentials: credentialList.filter((item) => item.uid === doc.id),
      }),
    };
  });
  const pending = plans.filter((item) => !item.plan.skip);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const dir = path.join(ROOT, "backups");
  mkdirSync(dir, { recursive: true });
  const baseReport = {
    generatedAt: new Date().toISOString(),
    mode: APPLY ? "apply" : "dry-run",
    migrationVersion: ACADEMIC_MIGRATION_VERSION,
    summary: {
      students: students.size,
      skipped: plans.length - pending.length,
      pending: pending.length,
      conflicting: plans.reduce((sum, item) => sum + item.plan.report.conflicting.length, 0),
      verifiedPassesCreated: 0,
    },
    plans: plans.map((item) => ({ uid: item.uid, ...item.plan.report })),
  };
  writeJson(path.join(dir, `academic-v1-${APPLY ? "apply" : "dry-run"}-report-${stamp}.json`), baseReport);
  console.log(`Студентов: ${students.size}; уже обновлено: ${plans.length - pending.length}; к миграции: ${pending.length}.`);
  console.log(`Конфликтов: ${baseReport.summary.conflicting}. Legacy-данные остаются unverified.`);

  if (!APPLY) {
    console.log("Это СУХОЙ ПРОГОН — Firestore не изменён. Отчёт сохранён в backups/. Для применения добавьте --apply.");
    return;
  }

  writeJson(path.join(dir, `academic-v1-students-${stamp}.json`), Object.fromEntries(students.docs.map((doc) => [doc.id, doc.data()])));
  writeJson(path.join(dir, `academic-v1-profiles-${stamp}.json`), Object.fromEntries(profiles.docs.map((doc) => [doc.id, doc.data()])));
  writeJson(path.join(dir, `academic-v1-cases-${stamp}.json`), Object.fromEntries(caseMap));
  writeJson(path.join(dir, `academic-v1-credentials-${stamp}.json`), Object.fromEntries(credentials.docs.map((doc) => [doc.id, doc.data()])));

  const results = [];
  for (const item of pending) {
    try {
      const result = await applyMigration(db, item.uid, item.student, item.plan);
      results.push({ uid: item.uid, status: "applied", ...item.plan.report, ...result });
    } catch (error) {
      results.push({ uid: item.uid, status: "error", error: error.message, ...item.plan.report });
    }
  }
  const finalReport = {
    ...baseReport,
    mode: "apply",
    summary: {
      ...baseReport.summary,
      applied: results.filter((item) => item.status === "applied").length,
      errors: results.filter((item) => item.status === "error").length,
    },
    results,
  };
  writeJson(path.join(dir, `academic-v1-report-${stamp}.json`), finalReport);
  console.log(`Готово: применено ${finalReport.summary.applied}, ошибок ${finalReport.summary.errors}. Отчёт и backup сохранены в backups/.`);
  if (finalReport.summary.errors) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error("ОШИБКА:", error.message); process.exit(1); });
}
