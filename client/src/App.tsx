import { useEffect, useRef, useState } from 'react';
import { ChannelTree } from './components/ChannelTree';
import { WebRTCManager } from './webrtc/WebRTCManager';
import type { ChannelInfo, ClientMessage, ServerInfo, ServerMessage, UserInfo } from '../../shared/protocol';

// Адрес твоего signaling-сервера на Render.
// Поменяй на свой, если создавал сервис под другим именем.
const SIGNALING_URL = 'wss://talkspire.onrender.com';

export default function App() {
  const wsRef = useRef<WebSocket | null>(null);
  const rtcRef = useRef<WebRTCManager | null>(null);

  const [connected, setConnected] = useState(false);
  const [myUserId, setMyUserId] = useState<string>('');
  const [server, setServer] = useState<ServerInfo | null>(null);
  const [channels, setChannels] = useState<ChannelInfo[]>([]);
  const [users, setUsers] = useState<UserInfo[]>([]);
  const [chatText, setChatText] = useState('');
  const [messages, setMessages] = useState<{ from: string; text: string }[]>([]);
  const [nickname, setNickname] = useState('Guest');

  function send(msg: ClientMessage) {
    wsRef.current?.send(JSON.stringify(msg));
  }

  function connect() {
    const ws = new WebSocket(SIGNALING_URL);
    wsRef.current = ws;

    ws.onopen = () => {
      setConnected(true);
      send({ type: 'auth', identityKey: 'local-dev-key', nickname });
    };

    ws.onclose = () => setConnected(false);
    ws.onerror = () => setConnected(false);

    ws.onmessage = async (event) => {
      const msg: ServerMessage = JSON.parse(event.data);

      switch (msg.type) {
        case 'auth_ok':
          setMyUserId(msg.user.id);
          // Инициализируем WebRTC-менеджер после успешной авторизации
          rtcRef.current = new WebRTCManager(
            send,
            undefined,
            (peerId, stream) => {
              // Подключаем входящий голос удалённого участника к <audio> элементу
              const audioEl = document.createElement('audio');
              audioEl.autoplay = true;
              audioEl.srcObject = stream;
              audioEl.dataset.peer = peerId;
              document.body.appendChild(audioEl);
            },
            (talking) => {
              // Сообщаем в трей Tauri, что мы говорим (см. src-tauri/src/main.rs -> set_tray_talking)
              // @ts-ignore — __TAURI__ доступен только в рантайме Tauri, не в обычном браузере
              window.__TAURI__?.core?.invoke('set_tray_talking', { talking });
            },
          );
          await rtcRef.current.initLocalAudio();
          break;

        case 'server_state':
          setServer(msg.server);
          setChannels(msg.channels);
          setUsers(msg.users);
          break;

        case 'user_joined':
          setUsers((prev) => [...prev, msg.user]);
          break;

        case 'user_left':
          setUsers((prev) => prev.filter((u) => u.id !== msg.userId));
          rtcRef.current?.disconnectPeer(msg.userId);
          break;

        case 'user_updated':
          setUsers((prev) => prev.map((u) => (u.id === msg.user.id ? { ...u, ...msg.user } : u)));
          break;

        case 'channel_created':
          setChannels((prev) => [...prev, msg.channel]);
          break;

        case 'channel_deleted':
          setChannels((prev) => prev.filter((c) => c.id !== msg.channelId));
          break;

        case 'chat_message':
          setMessages((prev) => [...prev, { from: msg.fromUserId, text: msg.text }]);
          break;

        case 'rtc_offer':
        case 'rtc_answer':
        case 'rtc_ice_candidate':
          await rtcRef.current?.handleSignal(msg);
          break;

        default:
          break;
      }
    };
  }

  useEffect(() => {
    return () => {
      wsRef.current?.close();
      rtcRef.current?.disconnectAll();
    };
  }, []);

  function joinChannel(channelId: string) {
    send({ type: 'join_channel', channelId });
    // Устанавливаем mesh-соединения со всеми, кто уже в этом канале
    const peersInChannel = users.filter((u) => u.channelId === channelId && u.id !== myUserId);
    for (const peer of peersInChannel) {
      rtcRef.current?.connectToPeer(peer.id, true);
    }
  }

  function sendChat() {
    if (!chatText.trim()) return;
    send({ type: 'chat_message', scope: 'server', text: chatText });
    setChatText('');
  }

  if (!connected) {
    return (
      <div style={{ padding: 24, fontFamily: 'Tahoma, sans-serif' }}>
        <h2>TalkSpire</h2>
        <input
          value={nickname}
          onChange={(e) => setNickname(e.target.value)}
          placeholder="Никнейм"
          style={{ marginRight: 8 }}
        />
        <button onClick={connect}>Подключиться</button>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', height: '100vh', fontFamily: 'Tahoma, sans-serif' }}>
      <div style={{ width: 280, borderRight: '1px solid #999' }}>
        <ChannelTree
          serverName={server?.name ?? '...'}
          channels={channels}
          users={users}
          myUserId={myUserId}
          onJoinChannel={joinChannel}
        />
      </div>
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', padding: 8 }}>
        <div style={{ flex: 1, overflowY: 'auto', border: '1px solid #ccc', padding: 4 }}>
          {messages.map((m, i) => (
            <div key={i}>
              <b>{users.find((u) => u.id === m.from)?.nickname ?? m.from}:</b> {m.text}
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', marginTop: 4 }}>
          <input
            style={{ flex: 1 }}
            value={chatText}
            onChange={(e) => setChatText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && sendChat()}
            placeholder="Сообщение..."
          />
          <button onClick={sendChat}>Отправить</button>
        </div>
      </div>
    </div>
  );
}
