# Cricket Live Action App

Live cricket auction for **Northern Knights (Mathesh)** vs **Agra Super Kings (Viswesh)**.

Repo: [snshankararaaman-git/Cricket-Live-Action-App](https://github.com/snshankararaaman-git/Cricket-Live-Action-App)

## Features

- **Auction floor** — live bidding, SOLD / UNSOLD, budgets, squad slots, history  
- **ASK Captain Desk** (`/ask`) — Viswesh wishlist, FIGHT / WATCH / PASS advice, NK threat board  
- **Email access control** — viewer / writer / admin by email  
- **Player pool** — seeded from `Auction_202627_Playerlist.pdf`  
- **Team compare** — batting, bowling, balance, budget use  

### Auction rules

| Rule | Value |
|------|-------|
| Captain budget | 30 pts fixed (Mathesh → NK, Viswesh → ASK) |
| Auction budget | 120 pts per team |
| Squad size | 12 players (including captain) |

---

## Quick start (local)

```bash
git clone https://github.com/snshankararaaman-git/Cricket-Live-Action-App.git
cd Cricket-Live-Action-App
python3 -m venv venv
./venv/bin/pip install -r requirements.txt
chmod +x service.sh
./service.sh start
```

| Page | URL |
|------|-----|
| Login | http://127.0.0.1:5050/login |
| Auction | http://127.0.0.1:5050 |
| ASK Desk | http://127.0.0.1:5050/ask |
| Access admin | http://127.0.0.1:5050/access |

```bash
./service.sh status
./service.sh stop
./service.sh restart
```

No need to keep Terminal open after `./service.sh start`.

---

## Login & sharing access

| Role | Can do |
|------|--------|
| **viewer** | Watch auction + ASK desk (read-only) |
| **writer** | Bid, sell, manage players, edit wishlist |
| **admin** | Writer + invite users + reset auction |

**First admin** email defaults to `viswesh@ask.local`.

- Set password with env `AUCTION_ADMIN_PASSWORD`, or leave empty so the server **prints a generated password** on first boot  
- Change it after first login from the Access page

**Add friends:** open `/access` → enter their email → choose viewer or writer → share the temp password shown on screen.

---

## Deploy publicly (Fly.io — recommended free path)

Keeps the site online even when your Mac is off.

```bash
# Install flyctl: https://fly.io/docs/hands-on/install-flyctl/
fly auth login
cd Cricket-Live-Action-App

# One-time setup (app name must match fly.toml)
fly volumes create auction_data --size 1 --region sin -a cricket-live-action-app
fly secrets set AUCTION_SECRET="$(openssl rand -hex 32)" FORCE_HTTPS=1 -a cricket-live-action-app

# Deploy / redeploy after code changes
fly deploy -a cricket-live-action-app

# Debug if site times out
fly status -a cricket-live-action-app
fly logs -a cricket-live-action-app
fly apps open -a cricket-live-action-app
```

Public URL: `https://cricket-live-action-app.fly.dev/login`

**If you see “timeout trying to get your app”:** usually wrong port, missing volume, or app crash. This repo listens on **8080** (Fly standard). Ensure the volume `auction_data` exists, then redeploy and check `fly logs`.

More hosting options (Render, tunnels): see [PUBLIC_HOSTING.md](PUBLIC_HOSTING.md).

---

## Project layout

```
app.py                 Flask API + auction logic
auth_util.py           Email login / roles
seed_players.py        PDF player seed data
serve.py               Waitress production server
service.sh             Background start/stop
templates/             Auction, ASK desk, login, access
static/                CSS + JS
data/access_bootstrap.json
Dockerfile / fly.toml / render.yaml
```

Runtime DB and secrets live under `data/` locally (gitignored) or `$DATA_DIR` in the cloud.

---

## Environment variables

| Variable | Purpose |
|----------|---------|
| `PORT` | HTTP port (default `5050`) |
| `DATA_DIR` | Persistent data folder (cloud volume) |
| `AUCTION_SECRET` | Flask session secret |
| `FORCE_HTTPS` | Secure cookies behind HTTPS (`1`) |
| `BOOTSTRAP_PATH` | Path to admin bootstrap JSON |

---

## Security notes

- Do not commit PATs, `.env`, or `data/secret.key`  
- Revoke any token pasted in chat  
- Change the bootstrap admin password after first login  
- Auction **Reset** clears auction data only — user accounts are kept  
