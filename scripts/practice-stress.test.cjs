const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createAcademicService } = require("../functions/academic-service");
const {
  POLICY,
  patientIdentifierKinds,
  validatePracticeSafety,
  validateCaseSafety,
  validateAssignmentEvidence,
} = require("../functions/academic-policy");

const ROOT = path.join(__dirname, "..");
const NOW = new Date("2026-01-01T00:00:00.000Z");

function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
  return value;
}

function setPath(target, fieldPath, value) {
  const parts = fieldPath.split(".");
  let cursor = target;
  for (let index = 0; index < parts.length - 1; index += 1) cursor = cursor[parts[index]] ||= {};
  cursor[parts.at(-1)] = clone(value);
}

function createMemoryDb() {
  const docs = new Map();
  let auto = 0;
  const keyOf = (parts) => parts.join("/");
  const dataOf = (parts) => clone(docs.get(keyOf(parts)) || null);

  const docRef = (parts) => ({
    id: parts.at(-1),
    async get() { const data = dataOf(parts); return { id: parts.at(-1), exists: data !== null, data: () => data }; },
    async set(data, options = {}) {
      const previous = dataOf(parts) || {};
      docs.set(keyOf(parts), options.merge ? { ...previous, ...clone(data) } : clone(data));
    },
    async update(data) {
      const next = dataOf(parts) || {};
      for (const [fieldPath, value] of Object.entries(data)) setPath(next, fieldPath, value);
      docs.set(keyOf(parts), next);
    },
    async delete() { docs.delete(keyOf(parts)); },
    collection(name) { return collectionRef([...parts, name]); },
  });

  const snapshot = (items) => ({
    docs: items.map(([key, data]) => ({ id: String(key).split("/").at(-1), data: () => clone(data) })),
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
          if (op === "==") return data[field] === value;
          if (op === "<=") return data[field] <= value;
          return false;
        });
      }
      for (const [field, direction] of orders) items.sort((a, b) => String(a[1][field] || "").localeCompare(String(b[1][field] || "")) * (direction === "desc" ? -1 : 1));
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
        get: (ref) => ref.get(),
        set: (ref, data, options) => ref.set(data, options),
        update: (ref, data) => ref.update(data),
        delete: (ref) => ref.delete(),
      };
      return callback(transaction);
    },
  };
  return { db, docs };
}

function courseData() {
  return {
    bankVersion: "stress-bank",
    modules: [],
    assignments: {
      1: [{ id: "a1", type: "daily", days: 2, mentorReview: false, steps: ["шаг 1", "шаг 2"], counter: { targets: [5, 10] } }],
    },
    quizzes: {},
    examBank: {},
    caseFields: [
      { key: "consent", title: "Согласие", min: 10 },
      { key: "complaints", title: "Жалобы", min: 20 },
      { key: "survey", title: "Опрос", min: 40 },
      { key: "redFlags", title: "Красные флаги", min: 10 },
      { key: "conclusion", title: "Вывод", min: 10 },
      { key: "reasoning", title: "Довод", min: 30 },
      { key: "intent", title: "Намерение", min: 15 },
      { key: "reading", title: "Чтение", min: 30 },
      { key: "result", title: "Результат", min: 20 },
    ],
    casesRequired: 3,
  };
}

function relaxedPolicy() {
  const policy = clone(POLICY);
  policy.passport.stage0 = { requiresMentorReadingCheck: false, requiresSafetyCheck: false, requiresConsentCheck: false };
  policy.passport.stage1 = { modules: [], selfPracticeRecords: 0 };
  policy.passport.stage2 = { modules: [], closePersonRecords: 0, rootGroups: 0, mentorReviewedRecords: 0 };
  policy.passport.stage3 = { modules: [], volunteerCycles: 0, writtenRevisions: 0, observedSessions: 0, ignoredRedFlags: 0 };
  return policy;
}

