import { useMemo, useState } from 'react';
import type { ChannelInfo, UserInfo } from '../../../shared/protocol';
import './ChannelTree.css';

interface ChannelTreeProps {
  serverName: string;
  channels: ChannelInfo[];
  users: UserInfo[];
  myUserId: string;
  onJoinChannel: (channelId: string) => void;
  onContextMenu?: (target: { type: 'user' | 'channel'; id: string }, x: number, y: number) => void;
}

function buildTree(channels: ChannelInfo[]) {
  const byParent = new Map<string | null, ChannelInfo[]>();
  for (const ch of channels) {
    const list = byParent.get(ch.parentId) ?? [];
    list.push(ch);
    byParent.set(ch.parentId, list);
  }
  for (const list of byParent.values()) list.sort((a, b) => a.order - b.order);
  return byParent;
}

export function ChannelTree({ serverName, channels, users, myUserId, onJoinChannel, onContextMenu }: ChannelTreeProps) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const byParent = useMemo(() => buildTree(channels), [channels]);
  const usersByChannel = useMemo(() => {
    const map = new Map<string, UserInfo[]>();
    for (const u of users) {
      const list = map.get(u.channelId) ?? [];
      list.push(u);
      map.set(u.channelId, list);
    }
    return map;
  }, [users]);

  function toggle(id: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  function renderChannel(ch: ChannelInfo, depth: number) {
    const children = byParent.get(ch.id) ?? [];
    const channelUsers = usersByChannel.get(ch.id) ?? [];
    const isCollapsed = collapsed.has(ch.id);

    return (
      <div key={ch.id} className="ts3-node">
        <div
          className="ts3-channel-row"
          style={{ paddingLeft: 8 + depth * 16 }}
          onDoubleClick={() => onJoinChannel(ch.id)}
          onContextMenu={(e) => {
            e.preventDefault();
            onContextMenu?.({ type: 'channel', id: ch.id }, e.clientX, e.clientY);
          }}
        >
          {(children.length > 0 || channelUsers.length > 0) && (
            <span className="ts3-twisty" onClick={() => toggle(ch.id)}>
              {isCollapsed ? '▸' : '▾'}
            </span>
          )}
          <span className={`ts3-channel-icon ${ch.passwordProtected ? 'locked' : ''}`} />
          <span className="ts3-channel-name">{ch.name}</span>
          <span className="ts3-channel-slots">
            ({channelUsers.length}/{ch.maxSlots})
          </span>
        </div>

        {!isCollapsed && (
          <>
            {channelUsers.map((u) => (
              <div
                key={u.id}
                className={`ts3-user-row ${u.id === myUserId ? 'me' : ''}`}
                style={{ paddingLeft: 24 + depth * 16 }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  onContextMenu?.({ type: 'user', id: u.id }, e.clientX, e.clientY);
                }}
              >
                <span className={`ts3-talk-indicator ${u.isTalking ? 'talking' : ''}`} />
                <span className={`ts3-status-icon ${u.isAway ? 'away' : 'online'}`} />
                <span className="ts3-nickname">{u.nickname}</span>
                {u.countryCode && (
                  <span className={`ts3-flag flag-${u.countryCode.toLowerCase()}`} title={u.countryCode} />
                )}
                {u.isMuted && <span className="ts3-icon-mute" title="Микрофон выключен" />}
                {u.isDeafened && <span className="ts3-icon-deafen" title="Звук выключен" />}
                <span className="ts3-ping" title="Пинг">
                  {u.ping} ms
                </span>
              </div>
            ))}
            {children.map((child) => renderChannel(child, depth + 1))}
          </>
        )}
      </div>
    );
  }

  const roots = byParent.get(null) ?? [];

  return (
    <div className="ts3-tree">
      <div className="ts3-server-row">
        <span className="ts3-server-icon" />
        <span className="ts3-server-name">{serverName}</span>
      </div>
      <div className="ts3-tree-body">{roots.map((ch) => renderChannel(ch, 1))}</div>
    </div>
  );
}
