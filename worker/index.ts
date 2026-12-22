import { DurableObject } from 'cloudflare:workers';
import type { ClientMessage, LobbyPlayer, ServerMessage } from '../src/net/protocol';
import type { TrackId } from '../src/sim/types';

export interface Env {
  GAME_ROOM: DurableObjectNamespace<GameRoom>;
  MATCHMAKER: DurableObjectNamespace<Matchmaker>;
  ASSETS?: Fetcher;
  ALLOWED_ORIGINS?: string;
}

const MAX_ROOM_HUMANS = 10;
const MAX_PAYLOAD_BYTES = 16 * 1024;
const VALID_TRACKS = new Set<TrackId>(['pacific_coast', 'alpine_ridge', 'redline_dusk']);

interface SocketAttachment {
  id: string;
  roomCode: string;
  info: LobbyPlayer | null;
}

interface RoomMetaRow {
  code: string;
  track_id: string;
  host_id: string;
  seed: number;
  status: string;
}

interface MatchmakerRoomRow {
  code: string;
  player_count: number;
  status: string;
  updated_at: number;
}

function randomInt(min: number, maxExclusive: number): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return min + (buf[0] % (maxExclusive - min));
}

function generateRoomCode(): string {
  return `FURY-${randomInt(100, 1000)}`;
}

function sanitizeRoomCode(raw: string | null | undefined): string {
  const clean = (raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 12);
  return clean || generateRoomCode();
}

function sanitizeTrackId(raw: string | undefined): TrackId {
  return raw && VALID_TRACKS.has(raw as TrackId) ? (raw as TrackId) : 'pacific_coast';
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
    },
  });
}

/**
 * Lightweight SQLite-backed Matchmaker Durable Object.
 * Tracks ONLY open lobby room codes for Quick Match (<2ms lookup) so gameplay traffic
 * never passes through a global singleton.
 */
