// Окно задания. Шаги, счётчик, дни и наблюдения живут в локальном черновике,
// а завершение отправляет один server-validated submission.
import { t } from "./i18n.js?v=47";
import { withBase } from "./base-path.js?v=6";
import { submitAcademicAssignment } from "../../integration/academic.js?v=3";

const ICONS = { reflection: "\u{1F4DD}", practice: "\u{1F3CB}", daily: "\u{1F4C5}" };

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}

function todayKey(shift = 0) {
  const date = new Date();
  if (shift) date.setDate(date.getDate() + shift);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function streakOf(days) {
  const set = new Set(days || []);
  if (!set.size) return 0;
  let shift = set.has(todayKey()) ? 0 : (set.has(todayKey(-1)) ? -1 : null);
  if (shift === null) return 0;
  let count = 0;
  while (set.has(todayKey(shift))) { count += 1; shift -= 1; }
  return count;
}

let overlay = null;
let lastFocused = null;
let ctx = null;
let state = null;
let saveTimer = null;

function draftKey() {
  return `raqiy-assignment-draft:${ctx.uid || "guest"}:${ctx.a.id}`;
}

function readDraft() {
  if (!ctx.uid) return {};
  try { return JSON.parse(localStorage.getItem(draftKey()) || "{}"); } catch { return {}; }
}

function writeDraft() {
  if (!ctx?.uid) return;
  try { localStorage.setItem(draftKey(), JSON.stringify(state)); } catch {}
}

function statusOf() {
  if (ctx.progress?.assignmentPasses?.[ctx.a.id] || ctx.progress?.[ctx.moduleId]?.doneAssignments?.includes(ctx.a.id)) return "accepted";
  return ctx.progress?.assignmentSubmissions?.[ctx.a.id]?.status || "new";
}

export function openAssignment(assignment, opts = {}) {
  if (!assignment) return;
  closeAssignment();
  const moduleId = opts.moduleId ?? assignment.moduleId ?? null;
  const draft = readDraft();
  ctx = { a: assignment, uid: opts.uid || null, moduleId, progress: opts.progress || {}, onChange: opts.onChange || null };
  state = {
    step: Number(draft.step || 0),
    count: Number(draft.count || 0),
    target: Number(draft.target || assignment.counter?.targets?.[0] || 0),
    days: Array.isArray(draft.days) ? [...draft.days] : [],
    notes: Array.isArray(draft.notes) ? [...draft.notes] : [],
    answered: draft.answered === true,
  };
  lastFocused = document.activeElement;
  overlay = document.createElement("div");
  overlay.className = "arun-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", assignment.title);
  document.body.appendChild(overlay);
  document.body.style.overflow = "hidden";
  render();
  overlay.addEventListener("click", (event) => { if (event.target === overlay) closeAssignment(); });
  overlay.addEventListener("click", onClick);
  document.addEventListener("keydown", onKey);
  overlay.querySelector(".arun__close")?.focus();
}

export function closeAssignment() {
  if (!overlay) return;
  writeDraft();
  document.removeEventListener("keydown", onKey);
  overlay.remove();
  overlay = null;
  document.body.style.overflow = "";
  const callback = ctx?.onChange;
  ctx = null;
  state = null;
  callback?.();
  lastFocused?.focus?.();
  lastFocused = null;
}

function onKey(event) {
  if (!overlay) { document.removeEventListener("keydown", onKey); return; }
  if (event.key === "Escape") { closeAssignment(); return; }
  if (event.key !== "Tab") return;
  const items = [...overlay.querySelectorAll("button, a[href], textarea, [tabindex]:not([tabindex='-1'])")]
    .filter((element) => !element.disabled && element.offsetParent !== null);
  if (!items.length) return;
  const first = items[0];
  const last = items.at(-1);
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
}

