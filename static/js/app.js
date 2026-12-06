/* Street Cricket League Auction — frontend */

const TEAM_NAMES = {
  nk: "Northern Knights",
  ask: "Agra Super Kings",
};

let state = null;
let poolFilter = "all";
let poolSearch = "";
let pollTimer = null;
let spinItems = [];
let spinAngle = 0;
let spinBusy = false;

/** Bid step: <5 → 0.2, <10 → 0.5, ≥10 → 1 (10 → 11, not 10.5) */
function bidStep(amount) {
  const a = Number(amount) || 0;
  if (a < 5) return 0.2;
  if (a < 10) return 0.5;
  return 1;
}

function roundBid(n) {
  return Math.round(Number(n) * 10) / 10;
}

function nextBidAmount(current, hasLeader) {
  const cur = Number(current) || 0;
  if (!hasLeader) return roundBid(cur);
  return roundBid(cur + bidStep(cur));
}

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
  if (btn.dataset.view === "spin") {
    refreshSpinWheel();
    drawSpinWheel();
  }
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
    const hasLeader = !!auction.bidding_team;
    const next = nextBidAmount(bid, hasLeader);
    if (document.activeElement !== input) {
      input.value = next;
      input.min = next;
      input.step = bidStep(hasLeader ? bid : next);
    }

    const qb = document.getElementById("quickBids");
    const suggestions = [];
    if (!hasLeader) {
      suggestions.push({ val: roundBid(bid), label: `Base ${fmt(bid)}` });
      let walk = roundBid(bid);
      for (let i = 0; i < 3; i++) {
        walk = roundBid(walk + bidStep(walk));
        suggestions.push({ val: walk, label: fmt(walk) });
      }
    } else {
      let walk = Number(bid);
      for (let i = 0; i < 4; i++) {
        const step = bidStep(walk);
        walk = roundBid(walk + step);
        suggestions.push({
          val: walk,
          label: i === 0 ? `+${fmt(step)} → ${fmt(walk)}` : fmt(walk),
        });
      }
    }
    qb.innerHTML = suggestions
      .map((s) => `<button type="button" data-bid="${s.val}">${s.label}</button>`)
      .join("");

    const hint = document.getElementById("bidStepHint");
    if (hint) {
      const step = bidStep(bid);
      hint.textContent = hasLeader
        ? `Next raise +${fmt(step)} (<5→0.2 · <10→0.5 · ≥10→1)`
        : `Open at base · then <5→+0.2 · <10→+0.5 · ≥10→+1`;
    }

    const undoBidBtn = document.getElementById("btnUndoBid");
    if (undoBidBtn) {
      undoBidBtn.disabled = !hasLeader;
    }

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

document.getElementById("btnUndoBid")?.addEventListener("click", async () => {
  if (!AuctionAuth.canWrite()) {
    toast("Writer or admin required to undo a bid", "error");
    return;
  }
  try {
    const result = await api("/api/auction/undo-bid", {
      method: "POST",
      body: "{}",
    });
    toast(result.message || "Last bid undone");
    await refresh();
  } catch (err) {
    toast(err.message, "error");
  }
});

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
        ${nk.slots_filled}/${nk.max_players || 13} · ${fmt(nk.remaining_budget)} pts left · Overall ${fmt(nk.overall_strength)}
      </p>
      ${nk.players.map((p) => `<div style="display:flex;justify-content:space-between;padding:0.3rem 0;border-bottom:1px solid var(--line);font-size:0.85rem">
        <span>${escapeHtml(p.name)}${p.is_captain ? " ★" : ""} <small style="color:var(--muted)">${escapeHtml(p.category)}</small></span>
        <span class="mono" style="color:var(--muted)">${fmt(p.sold_price)}</span>
      </div>`).join("") || "<p style='color:var(--muted)'>Empty squad</p>"}
    </article>
    <article class="panel team-card ask">
      <header class="panel-head"><h2>Agra Super Kings</h2><span class="chip gold">Viswesh</span></header>
      <p style="color:var(--muted);margin:0 0 1rem;font-size:0.85rem">
        ${ask.slots_filled}/${ask.max_players || 13} · ${fmt(ask.remaining_budget)} pts left · Overall ${fmt(ask.overall_strength)}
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

