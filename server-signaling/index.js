/**
 * Signaling / state сервер.
 * Задачи:
 *  - хранить состояние серверов/каналов/пользователей в памяти (+ опционально Postgres/Supabase)
 *  - ретранслировать WebRTC SDP/ICE между клиентами (P2P mesh)
 *  - рассылать события чата, join/leave, kick/ban
 *
 * Деплой: Render.com -> Web Service -> Node -> `node index.js`
 * Render держит постоянные WebSocket-соединения (в отличие от Vercel serverless).
 */

const { WebSocketServer } = require('ws');
const { randomUUID } = require('crypto');
const http = require('http');

const PORT = process.env.PORT || 8080;

// ---- In-memory state (для продакшена вынести в Supabase/Postgres) ----

/** @type {Map<string, {info: object, ws: import('ws').WebSocket, channelId: string}>} */
const clients = new Map();

const rootChannel = { id: 'root', parentId: null, name: 'Общий', description: '', passwordProtected: false, maxSlots: 999, order: 0 };
const channels = new Map([[rootChannel.id, rootChannel]]);

const server = http.createServer((req, res) => {
  // healthcheck endpoint, чтобы Render не усыплял сервис (free tier spin-down)
  if (req.url === '/healthz') {
    res.writeHead(200);
    res.end('ok');
    return;
  }
  res.writeHead(404);
  res.end();
});

const wss = new WebSocketServer({ server });

function broadcast(msg, exceptUserId) {
  const data = JSON.stringify(msg);
  for (const [id, client] of clients) {
    if (id === exceptUserId) continue;
    if (client.ws.readyState === client.ws.OPEN) client.ws.send(data);
  }
}

function send(userId, msg) {
  const client = clients.get(userId);
  if (client && client.ws.readyState === client.ws.OPEN) {
    client.ws.send(JSON.stringify(msg));
  }
}

function publicUser(userId) {
  const c = clients.get(userId);
  if (!c) return null;
  return c.info;
}

wss.on('connection', (ws) => {
  let userId = null;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return; // игнорируем мусор
    }

    switch (msg.type) {
      case 'auth': {
        // identityKey — локальный ключ клиента (аналог identity в TS3), не обязателен email
        userId = randomUUID();
        const info = {
          id: userId,
          nickname: msg.nickname || `Guest${userId.slice(0, 4)}`,
          isTalking: false,
          isMuted: false,
          isDeafened: false,
          isAway: false,
          ping: 0,
          channelId: rootChannel.id,
        };
        clients.set(userId, { info, ws, channelId: rootChannel.id });

        send(userId, { type: 'auth_ok', user: info });
        send(userId, {
          type: 'server_state',
          server: { id: 'default', name: 'Мой сервер', passwordProtected: false, maxSlots: 32 },
          channels: Array.from(channels.values()),
          users: Array.from(clients.values()).map((c) => c.info),
        });
        broadcast({ type: 'user_joined', user: info }, userId);
        break;
      }

      case 'join_channel': {
        if (!userId) return;
        const channel = channels.get(msg.channelId);
        if (!channel) return send(userId, { type: 'error', message: 'Канал не найден' });
        const client = clients.get(userId);
        client.channelId = channel.id;
        client.info.channelId = channel.id;
        broadcast({ type: 'user_updated', user: { id: userId, channelId: channel.id } });
        break;
      }

      case 'create_channel': {
        if (!userId) return;
        const channel = {
          id: randomUUID(),
          parentId: msg.parentId,
          name: msg.name,
          description: '',
          passwordProtected: !!msg.password,
          maxSlots: msg.maxSlots || 10,
          order: channels.size,
        };
        channels.set(channel.id, channel);
        broadcast({ type: 'channel_created', channel });
        break;
      }

      case 'delete_channel': {
        if (!userId) return;
        if (channels.delete(msg.channelId)) {
          broadcast({ type: 'channel_deleted', channelId: msg.channelId });
        }
        break;
      }

      case 'chat_message': {
        if (!userId) return;
        broadcast({
          type: 'chat_message',
          scope: msg.scope,
          fromUserId: userId,
          targetId: msg.targetId,
          text: msg.text,
          ts: Date.now(),
        });
        break;
      }

      case 'speak_start':
      case 'speak_stop': {
        if (!userId) return;
        const talking = msg.type === 'speak_start';
        clients.get(userId).info.isTalking = talking;
        broadcast({ type: 'user_updated', user: { id: userId, isTalking: talking } });
        break;
      }

      case 'mute_toggle': {
        if (!userId) return;
        clients.get(userId).info.isMuted = msg.muted;
        broadcast({ type: 'user_updated', user: { id: userId, isMuted: msg.muted } });
        break;
      }

      case 'deafen_toggle': {
        if (!userId) return;
        clients.get(userId).info.isDeafened = msg.deafened;
        broadcast({ type: 'user_updated', user: { id: userId, isDeafened: msg.deafened } });
        break;
      }

      case 'kick': {
        if (!userId) return; // TODO: проверка прав (admin/moderator) через таблицу групп в Supabase
        send(msg.userId, { type: 'kicked', reason: msg.reason });
        const target = clients.get(msg.userId);
        if (target) target.ws.close();
        break;
      }

      // ---- WebRTC signaling relay (mesh) ----
      case 'rtc_offer':
        send(msg.toUserId, { type: 'rtc_offer', fromUserId: userId, sdp: msg.sdp });
        break;
      case 'rtc_answer':
        send(msg.toUserId, { type: 'rtc_answer', fromUserId: userId, sdp: msg.sdp });
        break;
      case 'rtc_ice_candidate':
        send(msg.toUserId, { type: 'rtc_ice_candidate', fromUserId: userId, candidate: msg.candidate });
        break;

      case 'ping':
        send(userId, { type: 'pong', clientTimestamp: msg.clientTimestamp, serverTimestamp: Date.now() });
        break;

      default:
        break;
    }
  });

  ws.on('close', () => {
    if (!userId) return;
    clients.delete(userId);
    broadcast({ type: 'user_left', userId });
  });
});

server.listen(PORT, () => {
  console.log(`Signaling server listening on :${PORT}`);
});
