/* Shared auth helpers */

window.AuctionAuth = {
  me: null,

  async api(path, options = {}) {
    const res = await fetch(path, {
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });
    if (res.status === 401) {
      const next = encodeURIComponent(location.pathname + location.search);
      location.href = `/login?next=${next}`;
      throw new Error("Login required");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || res.statusText || "Request failed");
    }
    return data;
  },

  async loadMe() {
    try {
      this.me = await this.api("/api/me");
      return this.me;
    } catch {
      this.me = null;
      return null;
    }
  },

  canWrite() {
    return !!(this.me && this.me.can_write);
  },

  isAdmin() {
    return !!(this.me && this.me.is_admin);
  },

  canAccessAsk() {
    return !!(this.me && this.me.can_access_ask);
  },

  async logout() {
    await this.api("/api/logout", { method: "POST", body: "{}" });
    location.href = "/login";
  },

  applyWriterLocks(root = document) {
    const writable = this.canWrite();
    const admin = this.isAdmin();
    const askOk = this.canAccessAsk();
    root.querySelectorAll("[data-writer-only]").forEach((el) => {
      if (writable) {
        el.classList.remove("is-locked");
        el.querySelectorAll("button, input, select, textarea").forEach((c) => {
          if (c.dataset.keepDisabled) return;
          c.disabled = false;
        });
      } else {
        el.classList.add("is-locked");
        el.querySelectorAll("button, input, select, textarea").forEach((c) => {
          c.disabled = true;
        });
      }
    });
    root.querySelectorAll("[data-admin-only]").forEach((el) => {
      if (admin) {
        el.style.display = "";
        el.classList.remove("is-locked");
        el.querySelectorAll("button, input, select, textarea").forEach((c) => {
          if (c.dataset.keepDisabled) return;
          c.disabled = false;
        });
      } else {
        el.style.display = "none";
      }
    });
    root.querySelectorAll("[data-ask-only]").forEach((el) => {
      el.style.display = askOk ? "" : "none";
    });
  },
};
