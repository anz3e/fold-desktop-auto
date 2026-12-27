const DESKTOP_RULE_ID = 1;
const UA_SCRIPT_ID = "desktop-ua";
const RELOAD_WINDOW_MS = 30000;
const MAX_RELOADS_PER_WINDOW = 3;
const PENDING_RELOAD_TTL_MS = 15000;
const MULTI_PART_SLDS = new Set(["co", "com", "org", "net", "gov", "edu", "ac"]);
const BUILTIN_EXCLUDED_DOMAINS = ["localhost", "127.0.0.1"];
const DEFAULT_SETTINGS = {
  breakpoint: 600,
  excludedDomains: []
};

// Every change to the header rule or per-tab state runs through this queue,
// so two tabs reporting at once cannot interleave.
let stateQueue = Promise.resolve();

function tabStateKey(tabId) {
  return `tab_${tabId}`;
}

function postStateKey(tabId) {
  return `post_${tabId}`;
}

// Same Chrome major version as the running browser, so headers and page
// scripts agree and the version never goes stale.
function desktopUserAgent() {
  const match = /Chrome\/(\d+)/.exec(navigator.userAgent || "");
  const major = match ? match[1] : "150";
  return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

function parseBreakpoint(value) {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed) || parsed < 100 || parsed > 5000) {
    return DEFAULT_SETTINGS.breakpoint;
  }
  return parsed;
}

function normalizeDomainEntry(raw) {
  if (typeof raw !== "string") {
    return null;
  }
  let cleaned = raw.trim().toLowerCase();
  if (!cleaned) {
    return null;
  }
  cleaned = cleaned.replace(/^https?:\/\//, "");
  cleaned = cleaned.split(/[/?#]/)[0];
  if (!cleaned.startsWith("[")) {
    cleaned = cleaned.replace(/:\d+$/, "");
  }
  cleaned = cleaned.replace(/^\*\./, "").replace(/^\.+/, "");
  if (!cleaned) {
    return null;
  }

  let hostname;
  try {
    hostname = new URL(`http://${cleaned}`).hostname.toLowerCase();
  } catch (_) {
    return null;
  }

  if (
    !/^[a-z0-9.-]+$/.test(hostname) ||
    hostname.startsWith(".") ||
    hostname.endsWith(".") ||
    hostname.includes("..")
  ) {
    return null;
  }

  return hostname;
}

function parseExcludedDomains(input) {
  const rawList = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(",")
      : [];

  const seen = new Set();
  const normalized = [];
  for (const item of rawList) {
    const domain = normalizeDomainEntry(item);
    if (domain && !seen.has(domain)) {
      seen.add(domain);
      normalized.push(domain);
    }
  }
  return normalized;
}

function getEffectiveExcludedDomains(userDomains) {
  return parseExcludedDomains([...BUILTIN_EXCLUDED_DOMAINS, ...parseExcludedDomains(userDomains)]);
}

function extractHttpHostname(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.hostname.toLowerCase() || null;
  } catch (_) {
    return null;
  }
}

function isHostnameExcluded(hostname, excludedDomains) {
  if (!hostname) {
    return true;
  }
  for (const domain of excludedDomains) {
    if (hostname === domain || hostname.endsWith(`.${domain}`)) {
      return true;
    }
  }
  return false;
}

function normalizeScrollAnchor(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  if (
    typeof raw.ratio !== "number" ||
    !Number.isFinite(raw.ratio) ||
    raw.ratio < 0 ||
    raw.ratio > 1
  ) {
    return null;
  }
  const elementId =
    typeof raw.elementId === "string" && raw.elementId.trim().length > 0
      ? raw.elementId.trim().slice(0, 120)
      : null;
  const textSnippet =
    typeof raw.textSnippet === "string" && raw.textSnippet.trim().length >= 24
      ? raw.textSnippet.trim().slice(0, 120)
      : null;
  return {
    ratio: raw.ratio,
    elementId,
    textSnippet
  };
}

function registrableSiteKey(hostname) {
  if (typeof hostname !== "string" || !hostname) {
    return null;
  }
  const lower = hostname.toLowerCase();
  if (/^\d+\.\d+\.\d+\.\d+$/.test(lower) || !lower.includes(".")) {
    return lower;
  }
  const parts = lower.split(".");
  if (parts.length <= 2) {
    return lower;
  }
  const tld = parts[parts.length - 1];
  const sld = parts[parts.length - 2];
  if (tld.length === 2 && MULTI_PART_SLDS.has(sld) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }
  return parts.slice(-2).join(".");
}

function canonicalSiteDomain(hostname) {
  if (typeof hostname !== "string" || !hostname) {
    return null;
  }
  const lower = hostname.toLowerCase();
  if (lower.startsWith("www.") && lower.split(".").length >= 3) {
    return lower.slice(4);
  }
  return lower;
}

async function getSettings() {
  const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
  return {
    breakpoint: parseBreakpoint(stored.breakpoint),
    excludedDomains: parseExcludedDomains(stored.excludedDomains)
  };
}

function enqueue(task) {
  const run = stateQueue.then(task, task);
  stateQueue = run.catch(() => {});
  return run;
}

async function isDesktopActive() {
  const rules = await chrome.declarativeNetRequest.getDynamicRules();
  return Array.isArray(rules) && rules.some((rule) => rule.id === DESKTOP_RULE_ID);
}

function excludeMatchPatterns(domains) {
  const patterns = [];
  for (const domain of domains) {
    patterns.push(`*://${domain}/*`);
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(domain)) {
      patterns.push(`*://*.${domain}/*`);
    }
  }
  return patterns;
}

// Page scripts read navigator.userAgent, not request headers. Without this a
// site can get desktop HTML, see a phone in JavaScript and redirect forever.
async function syncUserAgentScript(isWide, excludedDomains) {
  if (!chrome.scripting || !chrome.scripting.registerContentScripts) {
    return;
  }
  try {
    const existing = await chrome.scripting.getRegisteredContentScripts({
      ids: [UA_SCRIPT_ID]
    });
    if (existing.length > 0) {
      await chrome.scripting.unregisterContentScripts({ ids: [UA_SCRIPT_ID] });
    }
    if (isWide) {
      await chrome.scripting.registerContentScripts([
        {
          id: UA_SCRIPT_ID,
          js: ["desktop-ua.js"],
          matches: ["http://*/*", "https://*/*"],
          excludeMatches: excludeMatchPatterns(excludedDomains),
          runAt: "document_start",
          allFrames: true,
          world: "MAIN"
        }
      ]);
    }
  } catch (error) {
    console.warn("Fold Desktop Auto: could not update the page script", error);
  }
}

// Call only from inside enqueue().
async function applyMode(isWide, userExcludedDomains) {
  const excluded = getEffectiveExcludedDomains(userExcludedDomains);
  await syncUserAgentScript(isWide, excluded);
  if (!isWide) {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [DESKTOP_RULE_ID]
    });
    return;
  }
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [DESKTOP_RULE_ID],
    addRules: [
      {
        id: DESKTOP_RULE_ID,
        priority: 1,
        action: {
          type: "modifyHeaders",
          requestHeaders: [
            { header: "User-Agent", operation: "set", value: desktopUserAgent() },
            { header: "Sec-CH-UA-Mobile", operation: "set", value: "?0" },
            { header: "Sec-CH-UA-Platform", operation: "set", value: '"Linux"' },
            { header: "Sec-CH-UA-Model", operation: "remove" },
            { header: "Sec-CH-UA-Platform-Version", operation: "remove" }
          ]
        },
        condition: {
          resourceTypes: ["main_frame", "sub_frame"],
          excludedRequestDomains: excluded
        }
      }
    ]
  });
}

