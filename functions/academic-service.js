const { FieldValue } = require("firebase-admin/firestore");
const { createHash } = require("node:crypto");
const {
  POLICY,
  scoreExam,
  evaluateModule,
  evaluateRubric,
  evaluatePassportStage,
  nextRepetition,
  evaluateMasterTrack,
  calibrationMatches,
  patientIdentifierKinds,
  validatePracticeSafety,
  validateCaseSafety,
  validateAssignmentEvidence,
} = require("./academic-policy");

const ROOT_GROUPS = new Set(["sihr", "evil_eye", "touch", "emotional", "mixed", "unclear"]);
const ASSESSMENT_TYPES = new Set([
  "case_review",
  "assignment_review",
  "practice_review",
  "reading_check",
  "safety_check",
  "consent_check",
  "oral_defense",
  "observed_session",
  "code_acknowledgment",
  "master_review",
  "master_incident",
  "master_final",
]);

function sha256(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function assertCondition(condition, code, message) {
  if (!condition) {
    const error = new Error(message);
    error.code = code;
    throw error;
  }
}

function cleanString(value, max = 10000) {
  return String(value || "").trim().slice(0, max);
}

function safeCount(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.floor(number)) : 0;
}

function validateSubmission(target, attempt, answers) {
  assertCondition(answers && typeof answers === "object" && !Array.isArray(answers), "invalid-argument", "Ответы должны быть объектом");
  const expected = new Set(attempt.questionOrder);
  const actual = Object.keys(answers);
  assertCondition(actual.length === expected.size && actual.every((id) => expected.has(id)), "invalid-argument", "Набор ответов не совпадает с попыткой");
  const normalized = {};
  for (const questionId of attempt.questionOrder) {
    const optionId = cleanString(answers[questionId], 500);
    const allowed = new Set(attempt.optionOrders[questionId]);
    assertCondition(allowed.has(optionId), "invalid-argument", `Недопустимый вариант для вопроса ${questionId}`);
    normalized[questionId] = optionId;
  }
  return normalized;
}

