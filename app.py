"""Cricket Auction Management — Flask backend with full auction logic."""

from __future__ import annotations

import json
import os
import secrets
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

from flask import Flask, jsonify, redirect, render_template, request, url_for
from flask_cors import CORS

from auth_util import (
    can_access_ask,
    can_write,
    current_user,
    hash_password,
    is_admin,
    login_user,
    logout_user,
    make_temp_password,
    normalize_email,
    require_admin,
    require_ask_desk,
    require_login,
    require_writer,
    valid_email,
    verify_password,
)
from seed_players import SEED_PLAYERS, TEAMS

BASE_DIR = Path(__file__).resolve().parent
# Cloud hosts: set DATA_DIR to a persistent volume (e.g. /data)
DATA_DIR = Path(os.environ.get("DATA_DIR", str(BASE_DIR / "data")))
DB_PATH = DATA_DIR / "auction.db"
SECRET_PATH = DATA_DIR / "secret.key"
BOOTSTRAP_PATH = Path(
    os.environ.get("BOOTSTRAP_PATH", str(BASE_DIR / "data" / "access_bootstrap.json"))
)

app = Flask(__name__, static_folder="static", template_folder="templates")
CORS(app, supports_credentials=True)

CAPTAIN_BUDGET = 30.0
AUCTION_BUDGET = 120.0
MAX_PLAYERS = 13
# PaaS platforms inject PORT; local default 5050
PORT = int(os.environ.get("PORT") or os.environ.get("AUCTION_PORT") or "5050")


def _load_secret_key() -> str:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if SECRET_PATH.exists():
        return SECRET_PATH.read_text(encoding="utf-8").strip()
    key = secrets.token_hex(32)
    SECRET_PATH.write_text(key, encoding="utf-8")
    return key


app.secret_key = os.environ.get("AUCTION_SECRET", _load_secret_key())
app.permanent_session_lifetime = timedelta(days=14)

# HTTPS / reverse-proxy friendly cookies when publicly hosted
if os.environ.get("FORCE_HTTPS", "").lower() in ("1", "true", "yes") or os.environ.get(
    "RENDER"
) or os.environ.get("FLY_APP_NAME"):
    app.config.update(
        SESSION_COOKIE_SECURE=True,
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        PREFERRED_URL_SCHEME="https",
    )
    try:
        from werkzeug.middleware.proxy_fix import ProxyFix

        app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)
    except Exception:
        pass


# ---------------------------------------------------------------------------
# Database
# ---------------------------------------------------------------------------

def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = get_db()
    cur = conn.cursor()

    cur.executescript(
        """
        CREATE TABLE IF NOT EXISTS teams (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            short TEXT NOT NULL,
            captain TEXT NOT NULL,
            captain_budget REAL NOT NULL,
            auction_budget REAL NOT NULL,
            spent REAL NOT NULL DEFAULT 0,
            max_players INTEGER NOT NULL,
            color TEXT
        );

        CREATE TABLE IF NOT EXISTS players (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            category TEXT NOT NULL,
            primary_role TEXT,
            secondary_role TEXT,
            bowling_type TEXT,
            bowling_hand TEXT,
            batting_hand TEXT,
            base_price REAL NOT NULL,
            batting REAL NOT NULL DEFAULT 5,
            bowling REAL NOT NULL DEFAULT 5,
            priority INTEGER NOT NULL DEFAULT 5,
            is_captain INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'available',
            team_id TEXT,
            sold_price REAL,
            FOREIGN KEY (team_id) REFERENCES teams(id)
        );

        CREATE TABLE IF NOT EXISTS auction_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ts TEXT NOT NULL,
            event_type TEXT NOT NULL,
            player_id INTEGER,
            player_name TEXT,
            team_id TEXT,
            bid REAL,
            message TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS auction_state (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            current_player_id INTEGER,
            current_bid REAL,
            bidding_team TEXT,
            status TEXT NOT NULL DEFAULT 'idle'
        );

        CREATE TABLE IF NOT EXISTS ask_wishlist (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            player_id INTEGER NOT NULL UNIQUE,
            want_level INTEGER NOT NULL DEFAULT 5,
            tier TEXT NOT NULL DEFAULT 'mid',
            max_bid REAL,
            notes TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY (player_id) REFERENCES players(id)
        );

        CREATE TABLE IF NOT EXISTS spin_wheel_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            label TEXT NOT NULL,
            color TEXT,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('viewer', 'writer', 'admin')),
            active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        );
        """
    )

    team_count = cur.execute("SELECT COUNT(*) FROM teams").fetchone()[0]
    if team_count == 0:
        for t in TEAMS.values():
            cur.execute(
                """
                INSERT INTO teams (id, name, short, captain, captain_budget,
                                   auction_budget, spent, max_players, color)
                VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
                """,
                (
                    t["id"],
                    t["name"],
                    t["short"],
                    t["captain"],
                    t["captain_budget"],
                    t["auction_budget"],
                    t["max_players"],
                    t["color"],
                ),
            )

        for p in SEED_PLAYERS:
            status = "available"
            team_id = None
            sold_price = None
            if p.get("is_captain"):
                status = "sold"
                team_id = p["captain_team"]
                sold_price = CAPTAIN_BUDGET

            cur.execute(
                """
                INSERT INTO players (
                    name, category, primary_role, secondary_role, bowling_type,
                    bowling_hand, batting_hand, base_price, batting, bowling,
                    priority, is_captain, status, team_id, sold_price
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    p["name"],
                    p["category"],
                    p.get("primary_role"),
                    p.get("secondary_role"),
                    p.get("bowling_type"),
                    p.get("bowling_hand"),
                    p.get("batting_hand"),
                    p["base_price"],
                    p["batting"],
                    p["bowling"],
                    p["priority"],
                    1 if p.get("is_captain") else 0,
                    status,
                    team_id,
                    sold_price,
                ),
            )

            if p.get("is_captain"):
                cur.execute(
                    """
                    INSERT INTO auction_history (ts, event_type, player_id, player_name,
                                                 team_id, bid, message)
                    VALUES (?, 'captain', NULL, ?, ?, ?, ?)
                    """,
                    (
                        _now(),
                        p["name"],
                        team_id,
                        CAPTAIN_BUDGET,
                        f"{p['name']} locked as captain of {TEAMS[team_id]['name']} "
                        f"({CAPTAIN_BUDGET:.0f} pts captain budget)",
                    ),
                )

        cur.execute(
            """
            INSERT INTO auction_state (id, current_player_id, current_bid, bidding_team, status)
            VALUES (1, NULL, NULL, NULL, 'idle')
            """
        )

        conn.commit()
    else:
        # Ensure auction_state row exists
        row = cur.execute("SELECT id FROM auction_state WHERE id = 1").fetchone()
        if not row:
            cur.execute(
                "INSERT INTO auction_state (id, status) VALUES (1, 'idle')"
            )
            conn.commit()

    # Migrate older DBs that lack wishlist.tier
    cols = {
        r[1]
        for r in conn.execute("PRAGMA table_info(ask_wishlist)").fetchall()
    }
    if cols and "tier" not in cols:
        conn.execute(
            "ALTER TABLE ask_wishlist ADD COLUMN tier TEXT NOT NULL DEFAULT 'mid'"
        )
        conn.execute(
            """
            UPDATE ask_wishlist SET tier = CASE
              WHEN want_level >= 8 THEN 'high'
              WHEN want_level >= 5 THEN 'mid'
              ELSE 'low'
            END
            """
        )
        conn.commit()

    # Squad size 13 (including captain); keep teams table in sync
    conn.execute("UPDATE teams SET max_players = ?", (MAX_PLAYERS,))
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS spin_wheel_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            label TEXT NOT NULL,
            color TEXT,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )
        """
    )
    conn.commit()

    _ensure_bootstrap_admin(conn)
    conn.close()


def _tier_from_want(want: int) -> str:
    if want >= 8:
        return "high"
    if want >= 5:
        return "mid"
    return "low"


def _want_from_tier(tier: str) -> int:
    return {"high": 9, "mid": 6, "low": 3}.get((tier or "mid").lower(), 6)


def _normalize_tier(tier: str | None, want_level: int | None = None) -> str:
    t = (tier or "").strip().lower()
    if t in ("high", "mid", "low"):
        return t
    if want_level is not None:
        return _tier_from_want(int(want_level))
    return "mid"


def _bid_plan(player: dict, effective_max: float, tier: str, ask: dict) -> dict:
    """Recommended open / sweet / stretch / hard-stop bids for a target."""
    base = float(player.get("base_price") or 0.5)
    quality = (float(player.get("batting") or 0) + float(player.get("bowling") or 0)) / 2
    hard = max(base, float(effective_max))

    if tier == "high":
        sweet = min(hard, round(base + max(1.0, quality * 0.35), 1))
        stretch = hard
        open_bid = base
    elif tier == "mid":
        sweet = min(hard, round(base + max(0.5, quality * 0.2), 1))
        stretch = min(hard, round(sweet + 1.0, 1))
        open_bid = base
    else:
        sweet = min(hard, base)
        stretch = min(hard, round(base + 0.5, 1))
        open_bid = base

    # Don't recommend above avg runway when not high priority
    avg = (
        ask["remaining_budget"] / ask["slots_remaining"]
        if ask.get("slots_remaining")
        else hard
    )
    if tier != "high" and stretch > avg * 1.4:
        stretch = round(min(stretch, avg * 1.4), 1)
        sweet = min(sweet, stretch)

    return {
        "open": round(open_bid, 1),
        "sweet": round(max(open_bid, sweet), 1),
        "stretch": round(max(sweet, stretch), 1),
        "hard_stop": round(hard, 1),
        "avg_slot_budget": round(avg, 2) if ask.get("slots_remaining") else 0,
    }