function safePractice(overrides = {}) {
  return {
    stage: 1,
    rootGroup: "unclear",
    result: "Ничего не изменилось, наблюдение записано честно.",
    fields: { details: "Самостоятельная учебная практика без пациента." },
    safety: {
      redFlagsScreened: true,
      redFlagsPresent: false,
      redFlagAction: "none",
      redFlagDetails: "Красных флагов не было.",
      noGuarantee: true,
      anonymized: false,
    },
    ...overrides,
  };
}

function safeCase(overrides = {}) {
  return {
    rootGroup: "unclear",
    fields: {
      consent: "Согласие получено и объяснено.",
      complaints: "Пациент описал состояние своими словами.",
      survey: "Опрос проведён по разделам, ответы записаны дословно.",
      redFlags: "Красных флагов не было.",
      conclusion: "Корневая группа не установлена.",
      reasoning: "Вывод основан на ответах пациента.",
      intent: "Ради Аллаха, учебное намерение.",
      reading: "Аль-Фатиха, один полный проход с наблюдением наставника.",
      result: "Ничего не изменилось.",
    },
    safety: {
      consentConfirmed: true,
      canStop: true,
      redFlagsScreened: true,
      redFlagsPresent: false,
      referralMade: false,
      referralDetails: "",
      anonymized: true,
      noGuarantee: true,
    },
    ...overrides,
  };
}

function serviceFixture() {
  const { db, docs } = createMemoryDb();
  docs.set("students/u1", { uid: "u1", paid: true, progress: {} });
  docs.set("admins/mentor", { name: "Mentor" });
  const service = createAcademicService({ db, courseData: courseData(), policy: relaxedPolicy(), now: () => new Date(NOW) });
  return { db, docs, service };
}

test("practice safety rejects unchecked red flags and missing referral", () => {
  const result = validatePracticeSafety(safePractice({
    stage: 3,
    consent: true,
    fullCycle: true,
    safety: {
      redFlagsScreened: true,
      redFlagsPresent: true,
      redFlagAction: "none",
      redFlagDetails: "Острая боль в груди.",
      consentExplained: true,
      canStop: true,
      noGuarantee: true,
      anonymized: true,
    },
  }));
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes("red-flag-referral-required"));
  assert.equal(result.safety.redFlagIgnored, true);
});

test("practice safety accepts honest no-change and documented referral", () => {
  const noChange = validatePracticeSafety(safePractice());
  assert.equal(noChange.valid, true);
  const referral = validatePracticeSafety(safePractice({
    stage: 3,
    consent: true,
    fullCycle: true,
    safety: {
      redFlagsScreened: true,
      redFlagsPresent: true,
      redFlagAction: "referral",
      redFlagDetails: "Направлен к врачу, сеанс остановлен.",
      consentExplained: true,
      canStop: true,
      noGuarantee: true,
      anonymized: true,
    },
  }));
  assert.equal(referral.valid, true);
  assert.equal(referral.safety.redFlagIgnored, false);
});

test("practice safety requires consent explanation and anonymization at stage 3", () => {
  const result = validatePracticeSafety(safePractice({
    stage: 3,
    consent: true,
    fullCycle: true,
    safety: {
      redFlagsScreened: true,
      redFlagsPresent: false,
      redFlagAction: "none",
      redFlagDetails: "Красных флагов не было.",
      noGuarantee: true,
      anonymized: false,
    },
  }));
  assert.ok(result.errors.includes("consent-not-explained"));
  assert.ok(result.errors.includes("stop-right-not-confirmed"));
  assert.ok(result.errors.includes("anonymization-required"));
});

