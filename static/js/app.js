/* Cricket Auction Arena — frontend */

const TEAM_NAMES = {
  nk: "Northern Knights",
  ask: "Agra Super Kings",
};

let state = null;
let poolFilter = "all";
let poolSearch = "";
let pollTimer = null;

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

function timeLabel(iso) {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "";
  }
}

/* —— Navigation —— */
document.getElementById("navTabs").addEventListener("click", (e) => {
  const btn = e.target.closest(".nav-tab");
  if (!btn) return;
  document.querySelectorAll(".nav-tab").forEach((b) => b.classList.remove("active"));
  document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
  btn.classList.add("active");
  document.getElementById(`view-${btn.dataset.view}`).classList.add("active");
  if (btn.dataset.view === "players") renderPlayersTable();
  if (btn.dataset.view === "compare") renderCompare();
});

/* —— State refresh —— */
async function refresh() {
  state = await api("/api/state");
  renderDashboard();
  renderAuction();
  renderPlayersTable();
  if (document.getElementById("view-compare").classList.contains("active")) {
    renderCompare();
  }
}

function renderDashboard() {
  const { teams, history, counts } = state;
  const nk = teams.nk;
  const ask = teams.ask;

  document.getElementById("nkRemaining").textContent = fmt(nk.remaining_budget);
  document.getElementById("askRemaining").textContent = fmt(ask.remaining_budget);
  document.getElementById("nkSlots").textContent = `${nk.slots_filled}/${nk.max_players}`;
  document.getElementById("askSlots").textContent = `${ask.slots_filled}/${ask.max_players}`;
  document.getElementById("nkMeter").style.width = `${nk.budget_utilization}%`;
  document.getElementById("askMeter").style.width = `${ask.budget_utilization}%`;

  document.getElementById("nkMini").innerHTML = miniStatsHtml(nk);
  document.getElementById("askMini").innerHTML = miniStatsHtml(ask);
  document.getElementById("nkSquad").innerHTML = squadHtml(nk.players);
  document.getElementById("askSquad").innerHTML = squadHtml(ask.players);

  document.getElementById("liveCounts").innerHTML = `
    <span class="count-chip">Available <b>${counts.available}</b></span>
    <span class="count-chip">Sold <b>${counts.sold}</b></span>
    <span class="count-chip">Unsold <b>${counts.unsold}</b></span>
    <span class="count-chip">Pool <b>${counts.total}</b></span>
  `;

  const feed = document.getElementById("activityFeed");
  if (!history.length) {
    feed.innerHTML = `<div class="activity-item">Auction ready — captains locked in.</div>`;
  } else {
    feed.innerHTML = history
      .map(
        (h) => `
      <div class="activity-item ${h.event_type}">
        <time>${timeLabel(h.ts)}</time>
        ${escapeHtml(h.message)}
      </div>`
      )
      .join("");
  }

  renderUndoBar(history);
}

function renderUndoBar(history) {
  const bar = document.getElementById("undoBar");
  if (!bar) return;
  if (!AuctionAuth.isAdmin()) {
    bar.innerHTML = "";
    return;
  }
  const seen = new Set();
  const undoable = [];
  for (const h of history) {
    if (!["sold", "unsold"].includes(h.event_type) || !h.player_id) continue;
    if (seen.has(h.player_id)) continue;
    seen.add(h.player_id);
    undoable.push(h);
    if (undoable.length >= 5) break;
  }
  if (!undoable.length) {
    bar.innerHTML = `<div class="undo-item" style="opacity:0.7">No recent Sold/Unsold to undo</div>`;
    return;
  }
  bar.innerHTML = undoable
    .map(
      (h) => `
    <div class="undo-item">
      <span>${escapeHtml(h.event_type.toUpperCase())}: <strong>${escapeHtml(h.player_name || "Player")}</strong></span>
      <span>
        <button class="btn btn-ghost" data-undo="${h.player_id}" data-resume="0">Undo</button>
        <button class="btn btn-ask" data-undo="${h.player_id}" data-resume="1">Undo + resume</button>
      </span>
    </div>`
    )
    .join("");
}

