// Карточки заданий. Выполнение отправляется через academic service; карточка
// не выставляет статус самостоятельно.
import { t } from "./i18n.js?v=45";
import { openAssignment } from "./assignment-runner.js?v=6";
import { assignmentGate } from "./assignments-gate.js?v=7";
import { withBase } from "./base-path.js?v=6";

const ICONS = { reflection: "\u{1F4DD}", practice: "\u{1F3CB}", daily: "\u{1F4C5}" };

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}

function statusOf(assignment, moduleId, progress) {
  if (progress?.assignmentPasses?.[assignment.id] || progress?.[moduleId]?.doneAssignments?.includes(assignment.id)) return "accepted";
  return progress?.assignmentSubmissions?.[assignment.id]?.status || "new";
}

export function renderAssignments(container, items, opts = {}) {
  if (!container || !items?.length) return;
  const { uid = null, moduleId = null, progress = {}, heading = "", preview = false, currentBook = null, full = false } = opts;
  container.innerHTML = `
    ${heading ? `<h2 class="eyebrow eyebrow--muted">${esc(heading)}</h2>` : ""}
    <div class="assignments-grid">${items.map((assignment) => cardHtml(assignment, {
      status: statusOf(assignment, moduleId, progress),
      preview,
      currentBook,
      gate: assignmentGate(assignment, progress, { moduleId, preview, full }),
    })).join("")}</div>`;
  container.hidden = false;

  if (container.dataset.wired) return;
  container.dataset.wired = "1";
  container.addEventListener("click", (event) => {
    const button = event.target.closest("[data-run]");
    if (!button) return;
    const assignment = items.find((item) => item.id === button.dataset.run);
    if (!assignment) return;
    openAssignment(assignment, {
      uid: preview ? null : uid,
      moduleId: moduleId ?? assignment.moduleId,
      progress,
      onChange: () => renderAssignments(container, items, opts),
    });
  });
}

function cardHtml(assignment, state) {
  const head = `
    <div class="assignment-card__header">
      <span class="assignment-card__icon">${state.gate.open ? (ICONS[assignment.type] || ICONS.reflection) : "\u{1F512}"}</span>
      <span class="assignment-card__type">${esc(t("assign." + assignment.type))}</span>
      <span class="assignment-card__duration">${esc(t("assign.duration"))}: ${esc(assignment.duration)}</span>
    </div>
    <h3 class="assignment-card__title">${esc(assignment.title)}</h3>`;
  if (!state.gate.open) {
    return `<div class="card assignment-card assignment-card--locked" data-id="${esc(assignment.id)}">${head}${lockHtml(assignment, state)}</div>`;
  }
  return `
    <div class="card lift assignment-card${state.status === "accepted" ? " assignment-card--done" : ""}" data-id="${esc(assignment.id)}">
      ${head}
      <p class="assignment-card__desc">${esc(assignment.description)}</p>
      ${checkHtml(assignment)}
      <div class="assignment-card__foot">
        <button type="button" class="btn btn-primary btn-sm" data-run="${esc(assignment.id)}">${esc(t(state.status === "returned" ? "assign.revise" : "runner.open"))}</button>
        ${badgeHtml(state.status)}
      </div>
      ${state.preview ? `<p class="assignment-card__preview">${esc(t("runner.previewNote"))}</p>` : ""}
    </div>`;
}

function badgeHtml(status) {
  if (status === "accepted") return `<span class="assignment-card__badge">✓ ${esc(t("assign.isDone"))}</span>`;
  if (status === "submitted") return `<span class="assignment-card__badge">⏳ ${esc(t("assign.submitted"))}</span>`;
  if (status === "returned") return `<span class="assignment-card__badge">↩ ${esc(t("assign.returned"))}</span>`;
  return "";
}

function lockHtml(assignment, state) {
  if (state.gate.why === "module") {
    return `
      <p class="assignment-card__lock">${esc(t("assign.lockModule"))} ${state.gate.moduleId}</p>
      <div class="assignment-card__foot"><a class="btn btn-outline btn-sm" href="${withBase("/pages/modules/module.html")}?id=${state.gate.moduleId}">${esc(t("assign.goModule"))}</a></div>`;
  }
  const bookLink = state.currentBook === assignment.book ? "" :
    `<a class="btn btn-outline btn-sm" href="${withBase("/pages/book.html")}?doc=${encodeURIComponent(assignment.book)}">${esc(t("assign.goBook"))}</a>`;
  return `
    <p class="assignment-card__lock">${esc(t("assign.lockExam"))}</p>
    <div class="assignment-card__foot">${bookLink}<a class="btn btn-ghost btn-sm" href="${withBase("/pages/quiz/index.html")}?exam=${encodeURIComponent(state.gate.exam)}">${esc(t("assign.goExam"))}</a></div>`;
}

function checkHtml(assignment) {
  if (!assignment.check) return "";
  return `<div class="assignment-card__check"><span class="assignment-card__check-label">${esc(t("assign.checkLabel"))}</span><span class="assignment-card__check-text">${esc(assignment.check)}</span></div>`;
}
