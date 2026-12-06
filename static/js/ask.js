/* ASK Captain Desk — Viswesh strategy cockpit */

async function api(path, options = {}) {
  return AuctionAuth.api(path, options);
}

function toast(message, type = "ok") {
  const host = document.getElementById("toastHost");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  host.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function fmt(n) {
  if (n == null || Number.isNaN(n)) return "—";
  return Number(n).toFixed(Number.isInteger(Number(n)) ? 0 : 1);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

let briefing = null;
let availablePlayers = [];

async function refresh() {
  briefing = await api("/api/ask/briefing");
  availablePlayers = await api("/api/players?status=available");
  renderAll();
}

function renderAll() {
  const { ask, nk, needs, nk_needs, budget_plan, targets, engine_picks, live_brief, auction } =
    briefing;

  document.getElementById("askRem").textContent = fmt(budget_plan.remaining);
  document.getElementById("askSlots").textContent =
    `${budget_plan.slots_remaining} slots left · ${ask.slots_filled}/12 filled`;
  document.getElementById("askAvg").textContent = fmt(budget_plan.avg_per_slot);
  document.getElementById("askCap").textContent = fmt(budget_plan.hard_cap_next);

  const gap = document.getElementById("gapRow");
  const chips = [
    ["ASK Bat need", needs.batting, needs.batting >= 2],
    ["ASK Bowl need", needs.bowling, needs.bowling >= 2],
    ["ASK AR need", needs.allrounder, needs.allrounder >= 2],
    ["Budget pressure", needs.budget_pressure, needs.budget_pressure >= 2],
    ["NK Bat need", nk_needs.batting, false],
    ["NK Bowl need", nk_needs.bowling, false],
  ];
  gap.innerHTML = chips
    .map(
      ([label, val, warn]) =>
        `<span class="gap-chip ${warn ? "warn" : ""}">${label} <strong>${fmt(val)}</strong></span>`
    )
    .join("");

  const header = document.getElementById("headerLive");
  if (live_brief) {
    header.textContent = `LIVE · ${live_brief.player.name} · ${fmt(live_brief.current_bid)} pts`;
    header.classList.add("hot");
  } else {
    header.textContent =
      auction?.status === "live" ? "Auction live" : "Idle · waiting for next player";
    header.classList.remove("hot");
  }

  renderLiveAlert(live_brief);
  renderTargetSelect(targets);
  renderTargets(targets);
  renderSquads(ask, nk, nk_needs);
  renderEngine(engine_picks);
}

function renderLiveAlert(live) {
  const el = document.getElementById("liveAlert");
  if (!live) {
    el.classList.add("hidden");
    return;
  }
  el.classList.remove("hidden");
  const p = live.player;
  el.innerHTML = `
    <div>
      <div class="stat-label">${live.on_wishlist ? "YOUR TARGET IS LIVE" : "ON THE BLOCK (not on list)"}</div>
      <h3 class="la-name">${escapeHtml(p.name)}</h3>
      <div style="color:var(--muted);font-size:0.85rem">
        ${escapeHtml(p.category)} · Base ${fmt(p.base_price)} · Current ${fmt(live.current_bid)} pts
        · Leading: ${live.leading === "ask" ? "ASK (you)" : live.leading === "nk" ? "Northern Knights" : "—"}
      </div>
      <p style="margin:0.55rem 0 0;font-size:0.9rem">${escapeHtml(live.advice || "")}</p>
      <div class="mini-stats" style="margin-top:0.55rem">
        <span class="mini-chip">Your ceiling ${fmt(live.effective_max)}</span>
        <span class="mini-chip">Bat ${fmt(p.batting)}</span>
        <span class="mini-chip">Bowl ${fmt(p.bowling)}</span>
      </div>
    </div>
    <div class="la-action action-badge ${live.action}">${escapeHtml(live.action)}</div>
  `;
}

function renderTargetSelect(targets) {
  const taken = new Set(targets.map((t) => t.player.id));
  const sel = document.getElementById("targetSelect");
  const opts = availablePlayers
    .filter((p) => !p.is_captain && !taken.has(p.id))
    .sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));

  sel.innerHTML =
    `<option value="">Select available player…</option>` +
    opts
      .map(
        (p) =>
          `<option value="${p.id}">${escapeHtml(p.name)} · ${escapeHtml(p.category)} · base ${fmt(p.base_price)}</option>`
      )
      .join("");
}