function miniStatsHtml(t) {
  return `
    <span class="mini-chip">Bat ${fmt(t.batting_strength)}</span>
    <span class="mini-chip">Bowl ${fmt(t.bowling_strength)}</span>
    <span class="mini-chip">AR ${t.allrounder_count}</span>
    <span class="mini-chip">Spent ${fmt(t.auction_spent)} pts</span>
    <span class="mini-chip">Balance ${fmt(t.balance_score)}</span>
  `;
}

function squadHtml(players) {
  if (!players.length) return "<li>No players yet</li>";
  return players
    .map(
      (p) => `
    <li>
      <span>${escapeHtml(p.name)}${p.is_captain ? '<span class="cap">C</span>' : ""}
        <small style="color:var(--muted)"> · ${escapeHtml(p.category)}</small>
      </span>
      <span class="price">${fmt(p.sold_price)} pts</span>
    </li>`
    )
    .join("");
}

/* —— Auction view —— */
function renderAuction() {
  const { auction, current_player, teams } = state;
  const status = document.getElementById("auctionStatus");
  const empty = document.getElementById("emptyStage");
  const live = document.getElementById("livePlayer");

  const isLive = auction && auction.status === "live" && current_player;
  status.textContent = isLive ? "LIVE" : "IDLE";
  status.classList.toggle("live", !!isLive);

  if (!isLive) {
    empty.classList.remove("hidden");
    live.classList.add("hidden");
  } else {
    empty.classList.add("hidden");
    live.classList.remove("hidden");
    document.getElementById("lpCategory").textContent = current_player.category;
    document.getElementById("lpName").textContent = current_player.name;
    document.getElementById("lpMeta").textContent = [
      current_player.primary_role,
      current_player.secondary_role,
      current_player.bowling_type,
      current_player.batting_hand,
    ]
      .filter(Boolean)
      .join(" · ");

    const batPct = Math.min(100, (current_player.batting / 10) * 100);
    const bowlPct = Math.min(100, (current_player.bowling / 10) * 100);
    document.getElementById("lpRatings").innerHTML = `
      <div class="rating-bar">
        <span><b>Batting</b> ${fmt(current_player.batting)}</span>
        <div class="rating-track"><div class="rating-fill" style="width:${batPct}%"></div></div>
      </div>
      <div class="rating-bar">
        <span><b>Bowling</b> ${fmt(current_player.bowling)}</span>
        <div class="rating-track"><div class="rating-fill bowl" style="width:${bowlPct}%"></div></div>
      </div>
    `;

    const bid = auction.current_bid ?? current_player.base_price;
    const bidEl = document.getElementById("lpBid");
    if (bidEl.textContent !== String(fmt(bid))) {
      bidEl.textContent = fmt(bid);
      bidEl.style.animation = "none";
      bidEl.offsetHeight;
      bidEl.style.animation = "";
    }

    document.getElementById("lpTeam").textContent = auction.bidding_team
      ? TEAM_NAMES[auction.bidding_team]
      : "—";

    const input = document.getElementById("bidInput");
    const next = auction.bidding_team ? Number(bid) + 0.5 : Number(bid);
    if (document.activeElement !== input) {
      input.value = next;
      input.min = next;
    }

    const qb = document.getElementById("quickBids");
    const increments = [0, 0.5, 1, 2, 5];
    qb.innerHTML = increments
      .map((inc) => {
        const v = Number(bid) + (auction.bidding_team || inc === 0 ? inc : 0);
        const label = inc === 0 && !auction.bidding_team ? `Base ${fmt(bid)}` : `+${inc}`;
        const val = auction.bidding_team ? Number(bid) + inc : Number(bid) + (inc === 0 ? 0 : inc);
        return `<button type="button" data-bid="${val}">${inc === 0 && !auction.bidding_team ? label : `${fmt(val)}`}</button>`;
      })
      .join("");

    document.getElementById("bidNk").disabled = teams.nk.slots_remaining <= 0;
    document.getElementById("bidAsk").disabled = teams.ask.slots_remaining <= 0;
  }

  renderPool();
}

