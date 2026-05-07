(() => {
  "use strict";

  const api = globalThis.browser ?? globalThis.chrome;
  const STORAGE_KEY = "hiddenTweetIds";
  const SETTINGS_KEY = "muteSettings";
  const PEOPLE_KEY = "peopleLibrary";
  const HIDDEN_TWEET_TTL_DAYS_KEY = "hiddenTweetTtlDays";
  const DEFAULT_HIDDEN_TWEET_TTL_DAYS = 14;
  const MS_PER_DAY = 24 * 60 * 60 * 1000;
  const EMPTY_TEXT = "未入力";
  const DEFAULT_SETTINGS = Object.freeze({
    regexRules: [],
    couplingRules: []
  });
  const DEFAULT_PAIR = Object.freeze({
    label: "たろはな",
    personA: {
      name: "田中太郎",
      variants: ["tnk", "tr", "tro", "田/中"],
      shortNames: ["tn", "tr", "🌾", "たろ"]
    },
    personB: {
      name: "山田花子",
      variants: ["ymd", "hnk", "🌸", "山/田"],
      shortNames: ["hn", "ym", "🌸", "はな"]
    }
  });

  const nodes = {
    saveState: document.querySelector("#save-state"),
    hiddenTtlDays: document.querySelector("#hidden-ttl-days"),
    hiddenCount: document.querySelector("#hidden-count"),
    clearHiddenExpired: document.querySelector("#clear-hidden-expired"),
    hiddenList: document.querySelector("#hidden-list"),
    pairLabel: document.querySelector("#pair-label"),
    aPersonSelect: document.querySelector("#a-person-select"),
    aLoadPerson: document.querySelector("#a-load-person"),
    aSavePerson: document.querySelector("#a-save-person"),
    aCopyVariantsToShorts: document.querySelector("#a-copy-variants-to-shorts"),
    aCopyShortsToVariants: document.querySelector("#a-copy-shorts-to-variants"),
    aName: document.querySelector("#a-name"),
    aShorts: document.querySelector("#a-shorts"),
    aVariants: document.querySelector("#a-variants"),
    bPersonSelect: document.querySelector("#b-person-select"),
    bLoadPerson: document.querySelector("#b-load-person"),
    bSavePerson: document.querySelector("#b-save-person"),
    bCopyVariantsToShorts: document.querySelector("#b-copy-variants-to-shorts"),
    bCopyShortsToVariants: document.querySelector("#b-copy-shorts-to-variants"),
    bName: document.querySelector("#b-name"),
    bShorts: document.querySelector("#b-shorts"),
    bVariants: document.querySelector("#b-variants"),
    matchNames: document.querySelector("#match-names"),
    matchForward: document.querySelector("#match-forward"),
    matchReverse: document.querySelector("#match-reverse"),
    pairAction: document.querySelector("#pair-action"),
    pairHighlightColorField: document.querySelector("#pair-highlight-color-field"),
    highlightColor: document.querySelector("#highlight-color"),
    previewCombined: document.querySelector("#preview-combined"),
    previewNames: document.querySelector("#preview-names"),
    previewForward: document.querySelector("#preview-forward"),
    previewReverse: document.querySelector("#preview-reverse"),
    fillSample: document.querySelector("#fill-sample"),
    cancelPairEdit: document.querySelector("#cancel-pair-edit"),
    addPair: document.querySelector("#add-pair"),
    peopleList: document.querySelector("#people-list"),
    regexLabel: document.querySelector("#regex-label"),
    regexAction: document.querySelector("#regex-action"),
    regexHighlightColorField: document.querySelector("#regex-highlight-color-field"),
    regexHighlightColor: document.querySelector("#regex-highlight-color"),
    regexFlags: document.querySelector("#regex-flags"),
    regexPattern: document.querySelector("#regex-pattern"),
    cancelRegexEdit: document.querySelector("#cancel-regex-edit"),
    addRegex: document.querySelector("#add-regex"),
    testText: document.querySelector("#test-text"),
    testResult: document.querySelector("#test-result"),
    rulesList: document.querySelector("#rules-list")
  };

  let settings = { regexRules: [], couplingRules: [] };
  let people = [];
  let hiddenTweets = {};
  let hiddenTweetTtlDays = DEFAULT_HIDDEN_TWEET_TTL_DAYS;
  let saveTimer = 0;
  let editingPairId = "";
  let editingRegexId = "";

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

  function newId(prefix) {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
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

  function splitTerms(value) {
    return uniqueStrings(String(value ?? "").split(/[\n,、]+/));
  }

  function termList(values) {
    return uniqueStrings(values).join("\n");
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

  function cleanTtlDays(value) {
    const days = Number(value);
    if (!Number.isFinite(days)) {
      return DEFAULT_HIDDEN_TWEET_TTL_DAYS;
    }
    return Math.max(1, Math.min(3650, Math.round(days)));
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

  function adjacentPattern(left, right) {
    const leftPattern = regexUnionLiteral(left);
    const rightPattern = regexUnionLiteral(right);
    return leftPattern && rightPattern ? `(?:${leftPattern})(?:${rightPattern})` : "";
  }

  function adjacentMatch(left, right, text) {
    const pattern = adjacentPattern(left, right);
    return pattern ? new RegExp(pattern, "u").test(text) : false;
  }

  function clonePerson(person) {
    return {
      name: String(person?.name ?? "").trim(),
      variants: uniqueStrings(person?.variants),
      shortNames: uniqueStrings(person?.shortNames)
    };
  }

  function normalizePerson(value) {
    return clonePerson(value);
  }

  function normalizePeople(value) {
    return (Array.isArray(value) ? value : [])
      .map((person, index) => ({
        id: String(person?.id || `person-${index}`),
        ...clonePerson(person)
      }))
      .filter((person) => {
        return person.name || person.variants.length || person.shortNames.length;
      });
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

  function defaultPeople() {
    return [
      {
        id: newId("person"),
        ...clonePerson(DEFAULT_PAIR.personA)
      },
      {
        id: newId("person"),
        ...clonePerson(DEFAULT_PAIR.personB)
      }
    ];
  }

  function sameStringList(left, right) {
    const a = uniqueStrings(left);
    const b = uniqueStrings(right);
    return a.length === b.length && a.every((value, index) => value === b[index]);
  }

  function samePerson(left, right) {
    return left.name === right.name &&
      sameStringList(left.variants, right.variants) &&
      sameStringList(left.shortNames, right.shortNames);
  }

  function isAutoDefaultPeople(value) {
    const normalized = normalizePeople(value);
    return normalized.length === 2 &&
      samePerson(normalized[0], DEFAULT_PAIR.personA) &&
      samePerson(normalized[1], DEFAULT_PAIR.personB);
  }

  function normalizeSettings(value) {
    return {
      regexRules: (Array.isArray(value?.regexRules) ? value.regexRules : [])
        .map((rule, index) => ({
          id: String(rule?.id || `regex-${index}`),
          label: String(rule?.label || rule?.pattern || `Regex ${index + 1}`).trim(),
          pattern: String(rule?.pattern ?? "").trim(),
          flags: cleanRegexFlags(rule?.flags || "iu"),
          action: cleanRuleAction(rule?.action, true),
          color: cleanColor(rule?.color),
          enabled: rule?.enabled !== false
        }))
        .filter((rule) => rule.pattern),
      couplingRules: (Array.isArray(value?.couplingRules) ? value.couplingRules : [])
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
    };
  }

  function sideNodes(side) {
    if (side === "a") {
      return {
        select: nodes.aPersonSelect,
        name: nodes.aName,
        variants: nodes.aVariants,
        shorts: nodes.aShorts
      };
    }

    return {
      select: nodes.bPersonSelect,
      name: nodes.bName,
      variants: nodes.bVariants,
      shorts: nodes.bShorts
    };
  }

  function readPersonSide(side) {
    const fields = sideNodes(side);
    return clonePerson({
      name: fields.name.value,
      variants: splitTerms(fields.variants.value),
      shortNames: splitTerms(fields.shorts.value)
    });
  }

  function fillPersonSide(side, person) {
    const fields = sideNodes(side);
    fields.name.value = person.name;
    fields.variants.value = termList(person.variants);
    fields.shorts.value = termList(person.shortNames);
    updatePairPreview();
  }

  function readPairDraft() {
    const personA = readPersonSide("a");
    const personB = readPersonSide("b");
    const fallbackLabel = [personA.name, personB.name].filter(Boolean).join(" / ");

    return {
      id: newId("coupling"),
      label: nodes.pairLabel.value.trim() || fallbackLabel || "Coupling rule",
      enabled: true,
      action: cleanRuleAction(nodes.pairAction.value, true),
      color: cleanColor(nodes.highlightColor.value),
      matchNames: nodes.matchNames.checked,
      matchForward: nodes.matchForward.checked,
      matchReverse: nodes.matchReverse.checked,
      personA,
      personB
    };
  }

  function hasPairContent(rule) {
    return Boolean(
      rule.personA.name ||
      rule.personB.name ||
      rule.personA.shortNames.length ||
      rule.personB.shortNames.length ||
      rule.personA.variants.length ||
      rule.personB.variants.length
    );
  }

  function nameTerms(person) {
    return uniqueStrings([person.name, ...person.variants]);
  }

  function buildPairPatterns(rule) {
    const aNameTerms = nameTerms(rule.personA);
    const bNameTerms = nameTerms(rule.personB);

    return {
      names: aNameTerms.length && bNameTerms.length
        ? `(?=[\\s\\S]*(?:${regexUnionLiteral(aNameTerms)}))(?=[\\s\\S]*(?:${regexUnionLiteral(bNameTerms)}))`
        : "",
      forward: adjacentPattern(rule.personA.shortNames, rule.personB.shortNames),
      reverse: adjacentPattern(rule.personB.shortNames, rule.personA.shortNames)
    };
  }

  function buildPairRegex(rule) {
    const patterns = buildPairPatterns(rule);
    const parts = [];
    if (rule.matchNames && patterns.names) {
      parts.push(patterns.names);
    }
    if (rule.matchForward && patterns.forward) {
      parts.push(patterns.forward);
    }
    if (rule.matchReverse && patterns.reverse) {
      parts.push(patterns.reverse);
    }
    return parts.join("|");
  }

  function previewText(value, enabled = true) {
    if (!enabled) {
      return "オフ";
    }
    return value || EMPTY_TEXT;
  }

  function updatePairPreview() {
    const rule = readPairDraft();
    const patterns = buildPairPatterns(rule);
    updateHighlightColorFields();
    nodes.previewCombined.textContent = buildPairRegex(rule) || EMPTY_TEXT;
    nodes.previewNames.textContent = previewText(patterns.names, rule.matchNames);
    nodes.previewForward.textContent = previewText(patterns.forward, rule.matchForward);
    nodes.previewReverse.textContent = previewText(patterns.reverse, rule.matchReverse);
    runTest();
  }

  function updateHighlightColorFields() {
    setFieldVisible(nodes.pairHighlightColorField, nodes.pairAction.value === "highlight");
    setFieldVisible(nodes.regexHighlightColorField, nodes.regexAction.value === "highlight");
  }

  function setFieldVisible(field, visible) {
    field.hidden = !visible;
    field.classList.toggle("is-hidden", !visible);
    field.style.display = visible ? "" : "none";
  }

  function couplingRuleMatches(rule, rawText) {
    const text = normalizedText(rawText);
    const personANameTerms = normalizedTerms(nameTerms(rule.personA));
    const personBNameTerms = normalizedTerms(nameTerms(rule.personB));
    const personAShortTerms = normalizedTerms(rule.personA.shortNames);
    const personBShortTerms = normalizedTerms(rule.personB.shortNames);

    if (
      rule.matchNames &&
      personANameTerms.length &&
      personBNameTerms.length &&
      anyTermInText(personANameTerms, text) &&
      anyTermInText(personBNameTerms, text)
    ) {
      return true;
    }

    if (rule.matchForward && adjacentMatch(personAShortTerms, personBShortTerms, text)) {
      return true;
    }

    if (rule.matchReverse && adjacentMatch(personBShortTerms, personAShortTerms, text)) {
      return true;
    }

    return false;
  }

  function regexRuleMatches(rule, text) {
    const regex = new RegExp(rule.pattern, cleanRegexFlags(rule.flags));
    regex.lastIndex = 0;
    return regex.test(text);
  }

  function actionLabelForRule(action) {
    if (action === "highlight") {
      return "強調";
    }
    if (action === "collapse") {
      return "クリック表示";
    }
    return "非表示";
  }

  function matchingRuleLabels(text) {
    if (!text.trim()) {
      return [];
    }

    const labels = [];
    for (const rule of settings.regexRules) {
      if (!rule.enabled) {
        continue;
      }

      try {
        if (regexRuleMatches(rule, text)) {
          labels.push(`正規表現${actionLabelForRule(rule.action)}: ${rule.label}`);
        }
      } catch {
        labels.push(`正規表現エラー: ${rule.label}`);
      }
    }

    for (const rule of settings.couplingRules) {
      if (rule.enabled && couplingRuleMatches(rule, text)) {
        const actionLabel = actionLabelForRule(rule.action);
        labels.push(`カップリング${actionLabel}: ${rule.label}`);
      }
    }

    const draft = readPairDraft();
    if (hasPairContent(draft) && couplingRuleMatches(draft, text)) {
      const actionLabel = actionLabelForRule(draft.action);
      labels.push(`作成中${actionLabel}: ${draft.label}`);
    }

    return labels;
  }

  function runTest() {
    const text = nodes.testText.value;
    const labels = matchingRuleLabels(text);
    nodes.testResult.classList.toggle("match", labels.length > 0);

    if (!text.trim()) {
      nodes.testResult.textContent = EMPTY_TEXT;
      return;
    }

    if (!labels.length) {
      nodes.testResult.textContent = "この本文はミュートされません。";
      return;
    }

    nodes.testResult.textContent = `該当ルール: ${labels.join(" / ")}`;
  }

  async function saveSettings() {
    setSaveState("保存中...");
    await storageSet({ [SETTINGS_KEY]: settings });
    flashState("保存済み");
  }

  function scheduleSave() {
    saveSettings().catch((error) => {
      setSaveState(error instanceof Error ? error.message : String(error));
    });
  }

  async function savePeopleLibrary(message = "人物を保存しました") {
    setSaveState("保存中...");
    await storageSet({ [PEOPLE_KEY]: people });
    renderPeople();
    flashState(message);
  }

  function updatePairEditControls() {
    nodes.addPair.textContent = editingPairId ? "変更を保存" : "カップリング設定を追加";
    nodes.cancelPairEdit.hidden = !editingPairId;
    nodes.fillSample.disabled = Boolean(editingPairId);
  }

  function updateRegexEditControls() {
    nodes.addRegex.textContent = editingRegexId ? "変更を保存" : "正規表現ルールを追加";
    nodes.cancelRegexEdit.hidden = !editingRegexId;
  }

  function fillDefaultDraft() {
    nodes.pairLabel.value = DEFAULT_PAIR.label;
    fillPersonSide("a", DEFAULT_PAIR.personA);
    fillPersonSide("b", DEFAULT_PAIR.personB);
    nodes.matchNames.checked = true;
    nodes.matchForward.checked = true;
    nodes.matchReverse.checked = true;
    nodes.pairAction.value = "mute";
    nodes.highlightColor.value = "#ff0000";
    updateHighlightColorFields();
    updatePairPreview();
  }

  function clearPairDraft() {
    editingPairId = "";
    nodes.pairLabel.value = "";
    nodes.aName.value = "";
    nodes.aShorts.value = "";
    nodes.aVariants.value = "";
    nodes.bName.value = "";
    nodes.bShorts.value = "";
    nodes.bVariants.value = "";
    nodes.matchNames.checked = true;
    nodes.matchForward.checked = true;
    nodes.matchReverse.checked = true;
    nodes.pairAction.value = "mute";
    nodes.highlightColor.value = "#ff0000";
    updateHighlightColorFields();
    updatePairEditControls();
    updatePairPreview();
  }

  function clearRegexDraft() {
    editingRegexId = "";
    nodes.regexLabel.value = "";
    nodes.regexPattern.value = "";
    nodes.regexFlags.value = "iu";
    nodes.regexAction.value = "mute";
    nodes.regexHighlightColor.value = "#ff0000";
    updateHighlightColorFields();
    updateRegexEditControls();
    runTest();
  }

  function loadPairRule(rule) {
    editingPairId = rule.id;
    nodes.pairLabel.value = rule.label;
    fillPersonSide("a", rule.personA);
    fillPersonSide("b", rule.personB);
    nodes.matchNames.checked = rule.matchNames !== false;
    nodes.matchForward.checked = rule.matchForward !== false;
    nodes.matchReverse.checked = rule.matchReverse !== false;
    nodes.pairAction.value = cleanRuleAction(rule.action, true);
    nodes.highlightColor.value = cleanColor(rule.color);
    updateHighlightColorFields();
    updatePairEditControls();
    updatePairPreview();
    nodes.pairLabel.focus();
    nodes.pairLabel.scrollIntoView({ behavior: "smooth", block: "center" });
    setSaveState("編集中");
  }

  function loadRegexRule(rule) {
    editingRegexId = rule.id;
    nodes.regexLabel.value = rule.label;
    nodes.regexPattern.value = rule.pattern;
    nodes.regexFlags.value = rule.flags;
    nodes.regexAction.value = cleanRuleAction(rule.action, true);
    nodes.regexHighlightColor.value = cleanColor(rule.color);
    updateHighlightColorFields();
    updateRegexEditControls();
    runTest();
    nodes.regexLabel.focus();
    nodes.regexLabel.scrollIntoView({ behavior: "smooth", block: "center" });
    setSaveState("編集中");
  }

  function copyVariantsToShorts(side) {
    const fields = sideNodes(side);
    const next = uniqueStrings([
      ...splitTerms(fields.shorts.value),
      ...splitTerms(fields.variants.value)
    ]);
    fields.shorts.value = termList(next);
    updatePairPreview();
    flashState("短縮名へコピーしました");
  }

  function copyShortsToVariants(side) {
    const fields = sideNodes(side);
    const next = uniqueStrings([
      ...splitTerms(fields.variants.value),
      ...splitTerms(fields.shorts.value)
    ]);
    fields.variants.value = termList(next);
    updatePairPreview();
    flashState("表記ゆれへコピーしました");
  }

  function savePersonFromSide(side) {
    const fields = sideNodes(side);
    const person = readPersonSide(side);
    if (!person.name && !person.variants.length && !person.shortNames.length) {
      setSaveState("人物データがありません");
      return;
    }

    const selectedId = fields.select.value;
    const existingIndex = people.findIndex((item) => item.id === selectedId);
    const sameNameIndex = people.findIndex((item) => {
      return person.name && normalizedText(item.name) === normalizedText(person.name);
    });
    const index = existingIndex >= 0 ? existingIndex : sameNameIndex;
    const id = index >= 0 ? people[index].id : newId("person");
    const nextPerson = { id, ...person };

    if (index >= 0) {
      people[index] = nextPerson;
    } else {
      people.push(nextPerson);
    }

    savePeopleLibrary().then(() => {
      fields.select.value = id;
    }).catch((error) => {
      setSaveState(error instanceof Error ? error.message : String(error));
    });
  }

  function loadPersonIntoSide(side, id = "") {
    const fields = sideNodes(side);
    const person = people.find((item) => item.id === (id || fields.select.value));
    if (!person) {
      setSaveState("人物が選択されていません");
      return;
    }

    fields.select.value = person.id;
    fillPersonSide(side, person);
    flashState("人物を読み込みました");
  }

  function addPairRule() {
    const rule = readPairDraft();
    if (!hasPairContent(rule)) {
      setSaveState("入力がありません");
      return;
    }

    if (editingPairId) {
      const index = settings.couplingRules.findIndex((item) => item.id === editingPairId);
      if (index === -1) {
        setSaveState("編集中のルールが見つかりません");
        clearPairDraft();
        return;
      }

      const previous = settings.couplingRules[index];
      settings.couplingRules[index] = {
        ...rule,
        id: previous.id,
        enabled: previous.enabled !== false
      };
    } else {
      settings.couplingRules.push(rule);
    }

    clearPairDraft();
    renderRules();
    scheduleSave();
    runTest();
  }

  function addRegexRule() {
    const pattern = nodes.regexPattern.value.trim();
    if (!pattern) {
      setSaveState("正規表現がありません");
      return;
    }

    const flags = cleanRegexFlags(nodes.regexFlags.value || "iu");
    try {
      new RegExp(pattern, flags);
    } catch (error) {
      setSaveState(error instanceof Error ? error.message : String(error));
      return;
    }

    const nextRule = {
      id: editingRegexId || newId("regex"),
      label: nodes.regexLabel.value.trim() || pattern,
      pattern,
      flags,
      action: cleanRuleAction(nodes.regexAction.value, true),
      color: cleanColor(nodes.regexHighlightColor.value),
      enabled: true
    };

    if (editingRegexId) {
      const index = settings.regexRules.findIndex((item) => item.id === editingRegexId);
      if (index === -1) {
        setSaveState("編集中のルールが見つかりません");
        clearRegexDraft();
        return;
      }

      nextRule.enabled = settings.regexRules[index].enabled !== false;
      settings.regexRules[index] = nextRule;
    } else {
      settings.regexRules.push(nextRule);
    }

    clearRegexDraft();
    renderRules();
    scheduleSave();
    runTest();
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

  function appendOption(select, value, label) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    select.append(option);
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

  function hiddenTweetEntries() {
    return Object.entries(hiddenTweets)
      .filter(([id]) => /^\d+$/.test(id))
      .sort((left, right) => Number(right[1].hiddenAt) - Number(left[1].hiddenAt));
  }

  async function saveHiddenTweets(message = "個別ミュートを更新しました") {
    setSaveState("保存中...");
    hiddenTweets = normalizeHiddenTweets(hiddenTweets, hiddenTweetTtlDays);
    await storageSet({ [STORAGE_KEY]: hiddenTweets });
    renderHiddenTweets();
    flashState(message);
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

  function removeHiddenTweet(id) {
    delete hiddenTweets[id];
    saveHiddenTweets("個別ミュートを解除しました").catch((error) => {
      setSaveState(error instanceof Error ? error.message : String(error));
    });
  }

  function renderHiddenTweets() {
    if (!nodes.hiddenList || !nodes.hiddenTtlDays || !nodes.hiddenCount) {
      return;
    }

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
      remove.addEventListener("click", () => removeHiddenTweet(id));
      actions.append(remove);

      header.append(titleWrap, actions);
      card.append(header);
      appendText(card, "p", entry.text || "(本文なし)", "hidden-text");
      nodes.hiddenList.append(card);
    }
  }

  function renderPersonSelect(select, selectedId) {
    select.replaceChildren();
    appendOption(select, "", "人物を選択");
    for (const person of people) {
      appendOption(select, person.id, person.name || "(名前なし)");
    }
    if (people.some((person) => person.id === selectedId)) {
      select.value = selectedId;
    }
  }

  function renderPeople() {
    const selectedA = nodes.aPersonSelect.value;
    const selectedB = nodes.bPersonSelect.value;
    renderPersonSelect(nodes.aPersonSelect, selectedA);
    renderPersonSelect(nodes.bPersonSelect, selectedB);
    nodes.peopleList.replaceChildren();

    if (!people.length) {
      appendText(nodes.peopleList, "p", "保存済み人物はまだありません。", "empty");
      return;
    }

    for (const person of people) {
      const card = document.createElement("article");
      card.className = "person-card";
      const header = document.createElement("header");
      const titleWrap = document.createElement("div");
      appendText(titleWrap, "h3", person.name || "(名前なし)");
      appendText(
        titleWrap,
        "p",
        `表記ゆれ ${person.variants.length}件 / 短縮名 ${person.shortNames.length}件`,
        "rule-meta"
      );
      const actions = document.createElement("div");
      actions.className = "rule-actions";
      const loadA = document.createElement("button");
      loadA.type = "button";
      loadA.className = "secondary";
      loadA.textContent = "左側へ";
      loadA.addEventListener("click", () => loadPersonIntoSide("a", person.id));
      const loadB = document.createElement("button");
      loadB.type = "button";
      loadB.className = "secondary";
      loadB.textContent = "右側へ";
      loadB.addEventListener("click", () => loadPersonIntoSide("b", person.id));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "danger";
      remove.textContent = "削除";
      remove.addEventListener("click", () => {
        people = people.filter((item) => item.id !== person.id);
        savePeopleLibrary("人物を削除しました").catch((error) => {
          setSaveState(error instanceof Error ? error.message : String(error));
        });
      });
      actions.append(loadA, loadB, remove);
      header.append(titleWrap, actions);
      card.append(header);
      appendText(
        card,
        "code",
        `表記ゆれ: ${person.variants.join(", ") || "(なし)"} 短縮名: ${person.shortNames.join(", ") || "(なし)"}`
      );
      nodes.peopleList.append(card);
    }
  }

  function renderRules() {
    nodes.rulesList.replaceChildren();

    if (!settings.regexRules.length && !settings.couplingRules.length) {
      appendText(nodes.rulesList, "p", "保存済みルールはまだありません。", "empty");
      return;
    }

    for (const rule of settings.couplingRules) {
      const card = document.createElement("article");
      card.className = "rule-card";
      const header = document.createElement("header");
      const titleWrap = document.createElement("div");
      appendText(titleWrap, "h3", rule.label);
      const actionLabel = rule.action === "highlight"
        ? `カップリング強調 / ${cleanColor(rule.color)}`
        : `カップリング${actionLabelForRule(rule.action)}`;
      appendText(titleWrap, "p", actionLabel, "rule-meta");
      const actions = document.createElement("div");
      actions.className = "rule-actions";
      const enabledLabel = document.createElement("label");
      const enabled = document.createElement("input");
      enabled.type = "checkbox";
      enabled.checked = rule.enabled !== false;
      enabled.addEventListener("change", () => {
        rule.enabled = enabled.checked;
        scheduleSave();
        runTest();
      });
      enabledLabel.append(enabled, "有効");
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "secondary";
      edit.textContent = "編集";
      edit.addEventListener("click", () => {
        loadPairRule(rule);
      });
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "danger";
      remove.textContent = "削除";
      remove.addEventListener("click", () => {
        settings.couplingRules = settings.couplingRules.filter((item) => item.id !== rule.id);
        if (editingPairId === rule.id) {
          clearPairDraft();
        }
        renderRules();
        scheduleSave();
        runTest();
      });
      actions.append(enabledLabel, edit, remove);
      header.append(titleWrap, actions);
      card.append(header);
      const patterns = buildPairPatterns(rule);
      appendText(card, "code", [
        `regex: ${buildPairRegex(rule) || "(なし)"}`,
        rule.matchNames ? `names: ${patterns.names || "(なし)"}` : "names: off",
        rule.matchForward ? `forward: ${patterns.forward || "(なし)"}` : "forward: off",
        rule.matchReverse ? `reverse: ${patterns.reverse || "(なし)"}` : "reverse: off"
      ].join("\n"));
      nodes.rulesList.append(card);
    }

    for (const rule of settings.regexRules) {
      const card = document.createElement("article");
      card.className = "rule-card";
      const header = document.createElement("header");
      const titleWrap = document.createElement("div");
      appendText(titleWrap, "h3", rule.label);
      const actionLabel = rule.action === "highlight"
        ? `正規表現強調 / ${cleanColor(rule.color)}`
        : `正規表現${actionLabelForRule(rule.action)}`;
      appendText(titleWrap, "p", `${actionLabel} / flags: ${rule.flags}`, "rule-meta");
      const actions = document.createElement("div");
      actions.className = "rule-actions";
      const enabledLabel = document.createElement("label");
      const enabled = document.createElement("input");
      enabled.type = "checkbox";
      enabled.checked = rule.enabled !== false;
      enabled.addEventListener("change", () => {
        rule.enabled = enabled.checked;
        scheduleSave();
        runTest();
      });
      enabledLabel.append(enabled, "有効");
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "secondary";
      edit.textContent = "編集";
      edit.addEventListener("click", () => {
        loadRegexRule(rule);
      });
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "danger";
      remove.textContent = "削除";
      remove.addEventListener("click", () => {
        settings.regexRules = settings.regexRules.filter((item) => item.id !== rule.id);
        if (editingRegexId === rule.id) {
          clearRegexDraft();
        }
        renderRules();
        scheduleSave();
        runTest();
      });
      actions.append(enabledLabel, edit, remove);
      header.append(titleWrap, actions);
      card.append(header);
      appendText(card, "code", rule.pattern);
      nodes.rulesList.append(card);
    }
  }

  async function init() {
    const values = await storageGet({
      [SETTINGS_KEY]: DEFAULT_SETTINGS,
      [PEOPLE_KEY]: null,
      [STORAGE_KEY]: {},
      [HIDDEN_TWEET_TTL_DAYS_KEY]: DEFAULT_HIDDEN_TWEET_TTL_DAYS
    });
    settings = normalizeSettings(values[SETTINGS_KEY]);
    hiddenTweetTtlDays = cleanTtlDays(values[HIDDEN_TWEET_TTL_DAYS_KEY]);
    hiddenTweets = normalizeHiddenTweets(values[STORAGE_KEY], hiddenTweetTtlDays);
    const hadAutoDefaults = values[PEOPLE_KEY] !== null && isAutoDefaultPeople(values[PEOPLE_KEY]);
    people = values[PEOPLE_KEY] === null || hadAutoDefaults ? [] : normalizePeople(values[PEOPLE_KEY]);
    renderHiddenTweets();
    renderPeople();
    renderRules();
    clearPairDraft();
    updatePairEditControls();
    updateRegexEditControls();
    setSaveState("待機中");

    if (hadAutoDefaults) {
      storageSet({ [PEOPLE_KEY]: [] }).catch(console.error);
    }

    if (Object.keys(values[STORAGE_KEY] ?? {}).length !== Object.keys(hiddenTweets).length) {
      storageSet({ [STORAGE_KEY]: hiddenTweets }).catch(console.error);
    }
  }

  for (const node of [
    nodes.pairLabel,
    nodes.aName,
    nodes.aShorts,
    nodes.aVariants,
    nodes.bName,
    nodes.bShorts,
    nodes.bVariants,
    nodes.matchNames,
    nodes.matchForward,
    nodes.matchReverse,
    nodes.pairAction,
    nodes.highlightColor
  ]) {
    node.addEventListener("input", updatePairPreview);
    node.addEventListener("change", updatePairPreview);
  }

  nodes.fillSample.addEventListener("click", fillDefaultDraft);
  nodes.cancelPairEdit.addEventListener("click", () => {
    clearPairDraft();
  });
  nodes.addPair.addEventListener("click", addPairRule);
  nodes.aCopyVariantsToShorts.addEventListener("click", () => copyVariantsToShorts("a"));
  nodes.bCopyVariantsToShorts.addEventListener("click", () => copyVariantsToShorts("b"));
  nodes.aCopyShortsToVariants.addEventListener("click", () => copyShortsToVariants("a"));
  nodes.bCopyShortsToVariants.addEventListener("click", () => copyShortsToVariants("b"));
  nodes.aLoadPerson.addEventListener("click", () => loadPersonIntoSide("a"));
  nodes.bLoadPerson.addEventListener("click", () => loadPersonIntoSide("b"));
  nodes.aSavePerson.addEventListener("click", () => savePersonFromSide("a"));
  nodes.bSavePerson.addEventListener("click", () => savePersonFromSide("b"));
  nodes.cancelRegexEdit.addEventListener("click", clearRegexDraft);
  nodes.addRegex.addEventListener("click", addRegexRule);
  nodes.testText.addEventListener("input", runTest);
  nodes.regexPattern.addEventListener("input", runTest);
  nodes.regexAction.addEventListener("change", () => {
    updateHighlightColorFields();
    runTest();
  });
  nodes.regexHighlightColor.addEventListener("input", runTest);
  if (nodes.hiddenTtlDays) {
    nodes.hiddenTtlDays.addEventListener("change", () => {
      saveHiddenTtlDays().catch((error) => {
        setSaveState(error instanceof Error ? error.message : String(error));
      });
    });
  }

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
