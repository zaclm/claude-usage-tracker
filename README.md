<div align="center">

<img src="icons/icon128.png" width="96" height="96" alt="Claude Usage Tracker icon" />

# Claude Usage Tracker

**A Chrome extension that shows your _real_ Claude.ai usage limits — not an estimate — right in your toolbar.**

![Manifest V3](https://img.shields.io/badge/Manifest-V3-4285F4)
![Chrome](https://img.shields.io/badge/Chrome-Extension-orange)
![No tracking](https://img.shields.io/badge/Telemetry-none-brightgreen)

</div>

---

## What it does

Claude tells you that you've hit your limit *after* you hit it. This extension reads the
same usage data claude.ai itself uses, so you can see exactly where you stand and how long
until your limits reset — without opening Settings.

| | |
|---|---|
| **Toolbar badge** | Live usage % next to the icon, colour-coded green → amber → red |
| **Popup** | Every limit that applies to your plan, with an exact reset time |
| **Warnings** | A desktop notification before you run out (default 80%, plus a stronger one at 95%) |
| **All devices** | Data comes from Claude's servers, so phone and desktop-app messages are counted too |
| **Zero setup** | No API key, no login, no config — it uses your existing browser session |

## How it reads your usage

**Pro / Max / Team** — reads the same server-side endpoint as claude.ai's
**Settings → Usage** tab (`/api/organizations/{org}/usage`): your 5-hour session limit,
your weekly limits, and per-model weekly limits, each with its exact `resets_at` time.

**Free** — the usage endpoint returns nothing on free plans, so the extension instead reads
your actual conversation history from the server and counts the messages you've sent in the
current 5-hour window, starting from the **first message you sent after the last reset** —
no matter which device you sent it from.

Because everything is read from Claude's servers through your logged-in browser session,
**messages sent from your phone or the desktop app are included automatically**. An optional
Organization ID override lives in Settings if auto-detection ever fails.

## The toolbar badge

Under **Settings → "Toolbar icon shows"** you can pick what the badge displays:

- **Both** — two equally sized rounded badges against the right edge of the icon (the logo
  stays visible): session (5-hour) % on top, weekly % below.
- **Session (5-hour) only** or **Weekly only** — a single badge.

Hovering the icon shows the exact figures plus time-to-reset. The weekly number is the
*worst* of your 7-day limits (all models, Opus, Sonnet), so it never under-reports. Free
plans have no weekly limit, so they just show the session number.

## Install

This extension isn't on the Chrome Web Store — load it manually:

1. Download this repo — **Code → Download ZIP**, then unzip it (or `git clone`).
2. Open Chrome and go to `chrome://extensions`
3. Turn on **Developer mode** (top-right toggle)
4. Click **Load unpacked** and select the unzipped folder (the one containing `manifest.json`)
5. Make sure you're logged in to [claude.ai](https://claude.ai) in the same browser profile
6. Click the extension icon — your usage appears. **Pin it** for the always-visible badge.





```
git clone https://github.com/zaclm/claude-usage-tracker.git
```
https://github.com/user-attachments/assets/97c6de5a-133f-41d3-a18c-b964b598960f



## Settings

| Setting | Default | What it does |
|---|---|---|
| Toolbar icon shows | Both | Session %, weekly %, or both on the badge |
| Warn me at | 80% | Notification threshold (50–95%); a second warning always fires at 95% |
| Free plan assumed cap | — | Your assumed message cap per 5-hour window (free plans only) |
| Check every | 10 min | Background refresh interval (5 / 10 / 15 / 30 min) |
| Organization ID | auto | Manual override if auto-detection fails |

Team accounts with multiple organizations get a dropdown at the top of the popup.

## Privacy

- All data stays in your browser (`chrome.storage.local`).
- Nothing is sent anywhere except requests to **claude.ai itself**.
- No analytics, no telemetry, no third-party servers, no account required.
- On the **Free plan only** (when claude.ai doesn't return usage percentages), the extension
  opens your ~15 most recent conversations to count *your* messages in the current 5-hour
  window. Only the message **timestamps** are used; message text is never stored, logged,
  or sent anywhere.

## Notes & limitations

- This uses claude.ai's **internal, unofficial** API. Anthropic could change or block it at
  any time — if the popup suddenly errors, check for an updated version of this extension.
- The free-plan **cap** (how many messages you get per window) isn't exposed by Claude
  anywhere and genuinely varies with demand and message length. The *count* shown is exact;
  the cap is your configurable assumption (**Settings → "Free plan assumed cap"**).
- Chrome only (Manifest V3). Not affiliated with or endorsed by Anthropic.

## Project structure

```
manifest.json    Manifest V3 config, permissions, icons
background.js    Service worker — polling alarm, badge rendering, notifications
api.js           claude.ai API client (org detection, usage, message counting)
popup.html/.css  Popup UI and settings panel
popup.js         Popup logic — renders limits, reads/writes settings
icons/           16 / 48 / 128 px extension icons
```

Permissions used: `storage` (save settings), `alarms` (periodic refresh),
`notifications` (limit warnings), and host access to `https://claude.ai/*`.
