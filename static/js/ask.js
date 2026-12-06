/* ASK War Room — tiered targets, opponent intel, traps, bid plans */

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
let tierFilter = "all";
let refreshBusy = false;

function saveFormState() {
  return {
    playerId: document.getElementById("targetSelect")?.value || "",
    tier: document.getElementById("tierSelect")?.value || "mid",
    maxBid: document.getElementById("maxBid")?.value || "",
    notes: document.getElementById("targetNotes")?.value || "",
  };
}

function restoreFormState(saved) {
  if (!saved) return;
  const sel = document.getElementById("targetSelect");
  const tier = document.getElementById("tierSelect");
  const maxBid = document.getElementById("maxBid");
  const notes = document.getElementById("targetNotes");
  if (tier && saved.tier) tier.value = saved.tier;
  if (maxBid) maxBid.value = saved.maxBid;
  if (notes) notes.value = saved.notes;
  // Restore player selection if still in the dropdown
  if (sel && saved.playerId) {
    const exists = [...sel.options].some((o) => o.value === String(saved.playerId));
    if (exists) sel.value = String(saved.playerId);
  }
}

async function refresh() {
  if (refreshBusy) return;
  refreshBusy = true;
  const saved = saveFormState();
  try {
    const [brief, players] = await Promise.all([
      api("/api/ask/briefing"),
      api("/api/players?status=available"),
    ]);
    briefing = brief;
    availablePlayers = players;
    renderAll();
    restoreFormState(saved);
  } finally {
    refreshBusy = false;
  }
}

function renderAll() {
  const {
    ask,
    needs,
    budget_plan,
    targets,
    engine_picks,
    live_brief,
    auction,
    focus,
    opponent_intel,
    trap_playbook,
  } = briefing;

  document.getElementById("askRem").textContent = fmt(budget_plan.remaining);
  document.getElementById("askSlots").textContent =
    `${budget_plan.slots_remaining} slots · ${ask.slots_filled}/${ask.max_players || 13}`;
  document.getElementById("askAvg").textContent = fmt(budget_plan.avg_per_slot);
  document.getElementById("askCap").textContent = fmt(budget_plan.hard_cap_next);
  document.getElementById("askNextSpend").textContent = fmt(budget_plan.recommended_next_spend);
  const next = focus?.next_pick;
  document.getElementById("askNextName").textContent = next
    ? `Focus: ${next.player.name} (${(next.tier || "").toUpperCase()})`
    : "Add HIGH targets to focus";

  document.getElementById("focusStrip").innerHTML = `
    <div class="focus-chip high"><b>${focus?.high_count ?? 0}</b> HIGH must-haves</div>
    <div class="focus-chip mid"><b>${focus?.mid_count ?? 0}</b> MID value</div>
    <div class="focus-chip low"><b>${focus?.low_count ?? 0}</b> LOW / traps</div>
    <div class="focus-chip tip">
      ${
        next
          ? `Next focus <strong>${escapeHtml(next.player.name)}</strong> — open ${fmt(next.bid_plan.open)} · sweet ${fmt(next.bid_plan.sweet)} · stop ${fmt(next.bid_plan.hard_stop)}`
          : "Build your HIGH list first — those drive the auction plan"
      }
    </div>
  `;

  const header = document.getElementById("headerLive");
  if (live_brief) {
    header.textContent = `LIVE · ${live_brief.player.name} · ${fmt(live_brief.current_bid)} pts · ${live_brief.action}`;
    header.classList.add("hot");
  } else {
    header.textContent =
      auction?.status === "live" ? "Auction live" : "Idle · waiting for next player";
    header.classList.remove("hot");
  }

  renderLiveAlert(live_brief);
  renderTargetSelect(targets);
  renderTargets(targets);
  renderOpponent(opponent_intel);
  renderTraps(trap_playbook || []);
  document.getElementById("askSquadList").innerHTML = squadHtml(ask.players);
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
  const plan = live.bid_plan || {};
  const tier = live.tier ? live.tier.toUpperCase() : "OFF-LIST";
  el.innerHTML = `
    <div>
      <div class="stat-label">
        ${live.on_wishlist ? "YOUR TARGET IS LIVE" : "ON THE BLOCK"}
        · <span class="tier-pill ${live.tier || "mid"}">${tier}</span>
      </div>
      <h3 class="la-name">${escapeHtml(p.name)}</h3>
      <div style="color:var(--muted);font-size:0.85rem">
        ${escapeHtml(p.category)} · Base ${fmt(p.base_price)} · Now ${fmt(live.current_bid)}
        · Lead: ${live.leading === "ask" ? "ASK (you)" : live.leading === "nk" ? "Northern Knights" : "—"}
      </div>
      <p style="margin:0.55rem 0 0;font-size:0.95rem">${escapeHtml(live.advice || "")}</p>
      ${live.trap_hint ? `<div class="trap-callout">${escapeHtml(live.trap_hint)}</div>` : ""}
      <div class="bid-plan-row">
        <span><em>Open</em><b>${fmt(plan.open)}</b></span>
        <span><em>Sweet</em><b>${fmt(plan.sweet)}</b></span>
        <span><em>Stretch</em><b>${fmt(plan.stretch)}</b></span>
        <span><em>Hard stop</em><b>${fmt(plan.hard_stop)}</b></span>
      </div>
    </div>
    <div class="la-action action-badge ${live.action}">${escapeHtml(live.action)}</div>
  `;
}

