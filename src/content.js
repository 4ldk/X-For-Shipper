(() => {
  "use strict";

  const api = globalThis.browser ?? globalThis.chrome;
  const STORAGE_KEY = "hiddenTweetIds";
  const SETTINGS_KEY = "muteSettings";
  const ENABLED_KEY = "extensionEnabled";
  const HIDDEN_TWEET_TTL_DAYS_KEY = "hiddenTweetTtlDays";
  const MENU_MARKER_ATTR = "data-xth-injected";
  const STATUS_RE = /\/status(?:es)?\/(\d+)/;
  const MAX_MENU_CONTEXT_AGE_MS = 8000;
  const DEFAULT_HIDDEN_TWEET_TTL_DAYS = 14;
  const MS_PER_DAY = 24 * 60 * 60 * 1000;
  const SCAN_DELAY_MS = 35;
  const MENU_INJECT_DELAYS_MS = [0, 60, 160, 360];

  const DEFAULT_SETTINGS = Object.freeze({
    regexRules: [],
    couplingRules: []
  });

  const state = {
    enabled: true,
    hidden: new Map(),
    settings: DEFAULT_SETTINGS,
    muteMatchers: [],
    collapseMatchers: [],
    highlightMatchers: [],
    lastMenuContext: null,
    scanTimer: 0,
    menuInjectTimers: [],
    hiddenTweetTtlDays: DEFAULT_HIDDEN_TWEET_TTL_DAYS
  };

  setRootFlag("xthLoading", "1");

  function setRootFlag(name, value) {
    const root = document.documentElement;
    if (!root) {
      return;
    }

    if (value) {
      root.dataset[name] = value;
    } else {
      delete root.dataset[name];
    }
  }

  function hasActiveFilters() {
    return state.enabled && (
      state.hidden.size > 0 ||
      state.muteMatchers.length > 0 ||
      state.collapseMatchers.length > 0
    );
  }

  function updatePrescanMode() {
    setRootFlag("xthPrescan", hasActiveFilters() ? "1" : "");
  }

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

  function normalizeHidden(value, ttlDays = state.hiddenTweetTtlDays) {
    const now = Date.now();
    const ttlMs = cleanTtlDays(ttlDays) * MS_PER_DAY;
    const entries = [];
    for (const [id, item] of Object.entries(value ?? {})) {
      if (!/^\d+$/.test(id)) {
        continue;
      }

      const entry = typeof item === "object" && item !== null ? item : {};
      const hiddenAt = Number(entry.hiddenAt) || now;
      if (now - hiddenAt > ttlMs) {
        continue;
      }

      entries.push([id, {
        hiddenAt,
        author: String(entry.author ?? ""),
        text: String(entry.text ?? ""),
        pageUrl: String(entry.pageUrl ?? "")
      }]);
    }
    return new Map(entries);
  }

  function hiddenObject() {
    return Object.fromEntries(state.hidden);
  }

  function uniqueStrings(values) {
    const seen = new Set();
    const result = [];
    for (const value of Array.isArray(values) ? values : []) {
      const text = String(value ?? "").trim();
      if (!text || seen.has(text)) {
        continue;
      }
      seen.add(text);
      result.push(text);
    }
    return result;
  }

  function normalizePerson(value) {
    return {
      name: String(value?.name ?? "").trim(),
      shortNames: uniqueStrings(value?.shortNames),
      variants: uniqueStrings(value?.variants)
    };
  }

  function normalizeSettings(value) {
    const regexRules = (Array.isArray(value?.regexRules) ? value.regexRules : [])
      .map((rule, index) => ({
        id: String(rule?.id || `regex-${index}`),
          label: String(rule?.label || rule?.pattern || `Regex ${index + 1}`).trim(),
          pattern: String(rule?.pattern ?? "").trim(),
          flags: cleanRegexFlags(rule?.flags || "iu"),
          action: cleanRuleAction(rule?.action, true),
          color: cleanColor(rule?.color),
          enabled: rule?.enabled !== false
        }))
      .filter((rule) => rule.pattern);

    const couplingRules = (Array.isArray(value?.couplingRules) ? value.couplingRules : [])
      .map((rule, index) => ({
        id: String(rule?.id || `coupling-${index}`),
        label: String(rule?.label || `Coupling ${index + 1}`).trim(),
        enabled: rule?.enabled !== false,
        action: cleanRuleAction(rule?.action, true),
        color: cleanColor(rule?.color),
        matchNames: rule?.matchNames !== false,
        matchForward: rule?.matchForward !== false,
        matchReverse: rule?.matchReverse !== false,
        personA: normalizePerson(rule?.personA),
        personB: normalizePerson(rule?.personB)
      }))
      .filter((rule) => {
        return rule.personA.name ||
          rule.personB.name ||
          rule.personA.shortNames.length ||
          rule.personB.shortNames.length ||
          rule.personA.variants.length ||
          rule.personB.variants.length;
      });

    return { regexRules, couplingRules };
  }

  function cleanRegexFlags(value) {
    const allowed = new Set(["i", "m", "s", "u"]);
    const flags = [];
    for (const flag of String(value ?? "")) {
      if (allowed.has(flag) && !flags.includes(flag)) {
        flags.push(flag);
      }
    }
    if (!flags.includes("u")) {
      flags.push("u");
    }
    return flags.join("");
  }

  function cleanColor(value) {
    const color = String(value ?? "").trim();
    return /^#[0-9a-f]{6}$/i.test(color) ? color : "#ff0000";
  }

  function cleanRuleAction(value, allowHighlight = false) {
    if (value === "collapse") {
      return "collapse";
    }
    if (allowHighlight && value === "highlight") {
      return "highlight";
    }
    return "mute";
  }

  function escapeRegExp(value) {
    return String(value).replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  }

  function normalizedText(value) {
    const text = String(value ?? "");
    try {
      return text.normalize("NFKC").toLocaleLowerCase();
    } catch {
      return text.toLocaleLowerCase();
    }
  }

  function normalizedTerms(values) {
    return uniqueStrings(values).map(normalizedText).filter(Boolean);
  }

  function anyTermInText(terms, text) {
    return terms.some((term) => text.includes(term));
  }

  function regexUnionLiteral(terms) {
    return terms.length ? terms.map(escapeRegExp).join("|") : "";
  }

  function adjacentRegex(left, right) {
    const leftPattern = regexUnionLiteral(left);
    const rightPattern = regexUnionLiteral(right);
    return leftPattern && rightPattern ? new RegExp(`(?:${leftPattern})(?:${rightPattern})`, "u") : null;
  }

  function compileMatchers(settings) {
    const mute = [];
    const collapse = [];
    const highlight = [];

    for (const rule of settings.regexRules) {
      if (!rule.enabled) {
        continue;
      }

      try {
        const regex = new RegExp(rule.pattern, cleanRegexFlags(rule.flags));
        const matcher = {
          id: `regex:${rule.id}`,
          label: rule.label || rule.pattern,
          color: cleanColor(rule.color),
          test(text) {
            regex.lastIndex = 0;
            return regex.test(text);
          }
        };
        if (rule.action === "highlight") {
          highlight.push(matcher);
        } else if (rule.action === "collapse") {
          collapse.push(matcher);
        } else {
          mute.push(matcher);
        }
      } catch (error) {
        console.warn("X for Shipper: invalid regex rule", rule.label, error);
      }
    }

    for (const rule of settings.couplingRules) {
      if (!rule.enabled) {
        continue;
      }

      const personANameTerms = normalizedTerms([rule.personA.name, ...rule.personA.variants]);
      const personBNameTerms = normalizedTerms([rule.personB.name, ...rule.personB.variants]);
      const personAShortTerms = normalizedTerms(rule.personA.shortNames);
      const personBShortTerms = normalizedTerms(rule.personB.shortNames);
      const forwardRegex = adjacentRegex(personAShortTerms, personBShortTerms);
      const reverseRegex = adjacentRegex(personBShortTerms, personAShortTerms);

      const matcher = {
        id: `coupling:${rule.id}`,
        label: rule.label,
        color: cleanColor(rule.color),
        test(_rawText, foldedText) {
          if (
            rule.matchNames &&
            personANameTerms.length &&
            personBNameTerms.length &&
            anyTermInText(personANameTerms, foldedText) &&
            anyTermInText(personBNameTerms, foldedText)
          ) {
            return true;
          }

          if (rule.matchForward && forwardRegex?.test(foldedText)) {
            return true;
          }

          if (rule.matchReverse && reverseRegex?.test(foldedText)) {
            return true;
          }

          return false;
        }
      };

      if (rule.action === "highlight") {
        highlight.push(matcher);
      } else if (rule.action === "collapse") {
        collapse.push(matcher);
      } else {
        mute.push(matcher);
      }
    }

    return { mute, collapse, highlight };
  }

  function findMuteMatch(text) {
    if (!text || !state.muteMatchers.length) {
      return null;
    }

    const foldedText = normalizedText(text);
    return state.muteMatchers.find((matcher) => matcher.test(text, foldedText)) ?? null;
  }

  function findCollapseMatch(text) {
    if (!text || !state.collapseMatchers.length) {
      return null;
    }

    const foldedText = normalizedText(text);
    return state.collapseMatchers.find((matcher) => matcher.test(text, foldedText)) ?? null;
  }

  function findHighlightMatch(text) {
    if (!text || !state.highlightMatchers.length) {
      return null;
    }

    const foldedText = normalizedText(text);
    return state.highlightMatchers.find((matcher) => matcher.test(text, foldedText)) ?? null;
  }

  function statusIdFromHref(href) {
    try {
      const url = new URL(href, location.href);
      return url.pathname.match(STATUS_RE)?.[1] ?? "";
    } catch {
      return "";
    }
  }

  function closestArticle(node) {
    const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    return element?.closest?.('article[data-testid="tweet"], article[role="article"], article') ?? null;
  }

  function primaryStatusId(article) {
    if (!article) {
      return "";
    }

    const timeLink = article.querySelector('a[href*="/status/"] time')?.closest("a");
    const timeId = statusIdFromHref(timeLink?.href ?? "");
    if (timeId) {
      return timeId;
    }

    const links = Array.from(article.querySelectorAll('a[href*="/status/"]'));
    return links.map((link) => statusIdFromHref(link.href)).find(Boolean) ?? "";
  }

  function textFromNode(root) {
    const parts = [];

    function visit(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        parts.push(node.nodeValue ?? "");
        return;
      }

      if (node.nodeType !== Node.ELEMENT_NODE) {
        return;
      }

      const element = node;
      if (element.tagName === "IMG") {
        parts.push(element.getAttribute("alt") || element.getAttribute("aria-label") || "");
      }

      for (const child of element.childNodes) {
        visit(child);
      }
    }

    visit(root);
    return parts.join("");
  }

  function tweetText(article) {
    const tweetTextNode = article?.querySelector?.('[data-testid="tweetText"]');
    if (!tweetTextNode) {
      return "";
    }

    return textFromNode(tweetTextNode).replace(/\s+/g, " ").trim();
  }

  function tweetTextSnippet(article) {
    return tweetText(article).slice(0, 240);
  }

  function textHash(text) {
    let hash = 0;
    for (let index = 0; index < text.length; index += 1) {
      hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function authorHandle(article) {
    const link = article?.querySelector?.('a[href^="/"][role="link"]');
    const href = link?.getAttribute("href") ?? "";
    const match = href.match(/^\/([^/?#]+)$/);
    return match ? `@${match[1]}` : "";
  }

  function isMoreButton(button) {
    if (!button) {
      return false;
    }

    const testId = button.getAttribute("data-testid") ?? "";
    const aria = button.getAttribute("aria-label") ?? "";
    return testId === "caret" ||
      /more|overflow|options/i.test(aria) ||
      aria.includes("\u3082\u3063\u3068") ||
      aria.includes("\u305d\u306e\u4ed6") ||
      aria.includes("\u8a73\u7d30");
  }

  function rememberMenuContext(event) {
    if (!state.enabled) {
      return;
    }

    const button = event.target?.closest?.('button, [role="button"]');
    if (!isMoreButton(button)) {
      if (button?.getAttribute?.("aria-haspopup") === "menu") {
        state.lastMenuContext = null;
      }
      return;
    }

    const article = closestArticle(button);
    const id = primaryStatusId(article);
    if (!id) {
      return;
    }

    state.lastMenuContext = {
      id,
      article,
      author: authorHandle(article),
      text: tweetTextSnippet(article),
      time: Date.now()
    };
    scheduleMenuInjection();
  }

  async function hideTweet(context) {
    if (!state.enabled || !context?.id) {
      return;
    }

    const hidden = hiddenObject();
    hidden[context.id] = {
      hiddenAt: Date.now(),
      author: context.author || "",
      text: context.text || "",
      pageUrl: location.href
    };
    state.hidden = normalizeHidden(hidden);
    await storageSet({ [STORAGE_KEY]: hidden });
    applyHiddenTweets();
    closeOpenMenu();
  }

  function closeOpenMenu() {
    document.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      keyCode: 27,
      which: 27,
      bubbles: true,
      cancelable: true
    }));
  }

  function hiddenTweetMatch(article) {
    if (!state.enabled) {
      return null;
    }

    const id = primaryStatusId(article);
    if (id && state.hidden.has(id)) {
      return {
        id: `tweet:${id}`,
        label: "個別非表示"
      };
    }

    return null;
  }

  function highlightTarget(article) {
    return article?.querySelector?.('a[href*="/status/"] time')?.closest("a") ?? null;
  }

  function clearHighlight(article) {
    if (!article.dataset.xthHighlightRule) {
      return;
    }

    for (const target of article.querySelectorAll("[data-xth-highlight-target]")) {
      target.style.removeProperty("color");
      delete target.dataset.xthHighlightTarget;
    }
    delete article.dataset.xthHighlightRule;
  }

  function applyHighlight(article, match) {
    if (!match) {
      clearHighlight(article);
      return;
    }

    const target = highlightTarget(article);
    if (!target) {
      clearHighlight(article);
      return;
    }

    if (article.dataset.xthHighlightRule !== match.id) {
      clearHighlight(article);
    }

    article.dataset.xthHighlightRule = match.id;
    target.dataset.xthHighlightTarget = "1";
    target.style.setProperty("color", cleanColor(match.color), "important");
  }

  function collapseReason(article, match, text) {
    const id = primaryStatusId(article);
    return `collapse:${match.id}:${id || textHash(text)}`;
  }

  function collapsePlaceholder() {
    const existing = document.createElement("div");
    existing.className = "xth-collapse-placeholder";

    const button = document.createElement("button");
    button.className = "xth-collapse-button";
    button.type = "button";
    button.textContent = "クリックして表示";
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const article = closestArticle(button);
      if (article) {
        article.dataset.xthRevealed = "1";
        article.dataset.xthScanState = "visible";
      }
    }, true);
    existing.append(button);
    return existing;
  }

  function collapseRehideBar() {
    const bar = document.createElement("div");
    bar.className = "xth-collapse-rehide-bar";

    const button = document.createElement("button");
    button.className = "xth-collapse-rehide";
    button.type = "button";
    button.textContent = "再び非表示";
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const article = closestArticle(button);
      if (article) {
        delete article.dataset.xthRevealed;
        article.dataset.xthScanState = "visible";
      }
    }, true);
    bar.append(button);
    return bar;
  }

  function rehideAnchor(article) {
    const groups = Array.from(article.querySelectorAll('[role="group"]'));
    for (let index = groups.length - 1; index >= 0; index -= 1) {
      const group = groups[index];
      if (
        group.closest(".xth-collapse-rehide-bar") ||
        group.closest(`[${MENU_MARKER_ATTR}]`) ||
        !group.querySelector('button, [role="button"]')
      ) {
        continue;
      }
      return group;
    }
    return null;
  }

  function ensureRehideBar(article) {
    for (const button of article.querySelectorAll(".xth-collapse-rehide")) {
      if (!button.closest(".xth-collapse-rehide-bar")) {
        button.remove();
      }
    }

    const bar = article.querySelector(".xth-collapse-rehide-bar") ?? collapseRehideBar();
    const anchor = rehideAnchor(article);
    if (anchor?.parentElement) {
      anchor.after(bar);
    } else if (bar.parentElement !== article) {
      article.append(bar);
    }
  }

  function clearCollapse(article) {
    article.querySelector(":scope > .xth-collapse-placeholder")?.remove();
    article.querySelector(".xth-collapse-rehide-bar")?.remove();
    for (const button of article.querySelectorAll(".xth-collapse-rehide")) {
      button.remove();
    }
    delete article.dataset.xthCollapsed;
    delete article.dataset.xthCollapseReason;
    delete article.dataset.xthRevealed;
  }

  function collapseArticle(article, match, text) {
    const reason = collapseReason(article, match, text);
    if (article.dataset.xthCollapseReason !== reason) {
      delete article.dataset.xthRevealed;
    }

    article.dataset.xthScanState = "visible";
    article.dataset.xthCollapsed = "1";
    article.dataset.xthCollapseReason = reason;
    delete article.dataset.xthHiddenReason;
    article.style.removeProperty("display");
    clearHighlight(article);

    if (!article.querySelector(":scope > .xth-collapse-placeholder")) {
      article.prepend(collapsePlaceholder());
    }

    ensureRehideBar(article);
  }

  function markPending(article) {
    if (!article || article.dataset.xthHiddenReason) {
      return;
    }

    article.dataset.xthScanState = "pending";
  }

  function hideArticle(article, reason) {
    if (article.dataset.xthHiddenReason === reason) {
      article.dataset.xthScanState = "hidden";
      return;
    }

    article.dataset.xthScanState = "hidden";
    article.dataset.xthHiddenReason = reason;
    clearCollapse(article);
    clearHighlight(article);
    article.style.setProperty("display", "none", "important");
  }

  function unhideArticle(article) {
    article.dataset.xthScanState = "visible";
    delete article.dataset.xthHiddenReason;
    article.style.removeProperty("display");
  }

  function applyHiddenTweets() {
    for (const article of document.querySelectorAll('article[data-testid="tweet"], article[role="article"], article')) {
      if (!state.enabled) {
        unhideArticle(article);
        clearCollapse(article);
        clearHighlight(article);
        continue;
      }

      const text = tweetText(article);
      const hiddenMatch = hiddenTweetMatch(article);
      if (hiddenMatch) {
        collapseArticle(article, hiddenMatch, text);
        continue;
      }

      const muteMatch = findMuteMatch(text);
      if (muteMatch) {
        hideArticle(article, `mute:${muteMatch.id}`);
        continue;
      }

      const collapseMatch = findCollapseMatch(text);
      if (collapseMatch) {
        collapseArticle(article, collapseMatch, text);
        continue;
      }

      unhideArticle(article);
      clearCollapse(article);
      applyHighlight(article, findHighlightMatch(text));
    }
  }

  function scheduleScan() {
    clearTimeout(state.scanTimer);
    state.scanTimer = setTimeout(() => {
      applyHiddenTweets();
      injectIntoOpenMenus();
    }, SCAN_DELAY_MS);
  }

  function createMenuIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "20");
    svg.setAttribute("height", "20");
    svg.setAttribute("aria-hidden", "true");

    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("fill", "currentColor");
    path.setAttribute("d", "M3.3 2.3 21.7 20.7l-1.4 1.4-3.2-3.2A11.2 11.2 0 0 1 12 20C6.7 20 2.4 16.6 1 12c.6-2 1.8-3.8 3.4-5.1L1.9 4.4zM7 9.5A5 5 0 0 0 12 17c1.1 0 2.1-.3 2.9-.9l-2-2A2.5 2.5 0 0 1 9.9 11zm5-5.5c5.3 0 9.6 3.4 11 8-.4 1.3-1.1 2.6-2 3.7l-3.1-3.1A5 5 0 0 0 11.4 6l-2-2c.8-.1 1.7 0 2.6 0zm0 3a5 5 0 0 1 5 5c0 .4 0 .8-.1 1.1l-2.1-2.1A2.5 2.5 0 0 0 13 9.2l-2.1-2.1c.4-.1.7-.1 1.1-.1z");
    svg.append(path);

    return svg;
  }

  function buildMenuItem(context) {
    const item = document.createElement("div");
    item.className = "xth-menuitem";
    item.setAttribute(MENU_MARKER_ATTR, "1");
    item.setAttribute("role", "menuitem");
    item.tabIndex = 0;

    const icon = document.createElement("span");
    icon.className = "xth-menuitem-icon";
    icon.append(createMenuIcon());

    const label = document.createElement("span");
    label.className = "xth-menuitem-label";
    label.textContent = "\u3053\u306e\u30c4\u30a4\u30fc\u30c8\u3092\u975e\u8868\u793a";

    item.append(icon, label);

    const activate = (event) => {
      event.preventDefault();
      event.stopPropagation();
      hideTweet(context).catch(console.error);
    };

    item.addEventListener("click", activate, true);
    item.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        activate(event);
      }
    }, true);

    return item;
  }

  function menuContextIsFresh(context) {
    return Boolean(context?.id && Date.now() - context.time < MAX_MENU_CONTEXT_AGE_MS);
  }

  function injectIntoOpenMenus() {
    if (!state.enabled) {
      for (const item of document.querySelectorAll(`[${MENU_MARKER_ATTR}]`)) {
        item.remove();
      }
      return;
    }

    const context = state.lastMenuContext;
    if (!menuContextIsFresh(context)) {
      return;
    }

    for (const menu of document.querySelectorAll('[role="menu"]')) {
      if (menu.querySelector(`[${MENU_MARKER_ATTR}]`)) {
        continue;
      }

      menu.prepend(buildMenuItem(context));
    }
  }

  function scheduleMenuInjection() {
    for (const timer of state.menuInjectTimers) {
      clearTimeout(timer);
    }
    state.menuInjectTimers = MENU_INJECT_DELAYS_MS.map((delay) => {
      return setTimeout(injectIntoOpenMenus, delay);
    });
  }

  function markArticleAndDescendants(node) {
    if (node?.nodeType !== Node.ELEMENT_NODE) {
      return false;
    }

    let marked = false;
    if (node.matches?.('article[data-testid="tweet"], article[role="article"], article')) {
      markPending(node);
      marked = true;
    }

    for (const article of node.querySelectorAll?.('article[data-testid="tweet"], article[role="article"], article') ?? []) {
      markPending(article);
      marked = true;
    }

    return marked;
  }

  function nodeContainsMenu(node) {
    if (node?.nodeType !== Node.ELEMENT_NODE) {
      return false;
    }

    return node.matches?.('[role="menu"]') ||
      Boolean(node.querySelector?.('[role="menu"]'));
  }

  function mutationTouchesTweetContent(mutation) {
    const element = mutation.target?.nodeType === Node.ELEMENT_NODE ? mutation.target : mutation.target?.parentElement;
    if (!element) {
      return false;
    }

    if (mutation.type === "characterData") {
      return Boolean(element.closest?.('[data-testid="tweetText"], a[href*="/status/"]'));
    }

    return element.matches?.('article[data-testid="tweet"], article[role="article"], article') ||
      Boolean(element.closest?.('[data-testid="tweetText"], a[href*="/status/"]'));
  }

  function handleMutations(mutations) {
    let shouldScan = false;
    for (const mutation of mutations) {
      const article = mutationTouchesTweetContent(mutation) ? closestArticle(mutation.target) : null;
      if (article) {
        markPending(article);
        shouldScan = true;
      }

      for (const node of mutation.addedNodes) {
        shouldScan = markArticleAndDescendants(node) || shouldScan;
        if (nodeContainsMenu(node)) {
          scheduleMenuInjection();
        }
      }
    }

    if (shouldScan) {
      scheduleScan();
    }
  }

  async function init() {
    const values = await storageGet({
      [STORAGE_KEY]: {},
      [SETTINGS_KEY]: DEFAULT_SETTINGS,
      [ENABLED_KEY]: true,
      [HIDDEN_TWEET_TTL_DAYS_KEY]: DEFAULT_HIDDEN_TWEET_TTL_DAYS
    });
    const storedHidden = values[STORAGE_KEY] && typeof values[STORAGE_KEY] === "object"
      ? values[STORAGE_KEY]
      : {};
    state.enabled = values[ENABLED_KEY] !== false;
    state.hiddenTweetTtlDays = cleanTtlDays(values[HIDDEN_TWEET_TTL_DAYS_KEY]);
    state.hidden = normalizeHidden(storedHidden, state.hiddenTweetTtlDays);
    state.settings = normalizeSettings(values[SETTINGS_KEY]);
    const matchers = compileMatchers(state.settings);
    state.muteMatchers = matchers.mute;
    state.collapseMatchers = matchers.collapse;
    state.highlightMatchers = matchers.highlight;
    updatePrescanMode();

    const shouldRewriteHidden = Object.entries(storedHidden).some(([id, item]) => {
      return !state.hidden.has(id) ||
        typeof item !== "object" ||
        item === null ||
        !Number(item.hiddenAt);
    });
    if (Object.keys(storedHidden).length !== state.hidden.size || shouldRewriteHidden) {
      storageSet({ [STORAGE_KEY]: hiddenObject() }).catch(console.error);
    }

    document.addEventListener("pointerdown", rememberMenuContext, true);
    document.addEventListener("click", rememberMenuContext, true);

    api.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local") {
        return;
      }

      let shouldScan = false;
      if (changes[ENABLED_KEY]) {
        state.enabled = changes[ENABLED_KEY].newValue !== false;
        shouldScan = true;
      }

      if (changes[STORAGE_KEY]) {
        state.hidden = normalizeHidden(changes[STORAGE_KEY].newValue, state.hiddenTweetTtlDays);
        shouldScan = true;
      }

      if (changes[HIDDEN_TWEET_TTL_DAYS_KEY]) {
        state.hiddenTweetTtlDays = cleanTtlDays(changes[HIDDEN_TWEET_TTL_DAYS_KEY].newValue);
        state.hidden = normalizeHidden(hiddenObject(), state.hiddenTweetTtlDays);
        storageSet({ [STORAGE_KEY]: hiddenObject() }).catch(console.error);
        shouldScan = true;
      }

      if (changes[SETTINGS_KEY]) {
        state.settings = normalizeSettings(changes[SETTINGS_KEY].newValue);
        const matchers = compileMatchers(state.settings);
        state.muteMatchers = matchers.mute;
        state.collapseMatchers = matchers.collapse;
        state.highlightMatchers = matchers.highlight;
        shouldScan = true;
      }

      if (shouldScan) {
        updatePrescanMode();
        scheduleScan();
      }
    });

    const observer = new MutationObserver(handleMutations);
    observer.observe(document.documentElement, {
      characterData: true,
      childList: true,
      subtree: true
    });

    applyHiddenTweets();
    injectIntoOpenMenus();
    setRootFlag("xthLoading", "");
  }

  init().catch(console.error);
})();
