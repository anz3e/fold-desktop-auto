# Future Suggestions for Fold Desktop Auto

These ideas are logged for future consideration to keep the extension even further out of the way in daily use on a foldable phone.

## Already Implemented

- **Scroll-position preservation:** Captures a visible heading/paragraph snippet or element ID near the top of the screen (with a scroll-percentage fallback) in per-tab session storage before an auto-reload, handles redirects like `m.` to `www.`, retries briefly for lazy-loaded content, and cancels immediately on touch or scroll.

## Suggested Improvements

1. **Protect dirty forms and active media**
   - Skip auto-reload if a form has unsaved user edits (even after the field loses focus) or if a `<video>` or `<audio>` element is actively playing.

2. **Per-tab temporary pause or site mode override**
   - Add a quick one-tap button in the popup to pause auto-switching on the current tab or force desktop/mobile mode for checkout, login, or stubborn sites.

3. **JS `navigator.userAgent` / `navigator.userAgentData` alignment**
   - Optionally align JavaScript UA properties in desktop mode via a lightweight `MAIN`-world script for single-page apps that inspect JavaScript properties instead of HTTP headers.

4. **Auto-rewrite `m.` mobile subdomains**
   - Optionally redirect common `m.` URLs when unfolding on sites that stay on their mobile subdomain despite desktop request headers.

5. **Subtle toolbar badge**
   - Show a compact `D`, `M`, or `OFF` badge on the extension icon via `chrome.action.setBadgeText` so you can see the active mode at a glance without opening the popup.

6. **Firefox (and Firefox for Android) compatibility**
   - Add `browser_specific_settings.gecko` / `gecko_android` metadata in `manifest.json`, support Firefox MV3 background event pages (`background.scripts`) alongside `service_worker`, request/handle Firefox's explicit MV3 `<all_urls>` host permission grant, use an appropriate desktop Firefox `User-Agent`, and package a signed `.xpi` build for Firefox on Android.
