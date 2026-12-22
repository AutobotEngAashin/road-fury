import assert from 'node:assert/strict';
import test from 'node:test';
import { WebSocket } from 'ws';
import { startRoadFuryServer } from '../server/index';
import type { ServerMessage } from '../src/net/protocol';

function waitMessage(ws: WebSocket, predicate: (m: ServerMessage) => boolean): Promise<ServerMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for WS message')), 3000);
    const handler = (raw: WebSocket.RawData) => {
      const msg = JSON.parse(String(raw)) as ServerMessage;
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off('message', handler);
        resolve(msg);
      }
    };
    ws.on('message', handler);
  });
}

test('WebSocket multiplayer server exposes /health, matches 2 players, starts synchronized race, and relays state + PvP melee hits', async () => {
  const port = 18089;
  const server = startRoadFuryServer(port, '127.0.0.1');
  await new Promise<void>((res) => {
    if (server.httpServer.listening) res();
    else server.httpServer.once('listening', () => res());
  });

  const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(healthRes.status, 200);
  const healthJson = (await healthRes.json()) as { ok: boolean; service: string; rooms: number; players: number };
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.service, 'road-fury-mp');

  const c1 = new WebSocket(`ws://127.0.0.1:${port}`);
  const c2 = new WebSocket(`ws://127.0.0.1:${port}`);

  try {
    await Promise.all([
      new Promise<void>((res) => c1.once('open', () => res())),
      new Promise<void>((res) => c2.once('open', () => res())),
    ]);

    const w1P = waitMessage(c1, (m) => m.type === 'welcome');
    c1.send(
      JSON.stringify({
        type: 'join_room',
        roomCode: 'TEST-99',
        name: 'Alice',
        bikeId: 'viperH2',
        paintIndex: 1,
        weaponId: 'chain',
        trackId: 'pacific_coast',
      })
    );
    const w1 = await w1P;
    assert.equal(w1.type, 'welcome');

    const w2P = waitMessage(c2, (m) => m.type === 'welcome');
    const lob1P = waitMessage(c1, (m) => m.type === 'lobby_update' && m.players.length === 2);
    c2.send(
      JSON.stringify({
        type: 'join_room',
        roomCode: 'TEST-99',
        name: 'Bob',
        bikeId: 'chopper',
        paintIndex: 2,
        weaponId: 'bat',
        trackId: 'pacific_coast',
      })
    );
    const [w2, lob1] = await Promise.all([w2P, lob1P]);
    assert.equal(w2.type, 'welcome');
    assert.equal(lob1.type, 'lobby_update');

    // Host starts synchronized race
    const s1P = waitMessage(c1, (m) => m.type === 'race_start');
    const s2P = waitMessage(c2, (m) => m.type === 'race_start');
    c1.send(JSON.stringify({ type: 'start_race' }));
    const [s1, s2] = await Promise.all([s1P, s2P]);
    assert.equal(s1.type, 'race_start');
    assert.equal(s2.type, 'race_start');
    if (s1.type === 'race_start' && s2.type === 'race_start') {
      assert.equal(s1.seed, s2.seed);
      assert.equal(s1.players.length, 2);
    }

    // PvP melee hit relayed from Alice -> Bob!
    const hitOnBobP = waitMessage(c2, (m) => m.type === 'hit_event');
    if (w2.type === 'welcome') {
      c1.send(JSON.stringify({ type: 'hit', targetId: w2.playerId, side: 1, kind: 'weapon' }));
    }
    const hitOnBob = await hitOnBobP;
    assert.equal(hitOnBob.type, 'hit_event');
    if (hitOnBob.type === 'hit_event' && w1.type === 'welcome' && w2.type === 'welcome') {
      assert.equal(hitOnBob.attackerId, w1.playerId);
      assert.equal(hitOnBob.targetId, w2.playerId);
    }
  } finally {
    c1.close();
    c2.close();
    await server.close();
  }
});
