const DESKTOP_RULE_ID = 1;
const RELOAD_COOLDOWN_MS = 1500;
const SCROLL_RESTORE_TTL_MS = 15000;
const MULTI_PART_SLDS = new Set(["co", "com", "org", "net", "gov", "edu", "ac"]);
const DESKTOP_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BUILTIN_EXCLUDED_DOMAINS = ["localhost", "127.0.0.1"];
const DEFAULT_SETTINGS = {
  breakpoint: 600,
  excludedDomains: []
};
const GLOBAL_MODE_KEY = "lastGlobalMode";

let dnrQueue = Promise.resolve();

function tabStateKey(tabId) {
  return `tab_${tabId}`;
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

function enqueueDnr(task) {
  const run = dnrQueue.then(task, task);
  dnrQueue = run.catch(() => {});
  return run;
}

function syncDnrRule(isWide, userExcludedDomains) {
  return enqueueDnr(async () => {
    if (isWide) {
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: [DESKTOP_RULE_ID],
        addRules: [
          {
            id: DESKTOP_RULE_ID,
            priority: 1,
            action: {
              type: "modifyHeaders",
              requestHeaders: [
                {
                  header: "User-Agent",
                  operation: "set",
                  value: DESKTOP_UA
                },
                {
                  header: "Sec-CH-UA-Mobile",
                  operation: "set",
                  value: "?0"
                },
                {
                  header: "Sec-CH-UA-Platform",
                  operation: "set",
                  value: '"Linux"'
                }
              ]
            },
            condition: {
              resourceTypes: ["main_frame", "sub_frame"],
              excludedRequestDomains: getEffectiveExcludedDomains(userExcludedDomains)
            }
          }
        ]
      });
    } else {
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: [DESKTOP_RULE_ID]
      });
    }
  });
}

async function handleViewportState(message, sender) {
  const tabId = sender && sender.tab ? sender.tab.id : undefined;
  if (typeof tabId !== "number" || tabId < 0) {
    return { ok: false, error: "Invalid tabId" };
  }

  const isWide = Boolean(message.isWide);
  const newMode = isWide ? "wide" : "narrow";
  const hasFocusedInput = Boolean(message.hasFocusedInput);
  const tabKey = tabStateKey(tabId);

  const settings = await getSettings();
  const sessionData = await chrome.storage.session.get(tabKey);
  const prevState = sessionData[tabKey];

  // Ensure DNR rules reflect the new state before any reload fires.
  await syncDnrRule(isWide, settings.excludedDomains);

  const modeChanged = Boolean(prevState && prevState.mode && prevState.mode !== newMode);
  const hostname = extractHttpHostname(message.url || (sender.tab ? sender.tab.url : ""));
  const currentSiteKey = registrableSiteKey(hostname);
  const excluded = isHostnameExcluded(
    hostname,
    getEffectiveExcludedDomains(settings.excludedDomains)
  );
  const allowedSite = !excluded;
  const notTyping = !hasFocusedInput;
  const now = Date.now();
  const cooldownOk =
    !prevState ||
    !prevState.lastReloadAt ||
    now - prevState.lastReloadAt >= RELOAD_COOLDOWN_MS;

  const shouldReload = modeChanged && allowedSite && notTyping && cooldownOk;

  let restoreScroll = null;
  if (!shouldReload && prevState && prevState.pendingScroll) {
    const pending = prevState.pendingScroll;
    const withinTtl = now - pending.savedAt <= SCROLL_RESTORE_TTL_MS;
    const sameSite =
      !pending.siteKey || !currentSiteKey || pending.siteKey === currentSiteKey;
    if (withinTtl && sameSite) {
      restoreScroll = pending.anchor;
    }
  }

  let nextPendingScroll = null;
  if (shouldReload) {
    const anchor = normalizeScrollAnchor(message.scrollAnchor);
    nextPendingScroll = anchor
      ? { anchor, savedAt: now, siteKey: currentSiteKey }
      : null;
  }

  const nextTabState = {
    mode: newMode,
    lastReloadAt: shouldReload ? now : (prevState && prevState.lastReloadAt) || 0
  };
  if (nextPendingScroll) {
    nextTabState.pendingScroll = nextPendingScroll;
  }

  await chrome.storage.session.set({
    [tabKey]: nextTabState,
    [GLOBAL_MODE_KEY]: newMode
  });

  if (shouldReload) {
    try {
      await chrome.tabs.reload(tabId, { bypassCache: false });
    } catch (_) {
      // Tab may have closed or navigated away before reload executed.
    }
  }

  return {
    ok: true,
    mode: newMode,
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
  const sessionKeys = [GLOBAL_MODE_KEY];
  if (hasTabId) {
    sessionKeys.push(tabStateKey(tabId));
  }
  const sessionData = await chrome.storage.session.get(sessionKeys);
  const tabState = hasTabId ? sessionData[tabStateKey(tabId)] : null;
  const isWide =
    tabState && tabState.mode
      ? tabState.mode === "wide"
      : sessionData[GLOBAL_MODE_KEY] === "wide";

  // Ensure DNR rules reflect the updated exclusion list before any reload fires.
  await syncDnrRule(isWide, nextExcluded);

  let reloaded = false;
  if (hasTabId && isWide) {
    const now = Date.now();
    await chrome.storage.session.set({
      [tabStateKey(tabId)]: {
        mode: tabState && tabState.mode ? tabState.mode : "wide",
        lastReloadAt: now
      }
    });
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
  const keys = [GLOBAL_MODE_KEY];
  const hasTabId = typeof tabId === "number" && tabId >= 0;
  if (hasTabId) {
    keys.push(tabStateKey(tabId));
  }

  const [sessionData, rules] = await Promise.all([
    chrome.storage.session.get(keys),
    chrome.declarativeNetRequest.getDynamicRules()
  ]);

  const tabState = hasTabId ? sessionData[tabStateKey(tabId)] : null;
  const ruleActive = Array.isArray(rules) && rules.some((rule) => rule.id === DESKTOP_RULE_ID);

  return {
    ok: true,
    tabMode: tabState && tabState.mode ? tabState.mode : null,
    globalMode: sessionData[GLOBAL_MODE_KEY] || null,
    ruleActive
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") {
    return false;
  }

  if (message.type === "VIEWPORT_STATE") {
    handleViewportState(message, sender)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: String(error) }));
    return true;
  }

  if (message.type === "SET_SITE_ENABLED") {
    handleSetSiteEnabled(message)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: String(error) }));
    return true;
  }

  if (message.type === "GET_STATUS") {
    handleGetStatus(message.tabId)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: String(error) }));
    return true;
  }

  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove(tabStateKey(tabId)).catch(() => {});
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes.excludedDomains) {
    return;
  }
  Promise.all([getSettings(), chrome.storage.session.get(GLOBAL_MODE_KEY)])
    .then(([settings, sessionData]) => {
      const isWide = sessionData[GLOBAL_MODE_KEY] === "wide";
      return syncDnrRule(isWide, settings.excludedDomains);
    })
    .catch(() => {});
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
    })
    .catch(() => {});
});
