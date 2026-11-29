# Интеграция с Firebase — что нужно сделать вручную

Это единственная часть портала, которую нельзя настроить кодом — нужен ваш вход
в Google-аккаунт в браузере (project.md §16).

## 1. Создать проект
1. https://console.firebase.google.com → Add project → любое имя (например `raqiy-school`).
2. Google Analytics — не обязателен, можно отключить.

## 2. Включить вход по email/паролю
Authentication → Sign-in method → Email/Password → включить.

## 3. Создать базу Firestore
Firestore Database → Create database → Production mode → ближайший регион.
Затем Rules → вставить содержимое `integration/firestore.rules` → Publish.

## 4. Скопировать конфиг
Project settings (шестерёнка) → General → внизу до "Your apps" → `</>` (Web app) →
зарегистрировать (имя любое) → скопировать объект `firebaseConfig` в
`integration/firebase-config.js` вместо `REPLACE_ME`.

## 5. Первый админ
Firestore Database → Data → создать коллекцию `admins` → документ с ID, равным
вашему будущему **Firebase Auth UID**. Проще всего:
1. Зарегистрируйтесь на сайте как обычный ученик (через `pages/auth/register.html`).
2. Authentication → Users → скопировать ваш UID.
3. Firestore → создать документ `admins/<этот UID>` с любым полем, например `{ name: "Абу Мухаммад" }`.
4. Теперь при входе с этим email/паролем сайт откроет кабинет админа, а не ученика.

Для дополнительных наставников создаётся `staff/{uid}` с `active: true`.
Наставник получает очередь проверки и академические профили, но не получает
коммерческие переключатели админа. Финальные оценки требуют текущей калибровки,
кроме founder/admin.

## 6. GitHub Pages и домен Firebase Auth
Authentication → Settings → Authorized domains → добавить домен, на котором будет
жить сайт (например `<username>.github.io`), иначе вход будет отклонён браузером.

## Оплата
Кнопка «Купить курс» ведёт на `t.me/ruqoq` (§18 project.md) — платёжного шлюза нет.
Когда ученик пишет вам в Telegram — это и есть уведомление. После получения оплаты
вручную включите переключатель «Оплачено» в дашборде админа для этого ученика.
Оплата и `fullAccess` открывают контент, но не выдадут академические статусы.

## 7. Перенести полный платный контент в Firestore (один раз)

До миграции полные тексты остаются в локальных `content/*.md`. Production-сборка
намеренно останавливается, пока эти документы не отмечены `preview: true` и не
покрыты `content-migration-manifest.json`. Dev-сборка `--dev-unmigrated` тоже
пишет в `public/` только ограниченные preview, а не полные тексты.

1. Firebase Console → Настройки проекта → Service accounts → «Generate new
   private key». **Не публикуйте и не отправляйте этот `.json` никому.**
2. На своём компьютере: `cd scripts && npm install`.
3. Сухой прогон по умолчанию (ключ не нужен): `node seed-paid-content.mjs`.
4. Перенос с ключом: `GOOGLE_APPLICATION_CREDENTIALS=/путь/к/ключу.json node seed-paid-content.mjs --apply`.
   Скрипт загружает полный текст в Firestore, оставляет локально bounded preview,
   пропускает совпадающие hashes и не перезаписывает полный документ preview'ом.
   Конфликты сохраняются в `backups/content-migration-quarantine-*.json`.
5. Проверить манифест и выполнить `node build-site.mjs` без dev-флага.

Повторный запуск безопасен. Для восстановления локального preview из Firestore
используется явный режим `--repair`.

## 8. Академическая миграция и cutover

1. Опубликовать `integration/firestore.rules` и развернуть Cloud Functions с
   серверным `functions/course-data.json`.
2. Выполнить `node migrate-academic-v1.mjs` — сухой прогон создаёт отчёт в
   `backups/academic-v1-dry-run-report-*.json` и не меняет Firestore.
3. Проверить `conflicting`, `skipped` и `unverified` в отчёте. Legacy-оценки и
   случаи не становятся verified passes; неизвестный reviewer помечается явно.
4. Сделать backup и выполнить `node migrate-academic-v1.mjs --apply`. Скрипт
   сохраняет студентов, профили, случаи и credentials, а перед записью создаёт
   Admin-SDK-only документ в `migrationBackups/`.
5. Учесть cutover на `academic-v2` (schema 2): проходы по старому bank/policy,
   задания и наставнические оценки старой политики не засчитываются в текущий
   профиль. Их нужно пересдать или подтвердить заново; legacy-записи практики и
   случаев принимаются только через отдельную safety-аттестацию наставника.
6. Перевести сайт и Telegram на callables, проверить shadow validation без выдачи
   новых credentials, откалибровать наставника и только затем включить
   `authorApproval.credentialIssuance` в `academic-policy.json`.

`legacy_exception` — исторический документ с причиной и сроком, а не mastery и не
основание для master track. Production-миграция и деплой выполняются отдельно
владельцем проекта.
