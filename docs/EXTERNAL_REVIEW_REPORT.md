# Отчёт для внешнего ревью (105 вопросов)

Все ответы основаны строго на проверенных фактах репозитория на **2026-12-31**. Где данных в среде нет — указано **«Не установлено»**.

## A. Общая информация о проекте (1–10)
1. **Название проекта:** LightGUI Chess (`lightgui-chess`, Android `appName: "Chess"`).
2. **Репозиторий-источник:** `necom78-sketch/Chess`.
3. **Версия:** до изменений `0.0.0`, после `2.0.0`.
4. **Ветка / commit SHA:** Не установлено (директория импортирована без `.git`).
5. **Тип приложения:** Веб-приложение (offline-first SPA) + Android APK через Capacitor 6 (`com.chess.parlor`).
6. **Языки интерфейса:** Английский (`en`) и русский (`ru`).
7. **Основные режимы:** против ИИ, 2 игрока на одном экране, онлайн (Firebase Firestore), локальный P2P (WebRTC по точке доступа).
8. **Точка входа:** `index.html` (монолит 6 664 строки) + `<script type="module" src="/src/firebase-online.ts">`.
9. **Среда проверки:** Linux, Node.js `v22.24.0`, npm `10.9.9`, TypeScript `7.1.2`, Vite `8.4.6`.
10. **Есть ли секреты в данном отчёте:** Нет. Приватные ключи, токены, email и данные БД исключены.

## B. Структура файлов и зависимости (11–22)
11. **Файлы приложения:** `index.html`, `src/firebase-online.ts`, `public/three.min.js`, `public/assets/*`.
12. **Скрипты сборки:** `scripts/protect-web.mjs`, `scripts/build-apk.sh`, `.github/workflows/build-apk.yml`.
13. **Файлы Firebase:** `firebase-applet-config.json`, `firestore.rules`, `firebase-blueprint.json`, `firebase.json`, `security_spec.md`.
14. **Тесты:** `tests/syntax.mjs`, `tests/game_logic.test.mjs`, `tests/perft.mjs`, `tests/perft_deep.mjs`, `tests/regression_tz.test.mjs`, `tests/stabilization_v2.test.mjs`, `tests/firestore_rules.test.mjs`.
15. **Размер `index.html`:** 6 664 строки, 496 387 байт (было 6 392 / 475 713).
16. **Размер `src/firebase-online.ts`:** 950 строк, 30 435 байт (было 811 / 25 292).
17. **Размер `firestore.rules`:** 332 строки, 14 965 байт (было 325 / 14 498).
18. **Lock-файлы:** Присутствует `bun.lock`, но сборка и тесты выполняются через `npm`.
19. **Неиспользуемые зависимости в `package.json`:** `react`, `react-dom`, `lucide-react`, `express`, `@google/genai`, `tailwindcss` не импортируются из кода приложения; `@vitejs/plugin-react` и `@tailwindcss/vite` используются в `vite.config.ts`.
20. **Исправленная пропущенная зависимость:** `acorn` (`^8.19.2`) добавлен в `devDependencies` явно (ранее был только транзитивным для `scripts/protect-web.mjs`).
21. **Внешние runtime-CDN:** Отсутствуют для движка/3D/графики (все ассеты локальные); только `preconnect` на `www.gstatic.com` и STUN `stun:stun.l.google.com:19302` для WebRTC.
22. **Лицензия 3D-фигур:** MIT (`public/assets/staunton_LICENSE.txt`).

## C. Сборка и защита кода (23–32)
23. **Команда сборки:** `npm run build` (`vite build && node scripts/protect-web.mjs`).
24. **Статус сборки:** ✅ Успешно (`vite build` за 629 мс).
25. **Размер Vite `dist/index.html`:** 493.27 kB (gzip 149.22 kB) — было 472.67 kB (gzip 144.01 kB).
26. **Размер Vite JS-бандла:** `dist/assets/index-C8OA2lem.js` 602.76 kB (gzip 181.40 kB) — было 600.52 kB (gzip 180.92 kB).
27. **Результат `protect-web.mjs`:** `431389 -> 287599` минифицированных байт (`1923` холодных строк зашифровано в `3167` ссылках, упаковано `499850` Б); был `413087 -> 274392` Б (`1809` / `2872`, упаковано `476569` Б).
28. **Итоговый `dist/index.html`:** 549K (было 524K).
29. **Общий размер `dist/`:** 2.2M (без изменений).
30. **Что сохранено для `protect-web.mjs`:** маркеры `<script id="gameScript">`, `/*__ENGINE_START__*/`, `/*__ENGINE_END__*/`, `const WORKER_DRIVER=\``, чистота движка от DOM при загрузке.
31. **Статус `tsc --noEmit`:** ✅ 0 ошибок.
32. **Статус сборки APK:** Не установлено (Android SDK отсутствует в контейнере).

