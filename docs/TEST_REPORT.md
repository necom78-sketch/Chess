# Отчёт о тестировании LightGUI Chess 2.0

Дата прогона: **2026-12-31**

## 1. Фактически выполненные проверки (✅ Пройдено)

| Проверка | Команда | Результат |
|----------|---------|-----------|
| Проверка типов TypeScript | `tsc --noEmit` (`lint_applet`) | ✅ 0 ошибок |
| Проверка правил безопасности Firestore (ESLint) | `npx eslint firestore.rules` | ✅ 0 ошибок, 0 предупреждений |
| Проверка синтаксиса всего `gameScript` | `node tests/syntax.mjs` | ✅ `OK full gameScript parses (426716 chars)` |
| Модульные и регрессионные тесты | `node --test tests/game_logic.test.mjs tests/regression_tz.test.mjs tests/stabilization_v2.test.mjs tests/firestore_rules.test.mjs` | ✅ **36 pass, 0 fail, 1 skipped** |
| Perft (6 эталонных позиций) | `node tests/perft.mjs` | ✅ Все 6 совпали точно (`initial d4: 197281`, `kiwipete d3: 97862`, `pos3 d4: 43238`, `pos4 d3: 9467`, `pos5 d3: 62379`, `pos6 d3: 89890`) |
| Production-сборка + защита кода | `npm run build` (`vite build && node scripts/protect-web.mjs`) | ✅ Успешно за 629 мс + обфускация/шифрование `431389 -> 287599` Б (`1923` строк в `3167` ссылках, упаковано `499850` Б) |
| Бенчмарк движка в Node | Perft d4 + Mate-in-1 + Opening L3 | ✅ Perft d4: `197281` узлов за `211.4 мс` (**933 412 узл/с**); мат в 1 (`6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1`) → `e1e8`; дебют L3 → `g1f3` (`268.8 мс`) |

## 2. Новые тесты, добавленные в `tests/stabilization_v2.test.mjs`

1. Полное отсутствие Google Sign-In API и старых UI-элементов, наличие `signInAnonymously`, `#onlineConnBar`, `#roomCodeInput` и правил без `email_verified`.
2. `applyFischerClock`: контроль `120м+60с` после хода за 2 с даёт `7258000` мс (без обрезки); истекший флаг остаётся `0`; отрицательный `elapsed` зажимается в `0`.
3. Согласованность лимитов длинных партий (`7200` / `1200` / `36000000` / реплей `1500`) между `src/firebase-online.ts`, `firestore.rules`, `firebase-blueprint.json` и `index.html`.
4. `store`: возврат `boolean`, создание `.bak`, отказ от перезаписи валидных данных невалидным типом, автовосстановление из `.bak` при битом JSON, обработка `QuotaExceededError`.
5. `copyText`: подтверждение `async`-поведения и возврат `false` при отказе обоих механизмов копирования.
6. Проверка машины состояний онлайна, `ONLINE_BACKOFF`, `LOCAL_GRACE_MS = 60000`, `DIAG`, `#connBanner`, `#fatalErr`, `isValidUciToken`, `exportBackup`/`importBackupFile`, детализированных ошибок комнат и разделения `roomName`/`roomCode`.
7. Инварианты `undoMove`: полное восстановление FEN, `z1`, `z2` после каждого легального хода на 4 позициях (начальная, Kiwipete, связанное взятие на проходе, превращения).

## 3. Невыполненные проверки (⚠️ Заблокировано средой — честно отмечено)

| Проверка | Причина пропуска | Как выполнить локально / в CI |
|----------|------------------|-------------------------------|
| Firestore Emulator Suite (`tests/firestore_rules.test.mjs`) | В контейнере не установлена `java` (JRE/JDK), необходимая эмулятору, а также отсутствует `@firebase/rules-unit-testing` | `npm i -D @firebase/rules-unit-testing && firebase emulators:exec --only firestore "node --test tests/firestore_rules.test.mjs"` |
| Автоматизированные браузерные E2E-тесты | В контейнере не установлены Playwright и Chromium/Chrome | Открыть `npm run preview` или dev-сервер вручную в Chrome/Safari/Firefox |
| Онлайн-игра на реальном Firebase | Anonymous Auth не включён, обновлённые `firestore.rules` не опубликованы (требуется подтверждение владельца) | См. `docs/FIREBASE_SETUP.md` |
| Сборка и тестирование Android APK | В контейнере нет Android SDK / Gradle / физических устройств | Запустить `.github/workflows/build-apk.yml` в GitHub Actions и пройти `docs/ANDROID_TEST_CHECKLIST.md` |
| Проверка WebRTC P2P на двух телефонах через точку доступа | Требуются 2 физических устройства | Проверить по `docs/ANDROID_TEST_CHECKLIST.md` |
