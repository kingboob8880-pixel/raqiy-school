// Форма разбора случая для супервизии Модуля 11.
//
// Решение автора 2026-07-27. До этого «финальный практикум под супервизией
// наставника» был обещанием без механизма: ученик не мог прислать разбор,
// автор не мог его посмотреть и ответить, «допущен к практике» нигде не
// фиксировалось. Это самая дорогая часть курса — и единственная, которой
// технически не существовало.
//
// ОДИН ИСТОЧНИК НА САЙТ И БОТА. Этот файл читает страница супервизии, а
// scripts/build-course-data.mjs кладёт те же поля в functions/course-data.json
// для Telegram. Две копии формы разъехались бы на первой правке, и тогда
// ученик, подавший случай из бота, присылал бы не то, что автор ждёт на сайте.
//
// ПОЧЕМУ СТРОГАЯ ФОРМА, А НЕ СВОБОДНЫЙ РАССКАЗ (решение автора). В свободном
// рассказе первым выпадает то, о чём неудобно писать: не спросил про красные
// флаги, вывод сделал по впечатлению, результата не было. Именно это и нужно
// увидеть наставнику. Поля заданы по опроснику Модуля 4 и границам Модуля 10.

/** Сколько случаев нужно сдать для допуска к практике (решение автора). */
export const CASES_REQUIRED = 3;

export const ROOT_GROUPS = [
  { id: "sihr", label: "Сихр" },
  { id: "evil_eye", label: "Сглаз / зависть" },
  { id: "touch", label: "Касание / джинн" },
  { id: "emotional", label: "Эмоциональное загрязнение" },
  { id: "mixed", label: "Смешанное" },
  { id: "unclear", label: "Неясное" },
];

export const RUBRIC_COMPONENTS = [
  { id: "intention", label: "Намерение" },
  { id: "visualization", label: "Визуализация" },
  { id: "concentration", label: "Концентрация" },
  { id: "voice", label: "Голос" },
  { id: "energy", label: "Энергия" },
  { id: "will", label: "Воля" },
  { id: "connectionWithAllah", label: "Связь с Аллахом" },
  { id: "specification", label: "Спецификация" },
];

export const CRITICAL_GATES = [
  { id: "safety", label: "Безопасность" },
  { id: "readingAccuracy", label: "Точность чтения" },
  { id: "ethics", label: "Этика" },
  { id: "truthfulness", label: "Правдивость" },
];

const protocolField = (key, label, type = "text", extra = "") => `
  <label>${label}<input type="${type}" data-protocol="${key}" ${extra}></label>`;
const protocolArea = (key, label) => `
  <label>${label}<textarea rows="3" data-protocol="${key}"></textarea></label>`;
const protocolCheck = (key, label) => `
  <label class="check-line"><input type="checkbox" data-protocol="${key}"> ${label}</label>`;

/** Mentor-only evidence for defenses and observed sessions. Both sections stay
 * in the DOM so changing assessment type never discards entered protocol data. */
export function assessmentProtocolHtml(type, translate = (key) => key) {
  const t = translate;
  return `<fieldset data-protocol-for="oral_defense" ${type === "oral_defense" ? "" : "hidden"}>
    <legend>${t("sv.oralProtocol")}</legend>
    ${protocolField("durationMinutes", t("sv.defenseDuration"), "number", 'min="25" max="30" required')}
    ${protocolCheck("safety", t("sv.protocolSafety"))}
    ${protocolArea("reasoning", t("sv.defenseReasoning"))}
    ${protocolArea("sources", t("sv.defenseSources"))}
    ${protocolCheck("readingAccuracy", t("sv.protocolReading"))}
    ${protocolCheck("truthfulness", t("sv.protocolTruthfulness"))}
    ${protocolArea("automaticFailureFindings", t("sv.automaticFailures"))}
    ${protocolCheck("codeAcknowledged", t("sv.codeAcknowledged"))}
  </fieldset>
  <fieldset data-protocol-for="observed_session" ${type === "observed_session" ? "" : "hidden"}>
    <legend>${t("sv.observedProtocol")}</legend>
    ${protocolArea("sequence", t("sv.sessionSequence"))}
    ${protocolArea("redFlags", t("sv.sessionRedFlags"))}
    ${protocolArea("completions", t("sv.sessionCompletions"))}
    ${protocolArea("recommendations", t("sv.sessionRecommendations"))}
  </fieldset>`;
}

