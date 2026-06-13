const express = require('express');
const http    = require('http');
const { Server } = require('socket.io');
const path    = require('path');

const app        = express();
const httpServer = http.createServer(app);
const io         = new Server(httpServer);

app.use(express.static(path.join(__dirname, 'public')));
// SPA: serve index.html for every unmatched route
app.get('*', (_req, res) =>
  res.sendFile(path.join(__dirname, 'public', 'index.html'))
);

// ── Rooms ─────────────────────────────────────────────────────────
const rooms = new Map();

// Clean up rooms older than 2 hours
setInterval(() => {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [code, r] of rooms)
    if (r.lastActivity < cutoff) rooms.delete(code);
}, 15 * 60 * 1000);

// ── Utilities ─────────────────────────────────────────────────────
function randomCode() {
  const alpha = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 5 }, () => alpha[Math.floor(Math.random() * alpha.length)]).join('');
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function makeGame(n, p, m) {
  const pool = shuffle(Array.from({ length: n }, (_, i) => i + 1));
  return {
    n, p, m,
    phase: 'waiting',   // waiting | playing | won | failed
    players: Array.from({ length: p }, (_, i) => ({
      id: i + 1,
      numbers: pool.slice(i * m, (i + 1) * m).sort((a, b) => a - b),
      played: 0,
      connected: false,
    })),
    lastPlayed: 0,
    count: 0,
  };
}

// Redeal with the same config and immediately set phase to playing
function redeal(room) {
  const { n, p, m } = room.game;
  const fresh = makeGame(n, p, m);
  fresh.phase = 'playing';
  // Preserve connected state
  for (const pid of room.connectedPlayers) {
    const pl = fresh.players.find(x => x.id === pid);
    if (pl) pl.connected = true;
  }
  room.game = fresh;
}

