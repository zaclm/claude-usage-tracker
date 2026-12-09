// Background service worker: polls usage on a timer, keeps the toolbar badge
// up to date, and fires a desktop notification BEFORE you hit a limit.

importScripts("api.js");

const ALARM_NAME = "poll-usage";
const NEAR_LIMIT_PCT = 95; // second, stronger warning

chrome.runtime.onInstalled.addListener(() => scheduleAlarm());
chrome.runtime.onStartup.addListener(() => scheduleAlarm());

async function scheduleAlarm() {
  const settings = await getSettings();
  await chrome.alarms.clear(ALARM_NAME);
  chrome.alarms.create(ALARM_NAME, {
    delayInMinutes: 0.1,
    periodInMinutes: Math.max(5, Number(settings.pollMinutes) || 10)
  });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) poll().catch(() => {});
});

// Only our own extension pages (the popup) may drive the worker. Web pages
// can't reach this listener today (no content scripts, no
// externally_connectable), but checking the sender keeps it that way if
// either is ever added.
function isTrustedSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  // Content scripts report the web page's URL here; extension pages report
  // chrome-extension://<our id>/..., so this rejects anything page-hosted.
  const extOrigin = chrome.runtime.getURL("");
  return typeof sender.url === "string" && sender.url.startsWith(extOrigin);
}

// The popup asks us to refresh immediately (e.g. after settings change).
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!isTrustedSender(sender) || !msg || typeof msg.type !== "string") return;
  if (msg.type === "refresh") {
    poll()
      .then((snap) => sendResponse(snap))
      .catch(() => sendResponse(null));
    return true; // async response
  }
  if (msg.type === "reschedule") {
    scheduleAlarm()
      .then(() => sendResponse(true))
      .catch(() => sendResponse(false));
    return true;
  }
});

// Never run two polls at once, and don't re-hit claude.ai within a few
// seconds of the last fetch. Without this, rapid refresh clicks or settings
// changes each fired a full round of requests (up to ~17 on the Free path),
// which can get the account rate-limited, and concurrent polls raced on the
// stored notification state (duplicate warnings).
const MIN_FETCH_GAP_MS = 10 * 1000;
let pollInFlight = null;
let lastFetchAt = 0;

function poll() {
  if (!pollInFlight) {
    pollInFlight = doPoll().finally(() => {
      pollInFlight = null;
    });
  }
  return pollInFlight;
}

async function doPoll() {
  const settings = await getSettings();
  let snapshot = null;

  if (Date.now() - lastFetchAt < MIN_FETCH_GAP_MS) {
    const cached = (await chrome.storage.local.get("snapshot")).snapshot;
    // Reuse the cache only if it is for the org currently selected.
    if (cached && (!settings.orgId || (cached.org && cached.org.uuid === settings.orgId))) {
      snapshot = cached;
    }
  }
  if (!snapshot) {
    snapshot = await refreshSnapshot();
    lastFetchAt = Date.now();
  }

  await updateActionUI(snapshot, settings);
  await maybeNotify(snapshot, settings);
  return snapshot;
}

// ---------------------------------------------------------------------------
// Toolbar icon.
//
// Chrome gives us exactly one native badge — the rounded rectangle at the
// bottom-right of the icon. So the weekly % keeps using that native badge
// (the original look), and when you want both numbers we draw a second chip
// in the SAME style at the top of the icon for the session (5-hour) %.
// Showing only one number uses the plain icon + native badge, nothing drawn.
// ---------------------------------------------------------------------------

const ICON_SIZES = [16, 32];

// ---------------------------------------------------------------------------
// >>> ICON LAYOUT — EDIT THESE NUMBERS TO RESIZE THE BADGES YOURSELF <<<
//
// Every value is a FRACTION of the icon (1.0 = the icon's full width/height).
// Save the file, then hit Reload on the extension at chrome://extensions.
//
// NOTE ON MAXIMUM SIZE: Chrome only gives an extension a 16x16 / 32x32 pixel
// square to paint. The empty margin you see around the icon in the toolbar is
// Chrome's own button padding — nothing an extension draws can reach into it.
// badgeWidth: 1.0 + badgeHeight: 0.5 is therefore the absolute ceiling; larger
// values are simply clipped.
// ---------------------------------------------------------------------------
const ICON_LAYOUT = {
  badgeWidth: 1.0,    // width of each badge      (1.0 = edge to edge)
  badgeHeight: 0.49,  // height of each badge     (0.5 = exactly half the icon)
                      // the gap between them is whatever is left over:
                      // gap = 1 - (2 x badgeHeight)
  corner: 0.14,       // corner rounding          (0 = square, 0.25 = pill)
  textWidth: 0.96,    // how much badge width the text may fill sideways
  textSize: 0.92,     // font height as a share of the badge height
  logoScale: 1.0      // logo size (lower badgeWidth to actually see the logo)
};

