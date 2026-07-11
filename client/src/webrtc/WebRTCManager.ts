/**
 * WebRTCManager — P2P mesh голосовой стек.
 * Для комнат >6 человек этот класс нужно заменить/дополнить SFU-клиентом
 * (mediasoup-client / livekit-client), сигнатура методов сохраняется.
 */

import type { ClientMessage, ServerMessage } from '../../../shared/protocol';

export type IceServers = RTCIceServer[];

export interface VoiceActivityConfig {
  mode: 'ptt' | 'vad';
  vadThresholdDb: number;   // напр. -50
  releaseDelayMs: number;   // задержка перед speak_stop после тишины
}

const DEFAULT_ICE_SERVERS: IceServers = [
  { urls: 'stun:stun.l.google.com:19302' },
  // Замените на свои TURN-креды (Metered.ca free tier / свой coturn)
  {
    urls: ['turn:standard.relay.metered.ca:80', 'turn:standard.relay.metered.ca:443'],
    username: 'REPLACE_ME',
    credential: 'REPLACE_ME',
  },
];

type SendFn = (msg: ClientMessage) => void;

export class WebRTCManager {
  private peers = new Map<string, RTCPeerConnection>();
  private localStream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private audioCtx: AudioContext | null = null;
  private vadRaf = 0;
  private isTalking = false;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private send: SendFn,
    private iceServers: IceServers = DEFAULT_ICE_SERVERS,
    private onRemoteStream: (userId: string, stream: MediaStream) => void,
    private onTalkingChange: (talking: boolean) => void,
  ) {}

  async initLocalAudio(deviceId?: string) {
    this.localStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    this.audioCtx = new AudioContext();
    const source = this.audioCtx.createMediaStreamSource(this.localStream);
    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 512;
    source.connect(this.analyser);

    return this.localStream;
  }

  /** Голосовая активация: рекурсивно меряет уровень и триггерит speak_start/stop */
  startVAD(config: VoiceActivityConfig) {
    if (config.mode !== 'vad' || !this.analyser) return;
    const data = new Uint8Array(this.analyser.frequencyBinCount);

    const tick = () => {
      this.analyser!.getByteTimeDomainData(data);
      let sumSquares = 0;
      for (const v of data) {
        const norm = (v - 128) / 128;
        sumSquares += norm * norm;
      }
      const rms = Math.sqrt(sumSquares / data.length);
      const db = 20 * Math.log10(rms || 1e-8);

      if (db > config.vadThresholdDb) {
        if (this.releaseTimer) {
          clearTimeout(this.releaseTimer);
          this.releaseTimer = null;
        }
        if (!this.isTalking) this.setTalking(true);
      } else if (this.isTalking && !this.releaseTimer) {
        this.releaseTimer = setTimeout(() => this.setTalking(false), config.releaseDelayMs);
      }

      this.vadRaf = requestAnimationFrame(tick);
    };
    this.vadRaf = requestAnimationFrame(tick);
  }

  stopVAD() {
    cancelAnimationFrame(this.vadRaf);
    if (this.releaseTimer) clearTimeout(this.releaseTimer);
  }

  /** Push-to-talk: вызывается из global-shortcut хендлера в Rust через Tauri event */
  setTalkingPTT(pressed: boolean) {
    this.setTalking(pressed);
  }

  private setTalking(talking: boolean) {
    if (this.isTalking === talking) return;
    this.isTalking = talking;
    this.send({ type: talking ? 'speak_start' : 'speak_stop' });
    this.onTalkingChange(talking);
    this.setMicEnabled(talking || this.pttModeInactiveStillOpen());
  }

  // В VAD-режиме микрофон физически передаёт только когда isTalking,
  // чтобы не гонять трафик и не грузить CPU кодированием тишины.
  private pttModeInactiveStillOpen() {
    return false;
  }

  private setMicEnabled(enabled: boolean) {
    this.localStream?.getAudioTracks().forEach((t) => (t.enabled = enabled));
  }

  setMuted(muted: boolean) {
    this.localStream?.getAudioTracks().forEach((t) => (t.enabled = !muted));
  }

  /** Создать mesh-соединение с новым участником канала */
  async connectToPeer(userId: string, initiator: boolean) {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    this.peers.set(userId, pc);

    if (this.localStream) {
      this.localStream.getTracks().forEach((track) => pc.addTrack(track, this.localStream!));
    }

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        this.send({ type: 'rtc_ice_candidate', toUserId: userId, candidate: e.candidate.toJSON() });
      }
    };

    pc.ontrack = (e) => {
      this.onRemoteStream(userId, e.streams[0]);
    };

    // Форсируем предпочтение Opus и низкий битрейт через SDP munging при необходимости
    if (initiator) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.send({ type: 'rtc_offer', toUserId: userId, sdp: offer.sdp! });
    }

    return pc;
  }

  async handleSignal(msg: ServerMessage) {
    if (msg.type === 'rtc_offer') {
      let pc = this.peers.get(msg.fromUserId);
      if (!pc) pc = await this.connectToPeer(msg.fromUserId, false);
      await pc.setRemoteDescription({ type: 'offer', sdp: msg.sdp });
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.send({ type: 'rtc_answer', toUserId: msg.fromUserId, sdp: answer.sdp! });
    } else if (msg.type === 'rtc_answer') {
      const pc = this.peers.get(msg.fromUserId);
      await pc?.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
    } else if (msg.type === 'rtc_ice_candidate') {
      const pc = this.peers.get(msg.fromUserId);
      await pc?.addIceCandidate(msg.candidate as RTCIceCandidateInit);
    }
  }

  /** Ограничить битрейт исходящего аудио (напр. 16-32 kbps для Opus VBR) */
  async setOutgoingBitrate(kbps: number) {
    for (const pc of this.peers.values()) {
      const sender = pc.getSenders().find((s) => s.track?.kind === 'audio');
      if (!sender) continue;
      const params = sender.getParameters();
      if (!params.encodings) params.encodings = [{}];
      params.encodings[0].maxBitrate = kbps * 1000;
      await sender.setParameters(params);
    }
  }

  disconnectPeer(userId: string) {
    this.peers.get(userId)?.close();
    this.peers.delete(userId);
  }

  disconnectAll() {
    this.stopVAD();
    for (const pc of this.peers.values()) pc.close();
    this.peers.clear();
    this.localStream?.getTracks().forEach((t) => t.stop());
    this.audioCtx?.close();
  }
}
