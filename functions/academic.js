const { HttpsError } = require("firebase-functions/v1");
const { createAcademicService } = require("./academic-service");
const { POLICY } = require("./academic-policy");

const ERROR_CODES = new Set([
  "invalid-argument",
  "unauthenticated",
  "permission-denied",
  "not-found",
  "failed-precondition",
  "deadline-exceeded",
  "already-exists",
]);

function toHttpsError(error) {
  if (error instanceof HttpsError) return error;
  const code = ERROR_CODES.has(error?.code) ? error.code : "internal";
  return new HttpsError(code, error?.message || "Внутренняя ошибка академического сервиса");
}

function createAcademicFunctions({ functions, db, courseData, region }) {
  const service = createAcademicService({ db, courseData, policy: POLICY });
  const callable = (handler) => functions.region(region).https.onCall(async (data, context) => {
    if (!context.auth?.uid) throw new HttpsError("unauthenticated", "Нужен вход");
    try {
      return await handler(context.auth.uid, data || {}, context);
    } catch (error) {
      throw toHttpsError(error);
    }
  });

  const academicReconcile = functions.region(region).pubsub
    .schedule("0 3 * * *")
    .timeZone("Europe/Moscow")
    .onRun(async () => {
      const profiles = await db.collection("academicProfiles").get();
      for (const profile of profiles.docs) {
        await service.rebuildAcademicProfile(profile.id);
      }
      return null;
    });

  const academicVerifyCredential = functions.region(region).https.onCall(async (data) => {
    try { return await service.verifyCredential(data?.credentialNumber); }
    catch (error) { throw toHttpsError(error); }
  });

  return {
    academicVerifyCredential,
    academicReconcile,
    academicStartExam: callable((uid, data) => service.startExam(uid, data)),
    academicSubmitExam: callable((uid, data) => service.submitExam(uid, data)),
    academicSubmitAssignment: callable((uid, data) => service.submitAssignment(uid, data)),
    academicSubmitPracticeRecord: callable((uid, data) => service.submitPracticeRecord(uid, data)),
    academicSaveCase: callable((uid, data) => service.saveCase(uid, data)),
    academicCreateAssessment: callable((uid, data) => service.createAssessment(uid, data)),
    academicGetProfile: callable((uid) => service.getProfile(uid)),
    academicEvaluateCapstone: callable((uid) => service.evaluateCapstone(uid)),
    academicSubmitCapstone: callable((uid, data) => service.submitCapstone(uid, data)),
    academicIssueCredential: callable((uid, data) => service.issueCredential(uid, data)),
    academicIssueLegacyException: callable((uid, data) => service.issueLegacyException(uid, data)),
    academicRevokeCredential: callable((uid, data) => service.revokeCredential(uid, data)),
    academicGetMasterTrack: callable((uid, data) => service.getMasterTrack(uid, data)),
    academicSubmitMasterCase: callable((uid, data) => service.submitMasterCase(uid, data)),
    academicSubmitRepetition: callable((uid, data) => service.submitRepetition(uid, data)),
    academicGetDueRepetition: callable((uid) => service.getDueRepetition(uid)),
    academicListPracticeRecords: callable((uid, data) => service.listPracticeRecords(uid, data)),
    academicListAssessments: callable((uid, data) => service.listAssessments(uid, data)),
    academicGetStudentProfile: callable((uid, data) => service.getStudentAcademicProfile(uid, data)),
    academicGetMentorProfile: callable((uid) => service.getMentorProfile(uid)),
    academicSaveCalibrationSet: callable((uid, data) => service.saveCalibrationSet(uid, data)),
    academicSubmitCalibrationReview: callable((uid, data) => service.submitCalibrationReview(uid, data)),
    academicRebuildProfile: callable(async (uid, data) => {
      await service.isStaff(uid).then((allowed) => {
        if (!allowed) throw new HttpsError("permission-denied", "Требуются права наставника");
      });
      const studentUid = String(data?.studentUid || "").trim();
      if (!studentUid) throw new HttpsError("invalid-argument", "Нужен ученик");
      return service.rebuildAcademicProfile(studentUid);
    }),
  };
}

module.exports = { createAcademicFunctions, toHttpsError };