// ── Socket.io ─────────────────────────────────────────────────────
io.on('connection', socket => {

  // ── Host: create room ──────────────────────────────────────────
  socket.on('host_create', ({ n, p, m }) => {
    n = parseInt(n); p = parseInt(p); m = parseInt(m);
    if (!Number.isFinite(n) || !Number.isFinite(p) || !Number.isFinite(m)) return;
    if (n < 2 || p < 2 || p > 6 || m < 1 || m > 20 || p * m > n) {
      socket.emit('err', 'Invalid settings'); return;
    }
    let code;
    do { code = randomCode(); } while (rooms.has(code));
    rooms.set(code, {
      game: makeGame(n, p, m),
      hostSocketId: socket.id,
      connectedPlayers: new Set(),
      lastActivity: Date.now(),
    });
    socket.data = { role: 'host', code };
    socket.join(`h:${code}`);
    socket.emit('created', { code, p, n, m });
  });

  // ── Player: join room ──────────────────────────────────────────
  socket.on('player_join', ({ code, pid }) => {
    const room = rooms.get(code);
    if (!room) { socket.emit('err', 'Room not found'); return; }
    pid = parseInt(pid);
    const player = room.game.players.find(x => x.id === pid);
    if (!player) { socket.emit('err', 'Player not found'); return; }

    player.connected = true;
    room.connectedPlayers.add(pid);
    room.lastActivity = Date.now();
    socket.data = { role: 'player', code, pid };
    socket.join(`r:${code}`);

    // Send this player their private state
    socket.emit('joined', {
      pid,
      p:          room.game.p,
      numbers:    player.numbers,
      played:     player.played,
      phase:      room.game.phase,
      lastPlayed: room.game.lastPlayed,
      count:      room.game.count,
      total:      room.game.p * room.game.m,
    });

    // Notify host
    io.to(`h:${code}`).emit('pconn', {
      pid,
      connected: room.connectedPlayers.size,
      total:     room.game.p,
    });
  });

  // ── Host: start game ───────────────────────────────────────────
  socket.on('host_start', () => {
    const { code } = socket.data || {};
    if (!code) return;
    const room = rooms.get(code);
    if (!room || room.game.phase !== 'waiting') return;
    room.game.phase = 'playing';
    room.lastActivity = Date.now();
    io.to(`r:${code}`).emit('game_started');
    socket.emit('game_started');
  });

  // ── Player: press PLAY ─────────────────────────────────────────
  socket.on('play', () => {
    const { code, pid } = socket.data || {};
    if (!code || !pid) return;
    const room = rooms.get(code);
    if (!room || room.game.phase !== 'playing') return;
    room.lastActivity = Date.now();

    const player = room.game.players.find(x => x.id === pid);
    if (!player || player.played >= player.numbers.length) return;

    const num = player.numbers[player.played];

    if (num > room.game.lastPlayed) {
      // ✅ Correct play
      player.played++;
      room.game.lastPlayed = num;
      room.game.count++;

      const isWon = room.game.count === room.game.p * room.game.m;
      if (isWon) room.game.phase = 'won';

      // Tell this player their updated played index
      socket.emit('my_played', { played: player.played });

      // Broadcast result to all players and host
      const ev = { pid, num, count: room.game.count, total: room.game.p * room.game.m, isWon };
      io.to(`r:${code}`).emit('play_ok', ev);
      io.to(`h:${code}`).emit('play_ok', ev);

    } else {
      // ❌ Wrong play
      room.game.phase = 'failed';
      const ev = { offender: pid, attempted: num, lastPlayed: room.game.lastPlayed };
      io.to(`r:${code}`).emit('play_fail', ev);
      io.to(`h:${code}`).emit('play_fail', ev);

      // Redeal after 3.5 seconds; send each player their private new numbers
      setTimeout(() => {
        if (!rooms.has(code)) return;
        redeal(room);
        // Targeted emit — each player only learns their own new numbers
        for (const [, s] of io.of('/').sockets) {
          if (s.data?.code === code && s.data?.role === 'player') {
            const pl = room.game.players.find(x => x.id === s.data.pid);
            if (pl) {
              s.emit('redealt', {
                numbers:    pl.numbers,
                played:     0,
                lastPlayed: 0,
                count:      0,
                total:      room.game.p * room.game.m,
              });
            }
          }
        }
        io.to(`h:${code}`).emit('redealt', { count: 0, lastPlayed: 0, total: room.game.p * room.game.m });
      }, 3500);
    }
  });

  // ── Host: force restart ────────────────────────────────────────
  socket.on('host_restart', () => {
    const { code } = socket.data || {};
    if (!code) return;
    const room = rooms.get(code);
    if (!room) return;
    room.game.phase = 'failed'; // so the redeal logic below works
    redeal(room);
    for (const [, s] of io.of('/').sockets) {
      if (s.data?.code === code && s.data?.role === 'player') {
        const pl = room.game.players.find(x => x.id === s.data.pid);
        if (pl) {
          s.emit('redealt', {
            numbers: pl.numbers, played: 0, lastPlayed: 0,
            count: 0, total: room.game.p * room.game.m,
          });
        }
      }
    }
    io.to(`h:${code}`).emit('redealt', { count: 0, lastPlayed: 0, total: room.game.p * room.game.m });
  });

  // ── Disconnect ─────────────────────────────────────────────────
  socket.on('disconnect', () => {
    const { role, code, pid } = socket.data || {};
    if (!code) return;
    const room = rooms.get(code);
    if (!room) return;
    if (role === 'player' && pid) {
      const player = room.game.players.find(x => x.id === pid);
      if (player) player.connected = false;
      room.connectedPlayers.delete(pid);
      io.to(`h:${code}`).emit('pconn', {
        pid,
        connected: room.connectedPlayers.size,
        total:     room.game.p,
      });
    }
  });
});

const PORT = process.env.PORT || 3000;
httpServer.listen(PORT, () => console.log(`NumOrder running on http://localhost:${PORT}`));