## D. Шахматный движок и правила (33–45)
33. **Движок ослаблялся?** Нет.
34. **Perft `initial d4`:** `197281` (OK).
35. **Perft `kiwipete d3`:** `97862` (OK).
36. **Perft `pos3 d4`:** `43238` (OK).
37. **Perft `pos4 d3`:** `9467` (OK).
38. **Perft `pos5 d3`:** `62379` (OK).
39. **Perft `pos6 d3`:** `89890` (OK).
40. **Производительность Perft d4 в Node:** 197 281 узлов за 211.4 мс = **933 412 узл/с**.
41. **Тест мат в 1 (`6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1`):** найден `e1e8` (OK).
42. **Тест дебют L3 (`thinkMoveSync`):** `g1f3` за `268.8 мс`.
43. **Инвариант `undoMove`:** на 4 тестовых позициях (вкл. связанное взятие на проходе и превращения) восстановление FEN, `z1`, `z2` проверено для каждого легального хода.
44. **Недостаточность материала и флаг:** сохранены точные FIDE-проверки `insufficient` и `flagWinAllowed`.
45. **Ничьи:** сохранены оба режима (`simple` / `fide`).

## E. Онлайн-режим и аутентификация Firebase (46–64)
46. **Прежний механизм входа:** Google Sign-In (`GoogleAuthProvider`, `signInWithPopup`, `signInWithRedirect`).
47. **Новый механизм входа:** Firebase Anonymous Authentication (`signInAnonymously`).
48. **Остались ли Google Sign-In API или кнопки в коде?** Нет (подтверждено тестом `V2 #1`).
49. **Создаётся ли анонимный пользователь при офлайн-запуске?** Нет; вход выполняется только по действию создания/входа в комнату.
50. **Защита от параллельных вызовов `signInAnonymously`:** да, single-flight lock (`signInPromise`).
51. **Таймаут и отмена авторизации:** да (`DEFAULT_AUTH_TIMEOUT_MS = 12000`, `AbortController`, `cancelAuth()`).
52. **Поведение для старых Google-сессий:** переиспользуется существующий `auth.currentUser`.
53. **Классификация ошибок входа:** 8 категорий (`cancelled`, `timeout`, `network`, `anonymous-disabled`, `storage-unavailable`, `unauthorized-domain`, `unavailable`, `unknown`).
54. **Ошибки входа в комнату:** `roomNotFound`, `roomFull`, `roomOver`, `roomUnavailable`, `sameDevice`.
55. **Разделение названия и кода комнаты:** `#roomNameInput` (Unicode/кириллица, до 30) и необязательный `#roomCodeInput` (A–Z/0–9/`_`/`-`, 3–16, автогенерация если пусто).
56. **Машина состояний онлайна:** `O.state` (13 состояний) + `#onlineConnBar` + `#connBanner`.
57. **Защита от устаревших async-коллбэков:** `O.epoch` во всех подписках, транзакциях и диалогах.
58. **Переподключение:** экспоненциальный backoff (`2s, 4s, 8s, 16s, 30s`), слушатели `online`/`offline`/`visibilitychange`.
59. **Валидация входящих UCI-ходов:** `/^[a-h][1-8][a-h][1-8][qrbn]?$/` в `roomMoves()`.
60. **Ограничение длинных партий (раньше):** `movesUci <= 2200`, `moveCount <= 400`, реплей `500`/`1000`.
61. **Ограничение длинных партий (сейчас):** `movesUci <= 7200`, `moveCount <= 1200`, реплей `1500`.
62. **Чат:** пагинация `limit(50)` + `loadOlderMessages`, сообщения неизменяемы правилами.
63. **Включён ли Anonymous Auth в живом проекте Firebase?** Не установлено (требуется проверка/включение владельцем).
64. **Развёрнуты ли обновлённые `firestore.rules` в живой проект?** Нет (ожидает подтверждения владельца).

## F. Часы Фишера и синхронизация времени (65–72)
65. **Подтверждённый баг обрезки:** да, прежний верхний предел `7200000` мс (120 мин) в TS, правилах и `onlineClocks()`.
66. **Пример потери времени до фикса:** `120м+60с` после 2-секундного хода давало `7200000` вместо `7258000` мс (потеря 58 с).
67. **Новый предел:** `CLOCK_MAX_MS = 36000000` (10 часов) во всех слоях.
68. **Чистая функция расчёта:** `applyFischerClock(currentMs, elapsedMs, incrementSec, maxMs)`.
69. **Поведение при истёкшем флаге:** если `currentMs - elapsedMs <= 0`, возвращается `0` (инкремент не воскрешает время).
70. **Поведение при отрицательном `elapsedMs`:** зажимается в `0`.
71. **Калибровка смещения часов сервера:** `observeServerTs` / `serverNow` сохранены.
72. **Офлайн-часы:** не затрагивались, `commitClockTick()` сохранён.