function renderTargetSelect(targets) {
  const taken = new Set((targets || []).map((t) => t.player.id));
  const sel = document.getElementById("targetSelect");
  if (!sel) return;
  const prev = sel.value;
  const opts = availablePlayers
    .filter((p) => !p.is_captain && !taken.has(p.id))
    .sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));
  sel.innerHTML =
    `<option value="">Select player…</option>` +
    opts
      .map(
        (p) =>
          `<option value="${p.id}">${escapeHtml(p.name)} · ${escapeHtml(p.category)} · ${fmt(p.base_price)}</option>`
      )
      .join("");
  // Keep current choice if still available (live poll must not wipe selection)
  if (prev && [...sel.options].some((o) => o.value === prev)) {
    sel.value = prev;
  }
}

function renderTargets(targets) {
  const host = document.getElementById("targetList");
  const all = targets || [];
  let list = all;
  if (tierFilter !== "all") {
    list = all.filter((t) => (t.tier || "mid") === tierFilter);
  }
  if (!all.length) {
    host.innerHTML = `<p style="color:var(--muted)">No targets yet — pick a player, choose HIGH / MID / LOW, then tap <strong>Add</strong>.</p>`;
    return;
  }
  if (!list.length) {
    host.innerHTML = `<p style="color:var(--muted)">No <strong>${tierFilter.toUpperCase()}</strong> targets — switch to All, or add one in this tier. (${all.length} total on your list)</p>`;
    return;
  }
  host.innerHTML = list
    .map((t) => {
      const p = t.player;
      const plan = t.bid_plan || {};
      const tier = t.tier || "mid";
      return `
      <article class="target-card ${t.action} tier-${tier} ${t.is_live ? "live-now" : ""}">
        <div class="target-top">
          <div>
            <div class="tier-pill ${tier}">${tier.toUpperCase()}</div>
            <h3>${escapeHtml(p.name)}${t.is_live ? " · LIVE" : ""}</h3>
            <div class="target-meta">
              ${escapeHtml(p.category)}
              ${p.bowling_type ? " · " + escapeHtml(p.bowling_type) : ""}
              · ${escapeHtml(p.status)}
              ${t.notes ? " · “" + escapeHtml(t.notes) + "”" : ""}
            </div>
          </div>
          <span class="action-badge ${t.action}">${escapeHtml(t.action)}</span>
        </div>
        <div class="bid-plan-row compact">
          <span><em>Open</em><b>${fmt(plan.open)}</b></span>
          <span><em>Sweet</em><b>${fmt(plan.sweet)}</b></span>
          <span><em>Stretch</em><b>${fmt(plan.stretch)}</b></span>
          <span><em>Stop</em><b>${fmt(plan.hard_stop)}</b></span>
        </div>
        <div class="target-nums">
          <span class="mini-chip">Base ${fmt(p.base_price)}</span>
          <span class="mini-chip">Your max ${t.max_bid != null ? fmt(t.max_bid) : "auto"}</span>
          <span class="mini-chip">Bat ${fmt(p.batting)}</span>
          <span class="mini-chip">Bowl ${fmt(p.bowling)}</span>
        </div>
        <ul class="target-reasons">${(t.reasons || []).map((r) => `<li>${escapeHtml(r)}</li>`).join("")}</ul>
        ${t.trap_hint ? `<div class="trap-callout">${escapeHtml(t.trap_hint)}</div>` : ""}
        ${t.live_advice ? `<div class="live-advice">${escapeHtml(t.live_advice)}</div>` : ""}
        <div class="target-actions" data-writer-only>
          <button class="btn btn-ghost" data-tier-set="${t.wishlist_id}" data-tier="high">HIGH</button>
          <button class="btn btn-ghost" data-tier-set="${t.wishlist_id}" data-tier="mid">MID</button>
          <button class="btn btn-ghost" data-tier-set="${t.wishlist_id}" data-tier="low">LOW</button>
          <button class="btn btn-ghost" data-edit="${t.wishlist_id}" data-max="${t.max_bid ?? ""}" data-tier="${t.tier}">Max bid</button>
          <button class="btn btn-ghost" data-remove="${t.wishlist_id}">Remove</button>
        </div>
      </article>`;
    })
    .join("");
  AuctionAuth.applyWriterLocks(host);
}

