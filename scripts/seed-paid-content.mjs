// Переносит полные платные тексты в Firestore и оставляет в репозитории только
// бесплатные отрывки. Повторный запуск безопасен: документ с совпадающим hash
// пропускается, расхождение full/preview считается конфликтом и не перезаписывается.
//
// Запуск у автора с Admin SDK:
//   node scripts/seed-paid-content.mjs          # сухой прогон по умолчанию
//   node scripts/seed-paid-content.mjs --apply  # перенос и обрезка локальных preview
// Восстановление локального preview из уже сохранённого Firestore:
//   node scripts/seed-paid-content.mjs --repair
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createHash } from "node:crypto";
import { initializeApp, applicationDefault } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const APPLY = process.argv.includes("--apply");
const REPAIR = process.argv.includes("--repair");
const DRY_RUN = !APPLY && !REPAIR;
const MANIFEST_PATH = path.join(REPO_ROOT, "content-migration-manifest.json");

function bookKey(docPath) { return docPath.replace(/[/.]/g, "_"); }
function hash(value) { return createHash("sha256").update(String(value)).digest("hex"); }

function parseFrontMatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) return { frontMatterRaw: "", meta: {}, body: raw };
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const item = line.match(/^([a-zA-Z_]+):\s*"?(.*?)"?\s*$/);
    if (item) meta[item[1]] = item[2];
  }
  return { frontMatterRaw: match[1], meta, body: match[2] };
}

function splitBlocks(body) {
  const blocks = [];
  let current = [];
  const flush = () => { if (current.length) { blocks.push(current.join("\n").trim()); current = []; } };
  for (const line of body.split(/\r?\n/)) {
    if (/^#{1,6}\s/.test(line) && current.length) flush();
    if (line.trim() === "") { flush(); continue; }
    current.push(line);
  }
  flush();
  return blocks.filter(Boolean);
}

function previewOf(body) {
  const blocks = splitBlocks(body);
  const cutIndex = Math.max(1, Math.ceil(blocks.length * 0.12));
  let preview = blocks.slice(0, cutIndex).join("\n\n").trim();
  if (preview.length > 1200) preview = preview.slice(0, 1200).replace(/\s+\S*$/, "").trim() + "…";
  if (!preview || preview === body.trim()) preview = "Отрывок урока. Полный текст открывается после входа и проверки доступа к курсу.";
  return { body: preview, blocks: blocks.length, changed: preview !== body.trim() };
}

function writePreview(filePath, frontMatterRaw, preview) {
  const fm = frontMatterRaw.replace(/\r?\n?preview:\s*\w+\s*$/m, "");
  writeFileSync(filePath, `---\n${fm}\npreview: true\n---\n${preview}\n`, "utf8");
}

function collectProtectedDocs() {
  const src = readFileSync(path.join(REPO_ROOT, "pages/js/modules-data.js"), "utf8");
  return [...new Set([...src.matchAll(/doc:\s*"([^"]+)"/g)].map((match) => match[1]))];
}

function allContentFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) allContentFiles(full, out);
    else if (name.endsWith(".md")) out.push(full);
  }
  return out;
}