/* —— Spin wheel —— */
function drawSpinWheel(rotationDeg = spinAngle) {
  const canvas = document.getElementById("spinCanvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const size = canvas.width;
  const cx = size / 2;
  const cy = size / 2;
  const r = size / 2 - 4;
  ctx.clearRect(0, 0, size, size);

  const items = spinItems.length
    ? spinItems
    : [{ label: "Add items", color: "#1e3a5f" }];
  const n = items.length;
  const slice = (Math.PI * 2) / n;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((rotationDeg * Math.PI) / 180);
  ctx.translate(-cx, -cy);

  for (let i = 0; i < n; i++) {
    const start = i * slice - Math.PI / 2;
    const end = start + slice;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, start, end);
    ctx.closePath();
    ctx.fillStyle = items[i].color || "#1e3a5f";
    ctx.fill();
    ctx.strokeStyle = "rgba(5,11,24,0.55)";
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(start + slice / 2);
    ctx.textAlign = "right";
    ctx.fillStyle = "#050b18";
    ctx.font = "bold 13px DM Sans, sans-serif";
    const text = String(items[i].label || "").slice(0, 18);
    ctx.fillText(text, r - 10, 4);
    ctx.restore();
  }
  ctx.restore();

  // Hub
  ctx.beginPath();
  ctx.arc(cx, cy, 18, 0, Math.PI * 2);
  ctx.fillStyle = "#050b18";
  ctx.fill();
  ctx.strokeStyle = "#00e676";
  ctx.lineWidth = 2;
  ctx.stroke();
}

function renderSpinList() {
  const host = document.getElementById("spinList");
  if (!host) return;
  if (!spinItems.length) {
    host.innerHTML = `<li class="spin-empty">No options yet — admin can add prizes or challenges</li>`;
    drawSpinWheel();
    return;
  }
  const admin = AuctionAuth.isAdmin();
  host.innerHTML = spinItems
    .map(
      (it) => `
    <li>
      <span class="spin-swatch" style="background:${escapeHtml(it.color || "#1e3a5f")}"></span>
      <span>${escapeHtml(it.label)}</span>
      ${
        admin
          ? `<button type="button" class="btn btn-ghost spin-del" data-spin-del="${it.id}">✕</button>`
          : ""
      }
    </li>`
    )
    .join("");
  drawSpinWheel();
}

async function refreshSpinWheel() {
  try {
    spinItems = await api("/api/spin-wheel");
    renderSpinList();
  } catch (err) {
    console.warn("spin wheel", err);
  }
}

document.getElementById("btnSpinAdd")?.addEventListener("click", async () => {
  const input = document.getElementById("spinLabel");
  const label = (input?.value || "").trim();
  if (!label) {
    toast("Enter a spin option", "error");
    return;
  }
  try {
    await api("/api/spin-wheel", {
      method: "POST",
      body: JSON.stringify({ label }),
    });
    input.value = "";
    toast("Added to spin wheel");
    await refreshSpinWheel();
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("spinLabel")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    document.getElementById("btnSpinAdd")?.click();
  }
});

document.getElementById("btnSpinClear")?.addEventListener("click", async () => {
  if (!confirm("Clear all spin wheel items?")) return;
  try {
    await api("/api/spin-wheel/clear", { method: "POST", body: "{}" });
    toast("Spin wheel cleared");
    await refreshSpinWheel();
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("spinList")?.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-spin-del]");
  if (!btn) return;
  try {
    await api(`/api/spin-wheel/${btn.dataset.spinDel}`, { method: "DELETE" });
    await refreshSpinWheel();
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("btnSpin")?.addEventListener("click", () => {
  if (spinBusy) return;
  if (!spinItems.length) {
    toast("Add items to the wheel first", "error");
    return;
  }
  spinBusy = true;
  const btn = document.getElementById("btnSpin");
  if (btn) btn.disabled = true;
  const n = spinItems.length;
  const slice = 360 / n;
  const pick = Math.floor(Math.random() * n);
  // Pointer is at top; wheel rotates clockwise in our draw
  const target =
    spinAngle + 360 * 5 + (360 - (pick * slice + slice / 2)) - (spinAngle % 360);
  const start = performance.now();
  const duration = 4200;
  const from = spinAngle;

  function frame(now) {
    const t = Math.min(1, (now - start) / duration);
    const ease = 1 - Math.pow(1 - t, 3);
    spinAngle = from + (target - from) * ease;
    drawSpinWheel(spinAngle);
    if (t < 1) {
      requestAnimationFrame(frame);
    } else {
      spinAngle = target;
      drawSpinWheel(spinAngle);
      const winner = spinItems[pick];
      const result = document.getElementById("spinResult");
      if (result) result.textContent = winner?.label || "—";
      toast(`Wheel landed on: ${winner?.label || "—"}`);
      spinBusy = false;
      if (btn) btn.disabled = false;
      AuctionAuth.applyWriterLocks();
    }
  }
  requestAnimationFrame(frame);
});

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
    await Promise.all([refresh(), refreshSpinWheel()]);
    AuctionAuth.applyWriterLocks();
    pollTimer = setInterval(async () => {
      await refresh();
      AuctionAuth.applyWriterLocks();
    }, 4000);
  } catch (err) {
    toast("Failed to load auction state: " + err.message, "error");
  }
})();