def _trap_playbook(ask: dict, nk: dict, needs: dict, nk_needs: dict, live_player=None) -> list:
    """How ASK can force NK to overspend / make mistakes."""
    plays = []
    nk_avg = (
        round(nk["remaining_budget"] / nk["slots_remaining"], 2)
        if nk.get("slots_remaining")
        else 0
    )
    ask_avg = (
        round(ask["remaining_budget"] / ask["slots_remaining"], 2)
        if ask.get("slots_remaining")
        else 0
    )

    if nk_needs.get("batting", 0) >= 2:
        plays.append(
            {
                "title": "Batting trap",
                "move": "When a mid batter NK needs comes up, bump 1–2 steps then STOP.",
                "why": "Force NK to pay up for batting depth while you save for HIGH targets.",
            }
        )
    if nk_needs.get("bowling", 0) >= 2:
        plays.append(
            {
                "title": "Bowling trap",
                "move": "Contest a bowler they need with short bumps, then exit under your stretch.",
                "why": "Drain NK bowling budget so later pacers/spinners come cheaper for ASK.",
            }
        )
    if nk_needs.get("allrounder", 0) >= 1.5:
        plays.append(
            {
                "title": "All-rounder squeeze",
                "move": "Let NK fight hard for ARs they panic-buy; only FIGHT your HIGH ARs.",
                "why": "ARs inflate fast — make them overpay while you lock role specialists.",
            }
        )
    if nk.get("remaining_budget", 0) > ask.get("remaining_budget", 0) + 10:
        plays.append(
            {
                "title": "Budget bleed",
                "move": "Avoid ego wars. Win value; make NK spend their surplus on vanity picks.",
                "why": f"NK has more cash left ({nk['remaining_budget']} vs your {ask['remaining_budget']}).",
            }
        )
    elif ask.get("remaining_budget", 0) >= nk.get("remaining_budget", 0):
        plays.append(
            {
                "title": "Cash pressure",
                "move": "You can stretch slightly more than NK on true HIGH targets — use it once, not often.",
                "why": "You hold equal/better runway — punish only must-have names.",
            }
        )

    if nk_avg and ask_avg and nk_avg < 2:
        plays.append(
            {
                "title": "NK is broke per slot",
                "move": "Stop trapping — just buy your HIGH list at sweet price. They can’t chase.",
                "why": f"NK avg/slot ~{nk_avg} pts — competition drops.",
            }
        )

    if live_player:
        cat = live_player.get("category")
        if cat == "Batter" and nk_needs.get("batting", 0) >= 2 and needs.get("batting", 0) < 2:
            plays.insert(
                0,
                {
                    "title": "LIVE trap now",
                    "move": f"Bump {live_player.get('name')} once or twice, then pass — make NK finish the buy.",
                    "why": "You don’t need batting as badly as NK does right now.",
                },
            )
        elif cat == "Bowler" and nk_needs.get("bowling", 0) >= 2 and needs.get("bowling", 0) < 2:
            plays.insert(
                0,
                {
                    "title": "LIVE trap now",
                    "move": f"Short contest on {live_player.get('name')}, exit before stretch — tax NK bowling purse.",
                    "why": "NK bowling gap is bigger than yours.",
                },
            )
        elif needs.get("batting", 0) >= 2 and cat == "Batter":
            plays.insert(
                0,
                {
                    "title": "LIVE focus — your need",
                    "move": "This fills YOUR gap — bid to sweet; stretch only if HIGH tier.",
                    "why": "Don’t trap yourself out of a player you actually need.",
                },
            )

    if not plays:
        plays.append(
            {
                "title": "Stay disciplined",
                "move": "Only FIGHT HIGH tier. Use MID for value. LOW only if under sweet price.",
                "why": "No clear NK panic signal yet — protect runway.",
            }
        )
    return plays[:5]