function renderTargets(targets) {
  const host = document.getElementById("targetList");
  if (!targets.length) {
    host.innerHTML = `<p style="color:var(--muted)">No targets yet — add the players you want for ASK.</p>`;
    return;
  }

  host.innerHTML = targets
    .map((t) => {
      const p = t.player;
      return `
      <article class="target-card ${t.action} ${t.is_live ? "live-now" : ""}">
        <div class="target-top">
          <div>
            <h3>${escapeHtml(p.name)}${t.is_live ? " · LIVE" : ""}</h3>
            <div class="target-meta">
              ${escapeHtml(p.category)}
              ${p.bowling_type ? " · " + escapeHtml(p.bowling_type) : ""}
              · status ${escapeHtml(p.status)}
              ${t.notes ? " · “" + escapeHtml(t.notes) + "”" : ""}
            </div>
          </div>
          <span class="action-badge ${t.action}">${escapeHtml(t.action)}</span>
        </div>
        <div class="target-nums">
          <span class="mini-chip">Want ${t.want_level}/10</span>
          <span class="mini-chip">Base ${fmt(p.base_price)}</span>
          <span class="mini-chip">Your max ${t.max_bid != null ? fmt(t.max_bid) : "—"}</span>
          <span class="mini-chip">Ceiling ${fmt(t.effective_max)}</span>
          <span class="mini-chip">Bat ${fmt(p.batting)}</span>
          <span class="mini-chip">Bowl ${fmt(p.bowling)}</span>
        </div>
        <ul class="target-reasons">
          ${(t.reasons || []).map((r) => `<li>${escapeHtml(r)}</li>`).join("")}
        </ul>
        ${t.live_advice ? `<div class="live-advice">${escapeHtml(t.live_advice)}</div>` : ""}
        <div class="target-actions">
          <button class="btn btn-ghost" data-edit="${t.wishlist_id}" data-want="${t.want_level}" data-max="${t.max_bid ?? ""}">Edit</button>
          <button class="btn btn-ghost" data-remove="${t.wishlist_id}">Remove</button>
        </div>
      </article>`;
    })
    .join("");
}

function renderSquads(ask, nk, nkNeeds) {
  document.getElementById("askSquadList").innerHTML = squadHtml(ask.players);
  document.getElementById("nkBoard").innerHTML = `
    <span class="mini-chip">Bat ${fmt(nk.batting_strength)}</span>
    <span class="mini-chip">Bowl ${fmt(nk.bowling_strength)}</span>
    <span class="mini-chip">AR ${nk.allrounder_count}</span>
    <span class="mini-chip">${fmt(nk.remaining_budget)} pts left</span>
    <span class="mini-chip">${nk.slots_remaining} slots</span>
    <span class="mini-chip">NK bat need ${fmt(nkNeeds.batting)}</span>
    <span class="mini-chip">NK bowl need ${fmt(nkNeeds.bowling)}</span>
  `;
  document.getElementById("nkSquadList").innerHTML = squadHtml(nk.players);
}

function squadHtml(players) {
  if (!players?.length) return "<li>Empty</li>";
  return players
    .map(
      (p) => `
    <li>
      <span>${escapeHtml(p.name)}${p.is_captain ? '<span class="cap">C</span>' : ""}
        <small style="color:var(--muted)"> · ${escapeHtml(p.category)}</small>
      </span>
      <span class="price">${fmt(p.sold_price)}</span>
    </li>`
    )
    .join("");
}

