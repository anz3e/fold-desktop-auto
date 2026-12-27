# Fold Desktop Auto

A minimal, zero-dependency Manifest V3 Chromium extension for Vivaldi on Android (foldable phones) that automatically switches between desktop and mobile mode when you fold or unfold.

## Sideloading in Vivaldi for Android (8.2+)

1. Copy `fold-desktop-auto.zip` to your phone.
2. Open Vivaldi, tap the Extensions icon on the address bar, and choose **Manage Extensions** (or navigate to `chrome://extensions`).
3. Toggle **Developer mode** on in the top-right corner.
4. Tap **Load unpacked** and select `fold-desktop-auto.zip` directly (or extract it first to a `fold-desktop-auto` folder and select that folder).
5. Open **Fold Desktop Auto** from the Extensions menu to turn auto-switching on or off for the current site, adjust the width breakpoint (default `600` CSS px), or manage comma-separated excluded hostnames. To disable the extension on all sites, turn it off in Vivaldi's **Manage Extensions** page.

## How it decides

Desktop mode is on when both the browser window and the screen's shorter side are at least the breakpoint (default `600`). The page's layout width is deliberately ignored, because a desktop page can be 980px wide on a folded phone. A folded phone turned sideways therefore stays in mobile mode.

In desktop mode the extension sets the `User-Agent` and `Sec-CH-UA-*` request headers with `chrome.declarativeNetRequest`, and gives page scripts the same desktop `navigator.userAgent`, `platform` and `userAgentData`. It does **not** change Chromium's virtual layout viewport, and it cannot flip Vivaldi's own "Desktop site" toggle, so that toggle keeps showing off.

## Built-in Safeguards

- **Reload only when needed:** a tab reloads only if it was loaded in the other mode, and only while it is on screen. Background tabs catch up when you open them.
- **Reload loop guard:** at most 3 automatic reloads per tab in 30 seconds.
- **Your work is kept:** the reload waits while you are in a text field, have unsent text or changed form fields, or have unfinished video or audio with sound. It also skips pages reached by submitting a form. Reload by hand to apply the new mode sooner. Players and forms inside embedded frames are not detected.
- **Scroll-position preservation:** before an automatic reload, remembers the visible heading or paragraph (with a scroll-percentage fallback), survives `m.` to `www.` redirects, retries briefly for lazy-loaded content, and cancels if you touch or scroll.
- **Exclusions:** `localhost` and `127.0.0.1` are always excluded, and excluded hostnames also match their subdomains.