export class Matchmaker extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS open_rooms (
          code TEXT PRIMARY KEY,
          player_count INTEGER NOT NULL,
          status TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )
      `);
    });
  }

  async findOrCreateQuickRoom(): Promise<string> {
    const now = Date.now();
    // Prune stale entries older than 15 minutes
    this.ctx.storage.sql.exec('DELETE FROM open_rooms WHERE updated_at < ?', now - 15 * 60_000);

    const rows = this.ctx.storage.sql
      .exec<MatchmakerRoomRow>(
        `SELECT code, player_count, status, updated_at
         FROM open_rooms
         WHERE status = 'lobby' AND player_count > 0 AND player_count < ?
         ORDER BY updated_at DESC
         LIMIT 1`,
        MAX_ROOM_HUMANS
      )
      .toArray();

    if (rows.length > 0) {
      return rows[0].code;
    }

    const code = generateRoomCode();
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO open_rooms (code, player_count, status, updated_at)
       VALUES (?, 0, 'lobby', ?)`,
      code,
      now
    );
    return code;
  }

  async updateRoomStatus(code: string, playerCount: number, status: 'lobby' | 'racing'): Promise<void> {
    if (playerCount <= 0) {
      this.ctx.storage.sql.exec('DELETE FROM open_rooms WHERE code = ?', code);
      return;
    }
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO open_rooms (code, player_count, status, updated_at)
       VALUES (?, ?, ?, ?)`,
      code,
      playerCount,
      status,
      Date.now()
    );
  }

  async getStats(): Promise<{ activeRooms: number; activePlayers: number }> {
    const now = Date.now();
    this.ctx.storage.sql.exec('DELETE FROM open_rooms WHERE updated_at < ?', now - 15 * 60_000);
    const row = this.ctx.storage.sql
      .exec<{ rooms: number; players: number | null }>(
        'SELECT COUNT(*) AS rooms, SUM(player_count) AS players FROM open_rooms WHERE player_count > 0'
      )
      .one();
    return {
      activeRooms: row.rooms ?? 0,
      activePlayers: row.players ?? 0,
    };
  }
}

/**
 * Per-room SQLite-backed Durable Object using the WebSocket Hibernation API.
 * One isolated GameRoom instance per room code handles up to 10 human racers + PvP hit relay.
 */
export class GameRoom extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS room_meta (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          code TEXT NOT NULL,
          track_id TEXT NOT NULL,
          host_id TEXT NOT NULL,
          seed INTEGER NOT NULL,
          status TEXT NOT NULL
        )
      `);
    });
    // Respond to client keepalive pings automatically without waking a hibernated DO
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private getRoomMeta(fallbackCode: string): RoomMetaRow | null {
    const rows = this.ctx.storage.sql
      .exec<RoomMetaRow>('SELECT code, track_id, host_id, seed, status FROM room_meta WHERE id = 1')
      .toArray();
    if (rows.length === 0) return null;
    if (!rows[0].code && fallbackCode) {
      rows[0].code = fallbackCode;
    }
    return rows[0];
  }

  private saveRoomMeta(meta: RoomMetaRow): void {
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO room_meta (id, code, track_id, host_id, seed, status)
       VALUES (1, ?, ?, ?, ?, ?)`,
      meta.code,
      meta.track_id,
      meta.host_id,
      meta.seed,
      meta.status
    );
  }

  private clearRoomMeta(): void {
    this.ctx.storage.sql.exec('DELETE FROM room_meta WHERE id = 1');
  }

  private sendMsg(ws: WebSocket, msg: ServerMessage): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // Closed socket will be pruned on close/error
    }
  }

  private getAttachments(): Array<{ ws: WebSocket; att: SocketAttachment }> {
    const result: Array<{ ws: WebSocket; att: SocketAttachment }> = [];
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att) result.push({ ws, att });
    }
    return result;
  }

  private getLobbyPlayers(excludeWs?: WebSocket): LobbyPlayer[] {
    const players: LobbyPlayer[] = [];
    for (const { ws, att } of this.getAttachments()) {
      if (excludeWs && ws === excludeWs) continue;
      if (att.info) players.push(att.info);
    }
    return players;
  }

  private broadcast(msg: ServerMessage, excludeWs?: WebSocket): void {
    const raw = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (excludeWs && ws === excludeWs) continue;
      try {
        ws.send(raw);
      } catch {
        // Ignore stale socket
      }
    }
  }

  private reportToMatchmaker(code: string, playerCount: number, status: 'lobby' | 'racing'): void {
    const stub = this.env.MATCHMAKER.getByName('global');
    this.ctx.waitUntil(
      stub.updateRoomStatus(code, playerCount, status).catch((err) => {
        console.error(JSON.stringify({ event: 'matchmaker_sync_error', code, error: String(err) }));
      })
    );
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return jsonResponse({ ok: false, error: 'Expected WebSocket upgrade' }, 426);
    }

    const roomCode = sanitizeRoomCode(request.headers.get('x-rf-room-code'));
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    const playerId = `p_${crypto.randomUUID().slice(0, 8)}`;
    this.ctx.acceptWebSocket(server);
    const attachment: SocketAttachment = {
      id: playerId,
      roomCode,
      info: null,
    };
    server.serializeAttachment(attachment);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== 'string') return;
    if (raw.length > MAX_PAYLOAD_BYTES) {
      this.sendMsg(ws, { type: 'error', message: 'Payload too large.' });
      return;
    }
    if (raw === 'ping') {
      ws.send('pong');
      return;
    }

    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw) as ClientMessage;
    } catch {
      return;
    }

    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att) return;

    if (msg.type === 'join_quick' || msg.type === 'join_room') {
      const existingJoined = this.getLobbyPlayers();
      const alreadyIn = existingJoined.some((p) => p.id === att.id);
      if (!alreadyIn && existingJoined.length >= MAX_ROOM_HUMANS) {
        this.sendMsg(ws, { type: 'error', message: 'Room is full (max 10 human racers).' });
        return;
      }

      const info: LobbyPlayer = {
        id: att.id,
        name: (msg.name || 'Rider').slice(0, 14),
        bikeId: msg.bikeId,
        paintIndex: msg.paintIndex,
        weaponId: msg.weaponId,
      };
      att.info = info;
      ws.serializeAttachment(att);

      let meta = this.getRoomMeta(att.roomCode);
      if (!meta || existingJoined.length === 0) {
        meta = {
          code: att.roomCode,
          track_id: sanitizeTrackId(msg.trackId),
          host_id: att.id,
          seed: randomInt(1, 1_000_000),
          status: 'lobby',
        };
        this.saveRoomMeta(meta);
        console.log(JSON.stringify({ event: 'room_created', code: meta.code, track: meta.track_id }));
      }

      const players = this.getLobbyPlayers();
      const status = meta.status === 'racing' ? 'racing' : 'lobby';
      const trackId = sanitizeTrackId(meta.track_id);

      this.sendMsg(ws, {
        type: 'welcome',
        playerId: att.id,
        roomCode: meta.code,
        trackId,
        hostId: meta.host_id,
        seed: meta.seed,
        players,
        status,
      });

      this.broadcast(
        {
          type: 'lobby_update',
          roomCode: meta.code,
          trackId,
          hostId: meta.host_id,
          players,
          status,
        },
        ws
      );

      this.reportToMatchmaker(meta.code, players.length, status);
      return;
    }

    if (msg.type === 'start_race') {
      const meta = this.getRoomMeta(att.roomCode);
      if (!meta || meta.host_id !== att.id) return;
      meta.status = 'racing';
      meta.seed = randomInt(1, 1_000_000);
      this.saveRoomMeta(meta);

      const players = this.getLobbyPlayers();
      const trackId = sanitizeTrackId(meta.track_id);
      this.broadcast({
        type: 'race_start',
        trackId,
        seed: meta.seed,
        players,
      });
      this.reportToMatchmaker(meta.code, players.length, 'racing');
      console.log(JSON.stringify({ event: 'race_started', code: meta.code, players: players.length }));
      return;
    }

    if (msg.type === 'state') {
      this.broadcast({ type: 'state_broadcast', id: att.id, snap: msg.snap }, ws);
      return;
    }

    if (msg.type === 'hit') {
      this.broadcast(
        {
          type: 'hit_event',
          attackerId: att.id,
          targetId: msg.targetId,
          side: msg.side,
          kind: msg.kind,
        },
        ws
      );
      return;
    }

    if (msg.type === 'leave_room') {
      this.handleLeave(ws, att);
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (att) this.handleLeave(ws, att);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (att) this.handleLeave(ws, att);
  }

  private handleLeave(ws: WebSocket, att: SocketAttachment): void {
    const hadInfo = att.info !== null;
    att.info = null;
    try {
      ws.serializeAttachment(att);
    } catch {
      // Socket may already be closing
    }
    if (!hadInfo) return;

    const meta = this.getRoomMeta(att.roomCode);
    if (!meta) return;

    const remaining = this.getLobbyPlayers(ws);
    if (remaining.length === 0) {
      this.clearRoomMeta();
      this.reportToMatchmaker(meta.code, 0, 'lobby');
      return;
    }

    if (meta.host_id === att.id) {
      meta.host_id = remaining[0].id;
      this.saveRoomMeta(meta);
    }

    const status = meta.status === 'racing' ? 'racing' : 'lobby';
    this.broadcast(
      {
        type: 'lobby_update',
        roomCode: meta.code,
        trackId: sanitizeTrackId(meta.track_id),
        hostId: meta.host_id,
        players: remaining,
        status,
      },
      ws
    );
    this.reportToMatchmaker(meta.code, remaining.length, status);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, OPTIONS',
        },
      });
    }

    if (url.pathname === '/health' || url.pathname === '/healthz') {
      const mm = env.MATCHMAKER.getByName('global');
      const stats = await mm.getStats();
      return jsonResponse({
        ok: true,
        service: 'road-fury-mp',
        runtime: 'cloudflare-durable-objects',
        rooms: stats.activeRooms,
        players: stats.activePlayers,
      });
    }

    if (url.pathname === '/ws' || request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const allowedRaw = env.ALLOWED_ORIGINS?.trim();
      if (allowedRaw && allowedRaw !== '*') {
        const origin = (request.headers.get('Origin') ?? '').replace(/\/+$/, '');
        const allowed = new Set(allowedRaw.split(',').map((s) => s.trim().replace(/\/+$/, '')));
        if (origin && !allowed.has(origin)) {
          return jsonResponse({ ok: false, error: 'Origin not allowed' }, 403);
        }
      }

      const mode = url.searchParams.get('mode');
      const rawRoom = url.searchParams.get('room');
      let roomCode: string;

      if (rawRoom && rawRoom.trim()) {
        roomCode = sanitizeRoomCode(rawRoom);
      } else if (mode === 'new') {
        roomCode = generateRoomCode();
      } else {
        const mm = env.MATCHMAKER.getByName('global');
        roomCode = await mm.findOrCreateQuickRoom();
      }

      const roomStub = env.GAME_ROOM.getByName(`room:${roomCode}`);
      const headers = new Headers(request.headers);
      headers.set('x-rf-room-code', roomCode);
      const forwarded = new Request(request.url, { method: request.method, headers });
      return roomStub.fetch(forwarded);
    }

    // If static assets are attached to this Worker, serve the 3D web game directly!
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return jsonResponse({
      ok: true,
      service: 'road-fury-mp',
      runtime: 'cloudflare-durable-objects',
      endpoints: { health: '/health', websocket: '/ws?mode=quick | /ws?room=FURY-101' },
    });
  },
};