async function handleViewportState(message, sender) {
  const tabId = sender && sender.tab ? sender.tab.id : undefined;
  if (typeof tabId !== "number" || tabId < 0) {
    return { ok: false, error: "Invalid tabId" };
  }

  const isWide = Boolean(message.isWide);
  const visible = Boolean(message.visible);
  const tabKey = tabStateKey(tabId);
  const postKey = postStateKey(tabId);

  const settings = await getSettings();
  const active = await isDesktopActive();
  const sessionData = await chrome.storage.session.get([tabKey, postKey]);
  const prevState = sessionData[tabKey] || {};
  const now = Date.now();

  // A new document has not been told what it was requested with yet. After our
  // own reload that is the mode we reloaded into, even if you folded again
  // while it was loading. Otherwise it is whatever rule is active now.
  const isNewDocument = typeof message.loadedWide !== "boolean";
  const pending =
    prevState.pending && now - prevState.pending.savedAt <= PENDING_RELOAD_TTL_MS
      ? prevState.pending
      : null;
  const loadedWide = isNewDocument
    ? pending
      ? pending.wide
      : active
    : message.loadedWide;

  // Only the tab on screen may change the rule: background tabs can hold
  // stale measurements.
  if (visible && active !== isWide) {
    await applyMode(isWide, settings.excludedDomains);
  }

  const hostname = extractHttpHostname(message.url || (sender.tab ? sender.tab.url : ""));
  const currentSiteKey = registrableSiteKey(hostname);
  const excluded = isHostnameExcluded(
    hostname,
    getEffectiveExcludedDomains(settings.excludedDomains)
  );

  const recentReloads = (prevState.reloads || []).filter(
    (at) => now - at < RELOAD_WINDOW_MS
  );

  const mismatch = !excluded && loadedWide !== isWide;
  const shouldReload =
    mismatch &&
    visible &&
    Boolean(message.canReload) &&
    // Reloading a form result could submit the form a second time.
    !sessionData[postKey] &&
    // Last line of defence against a reload loop.
    recentReloads.length < MAX_RELOADS_PER_WINDOW;

  const nextState = { reloads: recentReloads, deferred: mismatch && !shouldReload };
  let restoreScroll = null;

  let anchor = null;
  if (pending) {
    const sameSite =
      !pending.siteKey || !currentSiteKey || pending.siteKey === currentSiteKey;
    anchor = sameSite ? pending.anchor : null;
  }

  if (shouldReload) {
    nextState.reloads = [...recentReloads, now];
    nextState.pending = {
      wide: isWide,
      anchor: normalizeScrollAnchor(message.scrollAnchor) || anchor,
      savedAt: now,
      siteKey: currentSiteKey
    };
  } else if (isNewDocument) {
    restoreScroll = anchor;
  } else if (pending) {
    // The old page is still on screen while the reload loads.
    nextState.pending = pending;
  }

  await chrome.storage.session.set({ [tabKey]: nextState });

  if (shouldReload) {
    try {
      await chrome.tabs.reload(tabId, { bypassCache: false });
    } catch (_) {
      // Tab may have closed or navigated away before reload executed.
    }
  }

  return {
    ok: true,
    loadedWide,
    reloaded: shouldReload,
    ...(restoreScroll ? { restoreScroll } : {})
  };
}