function renderPool() {
  const pool = document.getElementById("playerPool");
  if (!state) return;
  api("/api/players?status=available").then((players) => {
    let list = players.filter((p) => !p.is_captain);
    if (poolFilter !== "all") {
      list = list.filter((p) => p.category === poolFilter);
    }
    if (poolSearch) {
      const q = poolSearch.toLowerCase();
      list = list.filter((p) => p.name.toLowerCase().includes(q));
    }
    const currentId = state.auction?.current_player_id;
    if (!list.length) {
      pool.innerHTML = `<p style="color:var(--muted);grid-column:1/-1">No available players</p>`;
      return;
    }
    pool.innerHTML = list
      .map((p) => {
        const bat = Math.min(100, (p.batting / 10) * 100);
        const bowl = Math.min(100, (p.bowling / 10) * 100);
        return `
        <button class="player-card ${p.id === currentId ? "active" : ""}" data-id="${p.id}">
          <div class="pc-name">${escapeHtml(p.name)}</div>
          <div class="pc-cat">${escapeHtml(p.category)}</div>
          <div class="pc-bars">
            <i style="--w:${bat}%"></i>
            <i class="bowl" style="--w:${bowl}%"></i>
          </div>
          <div class="pc-price">${fmt(p.base_price)} pts</div>
        </button>`;
      })
      .join("");
  });
}

document.getElementById("playerPool").addEventListener("click", async (e) => {
  const card = e.target.closest(".player-card");
  if (!card) return;
  if (!AuctionAuth.canWrite()) {
    toast("Viewer mode — ask an admin for writer access to bid", "error");
    return;
  }
  try {
    await api("/api/auction/select", {
      method: "POST",
      body: JSON.stringify({ player_id: Number(card.dataset.id) }),
    });
    toast(`Player selected for auction`);
    await refresh();
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("undoBar")?.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-undo]");
  if (!btn) return;
  if (!AuctionAuth.isAdmin()) {
    toast("Admin only", "error");
    return;
  }
  const resume = btn.dataset.resume === "1";
  const label = resume ? "Undo and put player back on the block?" : "Undo this Sold/Unsold?";
  if (!confirm(label)) return;
  try {
    const result = await api("/api/auction/undo", {
      method: "POST",
      body: JSON.stringify({
        player_id: Number(btn.dataset.undo),
        resume,
      }),
    });
    toast(result.message || "Undone");
    await refresh();
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("poolSearch").addEventListener("input", (e) => {
  poolSearch = e.target.value.trim();
  renderPool();
});

document.getElementById("poolFilters").addEventListener("click", (e) => {
  const chip = e.target.closest(".filter-chip");
  if (!chip) return;
  document.querySelectorAll(".filter-chip").forEach((c) => c.classList.remove("active"));
  chip.classList.add("active");
  poolFilter = chip.dataset.cat;
  renderPool();
});

document.getElementById("quickBids").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-bid]");
  if (!btn) return;
  document.getElementById("bidInput").value = btn.dataset.bid;
});

async function placeBid(teamId) {
  const bid = Number(document.getElementById("bidInput").value);
  try {
    await api("/api/auction/bid", {
      method: "POST",
      body: JSON.stringify({ team_id: teamId, bid }),
    });
    toast(`${TEAM_NAMES[teamId]} bids ${fmt(bid)} pts`);
    await refresh();
  } catch (err) {
    toast(err.message, "error");
  }
}

document.getElementById("bidNk").addEventListener("click", () => placeBid("nk"));
document.getElementById("bidAsk").addEventListener("click", () => placeBid("ask"));