function render() {
  const { a, uid } = ctx;
  const status = statusOf();
  const draft = overlay.querySelector("#arun-note")?.value || "";
  overlay.innerHTML = `
    <div class="arun">
      <button type="button" class="arun__close" data-close aria-label="${esc(t("common.close"))}">×</button>
      <header class="arun__head">
        <span class="arun__eyebrow"><span aria-hidden="true">${ICONS[a.type] || ICONS.reflection}</span> ${esc(t("assign." + a.type))}${ctx.moduleId ? ` · ${esc(t("module.n"))} ${ctx.moduleId}` : ""}</span>
        <h2 class="arun__title">${esc(a.title)}</h2>
        <p class="arun__desc">${esc(a.description)}</p>
      </header>
      <div class="arun__body">
        ${intentHtml(a)}${stepsHtml(a)}${counterHtml(a)}${daysHtml(a)}${checkHtml(a)}${notesHtml()}
      </div>
      <p class="field-error" id="arun-error" hidden></p>
      <footer class="arun__foot">
        ${!uid ? `<p class="arun__guest">${esc(t("runner.guest"))}</p>` : ""}
        ${uid && status !== "submitted" ? `<button type="button" class="btn btn-primary" data-submit>${esc(t(status === "accepted" ? "assign.revise" : "runner.submit"))}</button>` : ""}
        ${uid && status === "submitted" ? `<span class="arun__done">⏳ ${esc(t("assign.submitted"))}</span>` : ""}
        ${uid && status === "accepted" ? `<span class="arun__done">✓ ${esc(t("assign.isDone"))}</span>` : ""}
        <button type="button" class="btn btn-outline btn-sm" data-close>${esc(t("common.close"))}</button>
      </footer>
      ${uid && a.type === "practice" && status !== "submitted" && !state.answered ? `
        <div class="arun__ask"><p class="arun__ask-q">${esc(t("assign.answeredQ"))}</p><div class="arun__ask-btns">
          <button type="button" class="btn btn-primary btn-sm" data-answered>${esc(t("assign.answeredYes"))}</button>
          <button type="button" class="btn btn-ghost btn-sm" data-close>${esc(t("assign.answeredWait"))}</button>
        </div></div>` : ""}
    </div>`;
  const note = overlay.querySelector("#arun-note");
  if (note && draft) note.value = draft;
}

function intentHtml(assignment) {
  if (!assignment.intent) return "";
  return `<section class="arun__block arun__block--intent"><h3 class="arun__h">${esc(t("runner.intent"))}</h3><p class="arun__intent">${esc(assignment.intent)}</p><p class="arun__note-hint">${esc(t("runner.intentHint"))} <a href="${withBase("/pages/book.html")}?doc=${encodeURIComponent("/content/reference/niyat.md")}">${esc(t("runner.intentAll"))}</a></p></section>`;
}

function stepsHtml(assignment) {
  if (!assignment.steps?.length) return "";
  return `<section class="arun__block"><h3 class="arun__h">${esc(t("runner.steps"))} <span class="arun__h-note">${esc(t("runner.stepOf")).replace("{n}", state.step).replace("{m}", assignment.steps.length)}</span></h3><ol class="arun-steps">${assignment.steps.map((step, index) => `<li class="arun-step${index < state.step ? " is-done" : ""}${index === state.step ? " is-now" : ""}"><button type="button" class="arun-step__btn" data-step="${index}"><span class="arun-step__num" aria-hidden="true">${index < state.step ? "✓" : index + 1}</span><span class="arun-step__text">${esc(step)}</span></button></li>`).join("")}</ol>${state.step >= assignment.steps.length ? `<p class="arun__all-steps">${esc(t("runner.allSteps"))}</p>` : ""}</section>`;
}

function counterHtml(assignment) {
  if (!assignment.counter) return "";
  const targets = assignment.counter.targets || [];
  const target = state.target || targets[0] || 0;
  const percent = target ? Math.min(100, Math.round((state.count / target) * 100)) : 0;
  return `<section class="arun__block arun__block--counter"><h3 class="arun__h">${esc(assignment.counter.label)}</h3>${targets.length > 1 ? `<div class="arun-targets">${targets.map((value) => `<button type="button" class="arun-target${value === target ? " is-on" : ""}" data-target="${value}">${value}</button>`).join("")}</div>` : ""}<button type="button" class="arun-count" data-tick><span class="arun-count__n">${state.count}</span><span class="arun-count__of">${target ? `/ ${target}` : ""}</span><span class="arun-count__hint">${esc(t("runner.tap"))}</span></button><div class="arun-count__bar"><span style="width:${percent}%"></span></div><div class="arun-count__ctrls"><button type="button" class="arun-count__minor" data-untick>−1</button><button type="button" class="arun-count__minor" data-reset>${esc(t("runner.reset"))}</button></div></section>`;
}

function daysHtml(assignment) {
  if (!assignment.days) return "";
  const streak = streakOf(state.days);
  const marked = state.days.includes(todayKey());
  return `<section class="arun__block"><h3 class="arun__h">${esc(t("runner.days"))} <span class="arun__h-note">${esc(t("runner.streak"))}: ${streak} / ${assignment.days}</span></h3><div class="arun-days">${Array.from({ length: assignment.days }, (_, index) => `<span class="arun-day${index < streak ? " is-on" : ""}">${index + 1}</span>`).join("")}</div><button type="button" class="btn ${marked ? "btn-ghost" : "btn-primary"} btn-sm" data-day>${esc(marked ? t("runner.unmarkToday") : t("runner.markToday"))}</button></section>`;
}

