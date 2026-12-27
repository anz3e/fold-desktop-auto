(() => {
  const DEFAULT_BREAKPOINT = 600;
  const DEBOUNCE_MS = 400;
  const SCROLL_DEBOUNCE_MS = 250;
  const STABLE_ANCHOR_MAX_AGE_MS = 10000;
  const MAX_TEXT_CANDIDATES = 1500;
  const RESTORE_TOP_OFFSET_PX = 72;
  const RELOAD_WAIT_MS = 10000;
  const BLOCK_TAGS = new Set([
    "p",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "li",
    "blockquote",
    "pre",
    "article",
    "section",
    "div",
    "td",
    "dd",
    "dt"
  ]);

  let breakpoint = DEFAULT_BREAKPOINT;
  let currentMqls = [];
  // Whether this document was requested with desktop headers. Unknown until
  // the background answers the first report.
  let loadedWide = null;
  let reportInFlight = false;
  let reportAgain = false;
  let reloading = false;
  const editedFields = new Set();
  let debounceTimer = null;
  let scrollDebounceTimer = null;
  let lastStableAnchor = null;
  let lastStableAnchorAt = 0;
  let cancelActiveRestore = null;
  let isRestoringScroll = false;

  function parseBreakpoint(value) {
    const parsed = Number.parseInt(String(value), 10);
    if (!Number.isFinite(parsed) || parsed < 100 || parsed > 5000) {
      return DEFAULT_BREAKPOINT;
    }
    return parsed;
  }

  function normalizeText(str) {
    return String(str || "").replace(/\s+/g, " ").trim();
  }

  function getScroller() {
    return document.scrollingElement || document.documentElement;
  }

  // Measured from the screen and window, never from the page's layout
  // viewport: a desktop page can be 980px wide on a folded phone.
  function isDeviceWide() {
    const screenWidth = window.screen.width;
    const shortSide = Math.min(screenWidth, window.screen.height);
    const windowWidth = window.outerWidth;
    const width = windowWidth > 0 ? Math.min(windowWidth, screenWidth) : screenWidth;
    return shortSide >= breakpoint && width >= breakpoint;
  }

  function hasUnsavedInput() {
    for (const el of editedFields) {
      if (!el.isConnected) {
        editedFields.delete(el);
        continue;
      }
      if (el.isContentEditable) {
        if (normalizeText(el.textContent)) {
          return true;
        }
      } else if (el.type === "checkbox" || el.type === "radio") {
        if (el.checked !== el.defaultChecked) {
          return true;
        }
      } else if (el.tagName === "SELECT") {
        if (Array.from(el.options).some((o) => o.selected !== o.defaultSelected)) {
          return true;
        }
      } else if (el.value && el.value !== el.defaultValue) {
        return true;
      }
    }
    return false;
  }

  // Sound that has started and not finished would lose its place.
  function hasUnfinishedMedia() {
    return Array.from(document.querySelectorAll("video, audio")).some(
      (media) => !media.muted && !media.ended && media.currentTime > 0
    );
  }

  function isInputFocused() {
    let el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) {
      el = el.shadowRoot.activeElement;
    }
    if (!el) {
      return false;
    }
    const tag = typeof el.tagName === "string" ? el.tagName.toLowerCase() : "";
    if (tag === "input") {
      return !["button", "submit", "reset", "checkbox", "radio", "range", "image"].includes(el.type);
    }
    return (
      tag === "textarea" ||
      tag === "select" ||
      Boolean(el.isContentEditable)
    );
  }

  function captureScrollAnchor() {
    const scroller = getScroller();
    if (!scroller) {
      return null;
    }
    const maxScroll = Math.max(0, scroller.scrollHeight - window.innerHeight);
    const scrollY = window.scrollY || window.pageYOffset || 0;
    if (scrollY < 50 || maxScroll < 50) {
      return null;
    }

    const ratio = Math.min(1, Math.max(0, scrollY / maxScroll));
    const sampleY = Math.min(
      Math.max(80, Math.round(window.innerHeight * 0.2)),
      Math.max(10, window.innerHeight - 10)
    );
    const xFractions = [0.5, 0.3, 0.7];
    let elementId = null;

    for (const frac of xFractions) {
      const sampleX = Math.min(
        Math.max(1, Math.round(window.innerWidth * frac)),
        Math.max(1, window.innerWidth - 1)
      );
      let el = document.elementFromPoint(sampleX, sampleY);
      while (el && el !== document.body && el !== document.documentElement) {
        const rect = el.getBoundingClientRect();
        const topInBounds = rect.top >= -120 && rect.top <= window.innerHeight * 0.75;
        if (topInBounds) {
          if (
            !elementId &&
            typeof el.id === "string" &&
            el.id.trim().length > 0 &&
            el.id.trim().length <= 120
          ) {
            elementId = el.id.trim();
          }
          const tag = typeof el.tagName === "string" ? el.tagName.toLowerCase() : "";
          if (BLOCK_TAGS.has(tag)) {
            const text = normalizeText(el.innerText || el.textContent);
            if (text.length >= 24) {
              return {
                ratio,
                elementId,
                textSnippet: text.slice(0, 120)
              };
            }
          }
        }
        el = el.parentElement;
      }
    }

    return { ratio, elementId, textSnippet: null };
  }

  function scheduleAnchorCapture() {
    if (debounceTimer !== null || isRestoringScroll) {
      return;
    }
    if (scrollDebounceTimer !== null) {
      clearTimeout(scrollDebounceTimer);
    }
    scrollDebounceTimer = setTimeout(() => {
      scrollDebounceTimer = null;
      if (debounceTimer !== null || isRestoringScroll) {
        return;
      }
      const anchor = captureScrollAnchor();
      if (anchor) {
        lastStableAnchor = anchor;
        lastStableAnchorAt = Date.now();
      }
    }, SCROLL_DEBOUNCE_MS);
  }

  function getBestScrollAnchor() {
    const live = captureScrollAnchor();
    if (live) {
      lastStableAnchor = live;
      lastStableAnchorAt = Date.now();
      return live;
    }
    if (lastStableAnchor && Date.now() - lastStableAnchorAt <= STABLE_ANCHOR_MAX_AGE_MS) {
      return lastStableAnchor;
    }
    return null;
  }

  function findAnchorElement(anchor) {
    if (anchor.elementId) {
      const byId = document.getElementById(anchor.elementId);
      if (byId) {
        const rect = byId.getBoundingClientRect();
        if (rect.height > 0 && rect.width > 0) {
          return byId;
        }
      }
    }

    if (typeof anchor.textSnippet === "string" && anchor.textSnippet.length >= 24) {
      const needle = normalizeText(anchor.textSnippet).slice(0, 64);
      if (needle.length >= 24) {
        let inspected = 0;
        let bestEl = null;
        let bestLen = Infinity;
        const selectorGroups = [
          "p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, td, dd, dt",
          "article, section, div"
        ];
        for (const selector of selectorGroups) {
          if (inspected >= MAX_TEXT_CANDIDATES) {
            break;
          }
          const nodes = document.querySelectorAll(selector);
          for (const el of nodes) {
            if (inspected >= MAX_TEXT_CANDIDATES) {
              break;
            }
            inspected += 1;
            const rect = el.getBoundingClientRect();
            if (rect.height <= 0 || rect.width <= 0) {
              continue;
            }
            const text = normalizeText(el.innerText || el.textContent);
            if (text.length < needle.length || text.length >= bestLen) {
              continue;
            }
            if (text.includes(needle)) {
              bestEl = el;
              bestLen = text.length;
            }
          }
          if (bestEl) {
            return bestEl;
          }
        }
      }
    }

    return null;
  }

  function scrollToElement(el) {
    const top = Math.max(
      0,
      (window.scrollY || 0) + el.getBoundingClientRect().top - RESTORE_TOP_OFFSET_PX
    );
    window.scrollTo({ top, behavior: "instant" });
  }

  function scrollToRatio(ratio) {
    const scroller = getScroller();
    if (!scroller) {
      return false;
    }
    const maxScroll = Math.max(0, scroller.scrollHeight - window.innerHeight);
    if (maxScroll < 50) {
      return false;
    }
    window.scrollTo({ top: Math.round(ratio * maxScroll), behavior: "instant" });
    return true;
  }

  function restoreScrollPosition(anchor) {
    if (cancelActiveRestore) {
      cancelActiveRestore();
    }
    if (!anchor || typeof anchor.ratio !== "number" || !Number.isFinite(anchor.ratio)) {
      return;
    }

    let cancelled = false;
    const timers = [];
    const inputEvents = ["touchstart", "wheel", "pointerdown", "keydown"];
    isRestoringScroll = true;

    const cleanup = () => {
      if (cancelled) {
        return;
      }
      cancelled = true;
      for (const id of timers) {
        clearTimeout(id);
      }
      timers.length = 0;
      for (const evt of inputEvents) {
        window.removeEventListener(evt, cleanup, { capture: true });
      }
      isRestoringScroll = false;
      if (cancelActiveRestore === cleanup) {
        cancelActiveRestore = null;
      }
    };

    cancelActiveRestore = cleanup;

    const initialMatch = findAnchorElement(anchor);
    if (initialMatch) {
      scrollToElement(initialMatch);
      cleanup();
      return;
    }

    for (const evt of inputEvents) {
      window.addEventListener(evt, cleanup, { capture: true, passive: true });
    }

    const scroller = getScroller();
    const initialMaxScroll = scroller
      ? Math.max(0, scroller.scrollHeight - window.innerHeight)
      : 0;
    let lastAppliedMaxScroll = 0;
    if (initialMaxScroll >= 100 && scrollToRatio(anchor.ratio)) {
      lastAppliedMaxScroll = initialMaxScroll;
    }

    const retryDelays = [250, 700, 1500];
    retryDelays.forEach((delay, index) => {
      const isFinal = index === retryDelays.length - 1;
      const timerId = setTimeout(() => {
        if (cancelled) {
          return;
        }
        const match = findAnchorElement(anchor);
        if (match) {
          scrollToElement(match);
          cleanup();
          return;
        }
        if (isFinal) {
          const currentScroller = getScroller();
          const currentMaxScroll = currentScroller
            ? Math.max(0, currentScroller.scrollHeight - window.innerHeight)
            : 0;
          if (currentMaxScroll > lastAppliedMaxScroll) {
            scrollToRatio(anchor.ratio);
          }
          cleanup();
        }
      }, delay);
      timers.push(timerId);
    });
  }

  function whenDomReady(callback) {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", callback, { once: true });
    } else {
      callback();
    }
  }

  function reportViewportState() {
    // One report at a time, so loadedWide is settled before the next one.
    if (reportInFlight) {
      reportAgain = true;
      return;
    }

    const isWide = isDeviceWide();
    const canReload =
      !reloading && !isInputFocused() && !hasUnsavedInput() && !hasUnfinishedMedia();
    const willSwitch = loadedWide !== null && loadedWide !== isWide;

    try {
      reportInFlight = true;
      chrome.runtime.sendMessage(
        {
          type: "VIEWPORT_STATE",
          isWide,
          loadedWide,
          visible: document.visibilityState === "visible",
          canReload,
          url: location.href,
          scrollAnchor: willSwitch ? getBestScrollAnchor() : null
        },
        (response) => {
          void chrome.runtime.lastError;
          reportInFlight = false;
          if (response && response.ok) {
            loadedWide = response.loadedWide;
            if (response.restoreScroll) {
              whenDomReady(() => restoreScrollPosition(response.restoreScroll));
            }
            // This page stays on screen until the new one arrives. Do not let
            // further resize events restart the load.
            if (response.reloaded) {
              reloading = true;
              setTimeout(() => {
                reloading = false;
              }, RELOAD_WAIT_MS);
            }
          }
          if (reportAgain) {
            reportAgain = false;
            scheduleReport();
          }
        }
      );
    } catch (_) {
      // Ignore errors if the extension context was invalidated.
      reportInFlight = false;
    }
  }

  function scheduleReport() {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      reportViewportState();
    }, DEBOUNCE_MS);
  }

  // Retries a switch that was held back while you were typing or watching.
  function retryIfPending() {
    if (loadedWide !== null && loadedWide !== isDeviceWide()) {
      scheduleReport();
    }
  }

  function bindMediaQueries(nextBreakpoint) {
    for (const mql of currentMqls) {
      mql.removeEventListener("change", scheduleReport);
    }
    breakpoint = parseBreakpoint(nextBreakpoint);
    currentMqls = [
      window.matchMedia(`(min-width: ${breakpoint}px)`),
      window.matchMedia(`(min-device-width: ${breakpoint}px)`)
    ];
    for (const mql of currentMqls) {
      mql.addEventListener("change", scheduleReport);
    }
  }

  window.addEventListener("resize", scheduleReport, { passive: true });
  window.addEventListener("scroll", scheduleAnchorCapture, { passive: true });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      scheduleReport();
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      scheduleReport();
    }
  });
  document.addEventListener(
    "input",
    (event) => {
      const target = event.composedPath()[0];
      if (event.isTrusted && target && target.nodeType === 1) {
        editedFields.add(target);
      }
    },
    true
  );
  document.addEventListener("focusout", retryIfPending, true);
  document.addEventListener("ended", retryIfPending, true);

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes.breakpoint) {
      bindMediaQueries(changes.breakpoint.newValue);
      scheduleReport();
    }
  });

  function start(storedBreakpoint) {
    bindMediaQueries(storedBreakpoint);
    reportViewportState();
  }

  try {
    chrome.storage.local.get({ breakpoint: DEFAULT_BREAKPOINT }, (stored) => {
      void chrome.runtime.lastError;
      start(stored ? stored.breakpoint : DEFAULT_BREAKPOINT);
    });
  } catch (_) {
    start(DEFAULT_BREAKPOINT);
  }
})();
