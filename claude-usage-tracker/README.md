# Claude Usage Tracker (Chrome extension)

Shows your **real** Claude.ai usage — not an estimate — in a toolbar popup:

- **Pro / Max / Team:** reads the same server-side data as claude.ai's
  Settings → Usage tab (`/api/organizations/{org}/usage`): the 5-hour session
  limit, weekly limits, per-model weekly limits, each with its exact
  `resets_at` time.
- **Free:** if the usage endpoint returns nothing, it reads your actual
  conversation history from the server and counts your messages in the current
  5-hour window — starting from the **first message you sent after the last
  reset**, no matter which device you sent it from.
- Because everything is read from Claude's servers via your logged-in browser
  session, **messages sent from your phone or the desktop app are included
  automatically**. No API key, email, or manual setup needed (an optional
  Organization ID override exists in Settings if auto-detection ever fails).

Extra features:

- **Toolbar badge** shows your usage % next to the icon, color-coded green /
  amber / red. In Settings → "Toolbar icon shows" you can pick:
  - **Both** — two equally sized rounded badges sit against the right edge of
    the icon (logo still visible): session (5-hour) % on top, weekly % below.
  - **Session (5-hour) only** or **Weekly only** — a single badge, as usual.

  Hovering the icon gives the exact figures plus time-to-reset. The weekly
  number is the *worst* of your 7-day limits (all models, Opus, Sonnet) so it
  never under-reports. Free plans have no weekly limit, so they just show the
  session number in the badge.
- **Desktop notification** before you hit a limit (default 80%, adjustable),
  plus a second stronger warning at 95%. One notification per window — no spam.
- Background check every 10 minutes (adjustable 5–30).
- Multiple organizations supported via a dropdown (Team accounts).

## Install

1. Open Chrome and go to `chrome://extensions`
2. Turn on **Developer mode** (top-right toggle)
3. Click **Load unpacked** and select this folder (`claude-usage-tracker`)
4. Make sure you're logged in to [claude.ai](https://claude.ai) in the same
   browser profile
5. Click the extension icon — your usage appears. Pin it for the always-visible
   badge.

## Notes & limitations

- This uses claude.ai's **internal, unofficial** API. Anthropic could change or
  block it at any time; if the popup suddenly errors, check for an updated
  version of this extension.
- The Free-plan **cap** (how many messages you get per window) is not exposed
  by Claude anywhere and genuinely varies with demand and message length. The
  *count* shown is exact; the cap is your configurable assumption
  (Settings → "Free plan assumed cap").
- All data stays in your browser (`chrome.storage.local`). Nothing is sent
  anywhere except requests to claude.ai itself.