function renderOpponent(opp) {
  if (!opp) return;
  const pressure = document.getElementById("nkPressure");
  pressure.textContent = `Pressure ${opp.pressure || "—"}`;
  pressure.className = `chip ${opp.pressure === "high" ? "" : "gold"}`;

  document.getElementById("nkBoard").innerHTML = `
    <div class="opp-stats">
      <div><em>Budget left</em><b class="mono">${fmt(opp.remaining_budget)}</b></div>
      <div><em>Slots</em><b class="mono">${opp.slots_remaining}</b></div>
      <div><em>Avg/slot</em><b class="mono">${fmt(opp.avg_per_slot)}</b></div>
      <div><em>Bat str</em><b class="mono">${fmt(opp.batting_strength)}</b></div>
      <div><em>Bowl str</em><b class="mono">${fmt(opp.bowling_strength)}</b></div>
      <div><em>ARs</em><b class="mono">${opp.allrounder_count}</b></div>
    </div>
    <div class="target-nums" style="margin-top:0.65rem">
      <span class="mini-chip">NK bat need ${fmt(opp.needs?.batting)}</span>
      <span class="mini-chip">NK bowl need ${fmt(opp.needs?.bowling)}</span>
      <span class="mini-chip">NK AR need ${fmt(opp.needs?.allrounder)}</span>
    </div>
  `;
  document.getElementById("nkWeak").innerHTML = `
    <strong>Weak side:</strong> ${escapeHtml(opp.weak_side || "balanced")}
    · Captain ${escapeHtml(opp.captain || "—")}
  `;
  document.getElementById("nkSquadList").innerHTML = squadHtml(opp.players || []);
}

