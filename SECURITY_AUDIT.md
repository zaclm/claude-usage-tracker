# Security Audit — Claude Usage Tracker

**Date:** 2026-12-09 · **Version audited:** 1.0.0 (commit `8ddbc97`) → fixed in **1.0.1**
**Scope:** whole extension (`manifest.json`, `background.js`, `api.js`, `popup.*`) · **Stack:** Chrome MV3, vanilla JS, no dependencies

## Summary

The extension was already in good shape. Nothing I found lets a website or another
extension read your Claude data, run code in the extension, or take over your account. The
attack surface is very small: there are no content scripts, no web-accessible resources and no
`externally_connectable`, so web pages can't talk to it at all. All UI text is set with
`textContent`, so there's no XSS sink, and there are no dependencies or secrets.

The real weakness was **input trust**. IDs from settings and from claude.ai responses were
pasted straight into cookie-authenticated request URLs. Settings read back from storage were
also never validated. Those are fixed now, along with several defence-in-depth gaps.

**Score:** 81/100 → **100/100** (no open findings) · **Verdict:** ✅ ready to ship

| # | Severity | Finding | Where | Status |
|---|---|---|---|---|
| 1 | MEDIUM | Org/conversation IDs spliced unvalidated into authenticated request paths | `api.js` fetchUsage, computeFreeUsage, refreshSnapshot | FIXED |
| 2 | LOW | Settings from storage never validated (bad values reach URLs; `NaN` threshold silently disables warnings) | `api.js` getSettings/saveSettings | FIXED |
| 3 | LOW | No poll de-duplication: rapid refreshes fire bursts of requests (~17 per refresh on Free) and race the notification state | `background.js` poll | FIXED |
| 4 | LOW | Message listener doesn't check who sent the message | `background.js` onMessage | FIXED |
| 5 | LOW | Response origin/type not checked; raw parser errors (quoting page HTML) shown in popup | `api.js` apiGet | FIXED |
| 6 | LOW | No explicit Content Security Policy | `manifest.json` | FIXED |
| 7 | LOW | `target="_blank"` link without `rel="noopener noreferrer"` | `popup.html` | FIXED |
| 8 | INFO | Free-plan fallback downloads the full text of ~15 recent chats every poll (kept in memory only); README didn't say so | `api.js` computeFreeUsage | DOCUMENTED |

## Details

### F1 — Unvalidated IDs in authenticated request URLs (MEDIUM)
**Attack:** the "Organization ID" field accepted any text, and the extension sent it as
`/api/organizations/${orgId}/usage` with your claude.ai cookies, every 5–30 minutes. A
"support" scammer could get you to paste something like `x/../../api/<other-endpoint>?…`.
The extension would then keep sending your logged-in browser to a claude.ai endpoint of their
choosing. Conversation UUIDs from the API were used the same way. Only GET requests were
possible and results were only parsed for numbers, so the impact was limited. Still, it was
the one place where untrusted input steered authenticated traffic.
**Fix:** every ID must match a strict UUID pattern (`isUuid`), and paths are built only through
`orgPath()` with `encodeURIComponent`. Bad orgs/conversations in API responses are skipped. The
settings field refuses non-UUIDs and shows an inline message.

### F2 — Settings not validated (LOW)
**Fix:** `sanitizeSettings()` whitelists every key: orgId must be a UUID or empty, threshold is
clamped to 50–95, the free cap to 1–500, poll interval must be 5/10/15/30, and badge mode is
one of 3 values. It runs on both read and write.

### F3 — Request bursts / race (LOW)
**Fix:** only one poll runs at a time. A poll within 10 s of the last fetch reuses the cached
snapshot, but only if it is for the same org. This protects your account from tripping
claude.ai's rate limits and stops duplicate notifications.

### F4 — Message sender not verified (LOW, defence-in-depth)
**Fix:** `isTrustedSender()` accepts only messages from this extension's own pages (same ID,
`chrome-extension://` URL). Content scripts, if you ever add some, are rejected automatically.

### F5 — Response handling (LOW)
**Fix:** a response is used only if its final URL is still on `https://claude.ai`. Non-JSON
responses (login/challenge pages) map to a clean "not logged in" or "unexpected response"
error. Unexpected exceptions show a generic message, not internal details. Requests also use
`cache: "no-store"` and `referrerPolicy: "no-referrer"`.

### F6 / F7 — CSP and link hardening (LOW)
Explicit CSP: `script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none';
frame-ancestors 'none'`. The login link now has `rel="noopener noreferrer"`.

## Behaviour changes to know about
- The Organization ID field now rejects anything that isn't a UUID.
- A refresh within 10 seconds of the previous one shows cached numbers instead of refetching.
- The minimum polling interval is enforced at 5 minutes (the UI never offered less).

## Verification
- `node --check` on all scripts. 9 regression tests cover traversal IDs in settings and API
  responses, foreign redirects, HTML responses and error leakage. All pass.
- Loaded unpacked in Chrome for Testing 158 (headless): the manifest and CSP are accepted, the
  worker starts, popup ↔ worker messaging works, and a malicious org ID is refused and not
  saved. No console errors.

## Not covered
This was a static code review plus local tests, not a live penetration test of claude.ai.
The extension depends on claude.ai's unofficial internal API, and its security relies on
claude.ai's own cookie and CORS protections.

## Next steps
1. If you publish to the Chrome Web Store, keep permissions exactly as they are. Don't add
   `<all_urls>`, `tabs`, `cookies` or content scripts unless a feature truly needs them.
2. Turn on GitHub secret scanning and Dependabot alerts for the repo (free).
3. If you ever add a content script on claude.ai, treat everything it sends to the worker as
   untrusted and validate it the same way.
