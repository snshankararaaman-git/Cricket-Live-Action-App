function toast(message, type = "ok") {
  const host = document.getElementById("toastHost");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  host.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

async function loadUsers() {
  const users = await AuctionAuth.api("/api/users");
  const body = document.getElementById("usersBody");
  body.innerHTML = users
    .map(
      (u) => `
    <tr>
      <td><strong>${escapeHtml(u.email)}</strong></td>
      <td>${escapeHtml(u.name)}</td>
      <td><span class="role-badge ${u.role}">${u.role}</span></td>
      <td>${u.active ? "Active" : "Off"}</td>
      <td>
        <button class="btn btn-ghost" data-role="${u.id}" data-current="${u.role}">Role</button>
        <button class="btn btn-ghost" data-pass="${u.id}">Reset pwd</button>
        <button class="btn btn-ghost" data-toggle="${u.id}" data-active="${u.active}">${u.active ? "Disable" : "Enable"}</button>
        <button class="btn btn-ghost" data-del="${u.id}">Remove</button>
      </td>
    </tr>`
    )
    .join("");
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

document.getElementById("addForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const payload = {
    email: document.getElementById("fEmail").value.trim(),
    name: document.getElementById("fName").value.trim(),
    role: document.getElementById("fRole").value,
  };
  const pass = document.getElementById("fPass").value.trim();
  if (pass) payload.password = pass;
  try {
    const result = await AuctionAuth.api("/api/users", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    document.getElementById("tempPass").textContent =
      `Share with ${result.user.email}: password = ${result.temp_password}`;
    document.getElementById("fEmail").value = "";
    document.getElementById("fName").value = "";
    document.getElementById("fPass").value = "";
    toast("Access granted");
    await loadUsers();
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("usersBody").addEventListener("click", async (e) => {
  const roleBtn = e.target.closest("[data-role]");
  const passBtn = e.target.closest("[data-pass]");
  const toggleBtn = e.target.closest("[data-toggle]");
  const delBtn = e.target.closest("[data-del]");
  try {
    if (roleBtn) {
      const next = prompt("Role: viewer / writer / admin", roleBtn.dataset.current);
      if (!next) return;
      await AuctionAuth.api(`/api/users/${roleBtn.dataset.role}`, {
        method: "PUT",
        body: JSON.stringify({ role: next.trim().toLowerCase() }),
      });
      toast("Role updated");
      await loadUsers();
    }
    if (passBtn) {
      const pwd = prompt("New password (min 6 chars)");
      if (!pwd) return;
      await AuctionAuth.api(`/api/users/${passBtn.dataset.pass}`, {
        method: "PUT",
        body: JSON.stringify({ password: pwd }),
      });
      toast("Password reset");
    }
    if (toggleBtn) {
      const active = toggleBtn.dataset.active === "1" || toggleBtn.dataset.active === "true";
      await AuctionAuth.api(`/api/users/${toggleBtn.dataset.toggle}`, {
        method: "PUT",
        body: JSON.stringify({ active: !active }),
      });
      toast(active ? "Disabled" : "Enabled");
      await loadUsers();
    }
    if (delBtn) {
      if (!confirm("Remove this user's access?")) return;
      await AuctionAuth.api(`/api/users/${delBtn.dataset.del}`, { method: "DELETE" });
      toast("Removed");
      await loadUsers();
    }
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("btnLogout").addEventListener("click", () => AuctionAuth.logout());

(async function boot() {
  const me = await AuctionAuth.loadMe();
  if (!me?.is_admin) {
    location.href = "/";
    return;
  }
  document.getElementById("shareHint").textContent =
    `Signed in as ${me.user.email} (${me.user.role})`;
  const host = location.host;
  document.getElementById("shareLan").textContent = `${location.protocol}//${host}`;
  await loadUsers();
})();