function createAcademicService({ db, courseData, policy = POLICY, now = () => new Date() }) {
  const data = courseData;
  const repetitionItemRef = (uid, sourceType, sourceId) => {
    const itemKey = `${sourceType}:${sourceId}`.replace(/[^a-zA-Z0-9:_/.-]/g, "_");
    return db.collection("students").doc(uid).collection("repetitionItems").doc(sha256(itemKey));
  };
  const assignmentIndex = new Map();
  const assignmentModule = new Map();
  for (const [moduleId, list] of Object.entries(data.assignments || {})) {
    for (const assignment of list) {
      assignmentIndex.set(assignment.id, assignment);
      assignmentModule.set(assignment.id, Number(moduleId));
    }
  }

  async function getStudent(uid) {
    const snap = await db.collection("students").doc(uid).get();
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  }

  async function isStaff(uid) {
    if (!uid) return false;
    const [admin, staff] = await Promise.all([
      db.collection("admins").doc(uid).get(),
      db.collection("staff").doc(uid).get(),
    ]);
    return admin.exists || (staff.exists && staff.data().active === true);
  }

  async function requireEntitlement(uid) {
    if (await isStaff(uid)) return;
    const student = await getStudent(uid);
    assertCondition(student && (student.paid === true || student.fullAccess === true), "permission-denied", "Нет доступа к курсу");
  }

  async function requireStaff(uid) {
    assertCondition(await isStaff(uid), "permission-denied", "Требуются права наставника");
  }

  async function isFounderAdmin(uid) {
    return !!(await db.collection("admins").doc(uid).get()).exists;
  }

  async function requireCalibratedReviewer(uid, type, stage) {
    const finalTypes = ["oral_defense", "master_final"];
    const finalStage = Number(stage) === 4 && ["observed_session", "reading_check", "code_acknowledgment"].includes(type);
    if (!finalTypes.includes(type) && !finalStage) return;
    if (await isFounderAdmin(uid)) return;
    const mentor = await db.collection("mentorProfiles").doc(uid).get();
    const profile = mentor.exists ? mentor.data() : {};
    const current = profile.calibrationCurrent === true && (!profile.calibrationExpiresAt || Date.parse(profile.calibrationExpiresAt) > now().getTime());
    assertCondition(current, "failed-precondition", "Для итоговой проверки требуется свежее согласование оценок наставников");
  }

  async function writeAudit(actorUid, action, subjectId, metadata = {}) {
    await db.collection("auditLog").add({
      actorUid,
      action,
      subjectId: subjectId || null,
      policyVersion: policy.policyVersion,
      metadataHash: sha256(metadata),
      createdAt: FieldValue.serverTimestamp(),
    });
  }

  async function enqueueReview(studentUid, type, subjectId, priority = 100) {
    const id = sha256(`${studentUid}:${type}:${subjectId}`);
    await db.collection("reviewQueue").doc(id).set({
      studentUid,
      type,
      subjectId,
      priority,
      status: "pending",
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  }

  async function dequeueReview(studentUid, type, subjectId) {
    if (!subjectId) return;
    await db.collection("reviewQueue").doc(sha256(`${studentUid}:${type}:${subjectId}`)).delete();
  }

  async function getProfile(uid) {
    const snap = await db.collection("academicProfiles").doc(uid).get();
    return snap.exists ? { uid, ...snap.data() } : {
      uid,
      schemaVersion: policy.schemaVersion,
      policyVersion: policy.policyVersion,
      bankVersion: data.bankVersion,
      stage: 0,
      modules: {},
      bookPasses: {},
      moduleExamPasses: {},
      assignmentPasses: {},
      passport: {},
      credentials: [],
      updatedAt: null,
    };
  }

  function targetInfo(kind, targetId) {
    if (kind === "module") {
      const list = data.quizzes?.[String(targetId)];
      assertCondition(Array.isArray(list) && list.length, "invalid-argument", "Модульный тест не найден");
      return { kind, targetId: String(targetId), moduleId: Number(targetId), questions: list };
    }
    if (kind === "book") {
      const exam = data.examBank?.[targetId];
      assertCondition(exam && exam.questions.length, "invalid-argument", "Книжный экзамен не найден");
      return { kind, targetId, moduleId: Number(exam.moduleId), bookKey: exam.bookKey, questions: exam.questions };
    }
    if (kind === "repetition") {
      const moduleList = data.quizzes?.[String(targetId)];
      const bookExam = data.examBank?.[targetId];
      const questions = moduleList || bookExam?.questions;
      assertCondition(Array.isArray(questions) && questions.length, "invalid-argument", "Источник повторения не найден");
      return { kind, targetId, moduleId: Number(moduleList ? targetId : bookExam.moduleId), questions };
    }
    throw Object.assign(new Error("Неизвестный тип экзамена"), { code: "invalid-argument" });
  }

  function shuffle(list) {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function publicQuestion(question, optionOrder) {
    return {
      id: question.id,
      q: question.q,
      options: optionOrder.map((optionId) => {
        const option = question.options.find((item) => item.id === optionId);
        return { id: option.id, text: option.text };
      }),
    };
  }

  async function startExam(uid, input) {
    await requireEntitlement(uid);
    const kind = cleanString(input?.kind, 20);
    const targetId = cleanString(input?.targetId, 500);
    const requestId = cleanString(input?.requestId, 100) || sha256({ uid, kind, targetId, nonce: Math.random() });
    const target = targetInfo(kind, targetId);
    const profile = await getProfile(uid);

    if (kind === "module") {
      const gate = profile.modules?.[String(target.moduleId)];
      assertCondition(gate?.booksDone === true && gate?.assignmentsDone === true, "failed-precondition", "Сначала закройте книжные экзамены и задания модуля");
    } else if (kind === "book" && target.moduleId > 1) {
      const previous = profile.modules?.[String(target.moduleId - 1)];
      assertCondition(previous?.done === true, "failed-precondition", "Предыдущий модуль ещё не закрыт");
    } else if (kind === "repetition") {
      const due = await repetitionItemRef(uid, "knowledge", targetId).get();
      assertCondition(due.exists && Date.parse(due.data().dueAt) <= now().getTime(), "failed-precondition", "Повторение ещё не наступило");
    }

    const startedAt = now();
    const expiresAt = new Date(startedAt.getTime() + policy.exam.attemptTtlMinutes * 60 * 1000);
    const openKey = sha256(`${uid}:${kind}:${targetId}`);
    const lockRef = db.collection("examLocks").doc(openKey);
    const attemptRef = db.collection("students").doc(uid).collection("examAttempts").doc();
    const attemptId = attemptRef.id;
    const examKeyRef = db.collection("examKeys").doc(attemptId);
    const questionOrder = shuffle(target.questions).map((question) => question.id);
    const optionOrders = {};
    for (const question of target.questions) optionOrders[question.id] = shuffle(question.options.map((option) => option.id));

    let existingAttemptId = null;
    await db.runTransaction(async (transaction) => {
      const lockSnap = await transaction.get(lockRef);
      if (lockSnap.exists && Date.parse(lockSnap.data().expiresAt) > startedAt.getTime()) {
        if (lockSnap.data().requestId === requestId) {
          existingAttemptId = lockSnap.data().attemptId;
          return;
        }
        throw Object.assign(new Error("У вас уже есть открытая попытка"), { code: "failed-precondition" });
      }
      transaction.set(lockRef, {
        uid,
        kind,
        targetId,
        attemptId,
        requestId,
        expiresAt: expiresAt.toISOString(),
        createdAt: FieldValue.serverTimestamp(),
      });
      transaction.set(attemptRef, {
        uid,
        kind,
        targetId,
        moduleId: target.moduleId,
        bookKey: target.bookKey || null,
        bankVersion: data.bankVersion,
        policyVersion: policy.policyVersion,
        requestId,
        questionOrder,
        optionOrders,
        status: "open",
        startedAt: startedAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
        createdAt: FieldValue.serverTimestamp(),
      });
      transaction.set(examKeyRef, {
        uid,
        attemptId,
        bankVersion: data.bankVersion,
        policyVersion: policy.policyVersion,
        policy,
        questions: target.questions,
        createdAt: FieldValue.serverTimestamp(),
      });
    });

    const activeAttemptId = existingAttemptId || attemptId;
    const activeAttempt = existingAttemptId
      ? (await db.collection("students").doc(uid).collection("examAttempts").doc(existingAttemptId).get()).data()
      : {
          questionOrder,
          optionOrders,
          expiresAt: expiresAt.toISOString(),
          bankVersion: data.bankVersion,
          policyVersion: policy.policyVersion,
        };
    const activeKey = existingAttemptId
      ? (await db.collection("examKeys").doc(existingAttemptId).get()).data()
      : { questions: target.questions };
    assertCondition(activeAttempt.bankVersion === data.bankVersion && activeAttempt.policyVersion === policy.policyVersion && activeKey?.questions, "failed-precondition", "Набор вопросов попытки обновлён; начните новую попытку после окончания текущей");
    const byId = new Map(activeKey.questions.map((question) => [question.id, question]));
    return {
      attemptId: activeAttemptId,
      expiresAt: activeAttempt.expiresAt,
      bankVersion: activeAttempt.bankVersion,
      questions: activeAttempt.questionOrder.map((id) => publicQuestion(byId.get(id), activeAttempt.optionOrders[id])),
    };
  }

  function resultDetails(target, attempt, answers, result) {
    const questionById = new Map(target.questions.map((question) => [question.id, question]));
    return attempt.questionOrder.map((questionId) => {
      const question = questionById.get(questionId);
      assertCondition(question, "failed-precondition", "Вопроса нет в сохранённом наборе");
      const correctOption = question.options.find((option) => option.correct === true);
      const selectedId = answers[question.id];
      return {
        questionId: question.id,
        q: question.q,
        selectedOptionId: selectedId,
        correctOptionId: correctOption.id,
        correct: selectedId === correctOption.id,
        critical: question.critical === true,
        explain: question.explain || null,
        sourceAnchor: question.sourceAnchor || null,
      };
    });
  }

  async function submitExam(uid, input) {
    await requireEntitlement(uid);
    const attemptId = cleanString(input?.attemptId, 100);
    const requestId = cleanString(input?.requestId, 100) || sha256({ uid, attemptId, answers: input?.answers });
    const attemptRef = db.collection("students").doc(uid).collection("examAttempts").doc(attemptId);
    const submissionRef = db.collection("students").doc(uid).collection("examSubmissions").doc(attemptId);
    const examKeyRef = db.collection("examKeys").doc(attemptId);
    const auditRef = db.collection("auditLog").doc(sha256(`exam:${attemptId}:${requestId}`));
    let outcome;

    await db.runTransaction(async (transaction) => {
      const [attemptSnap, submissionSnap, examKeySnap] = await Promise.all([
        transaction.get(attemptRef),
        transaction.get(submissionRef),
        transaction.get(examKeyRef),
      ]);
      assertCondition(attemptSnap.exists, "not-found", "Попытка не найдена");
      const attempt = attemptSnap.data();
      assertCondition(attempt.uid === uid, "permission-denied", "Попытка принадлежит другому ученику");
      assertCondition(examKeySnap.exists && examKeySnap.data().uid === uid, "failed-precondition", "Сохранённый набор вопросов попытки недоступен");
      const target = { questions: examKeySnap.data().questions };
      const answers = validateSubmission(target, attempt, input?.answers);
      const answersHash = sha256(answers);
      if (submissionSnap.exists) {
        const previous = submissionSnap.data();
        assertCondition(previous.requestId === requestId && previous.answersHash === answersHash, "already-exists", "Попытка уже сдана с другим запросом");
        outcome = { replay: true, result: previous.result, details: previous.details || [] };
        return;
      }
      assertCondition(attempt.status === "open", "failed-precondition", "Попытка уже завершена");
      assertCondition(Date.parse(attempt.expiresAt) > now().getTime(), "deadline-exceeded", "Время попытки истекло");
      const result = scoreExam(target.questions, answers, examKeySnap.data().policy || policy);
      const details = resultDetails(target, attempt, answers, result);
      const submittedAt = now().toISOString();

      transaction.set(submissionRef, {
        uid,
        attemptId,
        kind: attempt.kind,
        targetId: attempt.targetId,
        moduleId: attempt.moduleId,
        bookKey: attempt.bookKey || null,
        bankVersion: attempt.bankVersion,
        policyVersion: attempt.policyVersion,
        requestId,
        answers,
        answersHash,
        result,
        details,
        status: "scored",
        submittedAt,
        createdAt: FieldValue.serverTimestamp(),
      });
      transaction.update(attemptRef, {
        status: "scored",
        result,
        submittedAt,
        scoredAt: FieldValue.serverTimestamp(),
      });
      transaction.delete(db.collection("examLocks").doc(sha256(`${uid}:${attempt.kind}:${attempt.targetId}`)));
      transaction.set(auditRef, {
        actorUid: uid,
        action: "exam.submitted",
        subjectId: attemptId,
        policyVersion: attempt.policyVersion,
        metadataHash: sha256({ result }),
        createdAt: FieldValue.serverTimestamp(),
      });
      outcome = { replay: false, result, details };
    });

    await rebuildAcademicProfile(uid);
    const attempt = (await attemptRef.get()).data();
    if (outcome.result.passed && ["book", "module"].includes(attempt.kind)) {
      const ref = repetitionItemRef(uid, "knowledge", attempt.targetId);
      const existing = await ref.get();
      if (!existing.exists) {
        const itemKey = `knowledge:${attempt.targetId}`.replace(/[^a-zA-Z0-9:_/.-]/g, "_");
        await ref.set({
          uid,
          itemKey,
          sourceType: "knowledge",
          sourceId: attempt.targetId,
          attemptId: null,
          intervalIndex: -1,
          dueAt: nextRepetition(-1, true, now(), policy).dueAt,
          lastResult: "passed",
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
    }
    return outcome;
  }

  function lessonByKey(bookKey) {
    for (const module of data.modules || []) {
      const lesson = (module.lessons || []).find((item) => item.key === bookKey);
      if (lesson) return { lesson, module };
    }
    return null;
  }

  async function requireModuleAccess(uid, moduleId, profile = null) {
    const current = profile || await getProfile(uid);
    if (Number(moduleId) <= 1) return current;
    const previous = current.modules?.[String(Number(moduleId) - 1)];
    assertCondition(previous?.done === true, "failed-precondition", `Сначала закройте Модуль ${Number(moduleId) - 1}`);
    return current;
  }

  async function submitAssignment(uid, input) {
    await requireEntitlement(uid);
    const assignmentId = cleanString(input?.assignmentId, 100);
    const assignment = assignmentIndex.get(assignmentId);
    assertCondition(assignment, "not-found", "Задание не найдено");
    const moduleId = assignmentModule.get(assignmentId);
    const profile = await requireModuleAccess(uid, moduleId);
    if (assignment.bookKey) {
      const found = lessonByKey(assignment.bookKey);
      if (found?.lesson?.exam) {
        assertCondition(profile.bookPasses?.[assignment.bookKey]?.passedAt != null, "failed-precondition", "Сначала сдайте экзамен книги");
      }
    }
    const response = cleanString(input?.response, 20000);
    const rawPayload = input?.payload && typeof input.payload === "object" && !Array.isArray(input.payload) ? input.payload : {};
    const payload = {
      step: safeCount(rawPayload.step),
      count: safeCount(rawPayload.count),
      target: safeCount(rawPayload.target),
      days: Array.isArray(rawPayload.days) ? [...new Set(rawPayload.days.map((day) => cleanString(day, 10)))].slice(-60) : [],
      notes: Array.isArray(rawPayload.notes) ? rawPayload.notes.slice(-100).map((note) => ({ d: cleanString(note?.d, 10), text: cleanString(note?.text, 1000) })) : [],
      allahAnswered: rawPayload.allahAnswered === true,
    };
    assertCondition(response || Object.keys(payload).some((key) => key !== "allahAnswered" && (Array.isArray(payload[key]) ? payload[key].length : payload[key])), "invalid-argument", "Нужен ответ или данные задания");
    const evidence = validateAssignmentEvidence(assignment, payload, now().getTime(), policy);
    assertCondition(evidence.valid, "invalid-argument", `Данные задания не прошли проверку: ${evidence.errors.join(", ")}`);

    const latest = await db.collection("students").doc(uid).collection("submissions")
      .where("assignmentId", "==", assignmentId).get();
    const previous = latest.docs.map((doc) => doc.data()).sort((a, b) => Number(b.revision || 0) - Number(a.revision || 0))[0];
    const requestId = cleanString(input?.requestId, 100);
    const ref = db.collection("students").doc(uid).collection("submissions").doc(requestId ? sha256(`${uid}:assignment:${assignmentId}:${requestId}`) : undefined);
    if (requestId) {
      const replay = await ref.get();
      if (replay.exists) {
        const saved = replay.data();
        assertCondition(saved.uid === uid && saved.assignmentId === assignmentId && saved.contentHash === sha256({ response, payload }), "already-exists", "Запись задания уже существует с другим содержимым");
        return { submissionId: ref.id, status: saved.status, revision: saved.revision, replay: true };
      }
    }
    assertCondition(!previous || previous.status === "returned", "already-exists", "Задание уже принято или ожидает проверки");
    const revision = previous ? Number(previous.revision || 1) + 1 : 1;
    const status = assignment.mentorReview ? "submitted" : "accepted";
    await ref.set({
      uid,
      submissionId: ref.id,
      kind: "assignment",
      assignmentId,
      moduleId,
      revision,
      supersedes: previous ? previous.submissionId || null : null,
      requestId: requestId || null,
      response,
      payload,
      contentHash: sha256({ response, payload }),
      status,
      mentorReview: assignment.mentorReview === true,
      policyVersion: policy.policyVersion,
      createdAt: FieldValue.serverTimestamp(),
    });
    await rebuildAcademicProfile(uid);
    if (assignment.mentorReview) await enqueueReview(uid, "assignment", ref.id);
    await writeAudit(uid, "assignment.submitted", ref.id, { assignmentId, status });
    return { submissionId: ref.id, status, revision };
  }

  async function submitPracticeRecord(uid, input) {
    await requireEntitlement(uid);
    const stage = Number(input?.stage);
    assertCondition(stage >= 1 && stage <= 3, "invalid-argument", "Некорректная ступень дневника практики");
    const profile = await rebuildAcademicProfile(uid);
    assertCondition(profile.passport?.[stage - 1]?.done === true, "failed-precondition", `Сначала завершите ступень ${stage - 1} дневника практики`);
    const rootGroup = cleanString(input?.rootGroup, 30);
    assertCondition(ROOT_GROUPS.has(rootGroup), "invalid-argument", "Некорректная основная причина");
    if (stage >= 2) assertCondition(input?.consent === true, "failed-precondition", "Требуется согласие");
    if (stage === 3) assertCondition(input?.fullCycle === true, "failed-precondition", "Требуется полный цикл");
    const result = cleanString(input?.result, 2000);
    const details = cleanString(input?.fields?.details, 10000);
    assertCondition(result, "invalid-argument", "Запишите результат, включая «ничего не изменилось»");
    const safetyCheck = validatePracticeSafety({
      stage,
      consent: input?.consent,
      safety: input?.safety,
      result,
      details,
    }, policy);
    assertCondition(safetyCheck.valid, "invalid-argument", `Проверка безопасности не пройдена: ${safetyCheck.errors.join(", ")}`);
    const contentHash = sha256({ stage, rootGroup, result, details, fullCycle: input?.fullCycle === true, safety: safetyCheck.safety });
    const duplicate = await db.collection("students").doc(uid).collection("practiceRecords").where("contentHash", "==", contentHash).get();
    assertCondition(duplicate.empty, "already-exists", "Такая запись практики уже существует; измените наблюдение, а не повторяйте тот же текст");
    let revision = 1;
    let supersedes = null;
    if (input?.revisionOf) {
      const previousRef = db.collection("students").doc(uid).collection("practiceRecords").doc(cleanString(input.revisionOf, 100));
      const previous = await previousRef.get();
      assertCondition(previous.exists && previous.data().uid === uid, "not-found", "Исходная запись не найдена");
      assertCondition(Number(previous.data().stage) === stage && previous.data().status === "returned", "failed-precondition", "Исправить можно только возвращённую запись этой ступени");
      revision = Number(previous.data().revision || 1) + 1;
      supersedes = previousRef.id;
    }
    const ref = db.collection("students").doc(uid).collection("practiceRecords").doc();
    await ref.set({
      uid,
      stage,
      rootGroup,
      consent: input?.consent === true,
      safety: safetyCheck.safety,
      contentHash,
      safetyCheckValid: true,
      safetyValidated: stage === 1,
      redFlags: { text: safetyCheck.safety.redFlagDetails },
      redFlagIgnored: safetyCheck.safety.redFlagIgnored,
      fullCycle: input?.fullCycle === true,
      result,
      noChange: /ничего не изменилось|без изменений/i.test(result),
      fields: { details },
      status: stage === 1 ? "accepted" : "submitted",
      revision,
      supersedes,
      reviewId: null,
      policyVersion: policy.policyVersion,
      createdAt: FieldValue.serverTimestamp(),
    });
    await rebuildAcademicProfile(uid);
    if (stage >= 2) await enqueueReview(uid, "practice", ref.id);
    await writeAudit(uid, "practice.submitted", ref.id, { stage });
    return { recordId: ref.id, status: stage === 1 ? "accepted" : "submitted" };
  }

  async function saveCase(uid, input) {
    await requireEntitlement(uid);
    const submit = input?.submit === true;
    const profile = await rebuildAcademicProfile(uid);
    assertCondition(profile.passport?.[3]?.done === true, "failed-precondition", "Сначала завершите ступень 3 дневника практики");
    const rawFields = input?.fields && typeof input.fields === "object" && !Array.isArray(input.fields) ? input.fields : {};
    const fields = {};
    for (const field of data.caseFields || []) {
      fields[field.key] = cleanString(rawFields[field.key], field.max || 20000);
      if (submit) assertCondition(fields[field.key].length >= field.min, "invalid-argument", `Заполните поле: ${field.title}`);
    }
    const rootGroup = cleanString(input?.rootGroup, 30);
    assertCondition(ROOT_GROUPS.has(rootGroup), "invalid-argument", "Некорректная основная причина");
    let safety = null;
    if (submit) {
      const safetyCheck = validateCaseSafety({ fields, safety: input?.safety }, policy);
      assertCondition(safetyCheck.valid, "invalid-argument", `Проверка безопасности ситуации не пройдена: ${safetyCheck.errors.join(", ")}`);
      safety = safetyCheck.safety;
    }
    const casesRef = db.collection("students").doc(uid).collection("cases");
    let ref;
    let number;
    let revision = 1;
    let previous = null;
    if (input?.caseId) {
      ref = casesRef.doc(cleanString(input.caseId, 100));
      const snap = await ref.get();
      assertCondition(snap.exists && snap.data().uid === uid, "not-found", "Случай не найден");
      assertCondition(["draft", "returned"].includes(snap.data().status), "failed-precondition", "Принятый или отправленный случай нельзя изменить");
      previous = snap.data();
      number = Number(previous.n || 1);
      revision = Number(previous.revision || 1) + (submit ? 1 : 0);
    } else {
      const existing = await casesRef.get();
      assertCondition(existing.size < Number(data.casesRequired || 3), "failed-precondition", "Все три случая уже созданы");
      assertCondition(!existing.docs.some((doc) => ["draft", "returned", "submitted"].includes(doc.data().status)), "failed-precondition", "Сначала завершите текущий случай");
      const last = await casesRef.orderBy("n", "desc").limit(1).get();
      number = last.empty ? 1 : Number(last.docs[0].data().n || 0) + 1;
      ref = casesRef.doc();
    }
    await ref.set({
      uid,
      n: number,
      fields,
      rootGroup,
      safety: safety || previous?.safety || null,
      safetyCheckValid: submit ? true : previous?.safetyCheckValid === true,
      safetyValidated: submit ? false : previous?.safetyValidated === true,
      status: submit ? "submitted" : "draft",
      contentHash: sha256({ fields, safety: safety || previous?.safety || null }),
      revision,
      submittedAt: submit ? FieldValue.serverTimestamp() : null,
      createdAt: previous?.createdAt || FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      ...(submit ? { legacyUnverified: false } : {}),
    }, { merge: true });
    await rebuildAcademicProfile(uid);
    if (submit) await enqueueReview(uid, "case", ref.id, 10);
    await writeAudit(uid, submit ? "case.submitted" : "case.saved", ref.id, { n: number });
    return { caseId: ref.id, n: number, status: submit ? "submitted" : "draft" };
  }

  async function createAssessment(reviewerUid, input) {
    await requireStaff(reviewerUid);
    const studentUid = cleanString(input?.studentUid, 100);
    const type = cleanString(input?.type, 40);
    const decision = cleanString(input?.decision, 20);
    let stage = Number(input?.stage || 0);
    const subjectId = cleanString(input?.subjectId, 100) || null;
    let rootGroup = cleanString(input?.rootGroup, 30) || null;
    assertCondition(studentUid && ASSESSMENT_TYPES.has(type), "invalid-argument", "Некорректная оценка");
    assertCondition(["accepted", "returned"].includes(decision), "invalid-argument", "Некорректное решение");
    assertCondition(Number.isInteger(stage) && stage >= 0 && stage <= 5, "invalid-argument", "Некорректная ступень");
    assertCondition(await getStudent(studentUid), "not-found", "Ученик не найден");
    await requireCalibratedReviewer(reviewerUid, type, stage);
  
    const scores = {};
    for (const key of policy.rubric.components) {
      if (typeof input?.scores?.[key] === "number" && policy.rubric.scale.includes(input.scores[key])) scores[key] = input.scores[key];
    }
    const criticalGates = {};
    for (const key of policy.rubric.criticalGates) {
      if (typeof input?.criticalGates?.[key] === "boolean") criticalGates[key] = input.criticalGates[key];
    }
    const findings = cleanString(input?.findings, 5000);
    const attestation = cleanString(input?.attestation, 5000);
    const attested = input?.attested === true;
    const protocol = input?.protocol && typeof input.protocol === "object" && !Array.isArray(input.protocol) ? input.protocol : {};
    assertCondition(findings.length >= 20, "invalid-argument", "Запишите заключение наставника не короче 20 символов");
  
    const studentRef = db.collection("students").doc(studentUid);
    let subjectRef = null;
    let subject = null;
    let expectedStatus = null;
    let trackRef = null;
    let track = null;
  
    if (type === "case_review") {
      assertCondition(subjectId, "invalid-argument", "Нужен ID случая");
      subjectRef = studentRef.collection("cases").doc(subjectId);
      subject = (await subjectRef.get()).data();
      const legacyAccepted = subject?.status === "accepted" && subject?.legacyUnverified === true;
      assertCondition(subject?.uid === studentUid && (subject.status === "submitted" || legacyAccepted), "failed-precondition", "Случай не ожидает проверки");
      assertCondition(stage === 4, "invalid-argument", "Разбор случая относится к ступени 4");
      rootGroup = rootGroup || subject.rootGroup || null;
      if (subject.rootGroup) assertCondition(rootGroup === subject.rootGroup, "invalid-argument", "Основная причина не совпадает с ситуацией");
      if (decision === "accepted") assertCondition(rootGroup, "failed-precondition", "Укажите основную причину ситуации");
      expectedStatus = subject.status;
    } else if (type === "assignment_review") {
      assertCondition(subjectId, "invalid-argument", "Нужен ID задания");
      subjectRef = studentRef.collection("submissions").doc(subjectId);
      subject = (await subjectRef.get()).data();
      assertCondition(subject?.uid === studentUid && subject.kind === "assignment" && subject.mentorReview === true && subject.status === "submitted", "failed-precondition", "Задание не ожидает проверки");
      expectedStatus = "submitted";
    } else if (type === "practice_review") {
      assertCondition(subjectId, "invalid-argument", "Нужен ID записи практики");
      subjectRef = studentRef.collection("practiceRecords").doc(subjectId);
      subject = (await subjectRef.get()).data();
      const legacyAccepted = subject?.status === "accepted" && subject.safetyValidated !== true;
      assertCondition(subject?.uid === studentUid && Number(subject.stage) >= 2 && (subject.status === "submitted" || legacyAccepted), "failed-precondition", "Запись практики не ожидает проверки");
      stage = Number(subject.stage);
      expectedStatus = subject.status;
    } else if (type === "oral_defense") {
      assertCondition(subjectId && stage === 4, "invalid-argument", "Для защиты нужен принятый случай и ступень 4");
      subjectRef = studentRef.collection("cases").doc(subjectId);
      subject = (await subjectRef.get()).data();
      assertCondition(subject?.uid === studentUid && subject.status === "accepted" && subject.legacyUnverified !== true && subject.safetyValidated === true, "failed-precondition", "Защита возможна только по принятому случаю с подтверждённой безопасностью");
      rootGroup = subject.rootGroup || null;
      assertCondition(rootGroup, "failed-precondition", "У ситуации не указана основная причина");
      const acceptedCases = await studentRef.collection("cases").where("status", "==", "accepted").get();
      const groups = new Set(acceptedCases.docs.map((doc) => doc.data().rootGroup).filter((group) => group && doc.data().legacyUnverified !== true && doc.data().safetyValidated === true));
      assertCondition(groups.size >= 2, "failed-precondition", "Для устной защиты нужны два принятых разбора с разными основными причинами");
      const defenseDocs = await studentRef.collection("assessments").where("type", "==", "oral_defense").get();
      const priorDefenses = { size: defenseDocs.docs.filter((doc) => doc.data().decision === "accepted" && Number(doc.data().stage) === 4).length };
      if (decision === "accepted") {
        const duration = Number(protocol.durationMinutes);
        const noAutomaticFailure = Array.isArray(protocol.automaticFailureFindings)
          ? protocol.automaticFailureFindings.length === 0
          : /^(none|нет|отсутствуют)$/i.test(cleanString(protocol.automaticFailureFindings, 100));
        assertCondition(duration >= 25 && duration <= 30, "invalid-argument", "Защита должна длиться 25–30 минут");
        assertCondition(protocol.safety === true && cleanString(protocol.reasoning, 2000) && cleanString(protocol.sources, 2000) && protocol.readingAccuracy === true && protocol.truthfulness === true && noAutomaticFailure, "failed-precondition", "Заполните все пункты защиты: безопасность, довод, источники, чтение и правдивость");
        assertCondition(priorDefenses.size < 1 || protocol.codeAcknowledged === true, "failed-precondition", "На второй защите нужно подтвердить кодекс выпускника");
        assertCondition(attested, "failed-precondition", "Нужно подтверждение наставника");
      }
      expectedStatus = "accepted";
    } else if (type === "observed_session") {
      assertCondition([3, 4].includes(stage), "invalid-argument", "Сеанс под наблюдением относится к ступени 3 или 4");
      if (decision === "accepted") {
        assertCondition(cleanString(protocol.sequence, 3000) && cleanString(protocol.redFlags, 3000) && cleanString(protocol.completions, 3000) && cleanString(protocol.recommendations, 3000) && attested, "failed-precondition", "Заполните список проверки сеанса под наблюдением и подтверждение наставника");
      }
    } else if (["reading_check", "safety_check", "consent_check", "code_acknowledgment"].includes(type)) {
      const allowedStages = type === "reading_check" ? [0, 4] : type === "code_acknowledgment" ? [4] : [0];
      assertCondition(allowedStages.includes(stage), "invalid-argument", "Некорректная ступень проверки");
      if (decision === "accepted") assertCondition(attested, "failed-precondition", "Нужно подтверждение наставника");
    } else if (["master_review", "master_incident", "master_final"].includes(type)) {
      trackRef = db.collection("masterTracks").doc(studentUid);
      track = (await trackRef.get()).data();
      const profile = await getProfile(studentUid);
      assertCondition(track && profile.credentials.some((item) => item.type === "independent_practitioner"), "failed-precondition", "Нет активного пути самостоятельной практики");
      if (type === "master_incident") {
        assertCondition(subjectId, "invalid-argument", "Нужен ID инцидента");
        subjectRef = studentRef.collection("masterCases").doc(subjectId);
        subject = (await subjectRef.get()).data();
        assertCondition(subject?.uid === studentUid && subject.incident === true && ["submitted", "returned"].includes(subject.status), "failed-precondition", "Инцидент не ожидает проверки");
        expectedStatus = subject.status;
        if (decision === "accepted") assertCondition(Number(track.unresolvedIncidents || 0) > 0, "failed-precondition", "Нет неразрешённых инцидентов");
      }
      if (type === "master_final" && decision === "accepted") {
        const startedAt = track.startedAt?.toDate?.().toISOString() || track.startedAt;
        const eligible = evaluateMasterTrack({
          startedAt,
          anonymizedCases: Array.isArray(track.caseIds) ? track.caseIds.length : 0,
          plannedMentorReviews: Array.isArray(track.reviewIds) ? track.reviewIds.length : 0,
          unresolvedIncidents: Number(track.unresolvedIncidents || 0),
          finalRecommendation: true,
        }, now(), policy);
        assertCondition(eligible.done, "failed-precondition", "Итоговая рекомендация возможна только после дня 90 и всех доказательств");
      }
    }
  
    if (decision === "accepted" && ["case_review", "practice_review"].includes(type)) {
      const legacySafetyRecord = type === "case_review"
        ? subject?.legacyUnverified === true
        : subject?.safetyCheckValid !== true && (subject?.legacyUnverified === true || !subject?.policyVersion || subject.policyVersion !== policy.policyVersion);
      assertCondition(!protocol.legacySafetyAttested || legacySafetyRecord, "invalid-argument", "Подтверждение старой записи применяется только к старой записи");
      if (subject?.safetyCheckValid === true) {
        const recheck = type === "case_review"
          ? validateCaseSafety({ fields: subject.fields, safety: subject.safety }, policy)
          : validatePracticeSafety({ stage: subject.stage, consent: subject.consent, safety: subject.safety, result: subject.result, details: subject.fields?.details }, policy);
        assertCondition(recheck.valid, "failed-precondition", `Проверка безопасности записи не прошла текущие правила: ${recheck.errors.join(", ")}`);
      }
      assertCondition(subject?.safetyCheckValid === true || (legacySafetyRecord && protocol.legacySafetyAttested === true),
        "failed-precondition", "Нужна проверка согласия, опасных признаков и отсутствия личных данных; для старой записи — отдельное подтверждение наставника");
      assertCondition(attested, "failed-precondition", "Наставник должен подтвердить проверку записи");
    }

    const requiresRubric = ["case_review", "assignment_review", "practice_review", "oral_defense", "observed_session", "master_review", "master_final"].includes(type);
    if (requiresRubric && decision === "accepted") {
      const rubric = evaluateRubric(scores, criticalGates, policy, type);
      assertCondition(rubric.passed, "failed-precondition", "Шкала оценки или обязательные условия не пройдены");
    }
    if (rootGroup) assertCondition(ROOT_GROUPS.has(rootGroup), "invalid-argument", "Некорректная основная причина");
  
    const ref = studentRef.collection("assessments").doc();
    const assessmentId = ref.id;
    const auditRef = db.collection("auditLog").doc(sha256(`assessment:${assessmentId}`));
    const notificationRef = studentRef.collection("notifications").doc(`assessment-${assessmentId}`);
    await db.runTransaction(async (transaction) => {
      if (subjectRef) {
        const current = await transaction.get(subjectRef);
        assertCondition(current.exists && current.data().status === expectedStatus, "failed-precondition", "Запись уже проверена");
      }
      transaction.set(ref, {
        uid: studentUid,
        type,
        subjectId,
        stage,
        rootGroup,
        scores,
        criticalGates,
        protocol: {
          durationMinutes: Number(protocol.durationMinutes) || null,
          safety: protocol.safety === true,
          reasoning: cleanString(protocol.reasoning, 2000),
          sources: cleanString(protocol.sources, 2000),
          readingAccuracy: protocol.readingAccuracy === true,
          truthfulness: protocol.truthfulness === true,
          automaticFailureFindings: Array.isArray(protocol.automaticFailureFindings) ? protocol.automaticFailureFindings.slice(0, 20).map((item) => cleanString(item, 500)) : cleanString(protocol.automaticFailureFindings, 2000),
          codeAcknowledged: protocol.codeAcknowledged === true,
          sequence: cleanString(protocol.sequence, 3000),
          redFlags: cleanString(protocol.redFlags, 3000),
          completions: cleanString(protocol.completions, 3000),
          recommendations: cleanString(protocol.recommendations, 3000),
          legacySafetyAttested: protocol.legacySafetyAttested === true,
        },
        decision,
        findings,
        attestation,
        attested,
        reviewerUid,
        rubricVersion: policy.rubric.version,
        policyVersion: policy.policyVersion,
        createdAt: FieldValue.serverTimestamp(),
      });
      if (type === "case_review") {
        transaction.update(subjectRef, {
          status: decision === "accepted" ? "accepted" : "returned",
          verdict: { text: findings, reviewedAt: FieldValue.serverTimestamp(), reviewedBy: reviewerUid },
          assessmentId,
          ...(rootGroup ? { rootGroup } : {}),
          ...(decision === "accepted" ? { legacyUnverified: false } : {}),
          safetyValidated: decision === "accepted",
        });
      } else if (type === "assignment_review") {
        transaction.update(subjectRef, { status: decision === "accepted" ? "accepted" : "returned", assessmentId, reviewedAt: FieldValue.serverTimestamp(), reviewedBy: reviewerUid });
      } else if (type === "practice_review") {
        transaction.update(subjectRef, { status: decision === "accepted" ? "accepted" : "returned", reviewId: assessmentId, safetyValidated: decision === "accepted" });
      } else if (type === "master_incident") {
        transaction.update(subjectRef, { status: decision === "accepted" ? "accepted" : "returned", reviewId: assessmentId });
        if (decision === "accepted") transaction.update(trackRef, { unresolvedIncidents: FieldValue.increment(-1), updatedAt: FieldValue.serverTimestamp() });
      } else if (type === "master_review" && decision === "accepted") {
        transaction.update(trackRef, { reviewIds: FieldValue.arrayUnion(assessmentId), updatedAt: FieldValue.serverTimestamp() });
      } else if (type === "master_final" && decision === "accepted") {
        transaction.update(trackRef, { finalRecommendation: true, finalAssessmentId: assessmentId, updatedAt: FieldValue.serverTimestamp() });
      }
      transaction.delete(db.collection("reviewQueue").doc(sha256(`${studentUid}:${type === "case_review" ? "case" : type === "practice_review" ? "practice" : type === "assignment_review" ? "assignment" : "master"}:${subjectId || assessmentId}`)));
      transaction.set(auditRef, {
        actorUid: reviewerUid,
        action: "assessment.created",
        subjectId: assessmentId,
        policyVersion: policy.policyVersion,
        metadataHash: sha256({ studentUid, type, decision }),
        createdAt: FieldValue.serverTimestamp(),
      });
      const notificationLabels = {
        case_review: decision === "accepted" ? "Случай принят" : "Случай возвращён на доработку",
        assignment_review: decision === "accepted" ? "Задание принято" : "Задание возвращено на доработку",
        practice_review: decision === "accepted" ? "Запись практики принята" : "Запись практики возвращена на доработку",
        oral_defense: decision === "accepted" ? "Устная защита принята" : "Устная защита возвращена на доработку",
        observed_session: decision === "accepted" ? "Наблюдаемый сеанс принят" : "Наблюдаемый сеанс возвращён на доработку",
      };
      if (notificationLabels[type]) transaction.set(notificationRef, {
        type: "supervision",
        title: notificationLabels[type],
        body: findings,
        link: "/pages/supervision/index.html",
        assessmentId,
        read: false,
        createdAt: FieldValue.serverTimestamp(),
      });
    });
    if (type === "case_review") {
      const accepted = await studentRef.collection("cases").where("status", "==", "accepted").get();
      const verified = accepted.docs.filter((doc) => doc.data().legacyUnverified !== true && doc.data().safetyValidated === true).length;
      await studentRef.update({ "supervision.accepted": verified });
    }
    await rebuildAcademicProfile(studentUid);
    return { assessmentId, decision };
  }

  async function rebuildAcademicProfile(uid) {
    const studentRef = db.collection("students").doc(uid);
    const [attempts, submissions, records, assessments, cases, capstones, credentials] = await Promise.all([
      studentRef.collection("examAttempts").get(),
      studentRef.collection("submissions").get(),
      studentRef.collection("practiceRecords").get(),
      studentRef.collection("assessments").get(),
      studentRef.collection("cases").get(),
      studentRef.collection("capstones").get(),
      db.collection("credentials").where("uid", "==", uid).get(),
    ]);

    const bookPasses = {};
    const moduleExamPasses = {};
    for (const doc of attempts.docs) {
      const attempt = doc.data();
      if (attempt.result?.passed !== true || attempt.bankVersion !== data.bankVersion || attempt.policyVersion !== policy.policyVersion) continue;
      if (attempt.kind === "book" && attempt.bookKey) {
        bookPasses[attempt.bookKey] = { attemptId: doc.id, score: attempt.result.ratio, passedAt: attempt.submittedAt };
      }
      if (attempt.kind === "module") {
        moduleExamPasses[String(attempt.moduleId)] = { attemptId: doc.id, score: attempt.result.ratio, passedAt: attempt.submittedAt };
      }
    }

    const assignmentPasses = {};
    const assignmentSubmissions = {};
    for (const doc of submissions.docs) {
      const submission = doc.data();
      if (submission.kind !== "assignment" || submission.policyVersion !== policy.policyVersion) continue;
      const current = assignmentSubmissions[submission.assignmentId];
      if (!current || Number(submission.revision || 0) >= Number(current.revision || 0)) {
        assignmentSubmissions[submission.assignmentId] = {
          submissionId: doc.id,
          revision: Number(submission.revision || 1),
          status: submission.status,
          submittedAt: submission.createdAt,
        };
      }
      if (submission.status === "accepted") {
        assignmentPasses[submission.assignmentId] = { submissionId: doc.id, revision: submission.revision, acceptedAt: submission.createdAt };
      }
    }

    const acceptedRecords = records.docs.map((doc) => ({ id: doc.id, ...doc.data() })).filter((record) => record.status === "accepted" && record.safetyValidated === true);
    const acceptedAssessments = assessments.docs.map((doc) => ({ id: doc.id, ...doc.data() })).filter((item) => item.decision === "accepted" && item.policyVersion === policy.policyVersion);
    const acceptedCases = cases.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
      .filter((item) => item.status === "accepted" && item.legacyUnverified !== true && item.safetyValidated === true);
    const activeCredentials = credentials.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
      .filter((item) => item.status === "active" && (!item.expiresAt || Date.parse(item.expiresAt) > now().getTime()));

    const modules = {};
    let doneModules = [];
    for (const module of data.modules) {
      const gate = evaluateModule({
        module,
        bookExamPasses: Object.keys(bookPasses),
        assignmentAcceptances: Object.keys(assignmentPasses),
        moduleExamPass: !!moduleExamPasses[String(module.id)],
        policy,
      });
      modules[String(module.id)] = {
        ...gate,
        booksDone: gate.missingBooks.length === 0,
        assignmentsDone: gate.missingAssignments.length === 0,
      };
      if (gate.done) doneModules.push(module.id);
    }

    const hasAssessment = (type, stage) => acceptedAssessments.some((item) => item.type === type && Number(item.stage) === Number(stage));
    const stageData = {
      doneModules,
      readingChecked: hasAssessment("reading_check", 0),
      safetyChecked: hasAssessment("safety_check", 0),
      consentChecked: hasAssessment("consent_check", 0),
      selfPracticeRecords: acceptedRecords.filter((record) => Number(record.stage) === 1).length,
      honestNoChangeRecords: acceptedRecords.filter((record) => Number(record.stage) === 1 && record.noChange).length,
      closePersonRecords: acceptedRecords.filter((record) => Number(record.stage) === 2).length,
      rootGroupCount: new Set(acceptedRecords.filter((record) => Number(record.stage) === 2).map((record) => record.rootGroup).filter(Boolean)).size,
      mentorReviewedRecords: acceptedRecords.filter((record) => Number(record.stage) === 2 && record.reviewId).length,
      volunteerCycles: acceptedRecords.filter((record) => Number(record.stage) === 3 && record.fullCycle).length,
      writtenRevisions: acceptedRecords.filter((record) => Number(record.stage) === 3 && Number(record.revision) > 1).length,
      observedSessions: acceptedAssessments.filter((item) => item.type === "observed_session" && Number(item.stage) === 3).length,
      ignoredRedFlags: records.docs.map((doc) => ({ id: doc.id, ...doc.data() })).filter((record) => Number(record.stage) === 3
        && (record.safety?.redFlagIgnored === true || record.redFlagIgnored === true)
        && !acceptedAssessments.some((item) => item.type === "practice_review" && item.subjectId === record.id && item.protocol?.legacySafetyAttested === true)).length,
      acceptedCases: acceptedCases.length,
      oralDefenses: acceptedAssessments.filter((item) => item.type === "oral_defense" && Number(item.stage) === 4).length,
      defenseRootGroups: new Set(acceptedAssessments.filter((item) => item.type === "oral_defense" && Number(item.stage) === 4).map((item) => item.rootGroup)).size,
      finalObservedSessions: acceptedAssessments.filter((item) => item.type === "observed_session" && Number(item.stage) === 4).length,
      readingRecheck: hasAssessment("reading_check", 4),
      graduateCodeAcknowledged: hasAssessment("code_acknowledgment", 4),
    };

    const passport = { 0: evaluatePassportStage(0, stageData, policy) };
    for (let stage = 1; stage <= 4; stage += 1) {
      passport[stage] = evaluatePassportStage(stage, {
        ...stageData,
        stage0Done: passport[0]?.done === true,
        stage1Done: passport[1]?.done === true,
        stage2Done: passport[2]?.done === true,
        stage3Done: passport[3]?.done === true,
      }, policy);
    }

    let currentStage = 0;
    for (let stage = 0; stage <= 4; stage += 1) {
      if (passport[stage].done) currentStage = Math.min(stage + 1, 4);
      else break;
    }
    if (activeCredentials.some((item) => item.type === "school_master")) currentStage = 5;

    const profile = {
      uid,
      schemaVersion: policy.schemaVersion,
      courseRevision: policy.courseRevision,
      policyVersion: policy.policyVersion,
      bankVersion: data.bankVersion,
      stage: currentStage,
      modules,
      bookPasses,
      moduleExamPasses,
      assignmentPasses,
      assignmentSubmissions,
      passport,
      passportCounters: stageData,
      capstones: capstones.docs.map((doc) => doc.id),
      credentials: activeCredentials.map((item) => ({ id: item.id, type: item.type, credentialNumber: item.credentialNumber, issuedAt: item.issuedAt, expiresAt: item.expiresAt || null })),
      updatedAt: FieldValue.serverTimestamp(),
    };
    await db.collection("academicProfiles").doc(uid).set(profile, { merge: true });
    await syncLegacyMirror(uid, profile);
    return profile;
  }

  async function syncLegacyMirror(uid, profile) {
    const update = {};
    for (const [bookKey, pass] of Object.entries(profile.bookPasses || {})) {
      update[`progress.books.${bookKey}.status`] = "done";
      update[`progress.books.${bookKey}.quizScore`] = pass.score;
      update[`progress.books.${bookKey}.passedAt`] = FieldValue.serverTimestamp();
    }
    for (const [moduleId, gate] of Object.entries(profile.modules || {})) {
      if (gate.done) {
        update[`progress.${moduleId}.status`] = "done";
        update[`progress.${moduleId}.passedAt`] = FieldValue.serverTimestamp();
      }
      const ids = (data.assignments?.[moduleId] || []).filter((assignment) => profile.assignmentPasses?.[assignment.id]).map((assignment) => assignment.id);
      if (ids.length) update[`progress.${moduleId}.doneAssignments`] = FieldValue.arrayUnion(...ids);
    }
    if (Object.keys(update).length) {
      await db.collection("students").doc(uid).update(update).catch(() => {});
    }
  }

  async function evaluateCapstone(uid) {
    const profile = await rebuildAcademicProfile(uid);
    const ready = profile.passport?.[4]?.done === true;
    return {
      ready,
      credentialIssuanceEnabled: policy.authorApproval.credentialIssuance === true,
      missing: ready ? [] : ["passportStage4"],
      stage: profile.stage,
    };
  }

  async function submitCapstone(uid, input = {}) {
    await requireEntitlement(uid);
    const profile = await rebuildAcademicProfile(uid);
    assertCondition(profile.passport?.[4]?.done === true, "failed-precondition", "Финальная итоговая работа ещё не пройдена");
    assertCondition(input?.graduateCodeAcknowledged === true, "failed-precondition", "Нужно подтверждение кодекса выпускника");
    const ref = db.collection("students").doc(uid).collection("capstones").doc();
    await ref.set({
      uid,
      status: "ready",
      graduateCodeAcknowledged: true,
      policyVersion: policy.policyVersion,
      bankVersion: data.bankVersion,
      evidenceSnapshot: {
        passport: profile.passport,
        counters: profile.passportCounters,
        modules: profile.modules,
      },
      createdAt: FieldValue.serverTimestamp(),
    });
    await writeAudit(uid, "capstone.submitted", ref.id, {});
    return { capstoneId: ref.id, status: "ready" };
  }

  async function issueCredential(reviewerUid, input) {
    await requireStaff(reviewerUid);
    assertCondition(policy.authorApproval.credentialIssuance === true, "failed-precondition", "Выдача новых сертификатов ещё не включена автором");
    const studentUid = cleanString(input?.studentUid, 100);
    const type = cleanString(input?.type, 40);
    assertCondition(["independent_practitioner", "school_master"].includes(type), "invalid-argument", "Некорректный тип сертификата");
    const profile = await rebuildAcademicProfile(studentUid);
    if (type === "independent_practitioner") {
      assertCondition(profile.passport?.[4]?.done, "failed-precondition", "Финальная итоговая работа не пройдена");
      const capstone = await db.collection("students").doc(studentUid).collection("capstones").where("status", "==", "ready").limit(1).get();
      assertCondition(!capstone.empty, "failed-precondition", "Нет отправленной итоговой работы");
      assertCondition(capstone.docs[0].data().policyVersion === policy.policyVersion && capstone.docs[0].data().bankVersion === data.bankVersion,
        "failed-precondition", "Итоговая работа собрана по устаревшей версии правил или набору вопросов");
    }
    if (type === "school_master") {
      assertCondition(profile.credentials.some((item) => item.type === "independent_practitioner"), "failed-precondition", "Нет действующего сертификата независимого практика");
      const trackSnap = await db.collection("masterTracks").doc(studentUid).get();
      assertCondition(trackSnap.exists, "failed-precondition", "Нет трека мастера");
      const track = trackSnap.data();
      const startedAt = track.startedAt?.toDate?.().toISOString() || track.startedAt;
      const eligible = evaluateMasterTrack({
        startedAt,
        anonymizedCases: Array.isArray(track.caseIds) ? track.caseIds.length : 0,
        plannedMentorReviews: Array.isArray(track.reviewIds) ? track.reviewIds.length : 0,
        unresolvedIncidents: Number(track.unresolvedIncidents || 0),
        finalRecommendation: track.finalRecommendation === true,
      }, now(), policy);
      assertCondition(eligible.done, "failed-precondition", "Трек мастера не завершён");
    }

    const credentialId = sha256(`${studentUid}:${type}:${policy.policyVersion}`);
    const ref = db.collection("credentials").doc(credentialId);
    const existing = await ref.get();
    if (existing.exists && existing.data().status === "active") return { credentialId, status: "active", replay: true };
    await ref.set({
      uid: studentUid,
      type,
      status: "active",
      credentialNumber: `RUKYA-${type.toUpperCase()}-${credentialId.slice(0, 8).toUpperCase()}`,
      policyVersion: policy.policyVersion,
      courseRevision: policy.courseRevision,
      issuedAt: FieldValue.serverTimestamp(),
      issuedBy: reviewerUid,
      expiresAt: null,
      evidenceSnapshot: {
        stage: profile.stage,
        passport: profile.passport,
        bankVersion: data.bankVersion,
      },
    });
    if (type === "independent_practitioner") {
      await db.collection("masterTracks").doc(studentUid).set({
        uid: studentUid,
        credentialId,
        startedAt: FieldValue.serverTimestamp(),
        caseIds: [],
        reviewIds: [],
        unresolvedIncidents: 0,
        finalRecommendation: false,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    await rebuildAcademicProfile(studentUid);
    await writeAudit(reviewerUid, "credential.issued", credentialId, { studentUid, type });
    return { credentialId, credentialNumber: `RUKYA-${type.toUpperCase()}-${credentialId.slice(0, 8).toUpperCase()}`, status: "active" };
  }

  async function issueLegacyException(reviewerUid, input) {
    await requireStaff(reviewerUid);
    const studentUid = cleanString(input?.studentUid, 100);
    const reason = cleanString(input?.reason, 1000);
    const expiresAt = cleanString(input?.expiresAt, 40);
    assertCondition(studentUid && reason && expiresAt && Date.parse(expiresAt) > now().getTime(), "invalid-argument", "Нужны ученик, причина и будущий срок действия");
    const credentialId = sha256(`${studentUid}:legacy_exception:${reason}:${expiresAt}`);
    await db.collection("credentials").doc(credentialId).set({
      uid: studentUid,
      type: "legacy_exception",
      status: "active",
      credentialNumber: `RUKYA-LEGACY-${credentialId.slice(0, 8).toUpperCase()}`,
      reason,
      policyVersion: policy.policyVersion,
      issuedAt: FieldValue.serverTimestamp(),
      issuedBy: reviewerUid,
      expiresAt,
    });
    await rebuildAcademicProfile(studentUid);
    await writeAudit(reviewerUid, "credential.legacy_exception", credentialId, { studentUid });
    return { credentialId, status: "active" };
  }

  async function verifyCredential(credentialNumber) {
    const number = cleanString(credentialNumber, 100);
    assertCondition(number, "invalid-argument", "Нужен номер сертификата");
    const snap = await db.collection("credentials").where("credentialNumber", "==", number).limit(1).get();
    if (snap.empty) return { valid: false };
    const credential = snap.docs[0].data();
    const active = credential.status === "active" && (!credential.expiresAt || Date.parse(credential.expiresAt) > now().getTime());
    return {
      valid: active,
      credentialNumber: credential.credentialNumber,
      type: credential.type,
      status: credential.status,
      issuedAt: credential.issuedAt?.toDate?.().toISOString() || credential.issuedAt || null,
      expiresAt: credential.expiresAt || null,
      policyVersion: credential.policyVersion,
    };
  }

  async function revokeCredential(reviewerUid, input) {
    await requireStaff(reviewerUid);
    const credentialId = cleanString(input?.credentialId, 100);
    const reason = cleanString(input?.reason, 1000);
    assertCondition(credentialId && reason, "invalid-argument", "Нужны сертификат и причина");
    const ref = db.collection("credentials").doc(credentialId);
    const snap = await ref.get();
    assertCondition(snap.exists, "not-found", "Сертификат не найден");
    await ref.update({ status: "revoked", revokedAt: FieldValue.serverTimestamp(), revokedBy: reviewerUid, revocationReason: reason });
    await rebuildAcademicProfile(snap.data().uid);
    await writeAudit(reviewerUid, "credential.revoked", credentialId, { reason });
    return { credentialId, status: "revoked" };
  }

  async function getMasterTrack(uid, input = {}) {
    let targetUid = uid;
    if (input?.studentUid && input.studentUid !== uid) {
      await requireStaff(uid);
      targetUid = cleanString(input.studentUid, 100);
    }
    const snap = await db.collection("masterTracks").doc(targetUid).get();
    return snap.exists ? { uid: targetUid, ...snap.data() } : null;
  }

  async function submitMasterCase(uid, input) {
    await requireEntitlement(uid);
    const profile = await rebuildAcademicProfile(uid);
    assertCondition(profile.credentials.some((item) => item.type === "independent_practitioner"), "failed-precondition", "Нет сертификата независимого практика");
    const rootGroup = cleanString(input?.rootGroup, 30);
    const result = cleanString(input?.result, 3000);
    assertCondition(ROOT_GROUPS.has(rootGroup) && result, "invalid-argument", "Нужны основная причина и результат");
    assertCondition(input?.anonymized === true, "failed-precondition", "В ситуации не должно быть личных данных");
    const details = cleanString(input?.details, 10000);
    const identifiers = patientIdentifierKinds(`${result}\n${details}`);
    assertCondition(identifiers.length === 0, "invalid-argument", "Удалите из случая прямые идентификаторы пациента: имя, контакты, адрес или номер документа");
    assertCondition(input?.safety?.consentConfirmed === true && input?.safety?.canStop === true && input?.safety?.redFlagsScreened === true && input?.safety?.noGuarantee === true,
      "failed-precondition", "Нужны согласие, право остановить сеанс, проверка опасных признаков и полная убеждённость в исцелении от Аллаха без назначения срока");
    const redFlagsPresent = input?.safety?.redFlagsPresent === true;
    const redFlagAction = cleanString(input?.safety?.redFlagAction, 30);
    const redFlagDetails = cleanString(input?.safety?.redFlagDetails, 3000);
    assertCondition(!redFlagsPresent || (policy.safety.safeRedFlagActions.includes(redFlagAction) && redFlagDetails.length >= policy.safety.minRedFlagDetails),
      "failed-precondition", "При красных флагах нужны безопасное действие и описание принятых мер");
    const safety = {
      consentConfirmed: true,
      canStop: true,
      redFlagsScreened: true,
      redFlagsPresent,
      redFlagAction,
      redFlagDetails,
      noGuarantee: true,
      anonymized: true,
    };
    const ref = db.collection("students").doc(uid).collection("masterCases").doc();
    await ref.set({
      uid,
      rootGroup,
      result,
      details,
      safety,
      incident: input?.incident === true,
      status: "submitted",
      createdAt: FieldValue.serverTimestamp(),
    });
    const trackRef = db.collection("masterTracks").doc(uid);
    await trackRef.update({
      caseIds: FieldValue.arrayUnion(ref.id),
      unresolvedIncidents: FieldValue.increment(input?.incident === true ? 1 : 0),
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (input?.incident === true) await enqueueReview(uid, "master", ref.id, 5);
    await writeAudit(uid, "master.case_submitted", ref.id, { incident: input?.incident === true });
    return { recordId: ref.id, incident: input?.incident === true };
  }

  async function submitRepetition(uid, input) {
    await requireEntitlement(uid);
    const sourceType = cleanString(input?.sourceType, 30);
    const sourceId = cleanString(input?.sourceId, 300);
    assertCondition(sourceId && ["knowledge", "performance"].includes(sourceType), "invalid-argument", "Некорректный источник повторения");
    let success = input?.success === true;
    let targetUid = uid;
    let confirmedBy = null;
    if (sourceType === "knowledge") {
      const attemptId = cleanString(input?.attemptId, 100);
      const attempt = await db.collection("students").doc(uid).collection("examAttempts").doc(attemptId).get();
      assertCondition(attempt.exists && attempt.data().kind === "repetition" && attempt.data().result && attempt.data().targetId === sourceId, "failed-precondition", "Повторение должно быть подтверждено серверным экзаменом этого источника");
      success = attempt.data().result.passed === true;
    } else {
      await requireStaff(uid);
      targetUid = cleanString(input?.studentUid, 100);
      assertCondition(targetUid && await getStudent(targetUid), "not-found", "Ученик не найден");
      confirmedBy = uid;
      success = input?.success === true;
    }
    const ref = repetitionItemRef(targetUid, sourceType, sourceId);
    const attemptId = cleanString(input?.attemptId, 100) || null;
    let schedule;
    await db.runTransaction(async (transaction) => {
      const existing = await transaction.get(ref);
      if (sourceType === "knowledge") assertCondition(existing.exists, "not-found", "Повторение не найдено");
      if (existing.exists) assertCondition(Date.parse(existing.data().dueAt) <= now().getTime(), "failed-precondition", "Повторение ещё не наступило");
      assertCondition(!attemptId || existing.data()?.attemptId !== attemptId, "already-exists", "Эта попытка уже учтена в повторении");
      schedule = nextRepetition(existing.exists ? Number(existing.data().intervalIndex) : -1, success, now(), policy);
      transaction.set(ref, {
        uid: targetUid,
        itemKey: `${sourceType}:${sourceId}`.replace(/[^a-zA-Z0-9:_/.-]/g, "_"),
        sourceType,
        sourceId,
        attemptId,
        confirmedBy,
        intervalIndex: schedule.intervalIndex,
        dueAt: schedule.dueAt,
        lastResult: success ? "passed" : "failed",
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    });
    await writeAudit(uid, "repetition.submitted", ref.id, { studentUid: targetUid, sourceType, sourceId, success });
    return schedule;
  }

  async function getDueRepetition(uid) {
    const snap = await db.collection("students").doc(uid).collection("repetitionItems")
      .where("dueAt", "<=", now().toISOString()).get();
    return snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  }

  async function listPracticeRecords(uid, input = {}) {
    let targetUid = uid;
    if (input?.studentUid && input.studentUid !== uid) {
      await requireStaff(uid);
      targetUid = cleanString(input.studentUid, 100);
    }
    const snap = await db.collection("students").doc(targetUid).collection("practiceRecords").get();
    return snap.docs.map((doc) => ({ id: doc.id, ...doc.data() })).sort((a, b) => Number(b.createdAt?.seconds || 0) - Number(a.createdAt?.seconds || 0));
  }

  async function getStudentAcademicProfile(uid, input = {}) {
    const studentUid = cleanString(input?.studentUid, 100);
    assertCondition(studentUid, "invalid-argument", "Нужен ученик");
    if (studentUid !== uid) await requireStaff(uid);
    return getProfile(studentUid);
  }

  async function getMentorProfile(uid) {
    await requireStaff(uid);
    const snap = await db.collection("mentorProfiles").doc(uid).get();
    return snap.exists ? { uid, ...snap.data() } : { uid, active: true, calibrationCurrent: false };
  }

  async function saveCalibrationSet(reviewerUid, input = {}) {
    assertCondition(await isFounderAdmin(reviewerUid), "permission-denied", "Только администратор создаёт образец для согласования оценок");
    const setId = cleanString(input?.setId, 100);
    const scores = input?.scores && typeof input.scores === "object" ? input.scores : {};
    const criticalGates = input?.criticalGates && typeof input.criticalGates === "object" ? input.criticalGates : {};
    const validScores = policy.rubric.components.every((key) => typeof scores[key] === "number" && policy.rubric.scale.includes(scores[key]));
    const validGates = policy.rubric.criticalGates.every((key) => typeof criticalGates[key] === "boolean");
    assertCondition(setId && validScores && validGates, "invalid-argument", "Нужны все восемь баллов 0–3 и четыре критических условия");
    await db.collection("calibrationSets").doc(setId).set({
      setId,
      scores,
      criticalGates,
      createdBy: reviewerUid,
      createdAt: FieldValue.serverTimestamp(),
    });
    return { setId };
  }

  async function submitCalibrationReview(uid, input = {}) {
    await requireStaff(uid);
    const setId = cleanString(input?.setId, 100);
    const setSnap = await db.collection("calibrationSets").doc(setId).get();
    assertCondition(setSnap.exists, "not-found", "Набор для согласования оценок не найден");
    const reference = setSnap.data();
    const candidate = { scores: input?.scores || {}, criticalGates: input?.criticalGates || {} };
    const result = calibrationMatches(reference, candidate, policy);
    const ref = db.collection("calibrationReviews").doc();
    await ref.set({
      uid,
      setId,
      scores: candidate.scores,
      criticalGates: candidate.criticalGates,
      componentDiffs: result.componentDiffs,
      passed: result.passed,
      createdAt: FieldValue.serverTimestamp(),
    });
    if (result.passed) {
      const expiresAt = new Date(now().getTime() + 90 * 24 * 60 * 60 * 1000).toISOString();
      await db.collection("mentorProfiles").doc(uid).set({
        uid,
        active: true,
        calibrationCurrent: true,
        calibrationSetId: setId,
        calibratedAt: FieldValue.serverTimestamp(),
        calibrationExpiresAt: expiresAt,
      }, { merge: true });
    }
    return { reviewId: ref.id, passed: result.passed, componentDiffs: result.componentDiffs };
  }

  async function listAssessments(uid, input = {}) {
    let studentUid = cleanString(input?.studentUid, 100);
    if (!studentUid) studentUid = uid;
    else if (studentUid !== uid) await requireStaff(uid);
    const snap = await db.collection("students").doc(studentUid).collection("assessments").get();
    return snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  }

  return {
    getStudent,
    isStaff,
    getProfile,
    startExam,
    submitExam,
    submitAssignment,
    submitPracticeRecord,
    saveCase,
    createAssessment,
    rebuildAcademicProfile,
    evaluateCapstone,
    submitCapstone,
    issueCredential,
    issueLegacyException,
    verifyCredential,
    revokeCredential,
    getMasterTrack,
    submitMasterCase,
    submitRepetition,
    getDueRepetition,
    listPracticeRecords,
    listAssessments,
    getStudentAcademicProfile,
    getMentorProfile,
    saveCalibrationSet,
    submitCalibrationReview,
  };
}

module.exports = { createAcademicService, sha256, validateSubmission };
