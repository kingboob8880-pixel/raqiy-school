// Собирает серверный банк курса и данные Telegram.
// Файл functions/course-data.json содержит правильные ответы и НЕ попадает в public/.
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

const { MODULES, QUIZ_PASS_THRESHOLD, bookKey } = await load("pages/js/modules-data.js");
const { ASSIGNMENTS, DRAFT_ASSIGNMENTS, assignmentAcademicMeta } = await load("pages/js/assignments-data.js");
const { QUIZZES } = await load("pages/js/quiz-data.js");
const { CASE_FIELDS, CASES_REQUIRED } = await load("pages/js/case-form.js");
const policy = JSON.parse(readFileSync(join(ROOT, "academic-policy.json"), "utf8"));

function splitFrontMatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  return {
    meta: match ? match[1] : "",
    body: match ? raw.slice(match[0].length) : raw,
  };
}

function parseQuestions(body) {
  const questions = [];
  let current = null;
  for (const line of body.split(/\r?\n/)) {
    const questionMatch = line.match(/^\s*\d+\.\s+(.+)$/);
    const optionMatch = line.match(/^\s*-\s*\[([ xX])\]\s*(.+)$/);
    if (questionMatch) {
      current = { q: questionMatch[1].trim(), options: [], correct: -1 };
      questions.push(current);
    } else if (optionMatch && current) {
      if (optionMatch[1].toLowerCase() === "x") current.correct = current.options.length;
      current.options.push(optionMatch[2].trim());
    }
  }
  return questions.filter((question) => question.options.length >= 2 && question.correct >= 0);
}

function hash(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

const criticalTargets = new Set(policy.criticalExamTargets || []);
const examBank = {};
const examProblems = [];

for (const module of MODULES) {
  for (const lesson of module.lessons || []) {
    if (!lesson.exam) continue;
    const examPath = lesson.exam;
    const raw = readFileSync(join(ROOT, examPath.slice(1).replace(/\//g, "/")), "utf8");
    const { meta, body } = splitFrontMatter(raw);
    const parsed = parseQuestions(body);
    const title = (meta.match(/^title:\s*"?(.+?)"?\s*$/m) || [])[1] || lesson.title;
    const questions = parsed.map((question, questionIndex) => {
      const id = `book:${examPath}:q${questionIndex + 1}`;
      const options = question.options.map((text, optionIndex) => ({
        id: `${id}:o${optionIndex + 1}`,
        text,
        correct: optionIndex === question.correct,
      }));
      const correctOption = options[question.correct];
      return {
        id,
        q: question.q,
        options,
        correct: question.correct,
        correctOptionId: correctOption.id,
        critical: criticalTargets.has(examPath),
        sourceAnchor: `${lesson.doc}#exam-q${questionIndex + 1}`,
        explain: `Правильный ответ: «${correctOption.text}». Проверьте соответствующий раздел урока.`,
      };
    });
    if (!questions.length) examProblems.push(`${examPath}: нет корректных вопросов`);
    examBank[examPath] = {
      targetId: examPath,
      bookKey: bookKey(lesson.doc),
      moduleId: module.id,
      title,
      sourceAnchor: lesson.doc,
      questions,
    };
  }
}

if (examProblems.length) throw new Error(examProblems.join("\n"));

const quizzes = {};
for (const [moduleId, list] of Object.entries(QUIZZES)) {
  quizzes[moduleId] = list.map((question, questionIndex) => {
    const id = `module:${moduleId}:q${questionIndex + 1}`;
    const options = question.options.map((text, optionIndex) => ({
      id: `${id}:o${optionIndex + 1}`,
      text,
      correct: optionIndex === question.correct,
    }));
    const correctOption = options[question.correct];
    return {
      ...question,
      id,
      options,
      correct: question.correct,
      correctOptionId: correctOption.id,
      critical: false,
      sourceAnchor: `/pages/modules/module.html?id=${moduleId}`,
      explain: `Правильный ответ: «${correctOption.text}». Вернитесь к итоговому тесту модуля и проверьте тему вопроса.`,
    };
  });
}

const assignments = {};
for (const [moduleId, items] of Object.entries(ASSIGNMENTS)) {
  assignments[moduleId] = items.map((assignment) => ({
    ...assignment,
    ...assignmentAcademicMeta(assignment),
    bookKey: assignment.book ? bookKey(assignment.book) : null,
  }));
}

const modules = MODULES.map((module) => ({
  id: module.id,
  title: module.title,
  level: module.level,
  doc: module.doc,
  requiredAssignmentIds: (assignments[module.id] || []).filter((assignment) => assignment.required).map((assignment) => assignment.id),
  lessons: (module.lessons || []).map((lesson) => ({
    title: lesson.title,
    doc: lesson.doc,
    exam: lesson.exam || null,
    key: bookKey(lesson.doc),
  })),
}));

const bankPayload = {
  policyVersion: policy.policyVersion,
  courseRevision: policy.courseRevision,
  quizzes,
  examBank,
};
const bankVersion = hash(bankPayload);

const out = {
  generatedAt: new Date().toISOString(),
  note: "Сгенерировано scripts/build-course-data.mjs — руками не править. Серверный файл, не публикуется.",
  schemaVersion: policy.schemaVersion,
  courseRevision: policy.courseRevision,
  policyVersion: policy.policyVersion,
  bankVersion,
  passThreshold: policy.exam.passThreshold,
  policy,
  modules,
  assignments,
  draftAssignments: DRAFT_ASSIGNMENTS,
  quizzes,
  examBank,
  caseFields: CASE_FIELDS,
  casesRequired: CASES_REQUIRED,
};

const dest = join(ROOT, "functions/course-data.json");
writeFileSync(dest, JSON.stringify(out, null, 1), "utf8");

const lessons = modules.reduce((sum, module) => sum + module.lessons.length, 0);
const tasks = Object.values(assignments).reduce((sum, list) => sum + list.length, 0);
const quizQuestions = Object.values(quizzes).reduce((sum, list) => sum + list.length, 0);
const bookQuestions = Object.values(examBank).reduce((sum, exam) => sum + exam.questions.length, 0);
console.log(`Готово: ${modules.length} модулей, ${lessons} уроков, ${tasks} заданий, ${quizQuestions} модульных вопросов, ${bookQuestions} книжных вопросов`);
console.log(`bankVersion: ${bankVersion}`);
console.log(`  → ${relative(ROOT, dest)}`);
