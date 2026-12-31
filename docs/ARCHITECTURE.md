# Архитектура LightGUI Chess 2.0

## 1. Общая схема компонентов

```mermaid
flowchart TB
  subgraph Client["Клиент (index.html — Offline-First)"]
    UI["Интерфейс 2D / 3D<br/>(меню, доска, часы, чат, настройки)"]
    Engine["Шахматный движок и правила<br/>/*__ENGINE_START__*/ ... /*__ENGINE_END__*/"]
    Worker["Web Worker (анализ и ИИ)"]
    Store["store (localStorage + .bak + экспорт/импорт)"]
    Diag["DIAG (кольцевой буфер, 100 записей без ПДн)<br/>+ #fatalErr оверлей"]
    RTC["Локальный P2P WebRTC<br/>(окно восстановления 60 сек)"]
    OnlineUI["Машина состояний онлайна (O.state, O.epoch,<br/>backoff 2s→30s, онлайн/офлайн слушатели)"]
  end

  subgraph FB["Firebase (только при входе в онлайн)"]
    Module["src/firebase-online.ts<br/>window.CHESS_FB + event chess-fb-ready"]
    Auth["Firebase Anonymous Auth<br/>(single-flight, timeout, cancel)"]
    FS["Cloud Firestore<br/>/rooms/{code} + /messages/{id}"]
  end

  UI --> Engine
  Engine --> Worker
  UI --> Store
  UI --> Diag
  UI --> RTC
  UI --> OnlineUI
  OnlineUI --> Module
  Module --> Auth
  Module --> FS
```

## 2. Машина состояний онлайн-режима (`O.state`)

```mermaid
stateDiagram-v2
  [*] --> offline
  offline --> authenticating: Создать / Войти
  authenticating --> ready: UID получен
  authenticating --> offline: Отмена пользователем
  authenticating --> error: Таймаут / сеть / Anonymous отключён
  ready --> creating: createRoom
  ready --> joining: joinRoom
  creating --> waiting: Комната создана
  waiting --> playing: Соперник вошёл
  waiting --> offline: Отмена комнаты
  joining --> syncing: Комната найдена
  joining --> error: roomNotFound / roomFull / roomOver / roomUnavailable
  syncing --> playing: Реплей ходов завершён
  syncing --> over: Партия уже завершена
  playing --> reconnecting: Сетевая ошибка / offline
  reconnecting --> playing: onSnapshot восстановлен
  reconnecting --> error: Исчерпан лимит backoff (5 попыток)
  playing --> over: Мат / пат / сдался / время / ничья
  over --> playing: Реванш (resetSeq++)
  playing --> leaving: Выход в меню
  leaving --> offline
  error --> offline: Отмена / сброс
  error --> authenticating: Повторить
```

## 3. Ключевые архитектурные инварианты

1. **Автономность офлайна**: `src/firebase-online.ts` не вызывает `signInAnonymously()` и `testConnection()` при загрузке страницы. Без сети полностью работают игра с ИИ, игра вдвоём, PGN/FEN, анализ, сохранения, 2D и 3D.
2. **Изоляция движка для Node и `protect-web.mjs`**: сегмент между `/*__ENGINE_START__*/` и `/*__ENGINE_END__*/` не обращается к DOM при загрузке, что позволяет тестировать его напрямую в Node и упаковывать в Web Worker.
3. **Защита от гонок (`O.epoch`)**: каждый запуск/выход/сброс онлайн-операции увеличивает `O.epoch`. Все асинхронные коллбэки (`createRoom`, `joinRoom`, `subscribeRoom`, `subscribeChat`, `sendMoveToRoom`, `claimResult`, `confirmDlg`) игнорируют устаревшие ответы.
4. **Единые границы данных**:
   - `CLOCK_MAX_MS = 36000000` (10 часов) — `src/firebase-online.ts`, `firestore.rules`, `firebase-blueprint.json`, `index.html` (`onlineClocks`).
   - `MAX_MOVES_UCI_LEN = 7200`, `MAX_MOVE_COUNT = 1200` — реплей в `index.html` допускает до `1500` полуходов.
5. **Безопасность данных без ПДн**: `handleFirestoreError` и `DIAG` не сохраняют и не логируют email, UID, никнеймы, тексты сообщений или токены. Резервная копия экспортирует только `settings`, `stats`, `saves`, `autosave`.
6. **Конвейер сборки**:
   - `vite build` → сборка `src/firebase-online.ts` и `index.html` в `dist/`.
   - `node scripts/protect-web.mjs` → минификация, шифрование холодных строк (PRNG CBC + AST), integrity FNV-1a и самопроверка воркера.
   - `scripts/build-apk.sh` / `.github/workflows/build-apk.yml` → Capacitor 6 Android APK поверх `dist/`.