function assertNoStrayFiles(protectedDocs) {
  const known = new Set(protectedDocs.map((doc) => path.join(REPO_ROOT, doc.replace(/^\//, ""))));
  const stray = allContentFiles(path.join(REPO_ROOT, "content"))
    .map((file) => path.relative(REPO_ROOT, file).split(path.sep).join("/"))
    .filter((rel) => !rel.startsWith("content/exams/"))
    .filter((rel) => !known.has(path.join(REPO_ROOT, rel)));
  if (!stray.length) return;
  console.error(`ОСТАНОВЛЕНО: ${stray.length} файлов вне реестра. Они останутся публичными.`);
  for (const file of stray.slice(0, 10)) console.error(`  ${file}`);
  process.exit(1);
}

async function main() {
  const protectedDocs = collectProtectedDocs();
  const manifest = existsSync(MANIFEST_PATH) ? JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) : {};
  assertNoStrayFiles(protectedDocs);
  console.log(`Найдено ${protectedDocs.length} защищённых документов.`);

  let app;
  let db = null;
  if (!DRY_RUN) {
    if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      console.error("Нужен GOOGLE_APPLICATION_CREDENTIALS. Для проверки плана используйте --dry-run.");
      process.exit(1);
    }
    app = initializeApp({ credential: applicationDefault() });
    db = getFirestore(app);
  }

  let migrated = 0;
  let skipped = 0;
  let conflicts = 0;
  let manifestChanged = false;
  const quarantine = [];

  for (const docPath of protectedDocs) {
    const filePath = path.join(REPO_ROOT, docPath.replace(/^\//, ""));
    if (!existsSync(filePath)) { console.warn(`  [пропуск] ${docPath} — файла нет`); continue; }
    const raw = readFileSync(filePath, "utf8");
    const { frontMatterRaw, meta, body } = parseFrontMatter(raw);
    const id = bookKey(docPath);
    const remoteRef = db?.collection("content").doc(id);
    const remote = remoteRef ? await remoteRef.get() : null;
    const remoteData = remote?.exists ? remote.data() : null;
    const isPreview = meta.preview === "true" || meta.preview === true;

    if (isPreview) {
      if (!remoteData) {
        console.error(`  [КОНФЛИКТ] ${docPath} — локальный preview есть, полного текста в Firestore нет.`);
        quarantine.push({ docPath, reason: "missing_remote_full_content" });
        conflicts++;
        continue;
      }
      const expected = manifest[docPath]?.fullContentHash;
      const actual = remoteData.fullContentHash || hash(remoteData.body || "");
      if (expected && actual === expected) { skipped++; continue; }
      if (!REPAIR) {
        console.error(`  [КОНФЛИКТ] ${docPath} — hash Firestore не совпадает с манифестом. Запустите --repair только после проверки источника.`);
        quarantine.push({ docPath, reason: "manifest_hash_mismatch", expected, actual });
        conflicts++;
        continue;
      }
      const repaired = previewOf(remoteData.body || "");
      writePreview(filePath, frontMatterRaw, repaired.body);
      manifest[docPath] = { fullContentHash: actual, previewHash: hash(repaired.body), sourceDoc: docPath };
      manifestChanged = true;
      migrated++;
      continue;
    }

    const preview = previewOf(body);
    if (!preview.changed) { skipped++; continue; }
    const fullContentHash = hash(body);
    const previewHash = hash(preview.body);

    if (remoteData) {
      const remoteHash = remoteData.fullContentHash || hash(remoteData.body || "");
      if (remoteHash !== fullContentHash) {
        console.error(`  [КОНФЛИКТ] ${docPath} — локальный полный текст отличается от Firestore. Ничего не перезаписано.`);
        quarantine.push({ docPath, reason: "full_content_hash_mismatch", localHash: fullContentHash, remoteHash });
        conflicts++;
        continue;
      }
    }

    console.log(`  [миграция] ${docPath} (${preview.blocks} блоков, preview ${Math.ceil(preview.blocks * 0.12)})`);
    if (!DRY_RUN) {
      await remoteRef.set({
        schemaVersion: 1,
        body,
        meta,
        sourceDoc: docPath,
        fullContentHash,
        previewHash,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      writePreview(filePath, frontMatterRaw, preview.body);
      manifest[docPath] = { fullContentHash, previewHash, sourceDoc: docPath };
      manifestChanged = true;
    }
    migrated++;
  }

  if (manifestChanged && !DRY_RUN) writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  if (quarantine.length && !DRY_RUN) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const dir = path.join(REPO_ROOT, "backups");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `content-migration-quarantine-${stamp}.json`), JSON.stringify(quarantine, null, 2) + "\n", "utf8");
  }
  console.log(`Итог: мигрировано ${migrated}, пропущено ${skipped}, конфликтов ${conflicts}.`);
  if (conflicts) process.exitCode = 1;
  if (DRY_RUN) console.log("--dry-run: Firestore и локальные файлы не изменены.");
}

main().catch((error) => { console.error(error); process.exit(1); });
