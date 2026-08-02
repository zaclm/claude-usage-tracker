// Shared API layer — used by both the popup and the background service worker.
// Talks to claude.ai's own internal API using the browser's logged-in session
// cookie, so the numbers are the real server-side ones (they include messages
// sent from your phone, the desktop app, etc). No API key needed.

const CLAUDE_BASE = "https://claude.ai";
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;

const DEFAULT_SETTINGS = {
  orgId: "",          // manual override; auto-discovered when empty
  threshold: 80,      // warn at this % utilization
  freeCap: 20,        // assumed messages per 5h window on Free (adjustable)
  pollMinutes: 10,
  badgeMode: "both"   // "both" | "session" | "weekly" — what the icon shows
};

class ApiError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // "auth" | "http" | "network"
  }
}

async function apiGet(path) {
  let res;
  try {
    res = await fetch(CLAUDE_BASE + path, {
      method: "GET",
      credentials: "include",
      headers: { Accept: "application/json" }
    });
  } catch (e) {
    throw new ApiError("network", "Could not reach claude.ai");
  }
  if (res.status === 401 || res.status === 403) {
    throw new ApiError("auth", "Not logged in to claude.ai");
  }
  if (!res.ok) {
    throw new ApiError("http", "claude.ai returned HTTP " + res.status);
  }
  return res.json();
}

async function fetchOrganizations() {
  const data = await apiGet("/api/organizations");
  return Array.isArray(data) ? data : [];
}

async function fetchUsage(orgId) {
  return apiGet(`/api/organizations/${orgId}/usage`);
}

function detectPlan(org) {
  const s = (
    (org.capabilities || []).join(" ") +
    " " +
    (org.rate_limit_tier || "") +
    " " +
    (org.billing_type || "")
  ).toLowerCase();
  if (s.includes("enterprise")) return "Enterprise";
  if (s.includes("team") || s.includes("raven")) return "Team";
  if (s.includes("max")) return "Max";
  if (s.includes("pro")) return "Pro";
  return "Free";
}

// Which usage-endpoint keys we know how to label, in display order.
const LIMIT_LABELS = {
  five_hour: "Session (5-hour)",
  seven_day: "Weekly — all models",
  seven_day_opus: "Weekly — Opus",
  seven_day_sonnet: "Weekly — Sonnet",
  seven_day_oauth_apps: "Weekly — connected apps",
  seven_day_cowork: "Weekly — Cowork",
  extra_usage: "Extra usage"
};