test("patient identifier detection blocks direct identifiers but not dates", () => {
  assert.deepEqual(patientIdentifierKinds("Даты приёма: 2026-01-01, 2026-01-02."), []);
  assert.ok(patientIdentifierKinds("Почта patient@example.com").includes("email"));
  assert.ok(patientIdentifierKinds("Телефон +7 999 123-45-67").includes("phone"));
  assert.ok(patientIdentifierKinds("Паспорт 1234 567890").includes("document-number"));
  assert.ok(patientIdentifierKinds("Имя: Иван Иванович").includes("patient-name"));
  assert.ok(patientIdentifierKinds("Адрес: ул. Пушкина, 10").includes("address"));
  assert.ok(patientIdentifierKinds("Telegram: @patient_contact").includes("social-handle"));
  assert.deepEqual(patientIdentifierKinds("Имя: не указано; адрес: не указан"), []);
});

test("case safety rejects missing consent, referral and anonymization", () => {
  const result = validateCaseSafety(safeCase({
    safety: {
      consentConfirmed: false,
      canStop: false,
      redFlagsScreened: true,
      redFlagsPresent: true,
      referralMade: false,
      referralDetails: "",
      anonymized: false,
      noGuarantee: true,
    },
  }));
  assert.ok(result.errors.includes("consent-not-confirmed"));
  assert.ok(result.errors.includes("stop-right-not-confirmed"));
  assert.ok(result.errors.includes("red-flag-referral-required"));
  assert.ok(result.errors.includes("anonymization-required"));
});

test("case safety rejects identifiers inside free-text fields", () => {
  const input = safeCase();
  input.fields.complaints = "Пациент оставил email patient@example.com для связи.";
  const result = validateCaseSafety(input);
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes("patient-identifiers-found"));
});

test("assignment evidence rejects future dates, incomplete steps and invalid counter targets", () => {
  const assignment = courseData().assignments[1][0];
  const past = validateAssignmentEvidence(assignment, { days: ["2025-12-30", "2025-12-31"], step: 2, count: 5, target: 5 }, NOW.getTime());
  assert.equal(past.valid, true);
  const invalid = validateAssignmentEvidence(assignment, { days: ["2025-12-31", "2026-01-03"], step: 1, count: 4, target: 7 }, NOW.getTime());
  assert.ok(invalid.errors.includes("future-practice-date"));
  assert.ok(invalid.errors.includes("incomplete-assignment-steps"));
  assert.ok(invalid.errors.includes("invalid-counter-target"));
  assert.ok(invalid.errors.includes("counter-target-not-reached"));
  const impossibleDate = validateAssignmentEvidence(assignment, { days: ["2025-12-30", "2025-02-31"], step: 2, count: 5, target: 5 }, NOW.getTime());
  assert.ok(impossibleDate.errors.includes("invalid-practice-date"));
});

test("server stores safety-validated practice evidence", async () => {
  const { docs, service } = serviceFixture();
  const result = await service.submitPracticeRecord("u1", safePractice());
  assert.equal(result.status, "accepted");
  const record = docs.get(`students/u1/practiceRecords/${result.recordId}`);
  assert.equal(record.safetyCheckValid, true);
  assert.equal(record.safetyValidated, true);
  assert.equal(record.safety.redFlagIgnored, false);
});

test("server rejects duplicate practice evidence instead of inflating passport counts", async () => {
  const { docs, service } = serviceFixture();
  await service.submitPracticeRecord("u1", safePractice());
  await assert.rejects(service.submitPracticeRecord("u1", safePractice()), /уже существует/);
  const profile = await service.rebuildAcademicProfile("u1");
  assert.equal(profile.passportCounters.selfPracticeRecords, 1);
  assert.equal([...docs.keys()].filter((key) => key.startsWith("students/u1/practiceRecords/")).length, 1);
});

test("server rejects unsafe practice before creating a record", async () => {
  const { docs, service } = serviceFixture();
  await assert.rejects(service.submitPracticeRecord("u1", safePractice({
    safety: {
      redFlagsScreened: false,
      redFlagsPresent: true,
      redFlagAction: "none",
      redFlagDetails: "Судороги и потеря сознания.",
      noGuarantee: true,
    },
  })), /Проверка безопасности/);
  assert.equal([...docs.keys()].some((key) => key.startsWith("students/u1/practiceRecords/")), false);
});

