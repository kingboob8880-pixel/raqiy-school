import { httpsCallable } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import { functions, db } from "./firebase-init.js?v=4";
import { collection, getDocs, limit, orderBy, query } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";

const call = (name) => httpsCallable(functions, name);

async function invoke(name, payload = {}) {
  try {
    const result = await call(name)(payload);
    return result.data;
  } catch (error) {
    const wrapped = new Error(error?.message || "Не удалось выполнить академическую операцию");
    wrapped.code = error?.code || "internal";
    wrapped.details = error?.details;
    throw wrapped;
  }
}

export const startAcademicExam = (kind, targetId, requestId) => invoke("academicStartExam", { kind, targetId, requestId });
export const submitAcademicExam = (attemptId, answers, requestId) => invoke("academicSubmitExam", { attemptId, answers, requestId });
export const submitAcademicAssignment = (assignmentId, response, payload, requestId) => invoke("academicSubmitAssignment", { assignmentId, response, payload, requestId });
export const submitAcademicPracticeRecord = (payload) => invoke("academicSubmitPracticeRecord", payload);
export const saveAcademicCase = (payload) => invoke("academicSaveCase", payload);
export const createAcademicAssessment = (payload) => invoke("academicCreateAssessment", payload);
export const getAcademicProfile = () => invoke("academicGetProfile");
export const evaluateAcademicCapstone = () => invoke("academicEvaluateCapstone");
export const submitAcademicCapstone = (graduateCodeAcknowledged) => invoke("academicSubmitCapstone", { graduateCodeAcknowledged });
export const issueAcademicCredential = (payload) => invoke("academicIssueCredential", payload);
export const issueAcademicLegacyException = (payload) => invoke("academicIssueLegacyException", payload);
export const revokeAcademicCredential = (payload) => invoke("academicRevokeCredential", payload);
export const verifyAcademicCredential = (credentialNumber) => invoke("academicVerifyCredential", { credentialNumber });
export const getAcademicMasterTrack = (studentUid) => invoke("academicGetMasterTrack", studentUid ? { studentUid } : {});
export const submitAcademicMasterCase = (payload) => invoke("academicSubmitMasterCase", payload);
export const submitAcademicRepetition = (payload) => invoke("academicSubmitRepetition", payload);
export const getDueAcademicRepetition = () => invoke("academicGetDueRepetition");
export const listAcademicPracticeRecords = (studentUid) => invoke("academicListPracticeRecords", studentUid ? { studentUid } : {});
export const listAcademicAssessments = (studentUid) => invoke("academicListAssessments", { studentUid });
export const getAcademicStudentProfile = (studentUid) => invoke("academicGetStudentProfile", { studentUid });
export const getAcademicMentorProfile = () => invoke("academicGetMentorProfile");
export const saveAcademicCalibrationSet = (payload) => invoke("academicSaveCalibrationSet", payload);
export const submitAcademicCalibrationReview = (payload) => invoke("academicSubmitCalibrationReview", payload);
export const rebuildAcademicProfile = (studentUid) => invoke("academicRebuildProfile", { studentUid });

export async function listAcademicReviewQueue() {
  const snap = await getDocs(query(collection(db, "reviewQueue"), orderBy("priority", "asc"), limit(100)));
  return snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
}
