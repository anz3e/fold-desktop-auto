# Fold Desktop Auto

A minimal, zero-dependency Manifest V3 Chromium extension for Vivaldi on Android (foldable phones) that automatically switches between desktop and mobile HTTP request headers when the viewport crosses a width breakpoint.

## Sideloading in Vivaldi for Android (8.2+)

1. Copy `fold-desktop-auto.zip` to your phone.
2. Open Vivaldi, tap the Extensions icon on the address bar, and choose **Manage Extensions** (or navigate to `chrome://extensions`).
3. Toggle **Developer mode** on in the top-right corner.
4. Tap **Load unpacked** and select `fold-desktop-auto.zip` directly (or extract it first to a `fold-desktop-auto` folder and select that folder).
5. Open **Fold Desktop Auto** from the Extensions menu to turn auto-switching on or off for the current site, adjust the width breakpoint (default `600` CSS px), or manage comma-separated excluded hostnames. To disable the extension on all sites, turn it off in Vivaldi's **Manage Extensions** page.

## Technical Note: Headers vs. Virtual Layout Viewport

This extension uses `chrome.declarativeNetRequest` to modify HTTP request headers (`User-Agent`, `Sec-CH-UA-Mobile`, and `Sec-CH-UA-Platform`) for `main_frame` and `sub_frame` requests when the screen is at or above the configured breakpoint. It does **not** alter Chromium's native virtual layout viewport override (unlike Vivaldi's built-in "Desktop site" toggle, which also forces a wider virtual layout viewport). When the viewport narrows below the breakpoint, the dynamic rule is removed so Vivaldi sends its default mobile headers untouched.

## Built-in Safeguards

- **Debounced transitions:** `resize` and `matchMedia` `change` events are debounced by `400` ms so folding or unfolding only triggers one update.
- **No initial-load reload:** tabs only reload when a previously recorded mode (`wide` or `narrow`) changes.
- **Typing protection:** reloads are skipped while focus is inside an `input`, `textarea`, `select`, or `contenteditable` element (including open shadow DOM).
- **Reload loop guard:** at least `1500` ms must pass between automatic reloads on the same tab.
- **Scroll-position preservation:** before an automatic reload, captures the visible heading/paragraph anchor (with a scroll-percentage fallback) in per-tab session storage so it survives mobile/desktop redirects (such as `m.` to `www.`), retries briefly for lazy-loaded content, and cancels immediately if you touch or scroll.
- **Exclusions:** `localhost` and `127.0.0.1` are always excluded, and user-excluded hostnames automatically match their subdomains.