function checkHtml(assignment) {
  if (!assignment.check) return "";
  return `<section class="arun__block arun__block--check"><h3 class="arun__h">${esc(t("assign.checkLabel"))}</h3><p class="arun__check">${esc(assignment.check)}</p></section>`;
}

function notesHtml() {
  return `<section class="arun__block"><h3 class="arun__h">${esc(t("runner.notes"))}</h3><textarea class="arun-note" id="arun-note" rows="3" maxlength="1000" placeholder="${esc(t("runner.notePh"))}"></textarea><button type="button" class="btn btn-outline btn-sm" data-note>${esc(t("runner.noteSave"))}</button>${state.notes.length ? `<ul class="arun-notes">${[...state.notes].reverse().map((note) => `<li><span class="arun-notes__d">${esc(note.d)}</span> ${esc(note.text)}</li>`).join("")}</ul>` : `<p class="arun__note-hint">${esc(t("runner.noteEmpty"))}</p>`}</section>`;
}

function onClick(event) {
  const element = event.target.closest("[data-close], [data-step], [data-tick], [data-untick], [data-reset], [data-target], [data-day], [data-note], [data-submit], [data-answered]");
  if (!element) return;
  const data = element.dataset;
  if ("close" in data) return closeAssignment();
  if ("step" in data) {
    const index = Number(data.step);
    state.step = index < state.step ? index : index + 1;
    writeDraft();
    return render();
  }
  if ("tick" in data) { state.count += 1; writeDraft(); return paintCounter(); }
  if ("untick" in data) { state.count = Math.max(0, state.count - 1); writeDraft(); return paintCounter(); }
  if ("reset" in data) { state.count = 0; writeDraft(); return paintCounter(); }
  if ("target" in data) { state.target = Number(data.target); state.count = 0; writeDraft(); return render(); }
  if ("day" in data) {
    const key = todayKey();
    state.days = state.days.includes(key) ? state.days.filter((item) => item !== key) : [...state.days, key];
    writeDraft();
    return render();
  }
  if ("note" in data) {
    const textarea = overlay.querySelector("#arun-note");
    const text = (textarea?.value || "").trim();
    if (!text) return textarea?.focus();
    state.notes = [...state.notes, { d: todayKey(), text: text.slice(0, 1000) }];
    textarea.value = "";
    writeDraft();
    return render();
  }
  if ("answered" in data) { state.answered = true; writeDraft(); return render(); }
  if ("submit" in data) return submit();
}

function paintCounter() {
  const count = overlay?.querySelector(".arun-count__n");
  if (count) count.textContent = state.count;
  const target = state.target || ctx.a.counter?.targets?.[0] || 0;
  const bar = overlay.querySelector(".arun-count__bar > span");
  if (bar) bar.style.width = `${target ? Math.min(100, Math.round((state.count / target) * 100)) : 0}%`;
}

async function submit() {
  if (!ctx.uid || !ctx.moduleId) return;
  const button = overlay.querySelector("[data-submit]");
  if (button) { button.disabled = true; button.textContent = t("runner.submitting"); }
  try {
    const response = state.notes.length ? state.notes.map((note) => note.text).join("\n") : ctx.a.check || "Задание выполнено";
    const result = await submitAcademicAssignment(ctx.a.id, response, {
      step: state.step,
      count: state.count,
      target: state.target,
      days: state.days,
      notes: state.notes,
      allahAnswered: state.answered,
    }, `web:${ctx.uid}:${ctx.a.id}:${Date.now()}`);
    const profile = ctx.progress;
    profile.assignmentSubmissions ||= {};
    profile.assignmentSubmissions[ctx.a.id] = { submissionId: result.submissionId, revision: result.revision, status: result.status };
    if (result.status === "accepted") {
      profile.assignmentPasses ||= {};
      profile.assignmentPasses[ctx.a.id] = { submissionId: result.submissionId, revision: result.revision };
    }
    try { localStorage.removeItem(draftKey()); } catch {}
    render();
  } catch (error) {
    const box = overlay.querySelector("#arun-error");
    if (box) { box.textContent = error.message; box.hidden = false; }
    if (button) { button.disabled = false; button.textContent = t("runner.submit"); }
  }
}
