// Печать и выгрузка в PDF — общий код для страницы урока (pages/book.html) и
// страницы модуля (pages/modules/module.html). Запрос автора «чтобы можно
// было распечатывать и скачивать в красивом PDF во всех модулях»
// (2026-07-25): до этого кнопки были только на странице урока, а у модуля не
// было вообще, и сам PDF собирался скриншотом через canvas.
//
// Оба PDF-пути используют печать браузера и «Сохранить как PDF». Так файл
// содержит настоящий текст: его можно выделять и искать, арабская вязь
// рендерится шрифтом, а разбиение на страницы выполняет сам браузер.
// Старый растровый экспорт удалён: он зависел от CDN, резал изображение
// посреди строк и смешивал текст на границах листов.
import { t } from "./i18n.js?v=48";

/** Экранирование — в титульный лист попадают названия из front-matter и
 *  modules-data.js, вставляются через innerHTML. */
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/** Титульный лист и колонтитул создаются перед печатью и убираются сразу
 *  после — держать их в DOM постоянно незачем, а лишние узлы в начале
 *  документа мешали бы экранным читалкам. */
function buildPrintFurniture({ title, eyebrow, meta }) {
  const cover = document.createElement("div");
  cover.className = "print-cover";
  cover.setAttribute("aria-hidden", "true");
  cover.innerHTML = `
    <p class="print-cover__school">${esc(t("site.title"))}</p>
    <p class="print-cover__mark">ش</p>
    ${eyebrow ? `<p class="print-cover__eyebrow">${esc(eyebrow)}</p>` : ""}
    <h1 class="print-cover__title">${esc(title)}</h1>
    <hr class="print-cover__rule">
    <p class="print-cover__author">${esc(t("print.author"))}</p>
    ${meta ? `<p class="print-cover__meta">${esc(meta)}</p>` : ""}
    <p class="print-cover__foot">${esc(t("print.foot"))}</p>
  `;

  return { cover };
}

/** Печать с титульным листом. onAfter вызывается, когда диалог закрыт —
 *  и по событию afterprint, и по таймеру: Safari до сих пор не всегда
 *  присылает afterprint, а без уборки титульный лист остался бы в DOM. */
export function printDoc({ title, eyebrow, meta } = {}) {
  const { cover } = buildPrintFurniture({ title, eyebrow, meta });
  document.body.prepend(cover);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    cover.remove();
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  setTimeout(cleanup, 60000);

  // Даём браузеру кадр на применение печатных стилей к только что
  // вставленным узлам — без этого Chrome иногда печатает первый лист
  // без титульного оформления.
  requestAnimationFrame(() => {
    window.print();
    // Если afterprint не пришёл (Safari), уберём через несколько секунд
    // после возврата фокуса на страницу.
    setTimeout(cleanup, 3000);
  });
}

/** Разметка панели кнопок — одна и та же на уроке и на модуле, чтобы они не
 *  разъезжались по виду и подписям. */
export function printBarHtml() {
  return `
    <button id="print-btn" class="btn btn-outline btn-sm" type="button">🖨️ ${esc(t("print.print"))}</button>
    <button id="print-pdf-btn" class="btn btn-outline btn-sm" type="button">📄 ${esc(t("print.pdf"))}</button>
  `;
}

/** Подключает панель: «Распечатать» и «Скачать PDF» ведут в диалог печати;
 *  второй сначала показывает подсказку выбрать «Сохранить как PDF».
 *  docInfo — { title, eyebrow, meta } для титульного листа. */
export function wirePrintBar(container, root, docInfo) {
  if (!container) return;
  const printBtn = container.querySelector("#print-btn");
  const pdfBtn = container.querySelector("#print-pdf-btn");

  if (printBtn) printBtn.addEventListener("click", () => printDoc(docInfo));
  if (pdfBtn) {
    pdfBtn.addEventListener("click", () => {
      // Подсказка обязательна: без неё человек нажимает «Скачать PDF»,
      // видит окно печати и не понимает, что файл получается именно
      // выбором «Сохранить как PDF» в списке принтеров.
      showPdfHint(() => printDoc(docInfo));
    });
  }
}

/** Однократная подсказка перед открытием диалога печати. Запоминается на
 *  время сессии — во второй раз сразу открываем печать. */
let pdfHintShown = false;

function showPdfHint(onProceed) {
  if (pdfHintShown) { onProceed(); return; }

  const trigger = document.activeElement;
  const overlay = document.createElement("div");
  overlay.className = "rp-modal-overlay";
  overlay.innerHTML = `
    <div class="rp-modal" role="dialog" aria-modal="true" aria-labelledby="pdf-hint-title">
      <button class="rp-modal__close" type="button" aria-label="${esc(t("common.close"))}">×</button>
      <p class="rp-modal__eyebrow">${esc(t("print.pdf"))}</p>
      <h3 id="pdf-hint-title" class="rp-modal__title">${esc(t("print.hintTitle"))}</h3>
      <p class="form-note">${esc(t("print.hintText"))}</p>
      <p class="form-note">${esc(t("print.hintPages"))}</p>
      <div class="rp-modal__actions">
        <button class="btn btn-primary" type="button" data-go>${esc(t("print.hintGo"))}</button>
        <button class="btn btn-outline" type="button" data-close>${esc(t("common.cancel"))}</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  document.body.classList.add("rp-modal-open");

  const close = () => {
    overlay.remove();
    document.body.classList.remove("rp-modal-open");
    document.removeEventListener("keydown", onKey);
    if (trigger && typeof trigger.focus === "function") trigger.focus();
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
  overlay.querySelector(".rp-modal__close").addEventListener("click", close);
  overlay.querySelector("[data-close]").addEventListener("click", close);
  overlay.querySelector("[data-go]").addEventListener("click", () => {
    pdfHintShown = true;
    close();
    onProceed();
  });
  overlay.querySelector("[data-go]").focus();
}
