(() => {
  const DEFAULT_SETTINGS = {
    enabled: true,
    breakpoint: 600,
    excludedDomains: []
  };
  const BUILTIN_EXCLUDED_DOMAINS = ["localhost", "127.0.0.1"];

  const form = document.getElementById("settings-form");
  const enabledInput = document.getElementById("enabled");
  const breakpointInput = document.getElementById("breakpoint");
  const excludedInput = document.getElementById("excludedDomains");
  const excludeCurrentBtn = document.getElementById("exclude-current");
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

  function updateExcludeCurrentButton(excludedDomains) {
    if (!activeHostname || isHostnameExcluded(activeHostname, excludedDomains)) {
      excludeCurrentBtn.hidden = true;
      return;
    }
    excludeCurrentBtn.textContent = `Exclude ${activeHostname}`;
    excludeCurrentBtn.hidden = false;
  }

  function refreshStatusBadge(enabled) {
    if (!enabled) {
      statusBadge.textContent = "Disabled";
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
      const enabled = stored ? Boolean(stored.enabled) : DEFAULT_SETTINGS.enabled;
      const breakpoint =
        stored && Number.isInteger(stored.breakpoint)
          ? stored.breakpoint
          : DEFAULT_SETTINGS.breakpoint;
      const excludedDomains = parseExcludedDomains(
        stored ? stored.excludedDomains : DEFAULT_SETTINGS.excludedDomains
      );

      enabledInput.checked = enabled;
      breakpointInput.value = String(breakpoint);
      excludedInput.value = excludedDomains.join(", ");

      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        void chrome.runtime.lastError;
        const activeTab = Array.isArray(tabs) && tabs.length > 0 ? tabs[0] : null;
        activeTabId = activeTab && typeof activeTab.id === "number" ? activeTab.id : null;
        activeHostname = activeTab ? extractHttpHostname(activeTab.url) : null;
        updateExcludeCurrentButton(excludedDomains);
        refreshStatusBadge(enabled);
      });
    });
  }

  enabledInput.addEventListener("change", () => {
    const enabled = enabledInput.checked;
    chrome.storage.local.set({ enabled }, () => {
      if (chrome.runtime.lastError) {
        setFeedback("Failed to save toggle.", true);
        return;
      }
      setFeedback(enabled ? "Enabled" : "Disabled");
      refreshStatusBadge(enabled);
    });
  });

  excludeCurrentBtn.addEventListener("click", () => {
    if (!activeHostname) {
      return;
    }
    const excludedDomains = parseExcludedDomains([
      ...parseExcludedDomains(excludedInput.value),
      activeHostname
    ]);
    chrome.storage.local.set({ excludedDomains }, () => {
      if (chrome.runtime.lastError) {
        setFeedback("Failed to update exclusions.", true);
        return;
      }
      excludedInput.value = excludedDomains.join(", ");
      updateExcludeCurrentButton(excludedDomains);
      setFeedback(`Excluded ${activeHostname}`);
      refreshStatusBadge(enabledInput.checked);
    });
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

    const enabled = enabledInput.checked;
    const excludedDomains = parseExcludedDomains(excludedInput.value);

    chrome.storage.local.set(
      {
        enabled,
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
        updateExcludeCurrentButton(excludedDomains);
        refreshStatusBadge(enabled);
        setFeedback("Saved");
      }
    );
  });

  loadInitialState();
})();