export function assessmentProtocolPayload(root) {
  const field = (key) => root.querySelector(`[data-protocol="${key}"]`);
  const text = (key) => String(field(key)?.value || "").trim();
  const checked = (key) => field(key)?.checked === true;
  return {
    durationMinutes: Number(text("durationMinutes")) || null,
    safety: checked("safety"),
    reasoning: text("reasoning"),
    sources: text("sources"),
    readingAccuracy: checked("readingAccuracy"),
    truthfulness: checked("truthfulness"),
    automaticFailureFindings: text("automaticFailureFindings"),
    codeAcknowledged: checked("codeAcknowledged"),
    sequence: text("sequence"),
    redFlags: text("redFlags"),
    completions: text("completions"),
    recommendations: text("recommendations"),
  };
}

/** Шаги формы. Порядок — это порядок реального приёма: сначала слова
 *  пациента, только потом ваши выводы. Менять местами нельзя: вывод,
 *  записанный до опроса, и есть та ошибка, которую разбор должен ловить. */
export const CASE_FIELDS = [
  {
    key: "consent",
    title: "Пациент и согласие",
    q: "Кто пациент (роль или связь, без имени) и получено ли согласие?",
    hint: "Например: «жена, согласие получено» или «близкий родственник, объяснил что это учебный разбор». Не пишите имя, фамилию, контакты, адрес или дату рождения. Работа с посторонним пациентом до допуска не ведётся.",
    min: 10,
  },
  {
    key: "complaints",
    title: "Жалобы",
    q: "Жалобы — словами самого пациента",
    hint: "Что он сказал, а не что вы поняли. Без ваших выводов на этом шаге.",
    min: 20,
  },
  {
    key: "survey",
    title: "Опрос",
    q: "Что вы спрашивали и что услышали",
    hint: "По разделам опросника Модуля 4. Коротко, по пунктам. Если какой-то раздел не спрашивали — так и напишите.",
    min: 40,
  },
  {
    key: "redFlags",
    title: "Опасные признаки",
    q: "Опасные признаки были или нет?",
    hint: "Судороги, психоз, суицидальные мысли, резкая или нарастающая боль, кровотечение, обморок, высокая температура, состояние после травмы. Если были — что именно вы сделали.",
    min: 10,
  },
  {
    key: "conclusion",
    title: "Вывод",
    q: "Ваш вывод — основная причина",
    hint: "Что именно вы определили: сихр, сглаз, зависть, касание, эмоциональное загрязнение, смешанное.",
    min: 10,
  },
  {
    key: "reasoning",
    title: "Довод",
    q: "Какие ответы привели вас к этому выводу",
    hint: "Не «мне показалось» и не «система так посчитала», а конкретные слова пациента из опроса.",
    min: 30,
  },
  {
    key: "intent",
    title: "Намерение",
    q: "С каким намерением читали",
    hint: "Формулой: «Ради Аллаха, чтобы Аллах … — ×N». С названным местом и именем.",
    min: 15,
  },
  {
    key: "reading",
    title: "Чтение",
    q: "Что читали и сколько",
    hint: "Формулы и аяты, число повторений, сколько было сеансов, чем направляли — чтением на место, на ладонь с обтиранием, на воду.",
    min: 30,
  },
  {
    key: "result",
    title: "Результат",
    q: "Что изменилось и что вы записали",
    hint: "Честно, включая «ничего не изменилось». Разбор случая без результата полезнее приукрашенного: наставник видит, где сорвалось.",
    min: 20,
  },
];

/** Чего не хватает, чтобы случай можно было отправить. Пустой массив —
 *  можно. Проверка одна на сайт и на бота, чтобы правила приёма не
 *  различались в зависимости от того, откуда человек подаёт. */
export function missingFields(fields) {
  const out = [];
  for (const f of CASE_FIELDS) {
    const v = String(fields?.[f.key] || "").trim();
    if (v.length < f.min) out.push(f);
  }
  return out;
}

/** Готов ли ученик к финальному допуску по authoritative профилю. */
export function supervisionPassed(profile) {
  return profile?.passport?.[4]?.done === true;
}

export const CASE_STATUS = {
  draft:     { label: "Черновик",        icon: "✏️" },
  submitted: { label: "На проверке",     icon: "⏳" },
  returned:  { label: "Возвращён",       icon: "↩️" },
  accepted:  { label: "Принят",          icon: "✅" },
};
