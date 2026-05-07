(() => {
  "use strict";

  const api = globalThis.browser ?? globalThis.chrome;
  const STORAGE_KEY = "hiddenTweetIds";
  const HIDDEN_TWEET_TTL_DAYS_KEY = "hiddenTweetTtlDays";
  const DEFAULT_HIDDEN_TWEET_TTL_DAYS = 14;
  const MS_PER_DAY = 24 * 60 * 60 * 1000;

  const nodes = {
    saveState: document.querySelector("#save-state"),
    hiddenTtlDays: document.querySelector("#hidden-ttl-days"),
    hiddenCount: document.querySelector("#hidden-count"),
    hiddenList: document.querySelector("#hidden-list")
  };

  let hiddenTweets = {};
  let hiddenTweetTtlDays = DEFAULT_HIDDEN_TWEET_TTL_DAYS;
  let saveTimer = 0;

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

  function setSaveState(text) {
    nodes.saveState.textContent = text;
    nodes.saveState.hidden = !text || text === "待機中";
  }

  function flashState(text) {
    setSaveState(text);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => setSaveState("待機中"), 1400);
  }

  function cleanTtlDays(value) {
    const days = Number(value);
    if (!Number.isFinite(days)) {
      return DEFAULT_HIDDEN_TWEET_TTL_DAYS;
    }
    return Math.max(1, Math.min(3650, Math.round(days)));
  }

  function normalizeHiddenTweets(value, ttlDays = hiddenTweetTtlDays) {
    const now = Date.now();
    const ttlMs = cleanTtlDays(ttlDays) * MS_PER_DAY;
    const result = {};

    for (const [id, item] of Object.entries(value ?? {})) {
      if (!/^\d+$/.test(id)) {
        continue;
      }

      const entry = typeof item === "object" && item !== null ? item : {};
      const hiddenAt = Number(entry.hiddenAt) || now;
      if (now - hiddenAt > ttlMs) {
        continue;
      }

      result[id] = {
        hiddenAt,
        author: String(entry.author ?? ""),
        text: String(entry.text ?? ""),
        pageUrl: String(entry.pageUrl ?? "")
      };
    }

    return result;
  }

  function formatDate(timestamp) {
    if (!Number.isFinite(timestamp) || timestamp <= 0) {
      return "不明";
    }

    return new Date(timestamp).toLocaleString("ja-JP", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });
  }

  function appendText(parent, tagName, text, className = "") {
    const node = document.createElement(tagName);
    if (className) {
      node.className = className;
    }
    node.textContent = text;
    parent.append(node);
    return node;
  }

  function hiddenTweetEntries() {
    return Object.entries(hiddenTweets)
      .filter(([id]) => /^\d+$/.test(id))
      .sort((left, right) => Number(right[1].hiddenAt) - Number(left[1].hiddenAt));
  }

  function renderHiddenTweets() {
    hiddenTweets = normalizeHiddenTweets(hiddenTweets, hiddenTweetTtlDays);
    const entries = hiddenTweetEntries();
    nodes.hiddenTtlDays.value = String(hiddenTweetTtlDays);
    nodes.hiddenCount.textContent = `個別ミュート: ${entries.length}件`;
    nodes.hiddenList.replaceChildren();

    if (!entries.length) {
      appendText(nodes.hiddenList, "p", "個別ミュートした投稿はまだありません。", "empty");
      return;
    }

    for (const [id, entry] of entries) {
      const card = document.createElement("article");
      card.className = "hidden-card";

      const header = document.createElement("header");
      const titleWrap = document.createElement("div");
      appendText(titleWrap, "h3", entry.author || `投稿ID ${id}`);
      appendText(
        titleWrap,
        "p",
        `保存: ${formatDate(entry.hiddenAt)} / 自動解除: ${formatDate(entry.hiddenAt + hiddenTweetTtlDays * MS_PER_DAY)}`,
        "rule-meta"
      );

      const actions = document.createElement("div");
      actions.className = "rule-actions";
      if (entry.pageUrl) {
        const openLink = document.createElement("a");
        openLink.className = "secondary link-button";
        openLink.href = entry.pageUrl;
        openLink.target = "_blank";
        openLink.rel = "noreferrer";
        openLink.textContent = "開く";
        actions.append(openLink);
      }

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "danger";
      remove.textContent = "解除";
      remove.addEventListener("click", () => {
        removeHiddenTweet(id).catch((error) => {
          setSaveState(error instanceof Error ? error.message : String(error));
        });
      });
      actions.append(remove);

      header.append(titleWrap, actions);
      card.append(header);
      appendText(card, "p", entry.text || "(本文なし)", "hidden-text");
      nodes.hiddenList.append(card);
    }
  }

  async function persistHiddenTweets(message = "") {
    hiddenTweets = normalizeHiddenTweets(hiddenTweets, hiddenTweetTtlDays);
    await storageSet({ [STORAGE_KEY]: hiddenTweets });
    renderHiddenTweets();
    if (message) {
      flashState(message);
    }
  }

  async function removeHiddenTweet(id) {
    delete hiddenTweets[id];
    await persistHiddenTweets("個別ミュートを解除しました");
  }

  async function saveHiddenTtlDays() {
    hiddenTweetTtlDays = cleanTtlDays(nodes.hiddenTtlDays.value);
    nodes.hiddenTtlDays.value = String(hiddenTweetTtlDays);
    hiddenTweets = normalizeHiddenTweets(hiddenTweets, hiddenTweetTtlDays);
    setSaveState("保存中...");
    await storageSet({
      [HIDDEN_TWEET_TTL_DAYS_KEY]: hiddenTweetTtlDays,
      [STORAGE_KEY]: hiddenTweets
    });
    renderHiddenTweets();
    flashState("自動解除期間を保存しました");
  }

  async function init() {
    const values = await storageGet({
      [STORAGE_KEY]: {},
      [HIDDEN_TWEET_TTL_DAYS_KEY]: DEFAULT_HIDDEN_TWEET_TTL_DAYS
    });
    const originalCount = Object.keys(values[STORAGE_KEY] ?? {}).length;
    hiddenTweetTtlDays = cleanTtlDays(values[HIDDEN_TWEET_TTL_DAYS_KEY]);
    hiddenTweets = normalizeHiddenTweets(values[STORAGE_KEY], hiddenTweetTtlDays);
    renderHiddenTweets();
    setSaveState("待機中");

    if (Object.keys(hiddenTweets).length !== originalCount) {
      await persistHiddenTweets();
    }
  }

  nodes.hiddenTtlDays.addEventListener("change", () => {
    saveHiddenTtlDays().catch((error) => {
      setSaveState(error instanceof Error ? error.message : String(error));
    });
  });

  api.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") {
      return;
    }

    if (changes[HIDDEN_TWEET_TTL_DAYS_KEY]) {
      hiddenTweetTtlDays = cleanTtlDays(changes[HIDDEN_TWEET_TTL_DAYS_KEY].newValue);
    }

    if (changes[STORAGE_KEY]) {
      hiddenTweets = normalizeHiddenTweets(changes[STORAGE_KEY].newValue, hiddenTweetTtlDays);
    }

    if (changes[HIDDEN_TWEET_TTL_DAYS_KEY] || changes[STORAGE_KEY]) {
      renderHiddenTweets();
    }
  });

  init().catch((error) => {
    setSaveState(error instanceof Error ? error.message : String(error));
  });
})();
