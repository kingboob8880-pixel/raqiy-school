const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createAcademicService, sha256, validateSubmission } = require("../functions/academic-service");
const { POLICY } = require("../functions/academic-policy");

function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
  return value;
}

function setPath(target, path, value) {
  const parts = path.split(".");
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i += 1) cursor = cursor[parts[i]] ||= {};
  cursor[parts.at(-1)] = clone(value);
}

function createMemoryDb() {
  const docs = new Map();
  let auto = 0;
  const keyOf = (path) => path.join("/");
  const dataOf = (path) => clone(docs.get(keyOf(path)) || null);

  const docRef = (path) => ({
    id: path.at(-1),
    async get() { const data = dataOf(path); return { id: path.at(-1), exists: data !== null, data: () => data }; },
    async set(data, options = {}) {
      const previous = dataOf(path) || {};
      docs.set(keyOf(path), options.merge ? { ...previous, ...clone(data) } : clone(data));
    },
    async update(data) {
      const next = dataOf(path) || {};
      for (const [pathKey, value] of Object.entries(data)) setPath(next, pathKey, value);
      docs.set(keyOf(path), next);
    },
    async delete() { docs.delete(keyOf(path)); },
    collection(name) { return collectionRef([...path, name]); },
  });

  const snapshot = (items) => ({
    docs: items.map(([path, data]) => ({ id: path.at(-1), data: () => clone(data) })),
    empty: items.length === 0,
    size: items.length,
  });

  const queryRef = (prefix, filters = [], orders = [], max = null) => ({
    where(field, op, value) { return queryRef(prefix, [...filters, [field, op, value]], orders, max); },
    orderBy(field, direction = "asc") { return queryRef(prefix, filters, [...orders, [field, direction]], max); },
    limit(value) { return queryRef(prefix, filters, orders, value); },
    async get() {
      let items = [...docs.entries()].filter(([key]) => key.startsWith(keyOf(prefix) + "/") && !key.slice(keyOf(prefix).length + 1).includes("/"));
      for (const [field, op, value] of filters) {
        items = items.filter(([, data]) => {
          const actual = data[field];
          if (op === "==") return actual === value;
          if (op === "<=") return actual <= value;
          return false;
        });
      }
      for (const [field, direction] of orders) {
        items.sort((a, b) => String(a[1][field] || "").localeCompare(String(b[1][field] || "")) * (direction === "desc" ? -1 : 1));
      }
      if (max) items = items.slice(0, max);
      return snapshot(items);
    },
  });

  const collectionRef = (prefix) => ({
    doc(id) { return docRef([...prefix, id || `auto-${++auto}`]); },
    async add(data) { const ref = docRef([...prefix, `auto-${++auto}`]); await ref.set(data); return { id: ref.id }; },
    where(field, op, value) { return queryRef(prefix).where(field, op, value); },
    orderBy(field, direction) { return queryRef(prefix).orderBy(field, direction); },
    limit(value) { return queryRef(prefix).limit(value); },
    async get() { return queryRef(prefix).get(); },
  });

  const db = {
    collection(name) { return collectionRef([name]); },
    async runTransaction(callback) {
      const transaction = {
        async get(ref) { return ref.get(); },
        async set(ref, data, options) { return ref.set(data, options); },
        async update(ref, data) { return ref.update(data); },
        async delete(ref) { return ref.delete(); },
      };
      return callback(transaction);
    },
  };
  return { db, docs };
}

function courseData() {
  return {
    bankVersion: "test-bank",
    modules: [
      { id: 1, lessons: [{ key: "book-1" }], requiredAssignmentIds: [] },
      { id: 2, lessons: [{ key: "book-2" }], requiredAssignmentIds: ["a2"] },
    ],
    assignments: { "1": [], "2": [{ id: "a2", type: "text", mentorReview: false }] },
    quizzes: {
      "1": [{
        id: "module:1:q1",
        q: "Вопрос",
        options: [{ id: "o1", text: "Да", correct: true }, { id: "o2", text: "Нет", correct: false }],
        correct: 0,
        correctOptionId: "o1",
        critical: false,
        explain: "Ответ",
        sourceAnchor: "/content/module-1/index.md",
      }],
    },
    examBank: {
      "/content/exams/test.md": {
        targetId: "/content/exams/test.md",
        bookKey: "book-1",
        moduleId: 1,
        questions: [{
          id: "book:test:q1",
          q: "Вопрос",
          options: [{ id: "o1", text: "Да", correct: true }, { id: "o2", text: "Нет", correct: false }],
          correct: 0,
          correctOptionId: "o1",
          critical: true,
          explain: "Ответ",
          sourceAnchor: "/content/module-1/index.md",
        }],
      },
      "/content/exams/test-2.md": {
        targetId: "/content/exams/test-2.md",
        bookKey: "book-2",
        moduleId: 2,
        questions: [{
          id: "book:test-2:q1",
          q: "Вопрос 2",
          options: [{ id: "o1", text: "Да", correct: true }, { id: "o2", text: "Нет", correct: false }],
          correct: 0,
          correctOptionId: "o1",
          critical: false,
          explain: "Ответ",
          sourceAnchor: "/content/module-2/index.md",
        }],
      },
    },
    caseFields: [],
  };
}