## G. Безопасность и Firestore Rules (73–82)
73. **Глобальный запрет по умолчанию:** `allow read, write: if false;` сохранён.
74. **Проверка авторизации в правилах:** `isAuthedPlayer()` → `isSignedIn()` (требуется `request.auth.uid` строкой `1..128`, `email_verified` убран).
75. **Доступ к списку комнат:** ограничен `request.auth.uid in resource.data.memberUids`.
76. **Чат:** создание только участником с совпадающим `senderUid` и цветом; `allow update, delete: if false;`.
77. **Проверка `eslint firestore.rules`:** ✅ 0 ошибок, 0 предупреждений.
78. **Проверка в Firestore Emulator Suite:** Не установлено (в контейнере отсутствует `java`).
79. **Есть ли ПДн в `handleFirestoreError`?** Нет (только `signedIn`, `isAnonymous`).
80. **Есть ли ПДн в журнале `DIAG`?** Нет (ключи с `uid|email|token|key|secret|pass|nick|name|text|code` отфильтровываются).
81. **App Check подключён?** Нет (включён в `docs/ROADMAP.md`).
82. **Серверная валидация шахматной легальности ходов:** Нет (валидируются только формат UCI, очередь хода, лимиты и счётчики; это указано в `docs/ROADMAP.md`).

## H. Локальные данные, буфер обмена, P2P, диагностика (83–94)
83. **Возврат `store.set` / `store.del`:** `boolean`.
84. **Резервные копии ключей:** `.bak` для `chess.autosave`, `chess.saves`, `chess.stats`, `chess.settings`.
85. **Автовосстановление при битом JSON:** да, подтверждено тестом `V2 #4`.
86. **Защита от перезаписи невалидным типом:** да, `_storeValid`.
87. **Экспорт/импорт резервной копии:** JSON-схема `v1` с валидацией и откатом при сбое; без `chess.uid` и токенов.
88. **Копирование `copyText`:** `async`, ждёт `navigator.clipboard.writeText()`, fallback на `execCommand('copy')`, не возвращает оптимистичный `true`.
89. **Количество обновлённых мест вызова `copyText`:** 5 (`pgnCopy`, `showWaitingUI`, `btnLocalHost`, `localDlgApply`, `localDlgCopy`).
90. **WebRTC P2P таймаут обрыва (до/после):** 8 секунд → **60 секунд** (`LOCAL_GRACE_MS = 60000`).
91. **Обработка `connectionState` и `iceConnectionState`:** добавлена (`wireLocalPcEvents`).
92. **Требуется ли интернет или Firebase для локального WebRTC?** Нет.
93. **Буфер диагностики `DIAG`:** кольцевой, макс. 100 записей, экспорт из Настроек и оверлея ошибок.
94. **Оверлей `#fatalErr`:** кнопки Повтор / Меню / Продолжить офлайн / Экспорт журнала / Перезагрузка; безопасный шум отфильтрован.

## I. Тестирование и ограничения (95–105)
95. **`node tests/syntax.mjs`:** ✅ `OK full gameScript parses (426716 chars)`.
96. **`node --test` (все 4 файла):** ✅ 36 pass, 0 fail, 1 skipped.
97. **Какой тест пропущен?** `tests/firestore_rules.test.mjs` (требуются `java` + `@firebase/rules-unit-testing`).
98. **Изменялись ли существующие ожидания тестов?** Да, только 2 устаревшие проверки удалённого Google-входа (`email_verified` в `game_logic.test.mjs`, `switchAccount`/`signInWithRedirect`/`getRedirectResult` в `regression_tz.test.mjs`).
99. **Ослаблялись ли тесты или отключались проверки типов?** Нет.
100. **E2E в браузере (Playwright/Chromium):** Не установлено (отсутствуют в контейнере).
101. **Визуальный FPS 3D-режима на смартфонах:** Не установлено.
102. **Тест онлайна на двух реальных телефонах:** Не установлено (требует настройки Firebase и APK).
103. **Тест WebRTC P2P на двух телефонах через hotspot:** Не установлено.
104. **Оставшиеся риски:** необходимость включить Anonymous Auth и опубликовать `firestore.rules`, отсутствие App Check, монолитный `index.html`, потеря доступа к идущей онлайн-комнате при очистке данных APK (новый анонимный UID).
105. **План отката:** вернуть предыдущие `firestore.rules` в истории Firebase Console и исходные файлы из `/tmp/chess_backup_v2/`.