document.getElementById("btnSold").addEventListener("click", async () => {
  try {
    await api("/api/auction/sold", { method: "POST", body: "{}" });
    toast("Player SOLD — budget updated", "ok");
    await refresh();
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("btnUnsold").addEventListener("click", async () => {
  try {
    await api("/api/auction/unsold", { method: "POST", body: "{}" });
    toast("Player marked UNSOLD");
    await refresh();
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("btnCancel").addEventListener("click", async () => {
  try {
    await api("/api/auction/cancel", { method: "POST", body: "{}" });
    toast("Auction cancelled");
    await refresh();
  } catch (err) {
    toast(err.message, "error");
  }
});

/* —— Player management —— */
async function renderPlayersTable() {
  const players = await api("/api/players");
  const tbody = document.getElementById("playersTbody");
  tbody.innerHTML = players
    .map((p) => {
      const roles = [p.primary_role, p.secondary_role].filter(Boolean).join(" / ");
      return `
      <tr>
        <td><strong>${escapeHtml(p.name)}</strong>${p.is_captain ? " ★" : ""}</td>
        <td>${escapeHtml(p.category)}</td>
        <td style="color:var(--muted)">${escapeHtml(roles || "—")}</td>
        <td class="mono">${fmt(p.base_price)}</td>
        <td class="mono">${fmt(p.batting)}</td>
        <td class="mono">${fmt(p.bowling)}</td>
        <td class="mono">${p.priority}</td>
        <td><span class="status-badge ${p.status}">${p.status}</span>
          ${p.team_id ? `<small style="color:var(--muted)"> ${TEAM_NAMES[p.team_id] || p.team_id}</small>` : ""}
        </td>
        <td><button class="btn btn-ghost" data-edit="${p.id}" ${p.status === "sold" && p.is_captain ? "" : ""}>Edit</button></td>
      </tr>`;
    })
    .join("");
}

document.getElementById("playersTbody").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-edit]");
  if (!btn) return;
  const players = await api("/api/players");
  const p = players.find((x) => x.id === Number(btn.dataset.edit));
  if (!p) return;
  openPlayerModal(p);
});

const playerModal = document.getElementById("playerModal");
const importModal = document.getElementById("importModal");

document.getElementById("btnAddPlayer").addEventListener("click", () => openPlayerModal(null));
document.getElementById("modalCancel").addEventListener("click", () => playerModal.close());
document.getElementById("importCancel").addEventListener("click", () => importModal.close());
document.getElementById("btnImport").addEventListener("click", () => {
  document.getElementById("importText").value = "";
  importModal.showModal();
});

function openPlayerModal(p) {
  document.getElementById("modalTitle").textContent = p ? "Edit Player" : "Add Player";
  document.getElementById("editPlayerId").value = p ? p.id : "";
  document.getElementById("fName").value = p?.name || "";
  document.getElementById("fCategory").value = p?.category || "Batter";
  document.getElementById("fPrimary").value = p?.primary_role || "";
  document.getElementById("fSecondary").value = p?.secondary_role || "";
  document.getElementById("fBowlType").value = p?.bowling_type || "";
  document.getElementById("fBowlHand").value = p?.bowling_hand || "";
  document.getElementById("fBatHand").value = p?.batting_hand || "";
  document.getElementById("fBase").value = p?.base_price ?? 1;
  document.getElementById("fBat").value = p?.batting ?? 5;
  document.getElementById("fBowl").value = p?.bowling ?? 5;
  document.getElementById("fPriority").value = p?.priority ?? 5;
  playerModal.showModal();
}

document.getElementById("playerForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = document.getElementById("editPlayerId").value;
  const payload = {
    name: document.getElementById("fName").value.trim(),
    category: document.getElementById("fCategory").value,
    primary_role: document.getElementById("fPrimary").value.trim() || null,
    secondary_role: document.getElementById("fSecondary").value.trim() || null,
    bowling_type: document.getElementById("fBowlType").value.trim() || null,
    bowling_hand: document.getElementById("fBowlHand").value.trim() || null,
    batting_hand: document.getElementById("fBatHand").value.trim() || null,
    base_price: Number(document.getElementById("fBase").value),
    batting: Number(document.getElementById("fBat").value),
    bowling: Number(document.getElementById("fBowl").value),
    priority: Number(document.getElementById("fPriority").value),
  };
  try {
    if (id) {
      await api(`/api/players/${id}`, { method: "PUT", body: JSON.stringify(payload) });
      toast("Player updated");
    } else {
      await api("/api/players", { method: "POST", body: JSON.stringify(payload) });
      toast("Player added");
    }
    playerModal.close();
    await refresh();
  } catch (err) {
    toast(err.message, "error");
  }
});

document.querySelector("#importModal form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const raw = document.getElementById("importText").value.trim();
    const parsed = JSON.parse(raw);
    const result = await api("/api/players/import", {
      method: "POST",
      body: JSON.stringify(parsed),
    });
    toast(`Imported ${result.added} · skipped ${result.skipped}`);
    importModal.close();
    await refresh();
  } catch (err) {
    toast(err.message || "Invalid JSON", "error");
  }
});