test("validateSubmission rejects forged, missing and extra answers", () => {
  const target = { questions: [{ id: "q1", options: [{ id: "o1" }, { id: "o2" }] }] };
  const attempt = { questionOrder: ["q1"], optionOrders: { q1: ["o1", "o2"] } };
  assert.throws(() => validateSubmission(target, attempt, []), /Ответы/);
  assert.throws(() => validateSubmission(target, attempt, {}), /Набор/);
  assert.throws(() => validateSubmission(target, attempt, { q1: "o1", q2: "o1" }), /Набор/);
  assert.throws(() => validateSubmission(target, attempt, { q1: "forged" }), /Недопустимый/);
  assert.deepEqual(validateSubmission(target, attempt, { q1: "o1" }), { q1: "o1" });
});

test("startExam returns prompts without correct answers and submitExam scores on server", async () => {
  const { db, docs } = createMemoryDb();
  docs.set("students/u1", { paid: true });
  const service = createAcademicService({ db, courseData: courseData(), policy: POLICY, now: () => new Date("2026-01-01T00:00:00.000Z") });
  const started = await service.startExam("u1", { kind: "book", targetId: "/content/exams/test.md", requestId: "r1" });
  assert.equal(started.questions.length, 1);
  assert.equal("correct" in started.questions[0], false);
  assert.equal(started.questions[0].options.every((option) => !("correct" in option)), true);

  const answer = Object.fromEntries(started.questions.map((question) => [question.id, question.options.find((option) => option.text === "Да").id]));
  const result = await service.submitExam("u1", { attemptId: started.attemptId, answers: answer, requestId: "r2" });
  assert.equal(result.result.passed, true);
  const replay = await service.submitExam("u1", { attemptId: started.attemptId, answers: answer, requestId: "r2" });
  assert.equal(replay.replay, true);
  await assert.rejects(
    service.submitExam("u1", { attemptId: started.attemptId, answers: answer, requestId: "r3" }),
    /уже сдана с другим запросом/,
  );
  const profile = await service.getProfile("u1");
  assert.equal(profile.bookPasses["book-1"].score, 1);
});

test("legacy migration metadata never bypasses module prerequisites", async () => {
  const { db, docs } = createMemoryDb();
  docs.set("students/u1", { paid: true });
  docs.set("academicProfiles/u1", { modules: {}, bookPasses: {}, legacyUnverified: { moduleScores: 12 } });
  const service = createAcademicService({ db, courseData: courseData(), policy: POLICY, now: () => new Date("2026-01-01T00:00:00.000Z") });
  await assert.rejects(service.startExam("u1", { kind: "book", targetId: "/content/exams/test-2.md" }), /Предыдущий модуль/);
  await assert.rejects(service.submitAssignment("u1", { assignmentId: "a2", response: "ответ" }), /Сначала закройте Модуль 1/);
});

test("mentor-confirmed repetition uses server due dates and stored intervals", async () => {
  const { db, docs } = createMemoryDb();
  docs.set("students/u1", { paid: true });
  docs.set("admins/mentor", { name: "Mentor" });
  let current = new Date("2026-01-01T00:00:00.000Z");
  const service = createAcademicService({ db, courseData: courseData(), policy: POLICY, now: () => new Date(current) });
  const first = await service.submitRepetition("mentor", { studentUid: "u1", sourceType: "performance", sourceId: "skill-1", success: true, intervalIndex: 99 });
  assert.equal(first.intervalIndex, 0);
  assert.equal(first.dueAt, "2026-01-02T00:00:00.000Z");
  await assert.rejects(service.submitRepetition("mentor", { studentUid: "u1", sourceType: "performance", sourceId: "skill-1", success: true }), /ещё не наступило/);
  current = new Date("2026-01-02T00:00:00.000Z");
  const failed = await service.submitRepetition("mentor", { studentUid: "u1", sourceType: "performance", sourceId: "skill-1", success: false });
  assert.equal(failed.intervalIndex, 0);
  assert.equal(failed.dueAt, "2026-01-03T00:00:00.000Z");
});

test("sha256 is stable and does not expose source payload", () => {
  assert.equal(sha256({ a: 1 }), sha256({ a: 1 }));
  assert.notEqual(sha256({ a: 1 }), sha256({ a: 2 }));
  assert.match(sha256({ secret: "x" }), /^[a-f0-9]{64}$/);
});