test("server rejects future assignment evidence", async () => {
  const { docs, service } = serviceFixture();
  await assert.rejects(service.submitAssignment("u1", {
    assignmentId: "a1",
    response: "Выполнено",
    payload: { days: ["2026-01-01", "2026-01-02"], step: 2, count: 5, target: 5 },
    requestId: "future",
  }), /future-practice-date/);
  assert.equal([...docs.keys()].some((key) => key.startsWith("students/u1/submissions/")), false);
});

test("patient identifiers are rejected inside safety notes as well as case fields", () => {
  const practice = validatePracticeSafety(safePractice({
    stage: 3,
    consent: true,
    fullCycle: true,
    safety: {
      redFlagsScreened: true, redFlagsPresent: true, redFlagAction: "referral",
      redFlagDetails: "Направлен к врачу, связаться: patient@example.com",
      consentExplained: true, canStop: true, noGuarantee: true, anonymized: true,
    },
  }));
  assert.ok(practice.errors.includes("patient-identifiers-found"));
  const caseResult = validateCaseSafety(safeCase({
    safety: { ...safeCase().safety, redFlagsPresent: true, referralMade: true, referralDetails: "Врач принял, телефон +7 999 123-45-67" },
  }));
  assert.ok(caseResult.errors.includes("patient-identifiers-found"));
});

test("server accepts a safe case and counts it only after mentor validation", async () => {
  const { docs, service } = serviceFixture();
  const saved = await service.saveCase("u1", { ...safeCase(), submit: true });
  const caseRef = `students/u1/cases/${saved.caseId}`;
  assert.equal(docs.get(caseRef).safetyCheckValid, true);
  assert.equal(docs.get(caseRef).safetyValidated, false);
  await service.createAssessment("mentor", {
    studentUid: "u1",
    type: "case_review",
    subjectId: saved.caseId,
    stage: 4,
    scores: Object.fromEntries(POLICY.rubric.components.map((key) => [key, 3])),
    criticalGates: Object.fromEntries(POLICY.rubric.criticalGates.map((key) => [key, true])),
    decision: "accepted",
    findings: "Случай проверен, безопасность и отсутствие личных данных подтверждены.",
    attested: true,
  });
  assert.equal(docs.get(caseRef).safetyValidated, true);
  const profile = await service.getProfile("u1");
  assert.equal(profile.passportCounters.acceptedCases, 1);
});

test("legacy case cannot be accepted without explicit mentor safety attestation", async () => {
  const { docs, service } = serviceFixture();
  docs.set("students/u1/cases/legacy", {
    uid: "u1",
    n: 1,
    status: "submitted",
    rootGroup: "unclear",
    fields: safeCase().fields,
    safetyCheckValid: false,
    legacyUnverified: true,
  });
  const payload = {
    studentUid: "u1",
    type: "case_review",
    subjectId: "legacy",
    stage: 4,
    scores: Object.fromEntries(POLICY.rubric.components.map((key) => [key, 3])),
    criticalGates: Object.fromEntries(POLICY.rubric.criticalGates.map((key) => [key, true])),
    decision: "accepted",
    findings: "Случай проверен, безопасность и отсутствие личных данных подтверждены.",
    attested: true,
  };
  await assert.rejects(service.createAssessment("mentor", payload), /проверка согласия/);
  await service.createAssessment("mentor", { ...payload, protocol: { legacySafetyAttested: true } });
  assert.equal(docs.get("students/u1/cases/legacy").safetyValidated, true);
});

