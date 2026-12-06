# Put the auction on the public internet (always on)

Yes — friends can use it from anywhere. Pick one approach:

## Recommended (always online, even if your Mac is off)

### Option A — Render (easiest)

1. Create a free account: https://render.com  
2. Push this folder to GitHub (or connect the repo).  
3. Render → **New** → **Blueprint** → select this repo (`render.yaml`).  
4. After deploy you get a URL like `https://cricket-auction.onrender.com`  
5. Open `/login` → admin `viswesh@ask.local` / `AskCaptain1`  
6. Go to `/access` → add friends by email as **viewer** or **writer**

> Free tier may sleep after idle time; first load can take ~30s. For auction day, open the site once before you start, or use a paid starter plan / Fly.io below.

### Option B — Fly.io (best for always-on + SQLite)

```bash
# Install: https://fly.io/docs/hands-on/install-flyctl/
fly auth login
cd _cricket_action_app
fly launch --config fly.toml --no-deploy
fly volumes create auction_data --size 1 --region sin
fly secrets set AUCTION_SECRET="$(openssl rand -hex 32)" FORCE_HTTPS=1
fly deploy
fly apps open
```

You get a stable public HTTPS URL. Machine stays up (`min_machines_running = 1`).

---

## Not recommended for “always”

| Method | Works from anywhere? | Always on? | Notes |
|--------|----------------------|------------|-------|
| Your Mac + `./service.sh` | Only same Wi‑Fi | No | Mac must stay awake |
| Home public IP + port forward | Yes | Only if Mac/router stay on | Security risk, ISP blocks |
| Cloudflare Tunnel / ngrok from Mac | Yes | Only while Mac is on | Good for a few hours |
| **Render / Fly cloud** | **Yes** | **Yes** | **Best practice** |

---

## After it’s public

1. Share `https://YOUR-APP-URL/login`  
2. Add each friend under **Access** (email + viewer/writer)  
3. Change the bootstrap admin password  
4. Set a strong `AUCTION_SECRET` in the host’s environment

Login / roles already work the same on localhost and in the cloud.
