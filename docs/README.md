# TS3Clone — архитектура и инструкция по запуску

## 1. Архитектурная схема

```
┌─────────────────────┐        WebSocket (signaling)        ┌──────────────────────────┐
│   Клиент A (Tauri)   │ ───────────────────────────────────▶│  server-signaling         │
│  React + WebRTC mesh │◀─────────────────────────────────── │  (Node.js + ws)           │
└─────────┬────────────┘                                     │  деплой: Render.com free  │
          │  WebRTC audio (Opus, DataChannel для файлов)      └──────────────────────────┘
          │  напрямую P2P, минуя сервер                                    │
          ▼                                                                │ REST (auth, история)
┌─────────────────────┐                                                    ▼
│   Клиент B (Tauri)   │                                     ┌──────────────────────────┐
└─────────┬────────────┘                                     │  server-web (Next.js)     │
          │                                                   │  лендинг + REST API       │
          │           STUN/TURN (NAT traversal)                │  деплой: Vercel           │
          ▼                                                   └──────────────────────────┘
┌─────────────────────┐                                                    │
│ STUN: Google public  │                                                   ▼
│ TURN: Metered.ca /    │                                     ┌──────────────────────────┐
│       свой coturn     │                                     │  Supabase (Postgres)      │
└─────────────────────┘                                     │  аккаунты, серверы, права  │
                                                              └──────────────────────────┘
```

Голос: mesh P2P до 4-6 участников в канале (каждый клиент шлёт/принимает поток напрямую
через WebRTC). При превышении лимита — переключение на SFU (mediasoup или LiveKit
Community self-host на Render) без изменения протокола сигнализации на верхнем уровне.

## 2. Деплой signaling-сервера на Render (бесплатный план)

1. Запушить `/server-signaling` в отдельный Git-репозиторий (или использовать monorepo
   с root directory `server-signaling` в настройках Render).
2. Render Dashboard → New → Web Service → выбрать репозиторий.
3. Настройки:
   - Runtime: Node
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Instance Type: Free
4. Render на free-плане "усыпляет" сервис при простое — добавлен `/healthz` эндпоинт;
   можно пинговать его внешним cron (например, cron-job.org каждые 10 минут), либо
   принять как компромисс бесплатного хостинга (первое подключение "будит" ~30-50 сек).
5. После деплоя получаем URL вида `wss://ts3clone-signaling.onrender.com`.

## 3. Деплой лендинга/REST API на Vercel

1. `/server-web` — обычный Next.js проект (страница загрузки клиента, документация,
   REST API routes `/api/auth`, `/api/servers` — используют Supabase как БД).
2. Vercel Dashboard → Import Project → указать root `server-web`.
3. Переменные окружения: `SUPABASE_URL`, `SUPABASE_ANON_KEY`.
4. Важно: Vercel НЕ используется для WebSocket/голоса — serverless-функции не держат
   долгих соединений, поэтому вся realtime-логика остаётся на Render.

## 4. STUN/TURN конфигурация

- STUN бесплатный и без регистрации: `stun:stun.l.google.com:19302`.
- TURN обязателен для пользователей за симметричным NAT (типично для части
  мобильных/корпоративных сетей). Варианты:
  - **Metered.ca** free tier: 20 ГБ/мес трафика, получить креды на metered.ca/tools/openrelay,
    вставить в `DEFAULT_ICE_SERVERS` в `WebRTCManager.ts`.
  - Свой **coturn** на Fly.io (есть бесплатный лимит по времени работы контейнера).
- Креды TURN лучше не хардкодить в клиенте, а отдавать через REST `/api/turn-credentials`
  на server-web с ротацией (Time-Limited Credentials по спецификации TURN REST API).

## 5. Сборка инсталлятора Tauri

```bash
cd client
npm install
npm run tauri build
```

Результат:
- Windows: `src-tauri/target/release/bundle/msi/*.msi` и `nsis/*.exe`
- macOS: `src-tauri/target/release/bundle/dmg/*.dmg`
- Linux: `deb`/`appimage`

Профиль `release` в `Cargo.toml` уже настроен на минимальный размер (`opt-level = "z"`,
LTO, strip символов) — это напрямую снижает время старта и объём резидентной памяти.

## 6. Проверка потребления ресурсов (idle)

- Windows: Диспетчер задач → вкладка "Подробности" → процесс `ts3clone.exe`.
- Ожидаемо: 40-70 МБ RAM в простое (WebView2 переиспользует системный движок, поэтому
  накладные расходы намного меньше, чем у Electron, который тащит с собой весь Chromium).
- CPU в простое — событийная модель (WebSocket push + `requestAnimationFrame` только
  во время активного VAD-анализа), никаких `setInterval` polling.

## 7. Дальнейшие шаги (см. основной запрос, п.7)

1. Протокол сообщений — см. `/shared/protocol.ts`.
2. Signaling-сервер — см. `/server-signaling/index.js`.
3. STUN/TURN — см. раздел 4 выше и `DEFAULT_ICE_SERVERS` в `WebRTCManager.ts`.
4. Дерево каналов + WebRTC mesh — см. `/client/src/components/ChannelTree.tsx` и
   `/client/src/webrtc/WebRTCManager.ts`.
5. Индикатор говорящего в трее — см. `/client/src-tauri/src/main.rs` (`set_tray_talking`),
   дергается из JS при пересечении VAD-порога или во время PTT.
6. Настройки/темы/хоткеи — каркас событий уже есть (`tray://toggle-mute`, `ptt://state`),
   остаётся собрать React-экран настроек, подписывающийся на эти события через
   `@tauri-apps/api/event`.
7. Права/группы/бан — таблицы в Supabase (`users`, `groups`, `permissions`, `bans`),
   проверка прав добавляется в обработчики `kick`/`ban`/`delete_channel` в
   `server-signaling/index.js` (сейчас там оставлен `TODO`).
8. Сборка инсталлятора — раздел 5 выше.