async function updateActionUI(snapshot, settings) {
  // Signed out: plain icon + "!" badge.
  if (snapshot.error && snapshot.error.code === "auth") {
    await setPlainIcon();
    await setNativeBadge("!", "#6e7781");
    await chrome.action.setTitle({ title: "Claude Usage — not signed in to claude.ai" });
    return;
  }

  const gauges = deriveGauges(snapshot, settings);
  const mode = settings.badgeMode || "both";
  await chrome.action.setTitle({ title: buildTooltip(gauges, snapshot) });

  // What goes in the native (bottom) badge, and what — if anything — gets
  // drawn as the extra chip on top.
  let bottom = null;
  let top = null;

  if (mode === "session") {
    bottom = gauges.session || gauges.weekly;
  } else if (mode === "weekly") {
    bottom = gauges.weekly || gauges.session;
  } else {
    // Both: session on top, weekly in the native badge below. If the plan has
    // no weekly limit (Free), just show the session number in the native badge
    // rather than drawing a lone chip.
    if (gauges.session && gauges.weekly) {
      top = gauges.session;
      bottom = gauges.weekly;
    } else {
      bottom = gauges.session || gauges.weekly;
    }
  }

  if (!bottom) {
    await setPlainIcon();
    await setNativeBadge("", "#6e7781");
    return;
  }

  // Two numbers: draw both chips into the icon ourselves so they're identical
  // in size and both keep the logo visible. Chrome's own badge is switched off
  // in this mode — its size and position are fixed and can't be matched.
  if (top) {
    try {
      await setIconWithChips(top.pct, bottom.pct, settings.threshold);
      await setNativeBadge("", "#6e7781");
      return;
    } catch (e) {
      // OffscreenCanvas unavailable — fall through to the plain native badge.
    }
  }

  await setPlainIcon();
  await setNativeBadge(formatPct(bottom.pct), pctColor(bottom.pct, settings.threshold));
}

async function setNativeBadge(text, color) {
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color });
  if (chrome.action.setBadgeTextColor) {
    await chrome.action.setBadgeTextColor({ color: "#ffffff" });
  }
}

async function setPlainIcon() {
  await chrome.action.setIcon({
    path: { 16: "icons/icon16.png", 48: "icons/icon48.png", 128: "icons/icon128.png" }
  });
}

// Cache the decoded artwork so we redraw without re-fetching every poll.
const artworkCache = new Map();

async function loadArtwork(size) {
  const file = size <= 16 ? "icons/icon16.png" : "icons/icon48.png";
  if (!artworkCache.has(file)) {
    const res = await fetch(chrome.runtime.getURL(file));
    artworkCache.set(file, await createImageBitmap(await res.blob()));
  }
  return artworkCache.get(file);
}

async function setIconWithChips(topPct, bottomPct, threshold) {
  const imageData = {};
  for (const size of ICON_SIZES) {
    imageData[size] = drawChips(await loadArtwork(size), size, topPct, bottomPct, threshold);
  }
  await chrome.action.setIcon({ imageData });
}

// Logo at full size, with two equally sized rounded chips stacked against the
// right edge — session on top, weekly below — leaving the left of the logo
// visible between and beside them.
function drawChips(artwork, size, topPct, bottomPct, threshold) {
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, size, size);

  ctx.imageSmoothingQuality = "high";
  const logo = size * ICON_LAYOUT.logoScale;
  ctx.drawImage(artwork, (size - logo) / 2, (size - logo) / 2, logo, logo);

  const chipW = size * ICON_LAYOUT.badgeWidth;
  const chipH = size * ICON_LAYOUT.badgeHeight;
  const x = size - chipW;
  const radius = Math.max(1.5, size * ICON_LAYOUT.corner);

  drawChip(ctx, x, 0, chipW, chipH, radius, topPct, threshold, size);
  drawChip(ctx, x, size - chipH, chipW, chipH, radius, bottomPct, threshold, size);

  return ctx.getImageData(0, 0, size, size);
}