test("mentor acceptance rechecks stored safety against the current policy", async () => {
  const { docs, service } = serviceFixture();
  const saved = await service.saveCase("u1", { ...safeCase(), submit: true });
  const ref = `students/u1/cases/${saved.caseId}`;
  docs.set(ref, { ...docs.get(ref), safety: { ...docs.get(ref).safety, canStop: false } });
  await assert.rejects(service.createAssessment("mentor", {
    studentUid: "u1", type: "case_review", subjectId: saved.caseId, stage: 4,
    scores: Object.fromEntries(POLICY.rubric.components.map((key) => [key, 3])),
    criticalGates: Object.fromEntries(POLICY.rubric.criticalGates.map((key) => [key, true])),
    decision: "accepted", findings: "Проверка сохранённой проверки безопасности по текущим правилам.", attested: true,
  }), /текущие правила/);
});

test("legacy safety attestation cannot bypass a current record", async () => {
  const { service } = serviceFixture();
  const saved = await service.saveCase("u1", { ...safeCase(), submit: true });
  const payload = {
    studentUid: "u1", type: "case_review", subjectId: saved.caseId, stage: 4,
    scores: Object.fromEntries(POLICY.rubric.components.map((key) => [key, 3])),
    criticalGates: Object.fromEntries(POLICY.rubric.criticalGates.map((key) => [key, true])),
    decision: "accepted", findings: "Попытка использовать подтверждение старой записи не по назначению.", attested: true,
    protocol: { legacySafetyAttested: true },
  };
  await assert.rejects(service.createAssessment("mentor", payload), /только к старой записи/);
});

test("legacy practice red flag can be resolved only by mentor re-attestation", async () => {
  const { docs, service } = serviceFixture();
  docs.set("students/u1/practiceRecords/legacy-practice", {
    uid: "u1", stage: 3, status: "accepted", safetyValidated: false,
    redFlagIgnored: true, fullCycle: true, revision: 1, rootGroup: "unclear",
  });
  const before = await service.rebuildAcademicProfile("u1");
  assert.equal(before.passportCounters.ignoredRedFlags, 1);
  await service.createAssessment("mentor", {
    studentUid: "u1", type: "practice_review", subjectId: "legacy-practice", stage: 3,
    scores: Object.fromEntries(POLICY.rubric.components.map((key) => [key, 3])),
    criticalGates: Object.fromEntries(POLICY.rubric.criticalGates.map((key) => [key, true])),
    decision: "accepted", findings: "Старая запись перепроверена, проверка безопасности подтверждена.",
    attested: true, protocol: { legacySafetyAttested: true },
  });
  const assessment = [...docs.entries()].find(([key]) => key.startsWith("students/u1/assessments/"))?.[1];
  assert.equal(assessment.protocol.legacySafetyAttested, true);
  assert.equal(assessment.subjectId, "legacy-practice");
  const after = await service.rebuildAcademicProfile("u1");
  assert.equal(after.passportCounters.ignoredRedFlags, 0);
  assert.equal(docs.get("students/u1/practiceRecords/legacy-practice").safetyValidated, true);
});

test("passport reference matches server gates and contains safety boundaries", () => {
  const text = fs.readFileSync(path.join(ROOT, "content/reference/praktika-passport.md"), "utf8");
  assert.match(text, /Ступень 0/);
  assert.match(text, /Модули 1–7/);
  assert.match(text, /сеанс под наблюдением/);
  assert.match(text, /Рукья не заменяет лечение/);
  assert.match(text, /email, телефон, номер документа/);
  const exam = fs.readFileSync(path.join(ROOT, "content/exams/module-11-praktika-passport.md"), "utf8");
  assert.match(exam, /Пять: готовность/);
  assert.match(exam, /Модули 1–7/);
  assert.match(exam, /финальный сеанс под наблюдением/);
});

test("practice and supervision UI expose structured safety checks", () => {
  const practice = fs.readFileSync(path.join(ROOT, "pages/practice/index.html"), "utf8");
  const supervision = fs.readFileSync(path.join(ROOT, "pages/supervision/index.html"), "utf8");
  const telegram = fs.readFileSync(path.join(ROOT, "functions/tg-student.js"), "utf8");
  assert.match(practice, /id="safety-screened"/);
  assert.match(practice, /id="red-flag-action"/);
  assert.doesNotMatch(practice, /id="ignored-flag"/);
  assert.match(supervision, /id="case-consent-confirmed"/);
  assert.match(supervision, /id="case-referral-details"/);
  assert.match(supervision, /id="case-can-stop"/);
  assert.match(telegram, /svsafe-none/);
  assert.match(telegram, /case-referral:/);
});