/* —— Compare —— */
async function renderCompare() {
  const data = await api("/api/compare");
  const nk = data.nk;
  const ask = data.ask;
  const metrics = [
    { key: "overall_strength", label: "Overall Strength" },
    { key: "batting_strength", label: "Batting Depth" },
    { key: "bowling_strength", label: "Bowling Depth" },
    { key: "allrounder_count", label: "All-rounders" },
    { key: "batter_count", label: "Batters (+ AR)" },
    { key: "bowler_count", label: "Bowlers (+ AR)" },
    { key: "budget_utilization", label: "Budget Utilization %" },
    { key: "remaining_budget", label: "Remaining Budget" },
    { key: "slots_filled", label: "Squad Size" },
    { key: "balance_score", label: "Team Balance" },
  ];

  const maxFor = (key) => Math.max(nk[key] || 0, ask[key] || 0, 0.01);

  document.getElementById("compareGrid").innerHTML = `
    <article class="panel team-card nk">
      <header class="panel-head"><h2>Northern Knights</h2><span class="chip">Mathesh</span></header>
      <p style="color:var(--muted);margin:0 0 1rem;font-size:0.85rem">
        ${nk.slots_filled}/12 · ${fmt(nk.remaining_budget)} pts left · Overall ${fmt(nk.overall_strength)}
      </p>
      ${nk.players.map((p) => `<div style="display:flex;justify-content:space-between;padding:0.3rem 0;border-bottom:1px solid var(--line);font-size:0.85rem">
        <span>${escapeHtml(p.name)}${p.is_captain ? " ★" : ""} <small style="color:var(--muted)">${escapeHtml(p.category)}</small></span>
        <span class="mono" style="color:var(--muted)">${fmt(p.sold_price)}</span>
      </div>`).join("") || "<p style='color:var(--muted)'>Empty squad</p>"}
    </article>
    <article class="panel team-card ask">
      <header class="panel-head"><h2>Agra Super Kings</h2><span class="chip gold">Viswesh</span></header>
      <p style="color:var(--muted);margin:0 0 1rem;font-size:0.85rem">
        ${ask.slots_filled}/12 · ${fmt(ask.remaining_budget)} pts left · Overall ${fmt(ask.overall_strength)}
      </p>
      ${ask.players.map((p) => `<div style="display:flex;justify-content:space-between;padding:0.3rem 0;border-bottom:1px solid var(--line);font-size:0.85rem">
        <span>${escapeHtml(p.name)}${p.is_captain ? " ★" : ""} <small style="color:var(--muted)">${escapeHtml(p.category)}</small></span>
        <span class="mono" style="color:var(--muted)">${fmt(p.sold_price)}</span>
      </div>`).join("") || "<p style='color:var(--muted)'>Empty squad</p>"}
    </article>
    <article class="panel" style="grid-column:1/-1">
      <h3 style="margin:0 0 0.75rem;font-family:var(--display);font-size:1.4rem;letter-spacing:0.04em;font-weight:400">Head-to-Head Metrics</h3>
      ${metrics
        .map((m) => {
          const max = maxFor(m.key);
          const nkp = Math.round(((nk[m.key] || 0) / max) * 100);
          const askp = Math.round(((ask[m.key] || 0) / max) * 100);
          return `
          <div class="compare-metric">
            <div class="label">${m.label}</div>
            <div class="bar-pair">
              <span class="val accent">${fmt(nk[m.key])}</span>
              <div class="track"><div class="fill nk" style="width:${nkp}%"></div></div>
            </div>
            <span style="text-align:center;color:var(--muted);font-size:0.7rem">VS</span>
            <div class="bar-pair right">
              <span class="val accent-gold">${fmt(ask[m.key])}</span>
              <div class="track"><div class="fill ask" style="width:${askp}%"></div></div>
            </div>
          </div>`;
        })
        .join("")}
    </article>
  `;
}

/* —— Reset —— */
document.getElementById("btnReset").addEventListener("click", async () => {
  if (!confirm("Reset the entire auction to the initial player list? This cannot be undone.")) {
    return;
  }
  try {
    await api("/api/reset", { method: "POST", body: "{}" });
    toast("Auction reset");
    await refresh();
  } catch (err) {
    toast(err.message, "error");
  }
});

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* —— Boot —— */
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
    pollTimer = setInterval(async () => {
      await refresh();
      AuctionAuth.applyWriterLocks();
    }, 4000);
  } catch (err) {
    toast("Failed to load auction state: " + err.message, "error");
  }
})();