function renderEngine(picks) {
  const grid = document.getElementById("engineGrid");
  if (!picks?.length) {
    grid.innerHTML = `<p style="color:var(--muted)">No affordable picks right now.</p>`;
    return;
  }
  grid.innerHTML = picks
    .map((r, i) => {
      const p = r.player;
      return `
      <article class="engine-card ${r.on_wishlist ? "on-list" : ""}">
        <div class="stat-label">#${i + 1} score ${fmt(r.score)}${r.on_wishlist ? " · on your list" : ""}</div>
        <h3>${escapeHtml(p.name)}</h3>
        <div class="target-nums">
          <span class="mini-chip">${escapeHtml(p.category)}</span>
          <span class="mini-chip">Base ${fmt(p.base_price)}</span>
          <span class="mini-chip">Max ~${fmt(r.suggested_max_bid)}</span>
          <span class="mini-chip">Bat ${fmt(p.batting)}</span>
          <span class="mini-chip">Bowl ${fmt(p.bowling)}</span>
        </div>
        <ul class="target-reasons">${(r.reasons || []).map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>
        ${
          r.on_wishlist
            ? ""
            : `<div class="target-actions"><button class="btn btn-ask" data-quick-add="${p.id}">Add to my list</button></div>`
        }
      </article>`;
    })
    .join("");
}

document.getElementById("btnAddTarget").addEventListener("click", async () => {
  const playerId = Number(document.getElementById("targetSelect").value);
  if (!playerId) {
    toast("Select a player first", "error");
    return;
  }
  const want = Number(document.getElementById("wantLevel").value) || 5;
  const maxRaw = document.getElementById("maxBid").value;
  const notes = document.getElementById("targetNotes").value.trim();
  try {
    await api("/api/ask/wishlist", {
      method: "POST",
      body: JSON.stringify({
        player_id: playerId,
        want_level: want,
        max_bid: maxRaw === "" ? null : Number(maxRaw),
        notes,
      }),
    });
    document.getElementById("targetNotes").value = "";
    document.getElementById("maxBid").value = "";
    document.getElementById("wantLevel").value = "8";
    toast("Target added");
    await refresh();
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("targetList").addEventListener("click", async (e) => {
  const remove = e.target.closest("[data-remove]");
  if (remove) {
    try {
      await api(`/api/ask/wishlist/${remove.dataset.remove}`, { method: "DELETE" });
      toast("Removed from list");
      await refresh();
    } catch (err) {
      toast(err.message, "error");
    }
    return;
  }

  const edit = e.target.closest("[data-edit]");
  if (edit) {
    const want = prompt("Want level (1–10)", edit.dataset.want);
    if (want == null) return;
    const maxBid = prompt("Max bid (blank = none)", edit.dataset.max);
    if (maxBid == null) return;
    try {
      await api(`/api/ask/wishlist/${edit.dataset.edit}`, {
        method: "PUT",
        body: JSON.stringify({
          want_level: Number(want),
          max_bid: maxBid === "" ? null : Number(maxBid),
        }),
      });
      toast("Target updated");
      await refresh();
    } catch (err) {
      toast(err.message, "error");
    }
  }
});

document.getElementById("engineGrid").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-quick-add]");
  if (!btn) return;
  try {
    await api("/api/ask/wishlist", {
      method: "POST",
      body: JSON.stringify({ player_id: Number(btn.dataset.quickAdd), want_level: 7 }),
    });
    toast("Added to target list");
    await refresh();
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("btnLogout")?.addEventListener("click", () => AuctionAuth.logout());

(async function boot() {
  try {
    const me = await AuctionAuth.loadMe();
    const chip = document.getElementById("userChip");
    if (chip && me?.user) {
      chip.textContent = `${me.user.name || me.user.email} · ${me.user.role}`;
    }
    AuctionAuth.applyWriterLocks();
    await refresh();
    AuctionAuth.applyWriterLocks();
    setInterval(async () => {
      await refresh();
      AuctionAuth.applyWriterLocks();
    }, 3000);
  } catch (err) {
    toast("Failed to load ASK desk: " + err.message, "error");
  }
})();
