# Cricket Auction Management

Northern Knights (Mathesh) vs Agra Super Kings (Viswesh)

## Best practice: background service (no Terminal window)

```bash
cd _cricket_action_app
./venv/bin/pip install -r requirements.txt
chmod +x service.sh
./service.sh start      # runs in background
./service.sh status
./service.sh stop
```

Then open:

- Auction: http://127.0.0.1:5050
- ASK Desk: http://127.0.0.1:5050/ask
- Access (admin): http://127.0.0.1:5050/access

## Login roles (by email)

| Role | Can do |
|------|--------|
| **viewer** | Watch auction + ASK desk (read-only) |
| **writer** | Bid, sell, manage players, edit wishlist |
| **admin** | Writer + invite emails + reset auction |

Bootstrap admin (first run) is in `data/access_bootstrap.json`  
Default: `viswesh@ask.local` / `AskCaptain1` — change after login.

Add friends from **Access**: enter their email → choose viewer/writer → share the temp password.

## Share with friends (anywhere, always on)

**Best practice:** host in the cloud (Render or Fly.io) so the site stays up even when your Mac is off.

See **[PUBLIC_HOSTING.md](PUBLIC_HOSTING.md)** for step-by-step public deploy.

Quick local (same Wi‑Fi only):

1. `./service.sh start`  
2. Share LAN URL  
3. Grant emails on `/access`

Auction reset preserves user accounts.
