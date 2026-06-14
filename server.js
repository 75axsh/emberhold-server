// Emberhold multiplayer server
// Plain Node.js WebSocket server using the `ws` package.
// Supports multiple rooms ("servers"), each capped at MAX_PLAYERS.
// Syncs: player join/leave, position/rotation/animation state, and
// world changes (block mined / block placed / tree collapsed).
//
// Run with: node server.js
// Then point the game client at: ws://<host>:8080

const WebSocket = require('ws');

const PORT = process.env.PORT || 8080;
const MAX_PLAYERS_PER_ROOM = 20;

const wss = new WebSocket.Server({ port: PORT });

// rooms: Map<roomId, { players: Map<playerId, ws>, playerState: Map<playerId, state>, worldChanges: [] }>
const rooms = new Map();

function getRoom(roomId) {
  if (!rooms.has(roomId)) {
    rooms.set(roomId, {
      players: new Map(),
      playerState: new Map(),
      worldChanges: [] // append-only log of {type, x,y,z, typeIndex/itemKey, ...}
    });
  }
  return rooms.get(roomId);
}

function findRoomWithSpace() {
  // try existing rooms first
  for (const [id, room] of rooms.entries()) {
    if (room.players.size < MAX_PLAYERS_PER_ROOM) return id;
  }
  // create a new room
  let n = 1;
  while (rooms.has('emberhold-' + n)) n++;
  const id = 'emberhold-' + n;
  getRoom(id);
  return id;
}

function send(ws, msg) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function broadcast(room, msg, exceptId) {
  const data = JSON.stringify(msg);
  for (const [id, ws] of room.players.entries()) {
    if (id === exceptId) continue;
    if (ws.readyState === WebSocket.OPEN) ws.send(data);
  }
}

function randomId() {
  return Math.random().toString(36).slice(2, 10);
}

const ADJECTIVES = ['Ember','Ash','Stone','Tide','Moss','Iron','Wild','Quiet','Brave','Lone'];
const NOUNS = ['Wanderer','Smith','Fisher','Ranger','Hold', 'Drifter','Warden','Scout','Forager','Sailor'];
function randomName() {
  const a = ADJECTIVES[Math.floor(Math.random()*ADJECTIVES.length)];
  const n = NOUNS[Math.floor(Math.random()*NOUNS.length)];
  return a + n + Math.floor(Math.random()*100);
}

wss.on('connection', (ws, req) => {
  const playerId = randomId();
  let roomId = null;
  let room = null;
  let playerName = randomName();

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }

    switch (msg.type) {
      case 'join': {
        // optional: client can request a specific room, else auto-assign
        roomId = (msg.room && rooms.has(msg.room) && getRoom(msg.room).players.size < MAX_PLAYERS_PER_ROOM)
          ? msg.room
          : findRoomWithSpace();
        room = getRoom(roomId);

        if (room.players.size >= MAX_PLAYERS_PER_ROOM) {
          send(ws, { type: 'room_full' });
          ws.close();
          return;
        }

        if (msg.name && typeof msg.name === 'string') {
          playerName = msg.name.slice(0, 16).replace(/[^\w \-]/g, '') || playerName;
        }

        room.players.set(playerId, ws);
        room.playerState.set(playerId, {
          id: playerId,
          name: playerName,
          x: msg.x || 0, y: msg.y || 1, z: msg.z || 0,
          rotY: 0,
          tool: 'hand',
          action: 'idle'
        });

        // tell the new player who they are, what room they're in, and current state
        send(ws, {
          type: 'welcome',
          playerId,
          room: roomId,
          maxPlayers: MAX_PLAYERS_PER_ROOM,
          players: Array.from(room.playerState.values()),
          worldChanges: room.worldChanges
        });

        // tell everyone else a new player joined
        broadcast(room, {
          type: 'player_joined',
          player: room.playerState.get(playerId)
        }, playerId);

        broadcast(room, {
          type: 'player_count',
          count: room.players.size,
          maxPlayers: MAX_PLAYERS_PER_ROOM
        });
        send(ws, {
          type: 'player_count',
          count: room.players.size,
          maxPlayers: MAX_PLAYERS_PER_ROOM
        });
        break;
      }

      case 'state': {
        // frequent position/animation updates
        if (!room) return;
        const state = room.playerState.get(playerId);
        if (!state) return;
        state.x = msg.x; state.y = msg.y; state.z = msg.z;
        state.rotY = msg.rotY;
        state.tool = msg.tool;
        state.action = msg.action; // 'idle' | 'walk' | 'mine' | 'fish'

        broadcast(room, {
          type: 'player_state',
          id: playerId,
          x: state.x, y: state.y, z: state.z,
          rotY: state.rotY, tool: state.tool, action: state.action
        }, playerId);
        break;
      }

      case 'world_change': {
        // { type:'world_change', change: { kind:'remove'|'add'|'tree_collapse', x,y,z, typeIndex } }
        if (!room || !msg.change) return;
        room.worldChanges.push(msg.change);
        // cap log size to avoid unbounded growth
        if (room.worldChanges.length > 5000) {
          room.worldChanges.splice(0, room.worldChanges.length - 5000);
        }
        broadcast(room, { type: 'world_change', change: msg.change }, playerId);
        break;
      }

      case 'chat': {
        if (!room || typeof msg.text !== 'string') return;
        const text = msg.text.slice(0, 200);
        broadcast(room, { type: 'chat', id: playerId, name: playerName, text }, null);
        break;
      }

      default:
        break;
    }
  });

  ws.on('close', () => {
    if (!room) return;
    room.players.delete(playerId);
    room.playerState.delete(playerId);
    broadcast(room, { type: 'player_left', id: playerId });
    broadcast(room, {
      type: 'player_count',
      count: room.players.size,
      maxPlayers: MAX_PLAYERS_PER_ROOM
    });
    // clean up empty rooms (but keep at least the world_changes briefly isn't necessary—drop entirely)
    if (room.players.size === 0) {
      rooms.delete(roomId);
    }
  });
});

console.log(`Emberhold multiplayer server running on ws://0.0.0.0:${PORT}`);
console.log(`Max ${MAX_PLAYERS_PER_ROOM} players per room. Rooms are created automatically.`);
