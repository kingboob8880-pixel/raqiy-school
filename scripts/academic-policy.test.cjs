const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  POLICY,
  scoreExam,
  evaluateModule,
  evaluateRubric,
  evaluatePassportStage,
  nextRepetition,
  evaluateMasterTrack,
  calibrationMatches,
} = require("../functions/academic-policy.js");

test("exam: threshold and critical questions are independent gates", () => {
  const questions = [
    { id: "q1", critical: false, options: [{ id: "a", correct: true }, { id: "b", correct: false }] },
    { id: "q2", critical: true, options: [{ id: "a", correct: true }, { id: "b", correct: false }] },
  ];
  assert.equal(scoreExam(questions, { q1: "a", q2: "b" }).passed, false);
  assert.equal(scoreExam(questions, { q1: "b", q2: "a" }).passed, false);
  assert.equal(scoreExam(questions, { q1: "a", q2: "a" }).passed, true);
});

test("module: done requires books, assignments and module exam", () => {
  const module = {
    lessons: [{ key: "b1" }, { key: "b2" }],
    requiredAssignmentIds: ["a1"],
  };
  assert.equal(evaluateModule({ module, bookExamPasses: ["b1"], assignmentAcceptances: ["a1"], moduleExamPass: true }).done, false);
  assert.equal(evaluateModule({ module, bookExamPasses: ["b1", "b2"], assignmentAcceptances: [], moduleExamPass: true }).done, false);
  assert.equal(evaluateModule({ module, bookExamPasses: ["b1", "b2"], assignmentAcceptances: ["a1"], moduleExamPass: false }).done, false);
  assert.equal(evaluateModule({ module, bookExamPasses: ["b1", "b2"], assignmentAcceptances: ["a1"], moduleExamPass: true }).done, true);
});

test("rubric: critical gate cannot be compensated by high scores", () => {
  const scores = Object.fromEntries(POLICY.rubric.components.map((key) => [key, 3]));
  const gates = Object.fromEntries(POLICY.rubric.criticalGates.map((key) => [key, true]));
  assert.equal(evaluateRubric(scores, gates).passed, true);
  assert.equal(evaluateRubric(scores, { ...gates, safety: false }).passed, false);
  assert.equal(evaluateRubric({ ...scores, intention: 1 }, gates).passed, false);
});

test("passport: stage 2 uses modules 1 through 7", () => {
  const result = evaluatePassportStage(2, {
    stage1Done: true,
    doneModules: [1, 2, 3, 4, 5, 6],
    closePersonRecords: 5,
    rootGroupCount: 3,
    mentorReviewedRecords: 2,
  });
  assert.equal(result.done, false);
  assert.equal(evaluatePassportStage(2, {
    stage1Done: true,
    doneModules: [1, 2, 3, 4, 5, 6, 7],
    closePersonRecords: 5,
    rootGroupCount: 3,
    mentorReviewedRecords: 2,
  }).done, true);
});

test("repetition: first success is due in one day, then 7/30/90", () => {
  const now = Date.parse("2026-01-01T00:00:00.000Z");
  const first = nextRepetition(-1, true, now);
  assert.equal(first.intervalIndex, 0);
  assert.equal(first.dueAt, "2026-01-02T00:00:00.000Z");
  assert.equal(nextRepetition(0, true, now).dueAt, "2026-01-08T00:00:00.000Z");
  assert.equal(nextRepetition(1, true, now).dueAt, "2026-01-31T00:00:00.000Z");
  assert.equal(nextRepetition(2, true, now).dueAt, "2026-04-01T00:00:00.000Z");
  assert.equal(nextRepetition(3, true, now).dueAt, "2026-04-01T00:00:00.000Z");
  assert.equal(nextRepetition(2, false, now).dueAt, "2026-01-02T00:00:00.000Z");
});

test("passport: stage 1 requires mentor-checked stage 0", () => {
  const data = { doneModules: [1, 2, 3], selfPracticeRecords: 10 };
  assert.equal(evaluatePassportStage(1, data).done, false);
  assert.equal(evaluatePassportStage(1, { ...data, stage0Done: true }).done, true);
});

test("master track: day 90 and all evidence are required", () => {
  const now = Date.parse("2026-04-01T00:00:00.000Z");
  const startedAt = "2026-01-01T00:00:00.000Z";
  assert.equal(evaluateMasterTrack({ startedAt, anonymizedCases: 10, plannedMentorReviews: 3, unresolvedIncidents: 0, finalRecommendation: true }, now).done, true);
  assert.equal(evaluateMasterTrack({ startedAt, anonymizedCases: 10, plannedMentorReviews: 3, unresolvedIncidents: 1, finalRecommendation: true }, now).done, false);
  assert.equal(evaluateMasterTrack({ startedAt: "2026-03-01T00:00:00.000Z", anonymizedCases: 10, plannedMentorReviews: 3, unresolvedIncidents: 0, finalRecommendation: true }, now).done, false);
});

test("calibration: critical gates must match exactly", () => {
  const scores = Object.fromEntries(POLICY.rubric.components.map((key) => [key, 2]));
  const gates = Object.fromEntries(POLICY.rubric.criticalGates.map((key) => [key, true]));
  const reference = { scores, criticalGates: gates };
  assert.equal(calibrationMatches(reference, { scores: { ...scores, intention: 3 }, criticalGates: gates }).passed, true);
  assert.equal(calibrationMatches(reference, { scores: { ...scores, intention: 3 }, criticalGates: { ...gates, safety: false } }).passed, false);
});
