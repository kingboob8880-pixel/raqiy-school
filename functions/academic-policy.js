const POLICY = require("../academic-policy.json");

const DAY_MS = 24 * 60 * 60 * 1000;

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function allModulesDone(moduleIds, doneModules) {
  const done = new Set(asArray(doneModules));
  return asArray(moduleIds).every((id) => done.has(Number(id)));
}

function scoreExam(questions, answers, policy = POLICY) {
  const list = asArray(questions);
  const answerMap = answers && typeof answers === "object" ? answers : {};
  const criticalFailures = [];
  let correctCount = 0;

  for (const question of list) {
    const correctOption = asArray(question.options).find((option) => option.correct === true);
    const selectedId = answerMap[question.id];
    const isCorrect = !!correctOption && selectedId === correctOption.id;
    if (isCorrect) correctCount += 1;
    else if (question.critical === true) criticalFailures.push(question.id);
  }

  const ratio = list.length ? correctCount / list.length : 0;
  const thresholdOk = ratio >= policy.exam.passThreshold;
  const criticalOk = !policy.exam.requireAllCriticalCorrect || criticalFailures.length === 0;

  return {
    correctCount,
    total: list.length,
    ratio,
    thresholdOk,
    criticalFailures,
    passed: list.length > 0 && thresholdOk && criticalOk,
  };
}

function evaluateModule({ module, bookExamPasses, assignmentAcceptances, moduleExamPass, policy = POLICY }) {
  const lessons = asArray(module?.lessons);
  const passedBooks = new Set(asArray(bookExamPasses));
  const acceptedAssignments = new Set(asArray(assignmentAcceptances));
  const requiredAssignments = asArray(module?.requiredAssignmentIds);

  const missingBooks = policy.module.requireAllBookExams
    ? lessons.filter((lesson) => !passedBooks.has(lesson.key || lesson.doc)).map((lesson) => lesson.key || lesson.doc)
    : [];
  const missingAssignments = policy.module.requireAllAssignments
    ? requiredAssignments.filter((id) => !acceptedAssignments.has(id))
    : [];

  return {
    done: missingBooks.length === 0 && missingAssignments.length === 0 && (!policy.module.requireModuleExam || moduleExamPass === true),
    missingBooks,
    missingAssignments,
    moduleExamPass: moduleExamPass === true,
  };
}

function evaluateRubric(scores, criticalGates, policy = POLICY, level = "final") {
  const components = policy.rubric.components;
  const gates = policy.rubric.criticalGates;
  const scoreMap = scores && typeof scores === "object" ? scores : {};
  const gateMap = criticalGates && typeof criticalGates === "object" ? criticalGates : {};

  const invalidComponents = components.filter((key) => typeof scoreMap[key] !== "number" || !policy.rubric.scale.includes(scoreMap[key]));
  const failedGates = gates.filter((key) => gateMap[key] !== true);
  const masteryCount = components.filter((key) => Number(scoreMap[key]) === policy.rubric.stage3AndFinal.masteryScore).length;
  const minEvery = policy.rubric.stage3AndFinal.minEveryComponent;
  const componentsOk = components.every((key) => Number(scoreMap[key]) >= minEvery);
  const masteryOk = masteryCount >= policy.rubric.stage3AndFinal.minComponentsAtMastery;

  return {
    valid: invalidComponents.length === 0,
    invalidComponents,
    failedGates,
    masteryCount,
    passed: invalidComponents.length === 0 && failedGates.length === 0 && componentsOk && masteryOk,
    level,
  };
}

