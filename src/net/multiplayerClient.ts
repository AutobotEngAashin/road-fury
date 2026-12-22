import type { BikeId, TrackId, WeaponId } from '../sim/types';
import type { ClientMessage, LobbyPlayer, NetRacerSnapshot, ServerMessage } from './protocol';

export interface MultiplayerCallbacks {
  onStatusChange: (state: MultiplayerUiState) => void;
  onRaceStart: (data: { playerId: string; roomCode: string; trackId: TrackId; seed: number; players: LobbyPlayer[] }) => void;
  onRemoteState: (id: string, snap: NetRacerSnapshot) => void;
  onRemoteHit: (attackerId: string, targetId: string, side: -1 | 1, kind: 'weapon' | 'kick') => void;
}

export interface MultiplayerUiState {
  status: 'disconnected' | 'connecting' | 'lobby' | 'racing' | 'error';
  playerId: string | null;
  roomCode: string | null;
  hostId: string | null;
  trackId: TrackId | null;
  players: LobbyPlayer[];
  errorMsg: string;
}

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private state: MultiplayerUiState = {
    status: 'disconnected',
    playerId: null,
    roomCode: null,
    hostId: null,
    trackId: null,
    players: [],
    errorMsg: '',
  };
  private lastSendMs = 0;

  private pingTimer: number | null = null;

  constructor(
    private readonly wsUrl: string,
    private readonly callbacks: MultiplayerCallbacks
  ) {}

  public getState(): MultiplayerUiState {
    return this.state;
  }

  private emitState(patch: Partial<MultiplayerUiState>): void {
    this.state = { ...this.state, ...patch };
    this.callbacks.onStatusChange(this.state);
  }

  private send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private buildSocketUrl(initialMsg: ClientMessage): string {
    if (!this.wsUrl) return '';
    try {
      const u = new URL(this.wsUrl);
      if (initialMsg.type === 'join_quick') {
        u.searchParams.set('mode', 'quick');
      } else if (initialMsg.type === 'join_room') {
        const code = initialMsg.roomCode.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12);
        if (code) u.searchParams.set('room', code);
        else u.searchParams.set('mode', 'new');
      }
      return u.toString();
    } catch {
      return this.wsUrl;
    }
  }

  private stopHeartbeat(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private connectAndSend(initialMsg: ClientMessage): void {
    this.disconnect(false);
    const targetUrl = this.buildSocketUrl(initialMsg);
    if (!targetUrl) {
      this.emitState({
        status: 'error',
        errorMsg: 'Online multiplayer server is not configured yet — enjoy Solo vs 9 CPU!',
      });
      return;
    }

    const isCloudWss = targetUrl.startsWith('wss://');
    this.emitState({ status: 'connecting', errorMsg: '' });

    try {
      const ws = new WebSocket(targetUrl);
      this.ws = ws;

      const connectTimeout = window.setTimeout(() => {
        if (ws.readyState !== WebSocket.OPEN) {
          ws.close();
          this.emitState({
            status: 'error',
            errorMsg: isCloudWss
              ? 'Could not reach Online Server — retry in a moment or race Solo!'
              : 'Local server offline — start `npm run server` or switch to Solo Race!',
          });
        }
      }, isCloudWss ? 12000 : 4000);

      ws.addEventListener('open', () => {
        window.clearTimeout(connectTimeout);
        this.send(initialMsg);
        this.stopHeartbeat();
        // Lightweight keepalive ping (handled with zero wake cost by Cloudflare Hibernation auto-response)
        this.pingTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.send('ping');
            } catch {
              // ignore
            }
          }
        }, 20000);
      });

      ws.addEventListener('message', (ev) => {
        const text = String(ev.data);
        if (text === 'pong') return;
        let msg: ServerMessage;
        try {
          msg = JSON.parse(text) as ServerMessage;
        } catch {
          return;
        }
        if (msg.type === 'welcome') {
          this.emitState({
            status: msg.status,
            playerId: msg.playerId,
            roomCode: msg.roomCode,
            hostId: msg.hostId,
            trackId: msg.trackId,
            players: msg.players,
            errorMsg: '',
          });
        } else if (msg.type === 'lobby_update') {
          this.emitState({
            status: msg.status,
            roomCode: msg.roomCode,
            hostId: msg.hostId,
            trackId: msg.trackId,
            players: msg.players,
          });
        } else if (msg.type === 'race_start') {
          this.emitState({ status: 'racing', trackId: msg.trackId, players: msg.players });
          if (this.state.playerId && this.state.roomCode) {
            this.callbacks.onRaceStart({
              playerId: this.state.playerId,
              roomCode: this.state.roomCode,
              trackId: msg.trackId,
              seed: msg.seed,
              players: msg.players,
            });
          }
        } else if (msg.type === 'state_broadcast') {
          this.callbacks.onRemoteState(msg.id, msg.snap);
        } else if (msg.type === 'hit_event') {
          this.callbacks.onRemoteHit(msg.attackerId, msg.targetId, msg.side, msg.kind);
        } else if (msg.type === 'error') {
          this.emitState({ errorMsg: msg.message });
        }
      });

      ws.addEventListener('error', () => {
        window.clearTimeout(connectTimeout);
        this.stopHeartbeat();
        this.emitState({
          status: 'error',
          errorMsg: isCloudWss
            ? 'Could not reach Online Server — try again in a few seconds or race Solo!'
            : 'Could not reach local Online Server. Run `npm run server` or play Solo Race!',
        });
      });

      ws.addEventListener('close', () => {
        window.clearTimeout(connectTimeout);
        this.stopHeartbeat();
        if (this.state.status !== 'error') {
          this.emitState({ status: 'disconnected', roomCode: null, players: [] });
        }
      });
    } catch {
      this.emitState({ status: 'error', errorMsg: 'WebSocket connection failed.' });
    }
  }

  public joinQuickMatch(opts: { name: string; bikeId: BikeId; paintIndex: number; weaponId: WeaponId; trackId: TrackId }): void {
    this.connectAndSend({ type: 'join_quick', ...opts });
  }

  public joinRoom(opts: { roomCode: string; name: string; bikeId: BikeId; paintIndex: number; weaponId: WeaponId; trackId: TrackId }): void {
    this.connectAndSend({ type: 'join_room', ...opts });
  }

  public startRoomRace(): void {
    this.send({ type: 'start_race' });
  }

  public sendStateThrottled(snap: NetRacerSnapshot, nowMs: number): void {
    if (nowMs - this.lastSendMs < 50) return; // 20 Hz clean sync
    this.lastSendMs = nowMs;
    this.send({ type: 'state', snap });
  }

  public sendMeleeHit(targetId: string, side: -1 | 1, kind: 'weapon' | 'kick'): void {
    this.send({ type: 'hit', targetId, side, kind });
  }

  public disconnect(notify = true): void {
    this.stopHeartbeat();
    if (this.ws) {
      try {
        this.send({ type: 'leave_room' });
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    if (notify) {
      this.emitState({ status: 'disconnected', playerId: null, roomCode: null, hostId: null, players: [], errorMsg: '' });
    }
  }
}
