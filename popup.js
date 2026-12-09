// Popup UI: renders the cached snapshot instantly, then asks the background
// worker for a fresh one.

const $ = (id) => document.getElementById(id);

let countdownTimer = null;

document.addEventListener("DOMContentLoaded", async () => {
  await initSettingsUI();

  const { snapshot } = await chrome.storage.local.get("snapshot");
  if (snapshot) render(snapshot);

  refresh();

  $("refresh").addEventListener("click", refresh);
  $("settings-toggle").addEventListener("click", () =>
    $("settings").classList.toggle("hidden")
  );
});

function refresh() {
  $("refresh").classList.add("spinning");
  chrome.runtime.sendMessage({ type: "refresh" }, (snap) => {
    $("refresh").classList.remove("spinning");
    if (chrome.runtime.lastError || !snap) return;
    render(snap);
  });
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

async function render(snap) {
  const settings = await getSettings();
  $("loading").classList.add("hidden");

  // Error state
  const errBox = $("error");
  if (snap.error) {
    errBox.classList.remove("hidden");
    const isAuth = snap.error.code === "auth";
    $("error-text").textContent = isAuth
      ? "You're not logged in to claude.ai in this browser."
      : "Couldn't load usage: " + snap.error.message;
    $("login-link").classList.toggle("hidden", !isAuth);
  } else {
    errBox.classList.add("hidden");
  }

  // Plan badge + org picker
  if (snap.plan) {
    $("plan-badge").textContent = snap.plan;
    $("plan-badge").classList.remove("hidden");
  }
  renderOrgPicker(snap, settings);

  // Limit bars (Pro / Max / Team — real percentages from claude.ai)
  const limitsBox = $("limits");
  limitsBox.innerHTML = "";
  for (const limit of snap.limits) {
    limitsBox.appendChild(limitRow(limit, settings.threshold));
  }

  // Free-plan panel (real message counts from your account history)
  const freePanel = $("free-panel");
  if (snap.limits.length === 0 && snap.free) {
    freePanel.classList.remove("hidden");
    const f = snap.free;
    const cap = Math.max(1, settings.freeCap);
    if (f.active) {
      const pct = Math.min(100, (f.used / cap) * 100);
      $("free-count").textContent = `${f.used} / ~${cap}`;
      setBar($("free-bar"), pct, settings.threshold);
      $("free-reset").textContent =
        `Window started ${fmtTime(f.windowStart)} · resets ${resetPhrase(f.resetsAt)}`;
      startCountdown(f.resetsAt);
    } else {
      $("free-count").textContent = "0";
      setBar($("free-bar"), 0, settings.threshold);
      $("free-reset").textContent =
        "No active window — your next message starts a fresh 5-hour window.";
    }
  } else {
    freePanel.classList.add("hidden");
  }

  if (snap.fetchedAt) {
    $("updated").classList.remove("hidden");
    $("updated").textContent = "Updated " + fmtTime(new Date(snap.fetchedAt).toISOString());
  }
}

function limitRow(limit, threshold) {
  const wrap = document.createElement("div");
  wrap.className = "limit";

  const head = document.createElement("div");
  head.className = "limit-head";
  const label = document.createElement("span");
  label.className = "limit-label";
  label.textContent = limit.label;
  const pct = document.createElement("span");
  pct.className = "limit-pct";
  pct.textContent = Math.round(limit.pct) + "%";
  head.append(label, pct);

  const bar = document.createElement("div");
  bar.className = "bar";
  const fill = document.createElement("div");
  fill.className = "bar-fill";
  bar.appendChild(fill);
  setBar(fill, limit.pct, threshold);

  const reset = document.createElement("div");
  reset.className = "limit-reset";
  reset.textContent = limit.resetsAt
    ? "Resets " + resetPhrase(limit.resetsAt)
    : "No usage in this window yet";

  wrap.append(head, bar, reset);
  return wrap;
}

function setBar(el, pct, threshold) {
  el.style.width = Math.min(100, Math.max(0, pct)) + "%";
  el.classList.toggle("red", pct >= threshold);
  el.classList.toggle("amber", pct >= threshold * 0.75 && pct < threshold);
}

function resetPhrase(iso) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const diff = t - Date.now();
  const abs = fmtTime(iso);
  if (diff <= 0) return "any moment now";
  const h = Math.floor(diff / 3600000);
  const m = Math.round((diff % 3600000) / 60000);
  const rel = h > 0 ? `${h}h ${m}m` : `${m}m`;
  const sameDay = new Date(t).toDateString() === new Date().toDateString();
  return `in ${rel} (${abs}${sameDay ? "" : " tomorrow"})`;
}