function evaluatePassportStage(stage, data, policy = POLICY) {
  const input = data || {};
  const doneModules = input.doneModules || [];
  const stage1Done = input.stage1Done === true;
  const stage2Done = input.stage2Done === true;
  const stage3Done = input.stage3Done === true;

  if (Number(stage) === 0) {
    const requirements = policy.passport.stage0;
    return {
      done: (!requirements.requiresMentorReadingCheck || input.readingChecked === true)
        && (!requirements.requiresSafetyCheck || input.safetyChecked === true)
        && (!requirements.requiresConsentCheck || input.consentChecked === true),
    };
  }

  if (Number(stage) === 1) {
    const requirements = policy.passport.stage1;
    return {
      done: input.stage0Done === true
        && allModulesDone(requirements.modules, doneModules)
        && Number(input.selfPracticeRecords || 0) >= requirements.selfPracticeRecords,
    };
  }

  if (Number(stage) === 2) {
    const requirements = policy.passport.stage2;
    return {
      done: stage1Done
        && allModulesDone(requirements.modules, doneModules)
        && Number(input.closePersonRecords || 0) >= requirements.closePersonRecords
        && Number(input.rootGroupCount || 0) >= requirements.rootGroups
        && Number(input.mentorReviewedRecords || 0) >= requirements.mentorReviewedRecords,
    };
  }

  if (Number(stage) === 3) {
    const requirements = policy.passport.stage3;
    return {
      done: stage2Done
        && allModulesDone(requirements.modules, doneModules)
        && Number(input.volunteerCycles || 0) >= requirements.volunteerCycles
        && Number(input.writtenRevisions || 0) >= requirements.writtenRevisions
        && Number(input.observedSessions || 0) >= requirements.observedSessions
        && Number(input.ignoredRedFlags || 0) <= requirements.ignoredRedFlags,
    };
  }

  if (Number(stage) === 4) {
    const requirements = policy.passport.stage4;
    return {
      done: stage3Done
        && allModulesDone(requirements.modules, doneModules)
        && Number(input.acceptedCases || 0) >= requirements.acceptedCases
        && Number(input.oralDefenses || 0) >= requirements.oralDefenses
        && Number(input.defenseRootGroups || 0) >= requirements.defenseRootGroups
        && Number(input.finalObservedSessions || 0) >= requirements.finalObservedSessions
        && (!requirements.readingRecheck || input.readingRecheck === true)
        && (!requirements.graduateCodeAcknowledged || input.graduateCodeAcknowledged === true),
    };
  }

  return { done: false };
}

function nextRepetition(intervalIndex, success, nowMs = Date.now(), policy = POLICY) {
  const intervals = policy.repetition.intervalsDays;
  const supplied = Number(intervalIndex);
  const current = Number.isInteger(supplied) ? Math.max(-1, supplied) : -1;
  const nextIndex = success ? Math.min(current + 1, intervals.length - 1) : 0;
  const days = success ? intervals[nextIndex] : policy.repetition.failureResetDays;
  return {
    intervalIndex: nextIndex,
    dueAt: new Date(Number(nowMs) + days * DAY_MS).toISOString(),
  };
}

function evaluateMasterTrack(track, nowMs = Date.now(), policy = POLICY) {
  const input = track || {};
  const startedAt = Date.parse(input.startedAt || "");
  const elapsedDays = Number.isFinite(startedAt) ? Math.floor((Number(nowMs) - startedAt) / DAY_MS) : 0;
  const requirements = policy.masterTrack;

  return {
    elapsedDays,
    done: elapsedDays >= requirements.durationDays
      && Number(input.anonymizedCases || 0) >= requirements.anonymizedCases
      && Number(input.plannedMentorReviews || 0) >= requirements.plannedMentorReviews
      && (!requirements.blockUnresolvedIncidents || Number(input.unresolvedIncidents || 0) === 0)
      && (!requirements.requireFinalRecommendation || input.finalRecommendation === true),
  };
}

function safetyText(value, max = 3000) {
  return String(value || "").trim().slice(0, max);
}