def _bootstrap_config() -> dict:
    if BOOTSTRAP_PATH.exists():
        try:
            return json.loads(BOOTSTRAP_PATH.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {
        "admin_email": "snshankararaaman@gmail.com",
        "admin_name": "Shankar",
        "admin_password": "",
    }


def _ensure_bootstrap_admin(conn) -> None:
    """Create or update the primary admin from bootstrap / env."""
    cfg = _bootstrap_config()
    email = normalize_email(
        os.environ.get("AUCTION_ADMIN_EMAIL")
        or cfg.get("admin_email")
        or "snshankararaaman@gmail.com"
    )
    name = (
        os.environ.get("AUCTION_ADMIN_NAME")
        or cfg.get("admin_name")
        or "Admin"
    ).strip()
    password = (
        os.environ.get("AUCTION_ADMIN_PASSWORD")
        or (cfg.get("admin_password") or "").strip()
        or ""
    )
    if not valid_email(email):
        return

    existing = conn.execute(
        "SELECT id FROM users WHERE email = ?", (email,)
    ).fetchone()

    if existing:
        if password:
            conn.execute(
                """
                UPDATE users
                SET name = ?, password_hash = ?, role = 'admin', active = 1
                WHERE email = ?
                """,
                (name, hash_password(password), email),
            )
            conn.commit()
            print(f"\n  Bootstrap admin updated: {email}\n")
        return

    if not password:
        password = make_temp_password()
    conn.execute(
        """
        INSERT INTO users (email, name, password_hash, role, active, created_at)
        VALUES (?, ?, ?, 'admin', 1, ?)
        """,
        (email, name, hash_password(password), _now()),
    )
    conn.commit()
    print(f"\n  Bootstrap admin created: {email}")
    print(f"  Password: {password}")
    print("  Change it after login · add friends from Access page\n")


def _now():
    return datetime.now(timezone.utc).isoformat()


def row_to_dict(row):
    if row is None:
        return None
    return dict(row)


def log_event(conn, event_type, message, player_id=None, player_name=None,
              team_id=None, bid=None):
    conn.execute(
        """
        INSERT INTO auction_history (ts, event_type, player_id, player_name,
                                     team_id, bid, message)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (_now(), event_type, player_id, player_name, team_id, bid, message),
    )


# ---------------------------------------------------------------------------
# Team / squad helpers
# ---------------------------------------------------------------------------

def team_stats(conn, team_id: str) -> dict:
    team = row_to_dict(
        conn.execute("SELECT * FROM teams WHERE id = ?", (team_id,)).fetchone()
    )
    players = [
        row_to_dict(r)
        for r in conn.execute(
            "SELECT * FROM players WHERE team_id = ? AND status = 'sold' ORDER BY is_captain DESC, name",
            (team_id,),
        ).fetchall()
    ]

    # Auction spend excludes captain (captain uses fixed captain budget)
    auction_spent = sum(
        (p["sold_price"] or 0) for p in players if not p["is_captain"]
    )
    remaining_budget = AUCTION_BUDGET - auction_spent
    slots_filled = len(players)
    slots_remaining = MAX_PLAYERS - slots_filled

    batters = [p for p in players if p["category"] in ("Batter", "All-rounder")]
    bowlers = [p for p in players if p["category"] in ("Bowler", "All-rounder")]
    allrounders = [p for p in players if p["category"] == "All-rounder"]
    basic = [p for p in players if p["category"] == "Basic"]

    batting_strength = sum(p["batting"] for p in players) if players else 0
    bowling_strength = sum(p["bowling"] for p in players) if players else 0
    avg_batting = batting_strength / len(players) if players else 0
    avg_bowling = bowling_strength / len(players) if players else 0
    overall = (batting_strength + bowling_strength) / 2 if players else 0

    return {
        **team,
        "players": players,
        "auction_spent": round(auction_spent, 2),
        "remaining_budget": round(remaining_budget, 2),
        "slots_filled": slots_filled,
        "slots_remaining": slots_remaining,
        "batter_count": len(batters),
        "bowler_count": len(bowlers),
        "allrounder_count": len(allrounders),
        "basic_count": len(basic),
        "batting_strength": round(batting_strength, 1),
        "bowling_strength": round(bowling_strength, 1),
        "avg_batting": round(avg_batting, 2),
        "avg_bowling": round(avg_bowling, 2),
        "overall_strength": round(overall, 1),
        "budget_utilization": round((auction_spent / AUCTION_BUDGET) * 100, 1),
        "balance_score": _balance_score(players),
    }


def _balance_score(players: list) -> float:
    if not players:
        return 0.0
    cats = {"Batter": 0, "Bowler": 0, "All-rounder": 0, "Basic": 0}
    for p in players:
        cats[p["category"]] = cats.get(p["category"], 0) + 1
    # Ideal-ish XI: ~4 bat, 4 bowl, 3 AR, rest basic — scale to squad size
    n = len(players)
    ideal_bat = max(1, round(n * 0.35))
    ideal_bowl = max(1, round(n * 0.35))
    ideal_ar = max(1, round(n * 0.25))
    bat_like = cats["Batter"] + cats["All-rounder"] * 0.5
    bowl_like = cats["Bowler"] + cats["All-rounder"] * 0.5
    score = 100
    score -= abs(bat_like - ideal_bat) * 8
    score -= abs(bowl_like - ideal_bowl) * 8
    score -= abs(cats["All-rounder"] - ideal_ar) * 5
    return round(max(0, min(100, score)), 1)


def squad_needs(stats: dict) -> dict:
    """Identify what the team still needs."""
    needs = {
        "batting": 0.0,
        "bowling": 0.0,
        "allrounder": 0.0,
        "budget_pressure": 0.0,
    }
    slots = stats["slots_remaining"]
    if slots <= 0:
        return needs

    # Prefer filling weak areas
    if stats["batter_count"] < 4:
        needs["batting"] += (4 - stats["batter_count"]) * 2.0
    if stats["bowler_count"] < 4:
        needs["bowling"] += (4 - stats["bowler_count"]) * 2.0
    if stats["allrounder_count"] < 2:
        needs["allrounder"] += (2 - stats["allrounder_count"]) * 2.5

    # If batting strength lags bowling
    if stats["batting_strength"] < stats["bowling_strength"] - 5:
        needs["batting"] += 1.5
    if stats["bowling_strength"] < stats["batting_strength"] - 5:
        needs["bowling"] += 1.5

    remaining = stats["remaining_budget"]
    if slots > 0:
        avg_left = remaining / slots
        if avg_left < 2:
            needs["budget_pressure"] = 3.0
        elif avg_left < 4:
            needs["budget_pressure"] = 1.5

    return needs


# ---------------------------------------------------------------------------
# Recommendation engine
# ---------------------------------------------------------------------------

def recommend_players(conn, team_id: str, limit: int = 5) -> list:
    stats = team_stats(conn, team_id)
    opp_id = "ask" if team_id == "nk" else "nk"
    opp = team_stats(conn, opp_id)
    needs = squad_needs(stats)

    if stats["slots_remaining"] <= 0:
        return []

    available = [
        row_to_dict(r)
        for r in conn.execute(
            "SELECT * FROM players WHERE status = 'available' ORDER BY priority DESC"
        ).fetchall()
    ]

    scored = []
    for p in available:
        if p["base_price"] > stats["remaining_budget"]:
            continue

        # Leave enough budget for remaining slots after this purchase
        slots_after = stats["slots_remaining"] - 1
        leftover = stats["remaining_budget"] - p["base_price"]
        if slots_after > 0 and leftover < slots_after * 0.5:
            # Too expensive relative to remaining slots — penalize heavily
            affordability = 0.2
        else:
            affordability = 1.0
            if p["base_price"] <= leftover / max(1, slots_after + 1):
                affordability = 1.15

        # Role fit
        role_score = 0.0
        cat = p["category"]
        if cat == "Batter":
            role_score = needs["batting"] * p["batting"] / 10
        elif cat == "Bowler":
            role_score = needs["bowling"] * p["bowling"] / 10
        elif cat == "All-rounder":
            role_score = (
                needs["allrounder"] * ((p["batting"] + p["bowling"]) / 20)
                + needs["batting"] * 0.3
                + needs["bowling"] * 0.3
            )
        else:
            role_score = 1.0 + (needs["budget_pressure"] * 0.5)

        # Quality
        quality = (p["batting"] + p["bowling"]) / 2
        if cat == "All-rounder":
            quality = (p["batting"] + p["bowling"]) / 2 + 0.5  # slight AR bonus
        priority_boost = p["priority"] / 10

        # Opponent contrast — if opponent is strong in batting, prefer bowling picks
        contrast = 0.0
        if opp["batting_strength"] > opp["bowling_strength"] + 3 and cat in (
            "Bowler",
            "All-rounder",
        ):
            contrast = 0.8
        if opp["bowling_strength"] > opp["batting_strength"] + 3 and cat in (
            "Batter",
            "All-rounder",
        ):
            contrast = 0.8

        # Value for money
        value = quality / max(p["base_price"], 0.5)

        total = (
            role_score * 3.0
            + quality * 1.5
            + priority_boost * 2.0
            + contrast
            + value * 0.8
        ) * affordability

        reasons = []
        if cat == "Batter" and needs["batting"] > 0:
            reasons.append("Fills batting depth")
        if cat == "Bowler" and needs["bowling"] > 0:
            reasons.append("Strengthens bowling attack")
        if cat == "All-rounder":
            reasons.append("Adds dual batting & bowling value")
        if affordability > 1:
            reasons.append("Fits remaining budget plan")
        if contrast > 0:
            reasons.append("Counters opponent composition")
        if value >= 4:
            reasons.append("Strong value for base price")
        if not reasons:
            reasons.append("Solid available option")

        scored.append(
            {
                "player": p,
                "score": round(total, 2),
                "reasons": reasons,
                "affordable": True,
                "suggested_max_bid": _suggested_max_bid(
                    p, stats["remaining_budget"], stats["slots_remaining"]
                ),
            }
        )

    scored.sort(key=lambda x: x["score"], reverse=True)
    return scored[:limit]


def _suggested_max_bid(player, remaining_budget, slots_remaining) -> float:
    base = player["base_price"]
    quality = (player["batting"] + player["bowling"]) / 2
    hard_cap = float(remaining_budget or 0)
    soft = base + (quality / 10) * max(1, base) * 1.5
    return round(max(base, min(hard_cap, soft)), 1)


# ---------------------------------------------------------------------------
# API — State
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# Auth gate
# ---------------------------------------------------------------------------

PUBLIC_ENDPOINTS = frozenset({"login", "api_login", "static", "health"})
# Admin-only writes (Sold/Unsold/Undo/users/reset). Bidding is writer+admin.
ADMIN_WRITE_ENDPOINTS = frozenset(
    {
        "api_reset",
        "api_users_create",
        "api_users_update",
        "api_users_delete",
        "api_mark_sold",
        "api_mark_unsold",
        "api_cancel_auction",
        "api_undo_result",
    }
)


@app.before_request
def access_gate():
    if request.endpoint in PUBLIC_ENDPOINTS or (
        request.endpoint and request.endpoint.startswith("static")
    ):
        return None

    user = current_user()
    if not user:
        if request.path.startswith("/api/"):
            return jsonify({"error": "Login required", "code": "auth_required"}), 401
        return redirect(url_for("login", next=request.path))

    # ASK Desk page + APIs: only snshankararaaman@gmail.com
    if request.path == "/ask" or request.path.startswith("/api/ask"):
        if not can_access_ask(user):
            if request.path.startswith("/api/"):
                return jsonify(
                    {
                        "error": "ASK Desk is private to the ASK captain account",
                        "code": "forbidden",
                    }
                ), 403
            return redirect(url_for("index"))

    # Writes: auction + user admin = admin; other API writes = writer/admin
    if request.method in ("POST", "PUT", "PATCH", "DELETE"):
        if request.endpoint == "api_logout":
            return None
        if request.endpoint in ADMIN_WRITE_ENDPOINTS:
            if not is_admin(user):
                return jsonify(
                    {
                        "error": "Admin only — Sold / Unsold / Undo / Access are admin actions",
                        "code": "forbidden",
                    }
                ), 403
            return None
        if request.path.startswith("/api/") and not can_write(user):
            return jsonify(
                {
                    "error": "Viewer access only — ask an admin for writer role",
                    "code": "forbidden",
                }
            ), 403
    return None


@app.route("/health")
def health():
    return jsonify({"ok": True, "service": "cricket-auction"})


@app.route("/login", methods=["GET"])
def login():
    if current_user():
        return redirect(request.args.get("next") or url_for("index"))
    return render_template("login.html")


@app.route("/access")
@require_admin
def access_page():
    return render_template("access.html")


@app.route("/")
@require_login
def index():
    return render_template("index.html")


@app.route("/ask")
@require_ask_desk
def ask_desk():
    """Agra Super Kings captain strategy cockpit — private account only."""
    return render_template("ask.html")


@app.route("/api/me")
def api_me():
    user = current_user()
    if not user:
        return jsonify({"authenticated": False}), 401
    return jsonify(
        {
            "authenticated": True,
            "user": user,
            "can_write": can_write(user),
            "is_admin": is_admin(user),
            "can_access_ask": can_access_ask(user),
        }
    )


@app.route("/api/login", methods=["POST"])
def api_login():
    data = request.get_json(force=True) or {}
    email = normalize_email(data.get("email", ""))
    password = data.get("password") or ""
    if not valid_email(email):
        return jsonify({"error": "Enter a valid email"}), 400

    conn = get_db()
    row = conn.execute(
        "SELECT * FROM users WHERE email = ? AND active = 1", (email,)
    ).fetchone()
    conn.close()
    if not row or not verify_password(row["password_hash"], password):
        return jsonify({"error": "Invalid email or password"}), 401

    login_user(row)
    user_payload = {
        "id": row["id"],
        "email": row["email"],
        "name": row["name"],
        "role": row["role"],
    }
    return jsonify(
        {
            "ok": True,
            "user": user_payload,
            "can_write": row["role"] in ("writer", "admin"),
            "is_admin": row["role"] == "admin",
            "can_access_ask": can_access_ask(user_payload),
        }
    )


@app.route("/api/logout", methods=["POST"])
def api_logout():
    logout_user()
    return jsonify({"ok": True})


@app.route("/api/users", methods=["GET"])
@require_admin
def api_users_list():
    conn = get_db()
    rows = [
        row_to_dict(r)
        for r in conn.execute(
            "SELECT id, email, name, role, active, created_at FROM users ORDER BY role, email"
        ).fetchall()
    ]
    conn.close()
    for r in rows:
        r.pop("password_hash", None)
    return jsonify(rows)


@app.route("/api/users", methods=["POST"])
@require_admin
def api_users_create():
    data = request.get_json(force=True) or {}
    email = normalize_email(data.get("email", ""))
    name = (data.get("name") or "").strip() or email.split("@")[0]
    role = (data.get("role") or "viewer").strip().lower()
    password = data.get("password") or make_temp_password()

    if not valid_email(email):
        return jsonify({"error": "Valid email required"}), 400
    if role not in ("viewer", "writer", "admin"):
        return jsonify({"error": "Role must be viewer, writer, or admin"}), 400
    if len(password) < 6:
        return jsonify({"error": "Password must be at least 6 characters"}), 400

    conn = get_db()
    try:
        cur = conn.execute(
            """
            INSERT INTO users (email, name, password_hash, role, active, created_at)
            VALUES (?, ?, ?, ?, 1, ?)
            """,
            (email, name, hash_password(password), role, _now()),
        )
        conn.commit()
        uid = cur.lastrowid
    except sqlite3.IntegrityError:
        conn.close()
        return jsonify({"error": "Email already has access"}), 409

    user = row_to_dict(
        conn.execute(
            "SELECT id, email, name, role, active, created_at FROM users WHERE id = ?",
            (uid,),
        ).fetchone()
    )
    conn.close()
    return jsonify({"user": user, "temp_password": password}), 201


@app.route("/api/users/<int:user_id>", methods=["PUT"])
@require_admin
def api_users_update(user_id):
    data = request.get_json(force=True) or {}
    conn = get_db()
    row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    if not row:
        conn.close()
        return jsonify({"error": "User not found"}), 404

    me = current_user()
    fields = []
    values = []

    if "name" in data and data["name"]:
        fields.append("name = ?")
        values.append(str(data["name"]).strip())
    if "role" in data:
        role = str(data["role"]).strip().lower()
        if role not in ("viewer", "writer", "admin"):
            conn.close()
            return jsonify({"error": "Invalid role"}), 400
        if row["id"] == me["id"] and role != "admin":
            conn.close()
            return jsonify({"error": "Cannot demote your own admin account"}), 400
        fields.append("role = ?")
        values.append(role)
    if "active" in data:
        active = 1 if data["active"] else 0
        if row["id"] == me["id"] and not active:
            conn.close()
            return jsonify({"error": "Cannot deactivate yourself"}), 400
        fields.append("active = ?")
        values.append(active)
    if data.get("password"):
        if len(str(data["password"])) < 6:
            conn.close()
            return jsonify({"error": "Password must be at least 6 characters"}), 400
        fields.append("password_hash = ?")
        values.append(hash_password(str(data["password"])))

    if not fields:
        conn.close()
        return jsonify({"error": "No changes"}), 400

    values.append(user_id)
    conn.execute(f"UPDATE users SET {', '.join(fields)} WHERE id = ?", values)
    conn.commit()
    updated = row_to_dict(
        conn.execute(
            "SELECT id, email, name, role, active, created_at FROM users WHERE id = ?",
            (user_id,),
        ).fetchone()
    )
    conn.close()
    return jsonify(updated)


@app.route("/api/users/<int:user_id>", methods=["DELETE"])
@require_admin
def api_users_delete(user_id):
    me = current_user()
    if me and me["id"] == user_id:
        return jsonify({"error": "Cannot delete yourself"}), 400
    conn = get_db()
    conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
    conn.commit()
    conn.close()
    return jsonify({"ok": True})


@app.route("/api/state")
def api_state():
    conn = get_db()
    nk = team_stats(conn, "nk")
    ask = team_stats(conn, "ask")
    auction = row_to_dict(
        conn.execute("SELECT * FROM auction_state WHERE id = 1").fetchone()
    )
    current_player = None
    if auction and auction.get("current_player_id"):
        current_player = row_to_dict(
            conn.execute(
                "SELECT * FROM players WHERE id = ?",
                (auction["current_player_id"],),
            ).fetchone()
        )

    history = [
        row_to_dict(r)
        for r in conn.execute(
            "SELECT * FROM auction_history ORDER BY id DESC LIMIT 40"
        ).fetchall()
    ]
    available_count = conn.execute(
        "SELECT COUNT(*) FROM players WHERE status = 'available'"
    ).fetchone()[0]
    sold_count = conn.execute(
        "SELECT COUNT(*) FROM players WHERE status = 'sold'"
    ).fetchone()[0]
    unsold_count = conn.execute(
        "SELECT COUNT(*) FROM players WHERE status = 'unsold'"
    ).fetchone()[0]
    conn.close()

    return jsonify(
        {
            "teams": {"nk": nk, "ask": ask},
            "auction": auction,
            "current_player": current_player,
            "history": history,
            "counts": {
                "available": available_count,
                "sold": sold_count,
                "unsold": unsold_count,
                "total": available_count + sold_count + unsold_count,
            },
            "rules": {
                "captain_budget": CAPTAIN_BUDGET,
                "auction_budget": AUCTION_BUDGET,
                "max_players": MAX_PLAYERS,
            },
        }
    )


# ---------------------------------------------------------------------------
# API — Players
# ---------------------------------------------------------------------------

@app.route("/api/players")
def api_players():
    status = request.args.get("status")
    conn = get_db()
    if status:
        rows = conn.execute(
            "SELECT * FROM players WHERE status = ? ORDER BY priority DESC, name",
            (status,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM players ORDER BY is_captain DESC, priority DESC, name"
        ).fetchall()
    players = [row_to_dict(r) for r in rows]
    conn.close()
    return jsonify(players)


@app.route("/api/players", methods=["POST"])
def api_add_player():
    data = request.get_json(force=True)
    required = ["name", "category", "base_price"]
    for key in required:
        if key not in data or data[key] in (None, ""):
            return jsonify({"error": f"Missing field: {key}"}), 400

    conn = get_db()
    try:
        cur = conn.execute(
            """
            INSERT INTO players (
                name, category, primary_role, secondary_role, bowling_type,
                bowling_hand, batting_hand, base_price, batting, bowling,
                priority, is_captain, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'available')
            """,
            (
                data["name"].strip(),
                data["category"],
                data.get("primary_role") or data["category"],
                data.get("secondary_role"),
                data.get("bowling_type"),
                data.get("bowling_hand"),
                data.get("batting_hand"),
                float(data["base_price"]),
                float(data.get("batting", 5)),
                float(data.get("bowling", 5)),
                int(data.get("priority", 5)),
            ),
        )
        pid = cur.lastrowid
        log_event(
            conn,
            "player_added",
            f"Player {data['name']} added to pool (base {data['base_price']} pts)",
            player_id=pid,
            player_name=data["name"],
        )
        conn.commit()
        player = row_to_dict(
            conn.execute("SELECT * FROM players WHERE id = ?", (pid,)).fetchone()
        )
        conn.close()
        return jsonify(player), 201
    except sqlite3.IntegrityError:
        conn.close()
        return jsonify({"error": "Player name already exists"}), 409


@app.route("/api/players/<int:player_id>", methods=["PUT"])
def api_update_player(player_id):
    data = request.get_json(force=True)
    conn = get_db()
    player = row_to_dict(
        conn.execute("SELECT * FROM players WHERE id = ?", (player_id,)).fetchone()
    )
    if not player:
        conn.close()
        return jsonify({"error": "Player not found"}), 404
    if player["is_captain"]:
        # Allow rating edits but not status/team changes via this endpoint
        pass

    fields = [
        "name",
        "category",
        "primary_role",
        "secondary_role",
        "bowling_type",
        "bowling_hand",
        "batting_hand",
        "base_price",
        "batting",
        "bowling",
        "priority",
    ]
    updates = []
    values = []
    for f in fields:
        if f in data:
            updates.append(f"{f} = ?")
            val = data[f]
            if f in ("base_price", "batting", "bowling"):
                val = float(val)
            elif f == "priority":
                val = int(val)
            values.append(val)

    if not updates:
        conn.close()
        return jsonify({"error": "No fields to update"}), 400

    values.append(player_id)
    conn.execute(
        f"UPDATE players SET {', '.join(updates)} WHERE id = ?", values
    )
    log_event(
        conn,
        "player_updated",
        f"Player {data.get('name', player['name'])} updated",
        player_id=player_id,
        player_name=data.get("name", player["name"]),
    )
    conn.commit()
    updated = row_to_dict(
        conn.execute("SELECT * FROM players WHERE id = ?", (player_id,)).fetchone()
    )
    conn.close()
    return jsonify(updated)


@app.route("/api/players/import", methods=["POST"])
def api_import_players():
    """Import list of players JSON: [{name, category, base_price, ...}]"""
    data = request.get_json(force=True)
    players = data if isinstance(data, list) else data.get("players", [])
    if not players:
        return jsonify({"error": "No players provided"}), 400

    conn = get_db()
    added = 0
    skipped = 0
    for p in players:
        if not p.get("name"):
            skipped += 1
            continue
        try:
            conn.execute(
                """
                INSERT INTO players (
                    name, category, primary_role, secondary_role, bowling_type,
                    bowling_hand, batting_hand, base_price, batting, bowling,
                    priority, is_captain, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'available')
                """,
                (
                    p["name"].strip(),
                    p.get("category", "Basic"),
                    p.get("primary_role") or p.get("category", "Basic"),
                    p.get("secondary_role"),
                    p.get("bowling_type"),
                    p.get("bowling_hand"),
                    p.get("batting_hand"),
                    float(p.get("base_price", 1)),
                    float(p.get("batting", 5)),
                    float(p.get("bowling", 5)),
                    int(p.get("priority", 5)),
                ),
            )
            added += 1
        except sqlite3.IntegrityError:
            skipped += 1

    log_event(conn, "import", f"Imported {added} players ({skipped} skipped)")
    conn.commit()
    conn.close()
    return jsonify({"added": added, "skipped": skipped})


# ---------------------------------------------------------------------------
# API — Auction actions
# ---------------------------------------------------------------------------

@app.route("/api/auction/select", methods=["POST"])
@require_writer
def api_select_player():
    data = request.get_json(force=True)
    player_id = data.get("player_id")
    conn = get_db()
    player = row_to_dict(
        conn.execute("SELECT * FROM players WHERE id = ?", (player_id,)).fetchone()
    )
    if not player:
        conn.close()
        return jsonify({"error": "Player not found"}), 404
    if player["status"] != "available":
        conn.close()
        return jsonify({"error": f"Player is {player['status']}"}), 400
    if player["is_captain"]:
        conn.close()
        return jsonify({"error": "Captains are already assigned"}), 400

    conn.execute(
        """
        UPDATE auction_state SET current_player_id = ?, current_bid = ?,
               bidding_team = NULL, status = 'live' WHERE id = 1
        """,
        (player_id, player["base_price"]),
    )
    log_event(
        conn,
        "select",
        f"{player['name']} up for auction — base price {player['base_price']} pts",
        player_id=player_id,
        player_name=player["name"],
        bid=player["base_price"],
    )
    conn.commit()
    conn.close()
    return jsonify({"ok": True})


@app.route("/api/auction/bid", methods=["POST"])
@require_writer
def api_place_bid():
    data = request.get_json(force=True)
    team_id = data.get("team_id")
    bid = float(data.get("bid", 0))

    if team_id not in TEAMS:
        return jsonify({"error": "Invalid team"}), 400

    conn = get_db()
    auction = row_to_dict(
        conn.execute("SELECT * FROM auction_state WHERE id = 1").fetchone()
    )
    if not auction or auction["status"] != "live" or not auction["current_player_id"]:
        conn.close()
        return jsonify({"error": "No live auction"}), 400

    player = row_to_dict(
        conn.execute(
            "SELECT * FROM players WHERE id = ?", (auction["current_player_id"],)
        ).fetchone()
    )
    stats = team_stats(conn, team_id)

    if stats["slots_remaining"] <= 0:
        conn.close()
        return jsonify(
            {"error": f"{stats['name']} squad is full ({MAX_PLAYERS}/{MAX_PLAYERS})"}
        ), 400

    if bid > stats["remaining_budget"]:
        conn.close()
        return jsonify(
            {
                "error": (
                    f"{stats['name']} only has {stats['remaining_budget']} pts left"
                )
            }
        ), 400

    current_bid = auction["current_bid"] or player["base_price"]
    if bid < player["base_price"]:
        conn.close()
        return jsonify(
            {"error": f"Bid must be at least base price ({player['base_price']} pts)"}
        ), 400

    if auction["bidding_team"] and bid <= current_bid:
        conn.close()
        return jsonify(
            {"error": f"Bid must exceed current bid of {current_bid} pts"}
        ), 400

    if not auction["bidding_team"] and bid < current_bid:
        conn.close()
        return jsonify(
            {"error": f"Bid must be at least {current_bid} pts"}
        ), 400

    # Teams may bid up to their full remaining budget (no slot reserve)

    conn.execute(
        """
        UPDATE auction_state SET current_bid = ?, bidding_team = ? WHERE id = 1
        """,
        (bid, team_id),
    )
    log_event(
        conn,
        "bid",
        f"{stats['name']} bids {bid} pts for {player['name']}",
        player_id=player["id"],
        player_name=player["name"],
        team_id=team_id,
        bid=bid,
    )
    conn.commit()
    conn.close()
    return jsonify({"ok": True, "bid": bid, "team_id": team_id})


def _bid_step(amount: float) -> float:
    """League bid increments: <5 → 0.2, <10 → 0.5, ≥10 → 1."""
    a = float(amount or 0)
    if a < 5:
        return 0.2
    if a < 10:
        return 0.5
    return 1.0


@app.route("/api/auction/undo-bid", methods=["POST"])
@require_writer
def api_undo_bid():
    """Undo the last bid on the live player (writers + admin)."""
    conn = get_db()
    auction = row_to_dict(
        conn.execute("SELECT * FROM auction_state WHERE id = 1").fetchone()
    )
    if not auction or auction["status"] != "live" or not auction["current_player_id"]:
        conn.close()
        return jsonify({"error": "No live auction"}), 400
    if not auction.get("bidding_team"):
        conn.close()
        return jsonify({"error": "No bid to undo — still at base price"}), 400

    player_id = auction["current_player_id"]
    player = row_to_dict(
        conn.execute("SELECT * FROM players WHERE id = ?", (player_id,)).fetchone()
    )
    bids = conn.execute(
        """
        SELECT id, bid, team_id, message FROM auction_history
        WHERE event_type = 'bid' AND player_id = ?
        ORDER BY id DESC
        LIMIT 2
        """,
        (player_id,),
    ).fetchall()
    if not bids:
        conn.close()
        return jsonify({"error": "No bid history to undo"}), 400

    last = bids[0]
    # Remove the undone bid from history so repeated undo steps back correctly
    conn.execute("DELETE FROM auction_history WHERE id = ?", (last["id"],))

    prev_team = None
    if len(bids) >= 2 and bids[1]["bid"] is not None:
        prev_bid = float(bids[1]["bid"])
        prev_team = bids[1]["team_id"]
        conn.execute(
            """
            UPDATE auction_state SET current_bid = ?, bidding_team = ? WHERE id = 1
            """,
            (prev_bid, prev_team),
        )
        msg = (
            f"UNDO BID — {player['name']} back to {prev_bid} pts "
            f"({TEAMS.get(prev_team, {}).get('name', prev_team or '—')})"
        )
    else:
        prev_bid = float(player["base_price"])
        conn.execute(
            """
            UPDATE auction_state
            SET current_bid = ?, bidding_team = NULL WHERE id = 1
            """,
            (prev_bid,),
        )
        msg = f"UNDO BID — {player['name']} reset to base {prev_bid} pts"

    log_event(
        conn,
        "undo_bid",
        msg,
        player_id=player_id,
        player_name=player["name"],
        team_id=last["team_id"],
        bid=last["bid"],
    )
    conn.commit()
    conn.close()
    return jsonify(
        {
            "ok": True,
            "message": msg,
            "current_bid": prev_bid,
            "bidding_team": prev_team,
        }
    )


@app.route("/api/auction/undo", methods=["POST"])
@require_admin
def api_undo_result():
    """Undo a mistaken SOLD or UNSOLD — restore player to available pool."""
    data = request.get_json(force=True) or {}
    player_id = data.get("player_id")
    resume = bool(data.get("resume", False))

    conn = get_db()
    player = None
    if player_id:
        player = row_to_dict(
            conn.execute("SELECT * FROM players WHERE id = ?", (player_id,)).fetchone()
        )
    else:
        # Undo most recent sold/unsold (non-captain)
        hist = conn.execute(
            """
            SELECT player_id FROM auction_history
            WHERE event_type IN ('sold', 'unsold') AND player_id IS NOT NULL
            ORDER BY id DESC LIMIT 1
            """
        ).fetchone()
        if hist and hist["player_id"]:
            player = row_to_dict(
                conn.execute(
                    "SELECT * FROM players WHERE id = ?", (hist["player_id"],)
                ).fetchone()
            )

    if not player:
        conn.close()
        return jsonify({"error": "No sold/unsold player to undo"}), 404
    if player.get("is_captain"):
        conn.close()
        return jsonify({"error": "Cannot undo captain assignment"}), 400
    if player["status"] not in ("sold", "unsold"):
        conn.close()
        return jsonify(
            {"error": f"Player is {player['status']} — only sold/unsold can be undone"}
        ), 400

    prev_status = player["status"]
    team_id = player.get("team_id")
    sold_price = float(player.get("sold_price") or 0)

    if prev_status == "sold" and team_id and sold_price:
        conn.execute(
            "UPDATE teams SET spent = MAX(0, spent - ?) WHERE id = ?",
            (sold_price, team_id),
        )

    conn.execute(
        """
        UPDATE players
        SET status = 'available', team_id = NULL, sold_price = NULL
        WHERE id = ?
        """,
        (player["id"],),
    )

    if resume:
        conn.execute(
            """
            UPDATE auction_state
            SET current_player_id = ?, current_bid = ?, bidding_team = NULL, status = 'live'
            WHERE id = 1
            """,
            (player["id"], player["base_price"]),
        )
        msg = (
            f"UNDO {prev_status.upper()} — {player['name']} restored to live auction "
            f"(base {player['base_price']} pts)"
        )
    else:
        # Clear live block if it somehow pointed at this player
        conn.execute(
            """
            UPDATE auction_state
            SET current_player_id = NULL, current_bid = NULL, bidding_team = NULL, status = 'idle'
            WHERE id = 1 AND current_player_id = ?
            """,
            (player["id"],),
        )
        msg = f"UNDO {prev_status.upper()} — {player['name']} back in available pool"

    log_event(
        conn,
        "undo",
        msg,
        player_id=player["id"],
        player_name=player["name"],
        team_id=team_id,
        bid=sold_price if prev_status == "sold" else None,
    )
    conn.commit()
    conn.close()
    return jsonify(
        {
            "ok": True,
            "player_id": player["id"],
            "previous_status": prev_status,
            "resumed": resume,
            "message": msg,
        }
    )


@app.route("/api/auction/sold", methods=["POST"])
@require_admin
def api_mark_sold():
    conn = get_db()
    auction = row_to_dict(
        conn.execute("SELECT * FROM auction_state WHERE id = 1").fetchone()
    )
    if not auction or auction["status"] != "live" or not auction["current_player_id"]:
        conn.close()
        return jsonify({"error": "No live auction"}), 400
    if not auction["bidding_team"] or auction["current_bid"] is None:
        conn.close()
        return jsonify({"error": "No winning bid yet — place a bid first"}), 400

    team_id = auction["bidding_team"]
    bid = float(auction["current_bid"])
    player = row_to_dict(
        conn.execute(
            "SELECT * FROM players WHERE id = ?", (auction["current_player_id"],)
        ).fetchone()
    )
    stats = team_stats(conn, team_id)

    if stats["slots_remaining"] <= 0:
        conn.close()
        return jsonify({"error": "Team squad is full"}), 400
    if bid > stats["remaining_budget"]:
        conn.close()
        return jsonify({"error": "Winning bid exceeds remaining budget"}), 400

    conn.execute(
        """
        UPDATE players SET status = 'sold', team_id = ?, sold_price = ?
        WHERE id = ?
        """,
        (team_id, bid, player["id"]),
    )
    conn.execute(
        """
        UPDATE teams SET spent = spent + ? WHERE id = ?
        """,
        (bid, team_id),
    )
    conn.execute(
        """
        UPDATE auction_state SET current_player_id = NULL, current_bid = NULL,
               bidding_team = NULL, status = 'idle' WHERE id = 1
        """
    )
    log_event(
        conn,
        "sold",
        f"SOLD — {player['name']} to {stats['name']} for {bid} pts",
        player_id=player["id"],
        player_name=player["name"],
        team_id=team_id,
        bid=bid,
    )
    conn.commit()
    conn.close()
    return jsonify({"ok": True})


@app.route("/api/auction/unsold", methods=["POST"])
@require_admin
def api_mark_unsold():
    conn = get_db()
    auction = row_to_dict(
        conn.execute("SELECT * FROM auction_state WHERE id = 1").fetchone()
    )
    if not auction or auction["status"] != "live" or not auction["current_player_id"]:
        conn.close()
        return jsonify({"error": "No live auction"}), 400

    player = row_to_dict(
        conn.execute(
            "SELECT * FROM players WHERE id = ?", (auction["current_player_id"],)
        ).fetchone()
    )
    conn.execute(
        "UPDATE players SET status = 'unsold', team_id = NULL, sold_price = NULL WHERE id = ?",
        (player["id"],),
    )
    conn.execute(
        """
        UPDATE auction_state SET current_player_id = NULL, current_bid = NULL,
               bidding_team = NULL, status = 'idle' WHERE id = 1
        """
    )
    log_event(
        conn,
        "unsold",
        f"UNSOLD — {player['name']} goes unsold",
        player_id=player["id"],
        player_name=player["name"],
    )
    conn.commit()
    conn.close()
    return jsonify({"ok": True})


@app.route("/api/auction/cancel", methods=["POST"])
@require_admin
def api_cancel_auction():
    conn = get_db()
    auction = row_to_dict(
        conn.execute("SELECT * FROM auction_state WHERE id = 1").fetchone()
    )
    player_name = None
    if auction and auction.get("current_player_id"):
        p = row_to_dict(
            conn.execute(
                "SELECT name FROM players WHERE id = ?",
                (auction["current_player_id"],),
            ).fetchone()
        )
        player_name = p["name"] if p else None

    conn.execute(
        """
        UPDATE auction_state SET current_player_id = NULL, current_bid = NULL,
               bidding_team = NULL, status = 'idle' WHERE id = 1
        """
    )
    log_event(
        conn,
        "cancel",
        f"Auction cancelled for {player_name}" if player_name else "Auction cancelled",
        player_name=player_name,
    )
    conn.commit()
    conn.close()
    return jsonify({"ok": True})


def _hard_cap(remaining_budget: float, slots_remaining: int) -> float:
    """Max spend is the full remaining auction budget."""
    return round(max(0.0, float(remaining_budget or 0)), 1)


def ask_live_analysis(conn) -> dict:
    """Full ASK captain briefing tied to live auction state + wishlist."""
    ask = team_stats(conn, "ask")
    nk = team_stats(conn, "nk")
    needs = squad_needs(ask)
    auction = row_to_dict(
        conn.execute("SELECT * FROM auction_state WHERE id = 1").fetchone()
    )
    current_player = None
    if auction and auction.get("current_player_id"):
        current_player = row_to_dict(
            conn.execute(
                "SELECT * FROM players WHERE id = ?",
                (auction["current_player_id"],),
            ).fetchone()
        )

    nk_needs = squad_needs(nk)
    _ensure_wishlist_tier(conn)
    wishlist_rows = conn.execute(
        """
        SELECT w.*, p.name, p.category, p.primary_role, p.secondary_role,
               p.bowling_type, p.base_price, p.batting, p.bowling, p.priority,
               p.status, p.team_id, p.sold_price, p.is_captain
        FROM ask_wishlist w
        JOIN players p ON p.id = w.player_id
        ORDER BY
          CASE COALESCE(w.tier, 'mid')
            WHEN 'high' THEN 1 WHEN 'mid' THEN 2 ELSE 3 END,
          w.want_level DESC, p.priority DESC, p.name
        """
    ).fetchall()

    targets = []
    for row in wishlist_rows:
        w = row_to_dict(row)
        player = {
            "id": w["player_id"],
            "name": w["name"],
            "category": w["category"],
            "primary_role": w["primary_role"],
            "secondary_role": w["secondary_role"],
            "bowling_type": w["bowling_type"],
            "base_price": w["base_price"],
            "batting": w["batting"],
            "bowling": w["bowling"],
            "priority": w["priority"],
            "status": w["status"],
            "team_id": w["team_id"],
            "sold_price": w["sold_price"],
            "is_captain": w["is_captain"],
        }
        tier = _normalize_tier(w.get("tier"), w.get("want_level"))
        hard_cap = _hard_cap(ask["remaining_budget"], ask["slots_remaining"])
        personal_max = w["max_bid"] if w["max_bid"] is not None else None
        effective_max = hard_cap
        if personal_max is not None:
            effective_max = min(hard_cap, float(personal_max))
        bid_plan = _bid_plan(player, effective_max, tier, ask)

        action = "WATCH"
        reasons = []
        trap_hint = None
        if player["status"] == "sold":
            if player["team_id"] == "ask":
                action = "SECURED"
                reasons.append("Already in your ASK squad")
            else:
                action = "LOST"
                reasons.append(
                    f"Gone to {TEAMS.get(player['team_id'], {}).get('name', player['team_id'])} "
                    f"for {player['sold_price']} pts"
                )
        elif player["status"] == "unsold":
            action = "GONE"
            reasons.append("Marked unsold — no longer in pool")
        elif ask["slots_remaining"] <= 0:
            action = "PASS"
            reasons.append("ASK squad is full")
        elif player["base_price"] > ask["remaining_budget"]:
            action = "PASS"
            reasons.append("Base price exceeds remaining ASK budget")
        elif effective_max < player["base_price"]:
            action = "PASS"
            reasons.append("Budget runway / max bid too low for base price")
        else:
            cat = player["category"]
            fit = 0.0
            if cat == "Batter":
                fit = needs["batting"]
                if needs["batting"] >= 2:
                    reasons.append("Fills ASK batting gap")
            elif cat == "Bowler":
                fit = needs["bowling"]
                if needs["bowling"] >= 2:
                    reasons.append("Fills ASK bowling gap")
            elif cat == "All-rounder":
                fit = needs["allrounder"] + 0.5 * max(needs["batting"], needs["bowling"])
                reasons.append("Dual value for ASK balance")
            else:
                fit = needs["budget_pressure"]
                reasons.append("Budget-friendly squad filler")

            contest = 0.0
            if cat == "Batter" and nk_needs["batting"] >= 2:
                contest = 1.5
                reasons.append("NK also needs batting — expect competition")
                if tier != "high" and needs["batting"] < nk_needs["batting"]:
                    trap_hint = "TRAP option: bump 1–2 times then exit — make NK overpay"
            elif cat == "Bowler" and nk_needs["bowling"] >= 2:
                contest = 1.5
                reasons.append("NK also needs bowling — expect competition")
                if tier != "high" and needs["bowling"] < nk_needs["bowling"]:
                    trap_hint = "TRAP option: short contest then stop — tax NK bowling purse"
            elif cat == "All-rounder" and nk_needs["allrounder"] >= 1:
                contest = 1.2
                reasons.append("NK may chase all-rounders too")

            if tier == "high":
                action = "FIGHT"
                reasons.append("HIGH target — bid to sweet, stretch only if must-have")
            elif tier == "mid" and (fit >= 1.5 or contest >= 1.5):
                action = "FIGHT"
                reasons.append("MID + good fit/contest — stay at/under stretch")
            elif tier == "mid":
                action = "WATCH"
                reasons.append("MID — take only at sweet price or better")
            else:
                action = "WATCH"
                reasons.append("LOW — value snipe only near base/open")
                if contest >= 1.5:
                    action = "TRAP"
                    reasons.append("LOW + NK needs them — perfect trap bait")
                    trap_hint = trap_hint or "Bump once, then PASS — force NK to finish"

            if needs["budget_pressure"] >= 2 and player["base_price"] > 2 and tier != "high":
                if action == "FIGHT":
                    action = "WATCH"
                    reasons.append("Budget tight — only stretch for HIGH tier")

        is_live = bool(
            current_player
            and current_player["id"] == player["id"]
            and auction
            and auction.get("status") == "live"
        )
        live_advice = None
        if is_live:
            bid = float(auction.get("current_bid") or player["base_price"])
            leading = auction.get("bidding_team")
            if action in ("LOST", "SECURED", "GONE", "PASS"):
                live_advice = "Do not bid"
            elif bid > bid_plan["hard_stop"]:
                live_advice = f"STOP — past hard stop {bid_plan['hard_stop']}"
                action = "PASS"
            elif action == "TRAP":
                if leading == "ask" and bid >= bid_plan["sweet"]:
                    live_advice = "You baited enough — PASS next and let NK take them"
                    action = "PASS"
                elif leading == "nk":
                    live_advice = (
                        f"One more bump to ~{min(bid + 0.5, bid_plan['stretch'])} then EXIT"
                    )
                else:
                    live_advice = f"Open trap at {bid_plan['open']} — exit by {bid_plan['sweet']}"
            elif leading == "ask":
                if bid <= bid_plan["sweet"]:
                    live_advice = f"You lead at {bid} (in sweet zone) — hold"
                elif bid <= bid_plan["stretch"]:
                    live_advice = f"You lead at {bid} (stretch zone) — hold; don't chase further"
                else:
                    live_advice = "Above stretch — risky; hope it sticks or walk next time"
            elif leading == "nk":
                nxt = bid + 0.5
                if nxt <= bid_plan["sweet"]:
                    live_advice = f"Counter to {nxt} (still sweet)"
                    if action == "WATCH":
                        action = "FIGHT"
                elif nxt <= bid_plan["stretch"] and tier == "high":
                    live_advice = f"HIGH only — stretch counter to {nxt}"
                    action = "FIGHT"
                else:
                    live_advice = f"Let NK have them — next bid leaves sweet/stretch"
                    action = "PASS"
            else:
                live_advice = (
                    f"Open {bid_plan['open']} · sweet {bid_plan['sweet']} · "
                    f"stretch {bid_plan['stretch']} · stop {bid_plan['hard_stop']}"
                )

        targets.append(
            {
                "wishlist_id": w["id"],
                "want_level": w["want_level"],
                "tier": tier,
                "max_bid": personal_max,
                "notes": w["notes"],
                "player": player,
                "hard_cap": hard_cap,
                "effective_max": effective_max,
                "bid_plan": bid_plan,
                "action": action,
                "reasons": reasons,
                "trap_hint": trap_hint,
                "is_live": is_live,
                "live_advice": live_advice,
            }
        )

    # Best available pool picks beyond wishlist (engine)
    engine = recommend_players(conn, "ask", limit=6)
    # Annotate which engine picks are already on wishlist
    wish_ids = {t["player"]["id"] for t in targets}
    for e in engine:
        e["on_wishlist"] = e["player"]["id"] in wish_ids
        e["hard_cap"] = _hard_cap(ask["remaining_budget"], ask["slots_remaining"])

    # Live player briefing if someone is on the block
    live_brief = None
    if current_player and auction and auction.get("status") == "live":
        on_list = next(
            (t for t in targets if t["player"]["id"] == current_player["id"]), None
        )
        hard_cap = _hard_cap(ask["remaining_budget"], ask["slots_remaining"])
        bid = float(auction.get("current_bid") or current_player["base_price"])
        if on_list:
            live_brief = {
                "player": current_player,
                "on_wishlist": True,
                "tier": on_list["tier"],
                "action": on_list["action"],
                "advice": on_list["live_advice"],
                "trap_hint": on_list.get("trap_hint"),
                "bid_plan": on_list["bid_plan"],
                "effective_max": on_list["effective_max"],
                "current_bid": bid,
                "leading": auction.get("bidding_team"),
            }
        else:
            cat = current_player["category"]
            fit_note = []
            plan = _bid_plan(current_player, hard_cap, "mid", ask)
            action = "WATCH"
            trap_hint = None
            if cat == "Batter" and needs["batting"] >= 2:
                fit_note.append("ASK still needs batting")
            if cat == "Bowler" and needs["bowling"] >= 2:
                fit_note.append("ASK still needs bowling")
            if cat == "All-rounder":
                fit_note.append("All-rounder can patch dual gaps")
            if (
                cat == "Batter"
                and nk_needs["batting"] >= 2
                and needs["batting"] < nk_needs["batting"]
            ):
                action = "TRAP"
                trap_hint = "Not your priority — bait NK then exit"
                fit_note.append("NK needs this more than you")
            if current_player["base_price"] > ask["remaining_budget"] or hard_cap < current_player["base_price"]:
                action = "PASS"
                fit_note.append("Not affordable within runway")
            elif fit_note and bid <= hard_cap and action != "TRAP":
                action = "WATCH"
                fit_note.append(
                    f"Optional — sweet {plan['sweet']} · stop {plan['hard_stop']}"
                )
            live_brief = {
                "player": current_player,
                "on_wishlist": False,
                "tier": None,
                "action": action,
                "advice": "; ".join(fit_note) if fit_note else "Not on your list — only bid if clear value",
                "trap_hint": trap_hint,
                "bid_plan": plan,
                "effective_max": hard_cap,
                "current_bid": bid,
                "leading": auction.get("bidding_team"),
            }

    avg_left = (
        round(ask["remaining_budget"] / ask["slots_remaining"], 2)
        if ask["slots_remaining"]
        else 0
    )
    nk_avg = (
        round(nk["remaining_budget"] / nk["slots_remaining"], 2)
        if nk["slots_remaining"]
        else 0
    )

    traps = _trap_playbook(ask, nk, needs, nk_needs, current_player)
    focus = {
        "high": [t for t in targets if t["tier"] == "high" and t["player"]["status"] == "available"],
        "mid": [t for t in targets if t["tier"] == "mid" and t["player"]["status"] == "available"],
        "low": [t for t in targets if t["tier"] == "low" and t["player"]["status"] == "available"],
    }
    next_pick = None
    for bucket in ("high", "mid", "low"):
        if focus[bucket]:
            next_pick = focus[bucket][0]
            break

    opponent_intel = {
        "name": nk["name"],
        "captain": nk["captain"],
        "remaining_budget": nk["remaining_budget"],
        "slots_remaining": nk["slots_remaining"],
        "avg_per_slot": nk_avg,
        "batting_strength": nk["batting_strength"],
        "bowling_strength": nk["bowling_strength"],
        "allrounder_count": nk["allrounder_count"],
        "needs": nk_needs,
        "players": nk["players"],
        "weak_side": (
            "bowling"
            if nk["bowling_strength"] < nk["batting_strength"] - 3
            else "batting"
            if nk["batting_strength"] < nk["bowling_strength"] - 3
            else "balanced"
        ),
        "pressure": (
            "high"
            if nk_avg and nk_avg < 2
            else "medium"
            if nk_needs["batting"] >= 2 or nk_needs["bowling"] >= 2
            else "low"
        ),
    }

    return {
        "ask": ask,
        "nk": nk,
        "needs": needs,
        "nk_needs": nk_needs,
        "budget_plan": {
            "remaining": ask["remaining_budget"],
            "slots_remaining": ask["slots_remaining"],
            "avg_per_slot": avg_left,
            "hard_cap_next": _hard_cap(ask["remaining_budget"], ask["slots_remaining"]),
            "recommended_next_spend": (
                next_pick["bid_plan"]["sweet"] if next_pick else avg_left
            ),
        },
        "targets": targets,
        "focus": {
            "high_count": len(focus["high"]),
            "mid_count": len(focus["mid"]),
            "low_count": len(focus["low"]),
            "next_pick": next_pick,
        },
        "opponent_intel": opponent_intel,
        "trap_playbook": traps,
        "engine_picks": engine,
        "live_brief": live_brief,
        "auction": auction,
    }


@app.route("/api/ask/briefing")
@require_ask_desk
def api_ask_briefing():
    conn = get_db()
    data = ask_live_analysis(conn)
    # Slim team payloads for client (keep players)
    conn.close()
    return jsonify(data)


@app.route("/api/ask/wishlist", methods=["GET"])
@require_ask_desk
def api_ask_wishlist_get():
    conn = get_db()
    rows = conn.execute(
        """
        SELECT w.id, w.player_id, w.want_level, w.max_bid, w.notes, w.created_at,
               p.name, p.category, p.base_price, p.status, p.team_id, p.batting, p.bowling
        FROM ask_wishlist w
        JOIN players p ON p.id = w.player_id
        ORDER BY w.want_level DESC, p.name
        """
    ).fetchall()
    conn.close()
    return jsonify([row_to_dict(r) for r in rows])


def _wishlist_has_tier(conn) -> bool:
    cols = {
        r[1] for r in conn.execute("PRAGMA table_info(ask_wishlist)").fetchall()
    }
    return "tier" in cols


def _ensure_wishlist_tier(conn) -> None:
    if _wishlist_has_tier(conn):
        return
    conn.execute(
        "ALTER TABLE ask_wishlist ADD COLUMN tier TEXT NOT NULL DEFAULT 'mid'"
    )
    conn.execute(
        """
        UPDATE ask_wishlist SET tier = CASE
          WHEN want_level >= 8 THEN 'high'
          WHEN want_level >= 5 THEN 'mid'
          ELSE 'low'
        END
        """
    )
    conn.commit()


@app.route("/api/ask/wishlist", methods=["POST"])
@require_ask_desk
def api_ask_wishlist_add():
    data = request.get_json(force=True)
    player_id = data.get("player_id")
    if not player_id:
        return jsonify({"error": "player_id required"}), 400

    tier = _normalize_tier(data.get("tier"), data.get("want_level"))
    if data.get("want_level") is not None:
        want_level = max(1, min(10, int(data.get("want_level"))))
        if not data.get("tier"):
            tier = _tier_from_want(want_level)
    else:
        want_level = _want_from_tier(tier)

    max_bid = data.get("max_bid")
    max_bid = float(max_bid) if max_bid not in (None, "") else None
    notes = (data.get("notes") or "").strip() or None

    conn = get_db()
    _ensure_wishlist_tier(conn)
    player = row_to_dict(
        conn.execute("SELECT * FROM players WHERE id = ?", (player_id,)).fetchone()
    )
    if not player:
        conn.close()
        return jsonify({"error": "Player not found"}), 404
    if player.get("is_captain"):
        conn.close()
        return jsonify({"error": "Captains are already assigned"}), 400

    existing = conn.execute(
        "SELECT id FROM ask_wishlist WHERE player_id = ?", (player_id,)
    ).fetchone()
    try:
        if existing:
            conn.execute(
                """
                UPDATE ask_wishlist SET want_level = ?, tier = ?, max_bid = ?, notes = ?
                WHERE player_id = ?
                """,
                (want_level, tier, max_bid, notes, player_id),
            )
            conn.commit()
            wid = existing["id"]
        else:
            cur = conn.execute(
                """
                INSERT INTO ask_wishlist (player_id, want_level, tier, max_bid, notes, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (player_id, want_level, tier, max_bid, notes, _now()),
            )
            conn.commit()
            wid = cur.lastrowid
    except sqlite3.OperationalError as exc:
        conn.close()
        return jsonify({"error": f"Could not save target: {exc}"}), 500

    row = row_to_dict(
        conn.execute(
            """
            SELECT w.*, p.name, p.category, p.base_price, p.status
            FROM ask_wishlist w JOIN players p ON p.id = w.player_id
            WHERE w.id = ?
            """,
            (wid,),
        ).fetchone()
    )
    conn.close()
    return jsonify(row), 201


@app.route("/api/ask/wishlist/<int:wishlist_id>", methods=["PUT"])
@require_ask_desk
def api_ask_wishlist_update(wishlist_id):
    data = request.get_json(force=True)
    conn = get_db()
    row = conn.execute(
        "SELECT * FROM ask_wishlist WHERE id = ?", (wishlist_id,)
    ).fetchone()
    if not row:
        conn.close()
        return jsonify({"error": "Not on wishlist"}), 404

    fields = []
    values = []
    if "tier" in data and data["tier"]:
        tier = _normalize_tier(data["tier"])
        fields.append("tier = ?")
        values.append(tier)
        if "want_level" not in data:
            fields.append("want_level = ?")
            values.append(_want_from_tier(tier))
    if "want_level" in data and data["want_level"] is not None:
        want_level = max(1, min(10, int(data["want_level"])))
        fields.append("want_level = ?")
        values.append(want_level)
        if "tier" not in data:
            fields.append("tier = ?")
            values.append(_tier_from_want(want_level))
    if "max_bid" in data:
        max_bid = data.get("max_bid")
        fields.append("max_bid = ?")
        values.append(float(max_bid) if max_bid not in (None, "") else None)
    if "notes" in data:
        fields.append("notes = ?")
        values.append((data.get("notes") or "").strip() or None)

    if not fields:
        conn.close()
        return jsonify({"error": "No fields"}), 400

    values.append(wishlist_id)
    conn.execute(
        f"UPDATE ask_wishlist SET {', '.join(fields)} WHERE id = ?", values
    )
    conn.commit()
    updated = row_to_dict(
        conn.execute("SELECT * FROM ask_wishlist WHERE id = ?", (wishlist_id,)).fetchone()
    )
    conn.close()
    return jsonify(updated)


@app.route("/api/ask/wishlist/<int:wishlist_id>", methods=["DELETE"])
@require_ask_desk
def api_ask_wishlist_delete(wishlist_id):
    conn = get_db()
    conn.execute("DELETE FROM ask_wishlist WHERE id = ?", (wishlist_id,))
    conn.commit()
    conn.close()
    return jsonify({"ok": True})


@app.route("/api/compare")
def api_compare():
    conn = get_db()
    nk = team_stats(conn, "nk")
    ask = team_stats(conn, "ask")
    conn.close()
    # Strip full player objects for lighter payload optional — keep them
    return jsonify({"nk": nk, "ask": ask})


@app.route("/api/history")
def api_history():
    conn = get_db()
    rows = [
        row_to_dict(r)
        for r in conn.execute(
            "SELECT * FROM auction_history ORDER BY id DESC LIMIT 100"
        ).fetchall()
    ]
    conn.close()
    return jsonify(rows)


_SPIN_COLORS = (
    "#00e676",
    "#ffd54f",
    "#42a5f5",
    "#ff7043",
    "#ab47bc",
    "#26c6da",
    "#ef5350",
    "#66bb6a",
)


@app.route("/api/spin-wheel", methods=["GET"])
def api_spin_wheel_list():
    conn = get_db()
    rows = [
        row_to_dict(r)
        for r in conn.execute(
            """
            SELECT * FROM spin_wheel_items
            ORDER BY sort_order ASC, id ASC
            """
        ).fetchall()
    ]
    conn.close()
    return jsonify(rows)


@app.route("/api/spin-wheel", methods=["POST"])
@require_admin
def api_spin_wheel_add():
    data = request.get_json(force=True) or {}
    label = (data.get("label") or "").strip()
    if not label:
        return jsonify({"error": "label required"}), 400
    color = (data.get("color") or "").strip() or None
    conn = get_db()
    count = conn.execute("SELECT COUNT(*) FROM spin_wheel_items").fetchone()[0]
    if not color:
        color = _SPIN_COLORS[count % len(_SPIN_COLORS)]
    cur = conn.execute(
        """
        INSERT INTO spin_wheel_items (label, color, sort_order, created_at)
        VALUES (?, ?, ?, ?)
        """,
        (label, color, count, _now()),
    )
    conn.commit()
    row = row_to_dict(
        conn.execute(
            "SELECT * FROM spin_wheel_items WHERE id = ?", (cur.lastrowid,)
        ).fetchone()
    )
    conn.close()
    return jsonify(row), 201


@app.route("/api/spin-wheel/<int:item_id>", methods=["DELETE"])
@require_admin
def api_spin_wheel_delete(item_id):
    conn = get_db()
    conn.execute("DELETE FROM spin_wheel_items WHERE id = ?", (item_id,))
    conn.commit()
    conn.close()
    return jsonify({"ok": True})


@app.route("/api/spin-wheel/clear", methods=["POST"])
@require_admin
def api_spin_wheel_clear():
    conn = get_db()
    conn.execute("DELETE FROM spin_wheel_items")
    conn.commit()
    conn.close()
    return jsonify({"ok": True})


@app.route("/api/reset", methods=["POST"])
@require_admin
def api_reset():
    """Reset auction data only — preserves user access accounts."""
    conn = get_db()
    conn.executescript(
        """
        DELETE FROM ask_wishlist;
        DELETE FROM auction_history;
        DELETE FROM players;
        DELETE FROM teams;
        DELETE FROM auction_state;
        """
    )
    conn.commit()
    conn.close()

    # Re-seed teams/players without wiping users table
    conn = get_db()
    cur = conn.cursor()
    for t in TEAMS.values():
        cur.execute(
            """
            INSERT INTO teams (id, name, short, captain, captain_budget,
                               auction_budget, spent, max_players, color)
            VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
            """,
            (
                t["id"],
                t["name"],
                t["short"],
                t["captain"],
                t["captain_budget"],
                t["auction_budget"],
                t["max_players"],
                t["color"],
            ),
        )

    for p in SEED_PLAYERS:
        status = "available"
        team_id = None
        sold_price = None
        if p.get("is_captain"):
            status = "sold"
            team_id = p["captain_team"]
            sold_price = CAPTAIN_BUDGET
        cur.execute(
            """
            INSERT INTO players (
                name, category, primary_role, secondary_role, bowling_type,
                bowling_hand, batting_hand, base_price, batting, bowling,
                priority, is_captain, status, team_id, sold_price
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                p["name"],
                p["category"],
                p.get("primary_role"),
                p.get("secondary_role"),
                p.get("bowling_type"),
                p.get("bowling_hand"),
                p.get("batting_hand"),
                p["base_price"],
                p["batting"],
                p["bowling"],
                p["priority"],
                1 if p.get("is_captain") else 0,
                status,
                team_id,
                sold_price,
            ),
        )
        if p.get("is_captain"):
            cur.execute(
                """
                INSERT INTO auction_history (ts, event_type, player_id, player_name,
                                             team_id, bid, message)
                VALUES (?, 'captain', NULL, ?, ?, ?, ?)
                """,
                (
                    _now(),
                    p["name"],
                    team_id,
                    CAPTAIN_BUDGET,
                    f"{p['name']} locked as captain of {TEAMS[team_id]['name']} "
                    f"({CAPTAIN_BUDGET:.0f} pts captain budget)",
                ),
            )

    cur.execute(
        """
        INSERT INTO auction_state (id, current_player_id, current_bid, bidding_team, status)
        VALUES (1, NULL, NULL, NULL, 'idle')
        """
    )
    conn.commit()
    conn.close()
    return jsonify({"ok": True, "message": "Auction reset (user access preserved)"})


# ---------------------------------------------------------------------------
# Boot
# ---------------------------------------------------------------------------

init_db()


def create_app():
    return app


if __name__ == "__main__":
    from waitress import serve as waitress_serve

    print("\n  Cricket Auction Management")
    print("  Northern Knights (Mathesh) vs Agra Super Kings (Viswesh)")
    print(f"  Auction floor:   http://127.0.0.1:{PORT}")
    print(f"  ASK Captain Desk: http://127.0.0.1:{PORT}/ask")
    print(f"  Access admin:    http://127.0.0.1:{PORT}/access")
    print("  Background service: ./service.sh start|stop|status\n")
    waitress_serve(app, host="0.0.0.0", port=PORT, threads=8)
