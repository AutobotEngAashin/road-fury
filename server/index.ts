import { createServer, type Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { ClientMessage, LobbyPlayer, ServerMessage } from '../src/net/protocol';
import type { TrackId } from '../src/sim/types';

interface ConnectedClient {
  id: string;
  ws: WebSocket;
  isAlive: boolean;
  roomCode: string | null;
  info: LobbyPlayer | null;
}

interface Room {
  code: string;
  trackId: TrackId;
  hostId: string;
  seed: number;
  status: 'lobby' | 'racing';
  clients: Map<string, ConnectedClient>;
}

const MAX_ROOM_HUMANS = 10;
const HEARTBEAT_MS = 25_000;
const MAX_PAYLOAD_BYTES = 16 * 1024;

function sendMsg(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function makeRoomCode(rooms: Map<string, Room>): string {
  for (let i = 0; i < 40; i++) {
    const code = `FURY-${100 + Math.floor(Math.random() * 900)}`;
    if (!rooms.has(code)) return code;
  }
  return `FURY-${Date.now() % 10000}`;
}

function parseAllowedOrigins(raw?: string): Set<string> | null {
  if (!raw || !raw.trim() || raw.trim() === '*') return null;
  const list = raw
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return list.length > 0 ? new Set(list) : null;
}

export function startRoadFuryServer(
  port = Number(process.env.PORT || 8080),
  host = process.env.HOST || '0.0.0.0'
): {
  httpServer: HttpServer;
  wss: WebSocketServer;
  close: () => Promise<void>;
} {
  const rooms = new Map<string, Room>();
  const clients = new Set<ConnectedClient>();
  const allowedOrigins = parseAllowedOrigins(process.env.ALLOWED_ORIGINS);
  const startedAtMs = Date.now();
  let nextPlayerNum = 1;

  const httpServer = createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (urlPath === '/' || urlPath === '/health' || urlPath === '/healthz') {
      const payload = JSON.stringify({
        ok: true,
        service: 'road-fury-mp',
        rooms: rooms.size,
        players: clients.size,
        uptimeSec: Math.floor((Date.now() - startedAtMs) / 1000),
      });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(payload);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  });

  const wss = new WebSocketServer({
    server: httpServer,
    maxPayload: MAX_PAYLOAD_BYTES,
    verifyClient: (info, done) => {
      if (!allowedOrigins) {
        done(true);
        return;
      }
      const origin = (info.origin || '').replace(/\/+$/, '');
      if (!origin || allowedOrigins.has(origin)) {
        done(true);
      } else {
        done(false, 403, 'Origin not allowed');
      }
    },
  });

  const broadcastRoom = (room: Room, msg: ServerMessage, excludeId?: string) => {
    for (const c of room.clients.values()) {
      if (excludeId && c.id === excludeId) continue;
      sendMsg(c.ws, msg);
    }
  };

  const getLobbyPlayers = (room: Room): LobbyPlayer[] =>
    Array.from(room.clients.values())
      .map((c) => c.info)
      .filter((x): x is LobbyPlayer => x !== null);

  const leaveCurrentRoom = (client: ConnectedClient) => {
    if (!client.roomCode) return;
    const room = rooms.get(client.roomCode);
    client.roomCode = null;
    if (!room) return;
    room.clients.delete(client.id);
    if (room.clients.size === 0) {
      rooms.delete(room.code);
      return;
    }
    if (room.hostId === client.id) {
      room.hostId = Array.from(room.clients.keys())[0];
    }
    broadcastRoom(room, {
      type: 'lobby_update',
      roomCode: room.code,
      trackId: room.trackId,
      hostId: room.hostId,
      players: getLobbyPlayers(room),
      status: room.status,
    });
  };

  const joinRoom = (client: ConnectedClient, room: Room, info: LobbyPlayer) => {
    leaveCurrentRoom(client);
    if (room.clients.size >= MAX_ROOM_HUMANS) {
      sendMsg(client.ws, { type: 'error', message: 'Room is full (max 10 human racers).' });
      return;
    }
    client.info = info;
    client.roomCode = room.code;
    room.clients.set(client.id, client);

    const players = getLobbyPlayers(room);
    sendMsg(client.ws, {
      type: 'welcome',
      playerId: client.id,
      roomCode: room.code,
      trackId: room.trackId,
      hostId: room.hostId,
      seed: room.seed,
      players,
      status: room.status,
    });
    broadcastRoom(
      room,
      {
        type: 'lobby_update',
        roomCode: room.code,
        trackId: room.trackId,
        hostId: room.hostId,
        players,
        status: room.status,
      },
      client.id
    );
  };

  // Ping/pong keepalive prevents Render / Cloudflare / NAT proxies from dropping idle lobby sockets
  const heartbeat = setInterval(() => {
    for (const c of clients) {
      if (!c.isAlive) {
        clients.delete(c);
        leaveCurrentRoom(c);
        c.ws.terminate();
        continue;
      }
      c.isAlive = false;
      if (c.ws.readyState === WebSocket.OPEN) {
        try {
          c.ws.ping();
        } catch {
          c.ws.terminate();
        }
      }
    }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  wss.on('connection', (ws) => {
    const client: ConnectedClient = {
      id: `p_${nextPlayerNum++}`,
      ws,
      isAlive: true,
      roomCode: null,
      info: null,
    };
    clients.add(client);

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('message', (raw) => {
      client.isAlive = true;
      const text = String(raw);
      if (text === 'ping') {
        if (ws.readyState === WebSocket.OPEN) ws.send('pong');
        return;
      }
      let msg: ClientMessage;
      try {
        msg = JSON.parse(text) as ClientMessage;
      } catch {
        return;
      }

      if (msg.type === 'join_quick') {
        const info: LobbyPlayer = {
          id: client.id,
          name: (msg.name || 'Rider').slice(0, 14),
          bikeId: msg.bikeId,
          paintIndex: msg.paintIndex,
          weaponId: msg.weaponId,
        };
        let target: Room | undefined;
        for (const r of rooms.values()) {
          if (r.status === 'lobby' && r.clients.size < MAX_ROOM_HUMANS) {
            target = r;
            break;
          }
        }
        if (!target) {
          const code = makeRoomCode(rooms);
          target = {
            code,
            trackId: msg.trackId,
            hostId: client.id,
            seed: Math.floor(Math.random() * 1_000_000) + 1,
            status: 'lobby',
            clients: new Map(),
          };
          rooms.set(code, target);
        }
        joinRoom(client, target, info);
      } else if (msg.type === 'join_room') {
        const cleanCode = (msg.roomCode || '').trim().toUpperCase().slice(0, 12) || makeRoomCode(rooms);
        const info: LobbyPlayer = {
          id: client.id,
          name: (msg.name || 'Rider').slice(0, 14),
          bikeId: msg.bikeId,
          paintIndex: msg.paintIndex,
          weaponId: msg.weaponId,
        };
        let room = rooms.get(cleanCode);
        if (!room) {
          room = {
            code: cleanCode,
            trackId: msg.trackId,
            hostId: client.id,
            seed: Math.floor(Math.random() * 1_000_000) + 1,
            status: 'lobby',
            clients: new Map(),
          };
          rooms.set(cleanCode, room);
        }
        joinRoom(client, room, info);
      } else if (msg.type === 'start_race') {
        if (!client.roomCode) return;
        const room = rooms.get(client.roomCode);
        if (!room || room.hostId !== client.id) return;
        room.status = 'racing';
        room.seed = Math.floor(Math.random() * 1_000_000) + 1;
        broadcastRoom(room, {
          type: 'race_start',
          trackId: room.trackId,
          seed: room.seed,
          players: getLobbyPlayers(room),
        });
      } else if (msg.type === 'state') {
        if (!client.roomCode) return;
        const room = rooms.get(client.roomCode);
        if (!room) return;
        broadcastRoom(room, { type: 'state_broadcast', id: client.id, snap: msg.snap }, client.id);
      } else if (msg.type === 'hit') {
        if (!client.roomCode) return;
        const room = rooms.get(client.roomCode);
        if (!room) return;
        broadcastRoom(
          room,
          {
            type: 'hit_event',
            attackerId: client.id,
            targetId: msg.targetId,
            side: msg.side,
            kind: msg.kind,
          },
          client.id
        );
      } else if (msg.type === 'leave_room') {
        leaveCurrentRoom(client);
      }
    });

    ws.on('close', () => {
      clients.delete(client);
      leaveCurrentRoom(client);
    });

    ws.on('error', () => {
      clients.delete(client);
      leaveCurrentRoom(client);
    });
  });

  httpServer.listen(port, host);

  const close = () =>
    new Promise<void>((resolve) => {
      clearInterval(heartbeat);
      for (const c of wss.clients) c.terminate();
      wss.close(() => {
        httpServer.close(() => resolve());
      });
    });

  return { httpServer, wss, close };
}

// Direct CLI execution: `npm run server` / Render production start
const isMain = process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('server/index.ts');
if (isMain) {
  const port = Number(process.env.PORT || 8080);
  const host = process.env.HOST || '0.0.0.0';
  const srv = startRoadFuryServer(port, host);
  console.log(`[Road Fury MP] HTTP /health + WebSocket server listening on http://${host}:${port}`);

  const shutdown = (sig: string) => {
    console.log(`[Road Fury MP] Received ${sig}, shutting down cleanly...`);
    void srv.close().then(() => process.exit(0));
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