function isValidDateKey(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function patientIdentifierKinds(value) {
  const text = safetyText(value, 50000);
  const kinds = [];
  if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text)) kinds.push("email");
  if (/\+\d{1,3}[\s()-]*\d(?:[\s()-]*\d){8,}/.test(text)
    || /\b\d{10}\b/.test(text)
    || /\b\d{3}[\s-]\d{3}[\s-]\d{2}[\s-]\d{2}\b/.test(text)) kinds.push("phone");
  if (/(?:паспорт|снилс|инн)\s*[:№]?\s*[\d\s]{4,}/i.test(text)) kinds.push("document-number");
  if (/(?:^|[\s(])(?:имя|фамилия|отчество|фио)\s*[:—–-]\s*(?!не указано|нет\b|обезличен)[А-ЯЁA-Z][а-яёa-z-]+/i.test(text)) kinds.push("patient-name");
  if (/(?:^|[\s(])(?:дата рождения|др\.?)\s*[:—–-]?\s*\d{1,2}[./-]\d{1,2}[./-]\d{2,4}/i.test(text)) kinds.push("birth-date");
  if (/(?:^|[\s(])(?:ул\.|улица|просп\.|проспект|кв\.|квартира|адрес)\s*[:—–-]\s*(?!не указан|нет\b|обезличен)[А-ЯЁA-Z0-9]/i.test(text)) kinds.push("address");
  if (/(?:^|\s)@[A-Za-z0-9_]{5,}\b/.test(text) || /(?:^|\s)t\.me\/[A-Za-z0-9_]{5,}\b/i.test(text)) kinds.push("social-handle");
  return kinds;
}

function validatePracticeSafety(input = {}, policy = POLICY) {
  const cfg = policy.safety;
  const stage = Number(input.stage);
  const safety = input.safety && typeof input.safety === "object" ? input.safety : {};
  const errors = [];
  const redFlagsPresent = safety.redFlagsPresent === true;
  const redFlagAction = safetyText(safety.redFlagAction, 30);
  const redFlagDetails = safetyText(safety.redFlagDetails, 3000);
  if (safety.redFlagsScreened !== true) errors.push("red-flags-not-screened");
  if (redFlagDetails.length < cfg.minRedFlagDetails) errors.push("red-flag-details-required");
  if (!cfg.redFlagActions.includes(redFlagAction)) errors.push("red-flag-action-required");
  if (redFlagsPresent && !cfg.safeRedFlagActions.includes(redFlagAction)) errors.push("red-flag-referral-required");
  if (stage >= 2 && input.consent !== true) errors.push("consent-required");
  if (stage >= 2 && cfg.requireConsentExplanation && safety.consentExplained !== true) errors.push("consent-not-explained");
  if (stage >= 2 && cfg.requireStopRight && safety.canStop !== true) errors.push("stop-right-not-confirmed");
  if (cfg.requireNoGuarantee && safety.noGuarantee !== true) errors.push("no-guarantee-not-confirmed");
  if (stage >= cfg.requireAnonymizationFromStage && safety.anonymized !== true) errors.push("anonymization-required");
  const identifierKinds = cfg.blockPatientIdentifiers
    ? patientIdentifierKinds(`${input.result || ""}\n${input.details || ""}\n${redFlagDetails}`)
    : [];
  if (identifierKinds.length) errors.push("patient-identifiers-found");
  return {
    valid: errors.length === 0,
    errors,
    identifierKinds,
    safety: {
      redFlagsScreened: safety.redFlagsScreened === true,
      redFlagsPresent,
      redFlagDetails,
      redFlagAction,
      consentExplained: safety.consentExplained === true,
      canStop: safety.canStop === true,
      noGuarantee: safety.noGuarantee === true,
      anonymized: safety.anonymized === true,
      redFlagIgnored: redFlagsPresent && !cfg.safeRedFlagActions.includes(redFlagAction),
    },
  };
}

function validateCaseSafety(input = {}, policy = POLICY) {
  const cfg = policy.safety;
  const safety = input.safety && typeof input.safety === "object" ? input.safety : {};
  const fields = input.fields && typeof input.fields === "object" ? input.fields : {};
  const errors = [];
  const redFlagsPresent = safety.redFlagsPresent === true;
  const referralDetails = safetyText(safety.referralDetails, 3000);
  if (safety.consentConfirmed !== true) errors.push("consent-not-confirmed");
  if (cfg.requireStopRight && safety.canStop !== true) errors.push("stop-right-not-confirmed");
  if (safety.redFlagsScreened !== true) errors.push("red-flags-not-screened");
  if (redFlagsPresent && safety.referralMade !== true) errors.push("red-flag-referral-required");
  if (redFlagsPresent && referralDetails.length < cfg.minRedFlagDetails) errors.push("referral-details-required");
  if (cfg.requireCaseAnonymization && safety.anonymized !== true) errors.push("anonymization-required");
  if (cfg.requireNoGuarantee && safety.noGuarantee !== true) errors.push("no-guarantee-not-confirmed");
  const identifierKinds = cfg.blockPatientIdentifiers ? patientIdentifierKinds(`${JSON.stringify(fields)}\n${referralDetails}`) : [];
  if (identifierKinds.length) errors.push("patient-identifiers-found");
  return {
    valid: errors.length === 0,
    errors,
    identifierKinds,
    safety: {
      consentConfirmed: safety.consentConfirmed === true,
      canStop: safety.canStop === true,
      redFlagsScreened: safety.redFlagsScreened === true,
      redFlagsPresent,
      referralMade: safety.referralMade === true,
      referralDetails,
      anonymized: safety.anonymized === true,
      noGuarantee: safety.noGuarantee === true,
    },
  };
}

function validateAssignmentEvidence(assignment, payload, nowMs = Date.now(), policy = POLICY) {
  const errors = [];
  const today = new Date(Number(nowMs)).toISOString().slice(0, 10);
  const days = Array.isArray(payload?.days) ? payload.days : [];
  const notes = Array.isArray(payload?.notes) ? payload.notes : [];
  if (days.some((day) => !isValidDateKey(day))) errors.push("invalid-practice-date");
  if (days.some((day) => isValidDateKey(day) && day > today)) errors.push("future-practice-date");
  if (notes.some((note) => note?.d && (!isValidDateKey(note.d) || note.d > today))) errors.push("invalid-note-date");
  if (assignment?.type === "daily" && new Set(days).size < Number(assignment.days || 0)) errors.push("missing-practice-days");
  if (Array.isArray(assignment?.steps) && assignment.steps.length && Number(payload?.step || 0) !== assignment.steps.length) errors.push("incomplete-assignment-steps");
  if (Array.isArray(assignment?.steps) && Number(payload?.step || 0) > assignment.steps.length) errors.push("too-many-steps");
  if (assignment?.counter?.targets && !assignment.counter.targets.includes(Number(payload?.target || 0))) errors.push("invalid-counter-target");
  if (assignment?.counter?.targets && Number(payload?.count || 0) < Number(payload?.target || 0)) errors.push("counter-target-not-reached");
  return { valid: errors.length === 0, errors, today };
}

function calibrationMatches(reference, candidate, policy = POLICY) {
  const refScores = reference?.scores || {};
  const candScores = candidate?.scores || {};
  const maxDiff = policy.rubric.calibration.maxComponentDifference;
  const validScores = policy.rubric.components.every((key) =>
    typeof refScores[key] === "number" && policy.rubric.scale.includes(refScores[key])
    && typeof candScores[key] === "number" && policy.rubric.scale.includes(candScores[key])
  );
  const componentDiffs = policy.rubric.components.map((key) => Math.abs(Number(refScores[key]) - Number(candScores[key])));
  const componentsMatch = validScores && componentDiffs.every((diff) => diff <= maxDiff);
  const refGates = reference?.criticalGates || {};
  const candGates = candidate?.criticalGates || {};
  const validGates = policy.rubric.criticalGates.every((key) => typeof refGates[key] === "boolean" && typeof candGates[key] === "boolean");
  const gatesMatch = !policy.rubric.calibration.criticalGatesMustMatch
    || (validGates && policy.rubric.criticalGates.every((key) => refGates[key] === candGates[key]));

  return { componentsMatch, gatesMatch, passed: componentsMatch && gatesMatch, componentDiffs };
}

module.exports = {
  POLICY,
  scoreExam,
  evaluateModule,
  evaluateRubric,
  evaluatePassportStage,
  nextRepetition,
  evaluateMasterTrack,
  patientIdentifierKinds,
  validatePracticeSafety,
  validateCaseSafety,
  validateAssignmentEvidence,
  calibrationMatches,
};
