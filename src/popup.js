(() => {
  "use strict";

  const api = globalThis.browser ?? globalThis.chrome;
  const STORAGE_KEY = "hiddenTweetIds";
  const SETTINGS_KEY = "muteSettings";
  const ENABLED_KEY = "extensionEnabled";
  const HIDDEN_TWEET_TTL_DAYS_KEY = "hiddenTweetTtlDays";
  const DEFAULT_HIDDEN_TWEET_TTL_DAYS = 14;
  const MS_PER_DAY = 24 * 60 * 60 * 1000;
  const enabledStateNode = document.querySelector("#enabled-state");
  const countNode = document.querySelector("#count");
  const muteCountNode = document.querySelector("#mute-count");
  const enabledToggleButton = document.querySelector("#enabled-toggle");
  const optionsButton = document.querySelector("#options");
  const hiddenManagerButton = document.querySelector("#hidden-manager");

  let enabled = true;

  function storageGet(defaultValue) {
    const result = api.storage.local.get(defaultValue);
    if (typeof result?.then === "function") {
      return result;
    }

    return new Promise((resolve) => {
      api.storage.local.get(defaultValue, resolve);
    });
  }

  function storageSet(value) {
    const result = api.storage.local.set(value);
    if (typeof result?.then === "function") {
      return result;
    }

    return new Promise((resolve) => {
      api.storage.local.set(value, resolve);
    });
  }

  function cleanTtlDays(value) {
    const days = Number(value);
    if (!Number.isFinite(days)) {
      return DEFAULT_HIDDEN_TWEET_TTL_DAYS;
    }
    return Math.max(1, Math.min(3650, Math.round(days)));
  }

  function hiddenTweetIds(value, ttlDays) {
    const now = Date.now();
    const ttlMs = cleanTtlDays(ttlDays) * MS_PER_DAY;
    return Object.entries(value ?? {})
      .filter(([id, item]) => {
        if (!/^\d+$/.test(id)) {
          return false;
        }
        const hiddenAt = Number(item?.hiddenAt) || now;
        return now - hiddenAt <= ttlMs;
      })
      .map(([id]) => id);
  }

  function renderEnabledState() {
    enabledStateNode.textContent = `全体: ${enabled ? "オン" : "オフ"}`;
    enabledToggleButton.textContent = enabled ? "オフ" : "オン";
    enabledToggleButton.classList.toggle("off", !enabled);
    enabledToggleButton.setAttribute("aria-pressed", String(enabled));
  }

  async function refresh() {
    const values = await storageGet({
      [STORAGE_KEY]: {},
      [SETTINGS_KEY]: { regexRules: [], couplingRules: [] },
      [ENABLED_KEY]: true,
      [HIDDEN_TWEET_TTL_DAYS_KEY]: DEFAULT_HIDDEN_TWEET_TTL_DAYS
    });
    const ids = hiddenTweetIds(values[STORAGE_KEY], values[HIDDEN_TWEET_TTL_DAYS_KEY]);
    const settings = values[SETTINGS_KEY] ?? {};
    const regexRules = Array.isArray(settings.regexRules) ? settings.regexRules : [];
    const couplingRules = Array.isArray(settings.couplingRules) ? settings.couplingRules : [];
    const enabledRules = [...regexRules, ...couplingRules].filter((rule) => rule?.enabled !== false);

    enabled = values[ENABLED_KEY] !== false;
    renderEnabledState();
    countNode.textContent = `個別非表示: ${ids.length}件`;
    muteCountNode.textContent = `有効なルール: ${enabledRules.length}件`;
  }

  async function toggleEnabled() {
    enabled = !enabled;
    renderEnabledState();
    await storageSet({ [ENABLED_KEY]: enabled });
    await refresh();
  }

  enabledToggleButton.addEventListener("click", () => {
    toggleEnabled().catch((error) => {
      enabledStateNode.textContent = error instanceof Error ? error.message : String(error);
    });
  });

  optionsButton.addEventListener("click", () => {
    api.runtime.openOptionsPage();
    window.close();
  });

  hiddenManagerButton.addEventListener("click", () => {
    const url = api.runtime.getURL("src/hidden.html");
    if (api.tabs?.create) {
      api.tabs.create({ url });
    } else {
      window.open(url, "_blank", "noopener");
    }
    window.close();
  });

  refresh().catch((error) => {
    enabledStateNode.textContent = error instanceof Error ? error.message : String(error);
  });
})();