// Normalize the raw /usage response into a list of {key, label, pct, resetsAt}.
function normalizeUsage(raw) {
  if (!raw || typeof raw !== "object") return [];
  const keys = [
    ...Object.keys(LIMIT_LABELS).filter((k) => k in raw),
    ...Object.keys(raw).filter((k) => !(k in LIMIT_LABELS))
  ];
  const out = [];
  for (const key of keys) {
    const v = raw[key];
    if (!v || typeof v !== "object" || typeof v.utilization !== "number") continue;
    out.push({
      key,
      label: LIMIT_LABELS[key] || key.replace(/_/g, " "),
      pct: v.utilization,
      resetsAt: v.resets_at || null
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Free-plan fallback: the /usage endpoint may not return data for Free
// accounts. In that case we read the actual conversation history from the
// server (which includes messages sent on your phone) and count your own
// messages in the current 5-hour window. The window starts at the FIRST
// message you sent after the previous window expired — the same way
// Claude's free limit works.
// ---------------------------------------------------------------------------

const FREE_LOOKBACK_MS = 26 * 60 * 60 * 1000; // scan the last ~26h of activity
const FREE_MAX_CONVERSATIONS = 15;

async function computeFreeUsage(orgId) {
  const list = await apiGet(
    `/api/organizations/${orgId}/chat_conversations?limit=50&offset=0`
  );
  const cutoff = Date.now() - FREE_LOOKBACK_MS;
  const recent = (Array.isArray(list) ? list : [])
    .filter((c) => c.updated_at && Date.parse(c.updated_at) >= cutoff)
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
    .slice(0, FREE_MAX_CONVERSATIONS);

  const humanTimestamps = [];
  for (const conv of recent) {
    try {
      const detail = await apiGet(
        `/api/organizations/${orgId}/chat_conversations/${conv.uuid}?tree=True&rendering_mode=messages`
      );
      for (const msg of detail.chat_messages || []) {
        if (msg.sender === "human" && msg.created_at) {
          const t = Date.parse(msg.created_at);
          if (!Number.isNaN(t) && t >= cutoff) humanTimestamps.push(t);
        }
      }
    } catch (e) {
      // Skip conversations we can't read; keep counting the rest.
    }
  }

  // Walk messages oldest-to-newest. A message more than 5h after the current
  // window's anchor starts a NEW window anchored at that message.
  humanTimestamps.sort((a, b) => a - b);
  let anchor = null;
  let count = 0;
  for (const t of humanTimestamps) {
    if (anchor === null || t >= anchor + FIVE_HOURS_MS) {
      anchor = t;
      count = 1;
    } else {
      count++;
    }
  }

  const now = Date.now();
  if (anchor === null || now >= anchor + FIVE_HOURS_MS) {
    // No active window — the next message starts a fresh one.
    return { active: false, used: 0, windowStart: null, resetsAt: null };
  }
  return {
    active: true,
    used: count,
    windowStart: new Date(anchor).toISOString(),
    resetsAt: new Date(anchor + FIVE_HOURS_MS).toISOString()
  };
}

// ---------------------------------------------------------------------------
// Reduce a snapshot to the two headline numbers the toolbar icon shows:
//   session = the short rolling window (5-hour) — the "daily" number
//   weekly  = the worst of the 7-day limits, so it never under-reports
// Either can be null when the plan/response doesn't expose it.
// ---------------------------------------------------------------------------

function deriveGauges(snapshot, settings) {
  const gauges = { session: null, weekly: null };
  if (!snapshot) return gauges;

  if (snapshot.limits && snapshot.limits.length > 0) {
    const five = snapshot.limits.find((l) => l.key === "five_hour");
    if (five) {
      gauges.session = { pct: five.pct, label: five.label, resetsAt: five.resetsAt };
    }
    const weeklies = snapshot.limits.filter((l) => l.key.startsWith("seven_day"));
    if (weeklies.length > 0) {
      const worst = weeklies.reduce((a, b) => (b.pct > a.pct ? b : a));
      gauges.weekly = { pct: worst.pct, label: worst.label, resetsAt: worst.resetsAt };
    }
  } else if (snapshot.free) {
    // Free plan: no weekly limit is exposed, only the 5-hour message window.
    const cap = Math.max(1, (settings && settings.freeCap) || DEFAULT_SETTINGS.freeCap);
    gauges.session = {
      pct: snapshot.free.active ? Math.min(100, (snapshot.free.used / cap) * 100) : 0,
      label: "Free plan messages",
      resetsAt: snapshot.free.resetsAt
    };
  }
  return gauges;
}

// ---------------------------------------------------------------------------
// One-stop refresh used by both popup and background. Returns a snapshot and
// caches it in chrome.storage.local so the popup can render instantly.
// ---------------------------------------------------------------------------

async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}

async function saveSettings(patch) {
  const current = await getSettings();
  const next = { ...current, ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

async function refreshSnapshot() {
  const settings = await getSettings();
  const snapshot = {
    fetchedAt: Date.now(),
    error: null,
    orgs: [],
    org: null,
    plan: null,
    limits: [],
    free: null
  };

  try {
    const orgs = await fetchOrganizations();
    snapshot.orgs = orgs.map((o) => ({
      uuid: o.uuid,
      name: o.name || "My account",
      plan: detectPlan(o)
    }));

    let org =
      (settings.orgId && orgs.find((o) => o.uuid === settings.orgId)) ||
      orgs[0] ||
      null;

    // Manual org ID that isn't in the discovered list — trust it anyway.
    if (!org && settings.orgId) {
      org = { uuid: settings.orgId, name: "Manual organization" };
    }
    if (!org) {
      snapshot.error = { code: "no_org", message: "No organization found on this account." };
      await chrome.storage.local.set({ snapshot });
      return snapshot;
    }

    snapshot.org = { uuid: org.uuid, name: org.name || "My account" };
    snapshot.plan = detectPlan(org);

    try {
      const raw = await fetchUsage(org.uuid);
      snapshot.limits = normalizeUsage(raw);
    } catch (e) {
      if (e.code === "auth") throw e;
      snapshot.limits = [];
    }

    // Free accounts (or an empty usage response): count real messages instead.
    if (snapshot.limits.length === 0) {
      try {
        snapshot.free = await computeFreeUsage(org.uuid);
      } catch (e) {
        if (e.code === "auth") throw e;
        snapshot.error = { code: e.code || "unknown", message: e.message };
      }
    }
  } catch (e) {
    snapshot.error = { code: e.code || "unknown", message: e.message };
  }

  await chrome.storage.local.set({ snapshot });
  return snapshot;
}