function renderTraps(traps) {
  const host = document.getElementById("trapList");
  if (!traps.length) {
    host.innerHTML = `<p style="color:var(--muted)">No trap signal yet.</p>`;
    return;
  }
  host.innerHTML = traps
    .map(
      (t) => `
    <div class="trap-card">
      <h4>${escapeHtml(t.title)}</h4>
      <p class="trap-move">${escapeHtml(t.move)}</p>
      <p class="trap-why">${escapeHtml(t.why)}</p>
    </div>`
    )
    .join("");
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
        <div class="stat-label">#${i + 1} · score ${fmt(r.score)}${r.on_wishlist ? " · listed" : ""}</div>
        <h3>${escapeHtml(p.name)}</h3>
        <div class="target-nums">
          <span class="mini-chip">${escapeHtml(p.category)}</span>
          <span class="mini-chip">Base ${fmt(p.base_price)}</span>
          <span class="mini-chip">~${fmt(r.suggested_max_bid)} max</span>
        </div>
        <ul class="target-reasons">${(r.reasons || []).slice(0, 3).map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>
        ${
          r.on_wishlist
            ? ""
            : `<div class="target-actions" data-writer-only>
                <button class="btn btn-ask" data-quick-add="${p.id}" data-tier="high">+ HIGH</button>
                <button class="btn btn-ghost" data-quick-add="${p.id}" data-tier="mid">+ MID</button>
                <button class="btn btn-ghost" data-quick-add="${p.id}" data-tier="low">+ LOW</button>
              </div>`
        }
      </article>`;
    })
    .join("");
  AuctionAuth.applyWriterLocks(grid);
}

document.getElementById("tierTabs").addEventListener("click", (e) => {
  const tab = e.target.closest("[data-tier-filter]");
  if (!tab) return;
  document.querySelectorAll(".tier-tab").forEach((t) => t.classList.remove("active"));
  tab.classList.add("active");
  tierFilter = tab.dataset.tierFilter;
  if (briefing) renderTargets(briefing.targets || []);
});

document.getElementById("btnAddTarget").addEventListener("click", async () => {
  const playerId = Number(document.getElementById("targetSelect").value);
  if (!playerId) {
    toast("Select a player first, then tap Add", "error");
    return;
  }
  const tier = document.getElementById("tierSelect").value || "mid";
  const maxRaw = document.getElementById("maxBid").value;
  const notes = document.getElementById("targetNotes").value.trim();
  const btn = document.getElementById("btnAddTarget");
  btn.disabled = true;
  try {
    await api("/api/ask/wishlist", {
      method: "POST",
      body: JSON.stringify({
        player_id: playerId,
        tier,
        max_bid: maxRaw === "" ? null : Number(maxRaw),
        notes,
      }),
    });
    document.getElementById("targetNotes").value = "";
    document.getElementById("maxBid").value = "";
    document.getElementById("targetSelect").value = "";
    // Always show the full list so the new target is visible
    tierFilter = "all";
    document.querySelectorAll(".tier-tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.tierFilter === "all");
    });
    toast(`Added to target list as ${tier.toUpperCase()}`);
    await refresh();
  } catch (err) {
    toast(err.message || "Could not add target", "error");
  } finally {
    btn.disabled = false;
    AuctionAuth.applyWriterLocks();
  }
});

document.getElementById("targetList").addEventListener("click", async (e) => {
  const remove = e.target.closest("[data-remove]");
  const tierBtn = e.target.closest("[data-tier-set]");
  const edit = e.target.closest("[data-edit]");
  try {
    if (remove) {
      await api(`/api/ask/wishlist/${remove.dataset.remove}`, { method: "DELETE" });
      toast("Removed");
      await refresh();
      return;
    }
    if (tierBtn) {
      await api(`/api/ask/wishlist/${tierBtn.dataset.tierSet}`, {
        method: "PUT",
        body: JSON.stringify({ tier: tierBtn.dataset.tier }),
      });
      toast(`Set ${tierBtn.dataset.tier.toUpperCase()}`);
      await refresh();
      return;
    }
    if (edit) {
      const maxBid = prompt("Max bid (blank = auto ceiling)", edit.dataset.max);
      if (maxBid == null) return;
      await api(`/api/ask/wishlist/${edit.dataset.edit}`, {
        method: "PUT",
        body: JSON.stringify({
          tier: edit.dataset.tier,
          max_bid: maxBid === "" ? null : Number(maxBid),
        }),
      });
      toast("Updated");
      await refresh();
    }
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("engineGrid").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-quick-add]");
  if (!btn) return;
  try {
    await api("/api/ask/wishlist", {
      method: "POST",
      body: JSON.stringify({
        player_id: Number(btn.dataset.quickAdd),
        tier: btn.dataset.tier || "mid",
      }),
    });
    toast(`Added as ${(btn.dataset.tier || "mid").toUpperCase()}`);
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
