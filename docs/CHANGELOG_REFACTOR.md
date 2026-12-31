# Журнал изменений (Chess 2.0)

## Изменённые файлы

1. **`src/firebase-online.ts`** (811 → 950 строк)
   - Полностью удалены `GoogleAuthProvider`, `signInWithPopup`, `signInWithRedirect`, `getRedirectResult`, `googleProvider`, `googleSwitchProvider`, `switchAccount`, `consumeRedirectError`.
   - Реализована single-flight анонимная аутентификация `signInAnonymously(auth)` через `ensureAuth({ timeoutMs, signal })` и `cancelAuth()`. Существующая сессия (анонимная или legacy Google) переиспользуется без создания дубликатов; сеть на старте не дёргается.
   - Добавлена классификация ошибок `AuthErrorKind` (`cancelled`, `timeout`, `network`, `anonymous-disabled`, `storage-unavailable`, `unauthorized-domain`, `unavailable`, `unknown`).
   - Вынесены единые константы лимитов (`CLOCK_MAX_MS = 36000000`, `MAX_MOVES_UCI_LEN = 7200`, `MAX_MOVE_COUNT = 1200`, `ROOM_NAME_MAX_LEN = 30`, `NICK_MAX_LEN = 24`, `CHAT_TEXT_MAX_LEN = 140`).
   - Добавлена чистая функция `applyFischerClock(currentMs, elapsedMs, incrementSec, maxMs)` — сохраняет инкремент на `120м+60с` и не «воскрешает» истекший флаг (`0` остаётся `0`).
   - `joinRoom()` теперь возвращает точные ошибки `roomNotFound`, `roomFull`, `roomOver`, `roomUnavailable`, `sameDevice`.
   - `handleFirestoreError()` оставлен без ПДн (только `signedIn`, `isAnonymous`).

2. **`firestore.rules`** (325 → 332 строки; **не развёрнуты**)
   - `isVerified()` (`email_verified == true`) заменён на `isAuthedPlayer()` → `isSignedIn()` (проверка `request.auth != null`, тип и длина `uid` `1..128`).
   - Подняты границы `clockW`/`clockB <= 36000000` (было `7200000`).
   - Согласованы лимиты длинных партий: `movesUci.size() <= 7200` (было `2200`) и `moveCount <= 1200` (было `400`).

3. **`firebase-blueprint.json`**
   - Синхронизированы лимиты, добавлены явные `minimum`/`maximum`, обновлено описание совместимости с Anonymous Auth.

4. **`security_spec.md`**
   - Обновлена спецификация безопасности под анонимный вход, новые границы часов и длинных партий.

5. **`index.html`** (6 392 → 6 664 строки)
   - CSS: добавлены стили `#onlineConnBar`, `#connBanner`, `.bkRow`, `#fatalErr`.
   - HTML: удалён `#fbAuthBox` с кнопками Google; добавлены `#onlineConnBar` (появляется при подключении/ошибке, с кнопками «Повторить»/«Отмена»), необязательное поле `#roomCodeInput`, игровой баннер переподключения `#connBanner`, кнопка экспорта диагностики в `#settingsDlg`, скрытый `<input id="backupFileInput">` и оверлей `#fatalErr`.
   - `store`: возврат `boolean` для `set`/`del`, валидация структуры критических ключей (`chess.autosave`, `chess.saves`, `chess.stats`, `chess.settings`), сохранение `.bak` и автовосстановление при повреждении JSON.
   - `copyText`: переписан в `async function copyText(s)` — ждёт `navigator.clipboard.writeText()`, делает fallback через `execCommand('copy')`, не возвращает оптимистичный `true`. Обновлены все 5 мест вызова (`pgnCopy`, `showWaitingUI`, `btnLocalHost`, `localDlgApply`, `localDlgCopy`).
   - `DIAG` + `#fatalErr`: добавлен кольцевой буфер (макс. 100 записей без ПДн/секретов), экспорт JSON-лога, перехват `error` и `unhandledrejection` с фильтрацией безопасного шума (`ResizeObserver`, `WebSocket`, `HMR`).
   - i18n (EN/RU): добавлены все строки для анонимного онлайна, ошибок входа/комнат, копирования, хранилища, бэкапа, диагностики, переподключения и экрана восстановления.
   - Сохранения: `goMenu()` и `btnSave` проверяют результат `store.set()` и показывают `storageError` при сбое; добавлены функции `exportBackup()`, `validateBackupObj()`, `importBackupFile()` (с подтверждением и откатом при ошибке записи).
   - Онлайн: добавлена машина состояний `O.state`, защита от устаревших async-ответов `O.epoch`, `AbortController` для отмены авторизации, экспоненциальный backoff (`2s, 4s, 8s, 16s, 30s`), обработчики `online`/`offline`/`visibilitychange`.
   - Названия и коды комнат: русское/Unicode название `#roomNameInput` (до 30 символов) отделено от кода `#roomCodeInput` (латиница/цифры/`_`/`-`, автогенерация если пусто).
   - Валидация UCI в `roomMoves()` (`/^[a-h][1-8][a-h][1-8][qrbn]?$/`), лимиты восстановления партий повышены до `1500`.
   - `onlineClocks()`: верхняя граница `elapsed` повышена с `7200000` до `36000000`.
   - WebRTC P2P: добавлены `wireLocalPcEvents(pc)` и `beginLocalGrace()` с 60-секундным окном восстановления и живым обратным отсчётом в `#connBanner` (вместо жёсткого обрыва через 8 сек).

6. **`package.json`**
   - Обновлены `name` (`"lightgui-chess"`), `version` (`"2.0.0"`), добавлены скрипты `lint:rules`, `test`, `test:all`, явно указан `acorn` (`^8.19.2`) в `devDependencies`.

7. **Тесты и конфигурация эмулятора**
   - Созданы `firebase.json`, `tests/stabilization_v2.test.mjs`, `tests/firestore_rules.test.mjs`.
   - В `tests/game_logic.test.mjs` и `tests/regression_tz.test.mjs` обновлены **только** устаревшие проверки удалённого Google-входа и `email_verified`.
