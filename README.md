# NumOrder — Collaborative Number Sorting Game

A real-time multiplayer game where players each get their own URL and see only their own numbers.

## How to Play

1. **Host** opens `kikisq.com`, clicks **Create Game**, sets the number range / player count / numbers per player, and clicks **Create Room**.
2. The host sees a unique 5-character room code and a **shareable link for each player**, e.g. `kikisq.com/play/XK7P2/1`.
3. Each player opens their own link on their own phone — they see only their sorted numbers.
4. The host clicks **Start Game**.
5. Players must press **PLAY** in the correct global ascending order. The player with the globally lowest remaining number goes first.
6. One wrong press → everyone sees a 3-second countdown → game redeals (new numbers) and restarts.
7. All numbers played in order → 🎉 **You Did It!**

---

## Deploy to kikisq.com

### Option A — Render (recommended, free tier)

1. Push this repo to GitHub.
2. Go to [render.com](https://render.com) → **New → Web Service**.
3. Connect your GitHub repo.
4. Set:
   - **Runtime**: Node
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
5. After deploy, Render gives you a URL like `numorder.onrender.com`.
6. In your domain registrar (wherever you manage `kikisq.com`), add:
   - **CNAME** `@` → `numorder.onrender.com`  *(or use the Render custom domain panel)*
7. In Render → Settings → Custom Domains → add `kikisq.com`.
8. Done — Render handles HTTPS automatically.

### Option B — Railway

1. Push to GitHub.
2. Go to [railway.app](https://railway.app) → **New Project → Deploy from GitHub**.
3. Select this repo. Railway auto-detects Node.
4. Set environment variable `PORT` (Railway sets this automatically).
5. Add your custom domain `kikisq.com` in the Railway settings panel.
6. Add a CNAME record in your DNS pointing `kikisq.com` to the Railway domain.

### Option C — VPS (DigitalOcean, Linode, etc.)

```bash
# On your server:
git clone <your-repo>
cd SortNumbersCollabGame
npm install
npm install -g pm2

# Start with PM2 (keeps it alive after reboots)
pm2 start server.js --name numorder
pm2 save && pm2 startup
```

Then set up nginx as a reverse proxy:

```nginx
server {
    server_name kikisq.com www.kikisq.com;

    location / {
        proxy_pass         http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header   Upgrade $http_upgrade;
        proxy_set_header   Connection "upgrade";   # required for Socket.io
        proxy_set_header   Host $host;
        proxy_cache_bypass $http_upgrade;
    }
}
```

Get HTTPS via Certbot:
```bash
sudo certbot --nginx -d kikisq.com -d www.kikisq.com
```

---

## Local Development

```bash
npm install
npm run dev     # uses nodemon for auto-reload
# Open http://localhost:3000
```

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT`   | `3000`  | Port the server listens on |

---

## Architecture

```
browser                    Node.js server (server.js)
  │                              │
  │── host_create {n,p,m} ──────▶ creates room, returns code
  │◀─ created {code, p} ─────────│
  │                              │
  │── player_join {code,pid} ───▶ joins room socket channel
  │◀─ joined {numbers, phase…} ──│  (only this player's numbers)
  │                              │
  │── host_start ───────────────▶ sets phase=playing
  │◀─ game_started ──────────────│  (broadcast to all)
  │                              │
  │── play ─────────────────────▶ validates order
  │◀─ play_ok / play_fail ────────│  (broadcast to all)
  │◀─ my_played {played} ─────────│  (only to this player)
  │                              │
  │◀─ redealt {numbers…} ─────────│  (personalized per player after fail)
```

Rooms are cleaned up after 2 hours of inactivity.
