(() => {
  const DEFAULT_SETTINGS = {
    breakpoint: 600,
    excludedDomains: []
  };
  const BUILTIN_EXCLUDED_DOMAINS = ["localhost", "127.0.0.1"];

  const form = document.getElementById("settings-form");
  const siteToggleRow = document.getElementById("site-toggle-row");
  const siteEnabledInput = document.getElementById("site-enabled");
  const siteHostEl = document.getElementById("site-host");
  const breakpointInput = document.getElementById("breakpoint");
  const excludedInput = document.getElementById("excludedDomains");
  const statusBadge = document.getElementById("status-badge");
  const feedbackEl = document.getElementById("feedback");

  let activeTabId = null;
  let activeHostname = null;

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

  function parseExcludedDomains(input) {
    const rawList = Array.isArray(input)
      ? input
      : typeof input === "string"
        ? input.split(",")
        : [];
    const seen = new Set();
    const result = [];
    for (const item of rawList) {
      const domain = normalizeDomainEntry(item);
      if (domain && !seen.has(domain)) {
        seen.add(domain);
        result.push(domain);
      }
    }
    return result;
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

  function isBuiltinLocal(hostname) {
    if (!hostname) {
      return false;
    }
    return BUILTIN_EXCLUDED_DOMAINS.some(
      (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
    );
  }

  function isHostnameExcluded(hostname, excludedDomains) {
    if (!hostname) {
      return true;
    }
    const allExcluded = [...BUILTIN_EXCLUDED_DOMAINS, ...excludedDomains];
    return allExcluded.some(
      (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
    );
  }

  function setFeedback(text, isError = false) {
    feedbackEl.textContent = text;
    feedbackEl.classList.toggle("error", Boolean(isError));
  }

  function syncSiteToggle(excludedDomains) {
    if (!activeHostname) {
      siteEnabledInput.checked = false;
      siteEnabledInput.disabled = true;
      siteToggleRow.classList.add("is-disabled");
      siteHostEl.textContent = "Not available on this page";
      return;
    }
    if (isBuiltinLocal(activeHostname)) {
      siteEnabledInput.checked = false;
      siteEnabledInput.disabled = true;
      siteToggleRow.classList.add("is-disabled");
      siteHostEl.textContent = `${activeHostname} (always excluded)`;
      return;
    }
    const siteDomain = canonicalSiteDomain(activeHostname);
    siteEnabledInput.disabled = false;
    siteToggleRow.classList.remove("is-disabled");
    siteHostEl.textContent = siteDomain;
    siteEnabledInput.checked = !isHostnameExcluded(activeHostname, excludedDomains);
  }

  function refreshStatusBadge(excludedDomains) {
    if (activeHostname && isHostnameExcluded(activeHostname, excludedDomains)) {
      statusBadge.textContent = "Off for this site";
      statusBadge.dataset.state = "off";
      return;
    }
    chrome.runtime.sendMessage({ type: "GET_STATUS", tabId: activeTabId }, (response) => {
      void chrome.runtime.lastError;
      if (!response || !response.ok) {
        statusBadge.textContent = "Standby";
        statusBadge.dataset.state = "off";
        return;
      }
      const mode = response.tabMode || response.globalMode;
      if (mode === "wide") {
        statusBadge.textContent = "Desktop headers (wide)";
        statusBadge.dataset.state = "wide";
      } else if (mode === "narrow") {
        statusBadge.textContent = "Mobile headers (narrow)";
        statusBadge.dataset.state = "narrow";
      } else {
        statusBadge.textContent = "Standby";
        statusBadge.dataset.state = "off";
      }
    });
  }

  function loadInitialState() {
    chrome.storage.local.get(DEFAULT_SETTINGS, (stored) => {
      void chrome.runtime.lastError;
      const breakpoint =
        stored && Number.isInteger(stored.breakpoint)
          ? stored.breakpoint
          : DEFAULT_SETTINGS.breakpoint;
      const excludedDomains = parseExcludedDomains(
        stored ? stored.excludedDomains : DEFAULT_SETTINGS.excludedDomains
      );

      breakpointInput.value = String(breakpoint);
      excludedInput.value = excludedDomains.join(", ");

      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        void chrome.runtime.lastError;
        const activeTab = Array.isArray(tabs) && tabs.length > 0 ? tabs[0] : null;
        activeTabId = activeTab && typeof activeTab.id === "number" ? activeTab.id : null;
        activeHostname = activeTab ? extractHttpHostname(activeTab.url) : null;
        syncSiteToggle(excludedDomains);
        refreshStatusBadge(excludedDomains);
      });
    });
  }

  siteEnabledInput.addEventListener("change", () => {
    if (!activeHostname || isBuiltinLocal(activeHostname)) {
      return;
    }
    const desiredEnabled = siteEnabledInput.checked;
    chrome.runtime.sendMessage(
      {
        type: "SET_SITE_ENABLED",
        tabId: activeTabId,
        hostname: activeHostname,
        enabled: desiredEnabled
      },
      (response) => {
        if (chrome.runtime.lastError || !response || !response.ok) {
          siteEnabledInput.checked = !desiredEnabled;
          setFeedback("Failed to update site setting.", true);
          return;
        }
        const nextExcluded = parseExcludedDomains(response.excludedDomains);
        excludedInput.value = nextExcluded.join(", ");
        syncSiteToggle(nextExcluded);
        refreshStatusBadge(nextExcluded);
        setFeedback(
          `${response.enabled ? "On" : "Off"} for ${response.siteDomain}`
        );
      }
    );
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const rawBreakpoint = breakpointInput.value.trim();
    const parsedBreakpoint = Number(rawBreakpoint);
    if (
      !rawBreakpoint ||
      !Number.isInteger(parsedBreakpoint) ||
      parsedBreakpoint < 100 ||
      parsedBreakpoint > 5000
    ) {
      setFeedback("Enter a whole number between 100 and 5000.", true);
      breakpointInput.focus();
      return;
    }

    const excludedDomains = parseExcludedDomains(excludedInput.value);

    chrome.storage.local.set(
      {
        breakpoint: parsedBreakpoint,
        excludedDomains
      },
      () => {
        if (chrome.runtime.lastError) {
          setFeedback("Failed to save settings.", true);
          return;
        }
        breakpointInput.value = String(parsedBreakpoint);
        excludedInput.value = excludedDomains.join(", ");
        syncSiteToggle(excludedDomains);
        refreshStatusBadge(excludedDomains);
        setFeedback("Saved");
      }
    );
  });

  loadInitialState();
})();