function drawChip(ctx, x, y, w, h, radius, pct, threshold, size) {
  ctx.beginPath();
  roundRect(ctx, x, y, w, h, radius);
  ctx.fillStyle = pctColor(pct, threshold);
  ctx.fill();

  const text = formatPct(pct);
  ctx.font = fitFont(ctx, text, w * ICON_LAYOUT.textWidth, h * ICON_LAYOUT.textSize);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#ffffff";
  ctx.fillText(text, x + w / 2, y + h / 2 + size * 0.01, w * 0.94);
}

// Pick the largest font (up to `start`) that keeps `text` within `maxWidth`.
function fitFont(ctx, text, maxWidth, start) {
  let fontSize = start;
  let font = "";
  for (let i = 0; i < 10; i++) {
    font = `700 ${fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.font = font;
    if (ctx.measureText(text).width <= maxWidth) break;
    fontSize *= 0.9;
  }
  return font;
}

function formatPct(pct) {
  const v = Math.round(pct);
  // "100%" is wider than Chrome's badge comfortably fits, so cap the label.
  return v >= 100 ? "99+" : v + "%";
}

function roundRect(ctx, x, y, w, h, r) {
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function buildTooltip(gauges, snapshot) {
  const parts = [];
  if (gauges.session) {
    parts.push(`Session ${Math.round(gauges.session.pct)}%` + resetSuffix(gauges.session.resetsAt));
  }
  if (gauges.weekly) {
    parts.push(`Weekly ${Math.round(gauges.weekly.pct)}%` + resetSuffix(gauges.weekly.resetsAt));
  }
  if (parts.length === 0) return "Claude Usage";
  const plan = snapshot.plan ? ` (${snapshot.plan})` : "";
  return "Claude Usage" + plan + "\n" + parts.join("\n");
}

function resetSuffix(iso) {
  if (!iso) return "";
  const diff = Date.parse(iso) - Date.now();
  if (Number.isNaN(diff) || diff <= 0) return "";
  const h = Math.floor(diff / 3600000);
  const m = Math.round((diff % 3600000) / 60000);
  return ` — resets in ${h > 0 ? h + "h " + m + "m" : m + "m"}`;
}

function pctColor(pct, threshold) {
  if (pct >= threshold) return "#d1242f"; // red
  if (pct >= threshold * 0.75) return "#bf8700"; // amber
  return "#1a7f37"; // green
}

// Fire at most one notification per limit per reset-window per tier, so you
// get warned when crossing the threshold but not spammed every 10 minutes.
async function maybeNotify(snapshot, settings) {
  const { notified = {} } = await chrome.storage.local.get("notified");
  const entries = [];

  for (const limit of snapshot.limits || []) {
    entries.push({
      id: `${limit.key}:${limit.resetsAt || "none"}`,
      label: limit.label,
      pct: limit.pct,
      resetsAt: limit.resetsAt
    });
  }
  if (snapshot.free && snapshot.free.active) {
    entries.push({
      id: `free:${snapshot.free.resetsAt}`,
      label: "Free plan messages",
      pct: (snapshot.free.used / Math.max(1, settings.freeCap)) * 100,
      resetsAt: snapshot.free.resetsAt
    });
  }

  let changed = false;
  for (const e of entries) {
    const tier = e.pct >= NEAR_LIMIT_PCT ? 2 : e.pct >= settings.threshold ? 1 : 0;
    if (tier === 0) continue;
    if ((notified[e.id] || 0) >= tier) continue;

    const resetText = e.resetsAt ? ` Resets at ${formatTime(e.resetsAt)}.` : "";
    chrome.notifications.create(e.id + ":" + tier, {
      type: "basic",
      iconUrl: "icons/icon128.png",
      title:
        tier === 2
          ? "Claude: almost out of usage!"
          : "Claude usage warning",
      message: `${e.label} is at ${Math.round(e.pct)}%.${resetText}`,
      priority: 2
    });
    notified[e.id] = tier;
    changed = true;
  }

  // Drop bookkeeping for windows that already reset.
  const liveIds = new Set(entries.map((e) => e.id));
  for (const id of Object.keys(notified)) {
    if (!liveIds.has(id)) {
      delete notified[id];
      changed = true;
    }
  }
  if (changed) await chrome.storage.local.set({ notified });
}

function formatTime(iso) {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit"
    });
  } catch {
    return iso;
  }
}