function fmtTime(iso) {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  } catch {
    return iso;
  }
}

function startCountdown(resetsAt) {
  if (countdownTimer) clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    const el = $("free-reset");
    if (!el || Date.parse(resetsAt) < Date.now()) {
      clearInterval(countdownTimer);
      return;
    }
  }, 30000);
}

function renderOrgPicker(snap, settings) {
  const row = $("org-row");
  const select = $("org-select");
  if (!snap.orgs || snap.orgs.length <= 1) {
    row.classList.add("hidden");
    return;
  }
  row.classList.remove("hidden");
  select.innerHTML = "";
  for (const org of snap.orgs) {
    const opt = document.createElement("option");
    opt.value = org.uuid;
    opt.textContent = `${org.name} (${org.plan})`;
    if (snap.org && org.uuid === snap.org.uuid) opt.selected = true;
    select.appendChild(opt);
  }
  select.onchange = async () => {
    await saveSettings({ orgId: select.value });
    refresh();
  };
}

// ---------------------------------------------------------------------------
// Settings UI
// ---------------------------------------------------------------------------

async function initSettingsUI() {
  const s = await getSettings();

  $("badge-mode").value = s.badgeMode;
  updateBadgeHint(s.badgeMode);
  $("badge-mode").addEventListener("change", async () => {
    const mode = $("badge-mode").value;
    await saveSettings({ badgeMode: mode });
    updateBadgeHint(mode);
    refresh(); // redraws the icon immediately
  });

  $("threshold").value = s.threshold;
  $("threshold-value").textContent = s.threshold;
  $("free-cap").value = s.freeCap;
  $("poll-minutes").value = String(s.pollMinutes);
  $("org-id").value = s.orgId;

  $("threshold").addEventListener("input", () => {
    $("threshold-value").textContent = $("threshold").value;
  });
  $("threshold").addEventListener("change", async () => {
    await saveSettings({ threshold: Number($("threshold").value) });
    refresh();
  });

  $("free-cap").addEventListener("change", async () => {
    const v = Math.max(1, Number($("free-cap").value) || 20);
    await saveSettings({ freeCap: v });
    refresh();
  });

  $("poll-minutes").addEventListener("change", async () => {
    await saveSettings({ pollMinutes: Number($("poll-minutes").value) });
    chrome.runtime.sendMessage({ type: "reschedule" });
  });

  $("org-id").addEventListener("change", async () => {
    const input = $("org-id");
    const value = input.value.trim();
    // Must be empty (auto-detect) or a UUID; anything else is refused so it
    // can never be spliced into a request URL.
    if (value !== "" && !isUuid(value)) {
      input.setCustomValidity(
        "That doesn't look like an organization ID (expected xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)."
      );
      input.reportValidity();
      return;
    }
    input.setCustomValidity("");
    await saveSettings({ orgId: value });
    refresh();
  });
}

function updateBadgeHint(mode) {
  const hints = {
    both: "Two rounded badges on the icon — session % on top, weekly % below. Free plan has no weekly limit, so only the session number shows.",
    session: "Your rolling 5-hour window — the number that resets during the day.",
    weekly: "The worst of your 7-day limits (all models, Opus, Sonnet)."
  };
  $("badge-hint").textContent = hints[mode] || "";
}