async function handleSetSiteEnabled(message) {
  const hostname = normalizeDomainEntry(message.hostname);
  if (!hostname || isHostnameExcluded(hostname, BUILTIN_EXCLUDED_DOMAINS)) {
    return { ok: false, error: "Cannot toggle built-in local or invalid hostname" };
  }

  const enabled = Boolean(message.enabled);
  const siteDomain = canonicalSiteDomain(hostname);
  const settings = await getSettings();

  let nextExcluded;
  if (!enabled) {
    nextExcluded = parseExcludedDomains([...settings.excludedDomains, siteDomain]);
  } else {
    nextExcluded = settings.excludedDomains.filter(
      (domain) => !(domain === hostname || hostname.endsWith(`.${domain}`))
    );
  }

  await chrome.storage.local.set({ excludedDomains: nextExcluded });

  const tabId = message.tabId;
  const hasTabId = typeof tabId === "number" && tabId >= 0;
  const isWide = await isDesktopActive();

  // Ensure the rule reflects the new exclusion list before any reload fires.
  await applyMode(isWide, nextExcluded);

  let reloaded = false;
  if (hasTabId && isWide) {
    await chrome.storage.session.remove(tabStateKey(tabId));
    try {
      await chrome.tabs.reload(tabId, { bypassCache: false });
      reloaded = true;
    } catch (_) {
      // Tab may have closed or navigated away before reload executed.
    }
  }

  return {
    ok: true,
    siteDomain,
    enabled,
    excludedDomains: nextExcluded,
    reloaded
  };
}

async function handleGetStatus(tabId) {
  const hasTabId = typeof tabId === "number" && tabId >= 0;
  const sessionData = hasTabId
    ? await chrome.storage.session.get(tabStateKey(tabId))
    : {};
  const tabState = hasTabId ? sessionData[tabStateKey(tabId)] : null;

  return {
    ok: true,
    ruleActive: await isDesktopActive(),
    deferred: Boolean(tabState && tabState.deferred)
  };
}

// Re-applies the current mode after an update, restart or settings change.
function refreshMode() {
  return enqueue(async () => {
    const settings = await getSettings();
    await applyMode(await isDesktopActive(), settings.excludedDomains);
  }).catch(() => {});
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") {
    return false;
  }

  let task = null;
  if (message.type === "VIEWPORT_STATE") {
    task = () => handleViewportState(message, sender);
  } else if (message.type === "SET_SITE_ENABLED") {
    task = () => handleSetSiteEnabled(message);
  } else if (message.type === "GET_STATUS") {
    task = () => handleGetStatus(message.tabId);
  }
  if (!task) {
    return false;
  }

  enqueue(task)
    .then(sendResponse)
    .catch((error) => sendResponse({ ok: false, error: String(error) }));
  return true;
});

if (chrome.webRequest) {
  chrome.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (details.tabId >= 0) {
        enqueue(() =>
          chrome.storage.session.set({
            [postStateKey(details.tabId)]: details.method === "POST"
          })
        ).catch(() => {});
      }
    },
    { urls: ["<all_urls>"], types: ["main_frame"] }
  );
}

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session
    .remove([tabStateKey(tabId), postStateKey(tabId)])
    .catch(() => {});
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.excludedDomains) {
    refreshMode();
  }
});

chrome.runtime.onStartup.addListener(() => {
  refreshMode();
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local
    .get(["breakpoint", "excludedDomains"])
    .then(async (stored) => {
      const updates = {};
      if (stored.breakpoint === undefined) {
        updates.breakpoint = DEFAULT_SETTINGS.breakpoint;
      }
      if (stored.excludedDomains === undefined) {
        updates.excludedDomains = DEFAULT_SETTINGS.excludedDomains;
      }
      if (Object.keys(updates).length > 0) {
        await chrome.storage.local.set(updates);
      }
      await chrome.storage.local.remove("enabled");
      await refreshMode();
    })
    .catch(() => {});
});
