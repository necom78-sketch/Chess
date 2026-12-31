# Статус работ (Chess 2.0)

Дата: **2026-12-31**

## Завершено (✅)

- ✅ Аудит кодовой базы, фиксация исходных метрик и создание резервной копии `/tmp/chess_backup_v2/`.
- ✅ Перевод онлайн-авторизации с Google Sign-In на Firebase Anonymous Authentication (`src/firebase-online.ts`, `index.html`, `firestore.rules`, `firebase-blueprint.json`, `security_spec.md`).
- ✅ Исправление обрезки часов Фишера (`120м+60с` → `7258000` мс; верхняя граница `36000000` мс).
- ✅ Согласование лимитов длинных партий (`1200` полуходов / `7200` символов / реплей `1500`).
- ✅ Разделение названий комнат (Unicode/кириллица) и необязательного кода приглашения.
- ✅ Детализированные ошибки входа (`roomNotFound`, `roomFull`, `roomOver`, `roomUnavailable`, `sameDevice`).
- ✅ Машина состояний онлайна (`O.state`), защита `O.epoch`, отмена/повтор, backoff-переподключение.
- ✅ Честный `async copyText()` во всех 5 точках вызова (PGN, код комнаты, WebRTC offer/answer/copy).
- ✅ Надёжный `store` (`boolean`, валидация, `.bak`, автовосстановление при битом JSON) и экспорт/импорт резервной копии.
- ✅ Локальная диагностика `DIAG` (100 записей без ПДн) и оверлей восстановления `#fatalErr`.
- ✅ Увеличение окна восстановления WebRTC P2P с 8 до 60 сек с живым баннером `#connBanner`.
- ✅ Обновление `package.json` (`lightgui-chess@2.0.0`, скрипты `test`, `test:all`, `lint:rules`, явный `acorn`).
- ✅ Обновление устаревших auth-проверок в тестах и добавление `tests/stabilization_v2.test.mjs`, `tests/firestore_rules.test.mjs`, `firebase.json`.
- ✅ Полная проверка: `compile_applet`, `lint_applet`, `eslint firestore.rules`, `syntax.mjs`, 36/36 Node-тестов, 6/6 Perft, бенчмарк движка.
- ✅ Полный комплект документации на русском языке в `docs/` и архив `Chess-Review-Package.zip`.

## Требует действий владельца (🔵)

- 🔵 Включить **Anonymous Authentication** в Firebase Console (`chess-e5ed6`).
- 🔵 При желании прогнать `tests/firestore_rules.test.mjs` на машине с установленной Java.
- 🔵 Проверить и опубликовать обновлённый `firestore.rules` в Firebase Console / CLI.
- 🔵 Собрать APK через GitHub Actions (`.github/workflows/build-apk.yml`) и пройти чек-лист `docs/ANDROID_TEST_CHECKLIST.md` на двух смартфонах.

## Заблокировано средой (⚪)

- ⚪ Firebase Emulator Suite (нет `java`).
- ⚪ Playwright / Chromium E2E (не установлены).
- ⚪ Android SDK / Gradle / физические устройства (отсутствуют в контейнере).