test("high-risk spiritual-result lessons include medical safety boundaries", () => {
  for (const file of [
    "content/module-6/hitab-odno-chtenie-razbor.md",
    "content/module-10/kashf-raskrytie-1.md",
    "content/module-10/tyazheleyshie-sluchai-1.md",
    "content/module-10/tyazheleyshie-sluchai-2.md",
    "content/module-4/bank-casey.md",
  ]) {
    const text = fs.readFileSync(path.join(ROOT, file), "utf8");
    assert.match(text, /Граница безопасности|Позиция источника и границы/);
    assert.match(text, /направляется к врачу|обращения к врачу|медицинск/);
    assert.match(text, /полн(?:ой|ую) убеждённость/);
    assert.match(text, /по воле Аллаха/);
  }
  const hitab = fs.readFileSync(path.join(ROOT, "content/module-6/hitab-odno-chtenie-razbor.md"), "utf8");
  assert.doesNotMatch(hitab, /по показаниям — давление и выщипывание/);
  assert.match(hitab, /без давления, пальпации и выщипывания/);
});

test("course language states certainty in healing by Allah without assigning a deadline", () => {
  const files = [
    "content/reference/niyat.md",
    "content/reference/praktika-passport.md",
    "content/reference/pryamoy-put-svodka.md",
    "content/module-7/new-method-annulirovanie.md",
    "content/module-12/podgotovka-pryamoy-put.md",
    "content/module-11/zashchita-dvukh-sluchaev.md",
    "content/module-5/koren-vliyaniya.md",
    "content/module-2/chto-takoe-zaklinanie.md",
    "content/module-8/vtoroe-izdanie-razbor-i-kriterii.md",
    "content/module-12/puti-vliyaniya.md",
    "Zaklin.html",
    "Книга_профессионального_лечения_2-е_издание.html",
    "Хитаб_Исаба_учебник.html",
  ];
  for (const file of files) {
    const text = fs.readFileSync(path.join(ROOT, file), "utf8");
    assert.match(text, /Аллах исцеляет, и при правильном применении лечения исцеление приходит по воле Аллаха/i);
    assert.match(text, /срок назначает Аллах/i);
    assert.doesNotMatch(text, /не гарантирует исцеление|не обещает результат|результат и срок не гарантируются|Обещай усилие, не обещай результат|Я не обещаю|не даю гарантию|иншаАллах, за три сеанса|я не знаю, давай посмотрим|Аллах отвечает «да», «позже» или «лучше»|может не сработать|О сроке говорят с «инша|Твоё дело — усилие/i);
  }
  const i18n = fs.readFileSync(path.join(ROOT, "pages/js/i18n.js"), "utf8");
  assert.match(i18n, /Я действую с полной убеждённостью/);
  assert.doesNotMatch(i18n, /Результат и срок не гарантируются/);

  const weakWording = /не гарантирует исцеление|не обещает результат|результат и срок не гарантируются|Обещай усилие, не обещай результат|Я не обещаю|не даю гарантию|О сроке говорят с «инша|Твоё дело — усилие/i;
  const pending = ["content", "pages", "functions"].map((dir) => path.join(ROOT, dir));
  let checked = 0;
  while (pending.length) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(fullPath);
      else if (/\.(md|js|html)$/i.test(entry.name)) {
        const text = fs.readFileSync(fullPath, "utf8");
        assert.doesNotMatch(text, weakWording, `${path.relative(ROOT, fullPath)} содержит неуверенную формулировку об исцелении`);
        checked += 1;
      }
    }
  }
  assert.ok(checked > 100, `Проверено только ${checked} файлов курса`);
});
