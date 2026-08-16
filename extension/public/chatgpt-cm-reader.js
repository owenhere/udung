(() => {
  function turnIdContainerValue(el) {
    if (!el || typeof el.closest !== "function") return "";
    try {
      const host = el.closest("[data-turn-id-container]");
      return (host && host.getAttribute("data-turn-id-container")) || "";
    } catch (_) {
      return "";
    }
  }

  function isAssistantTurnIdContainer(el) {
    return /request-WEB/i.test(turnIdContainerValue(el));
  }

  function isUserTurnIdContainer(el) {
    const value = turnIdContainerValue(el);
    return Boolean(value) && !/request-WEB/i.test(value);
  }

  function isUserOrComposerNode(el) {
    if (!el || typeof el.closest !== "function") return false;
    if (isAssistantTurnIdContainer(el)) return false;
    if (isUserTurnIdContainer(el)) return true;
    try {
      return Boolean(
        el.closest('form[data-type="unified-composer"]') ||
          el.closest("#prompt-textarea") ||
          el.closest('[data-message-author-role="user"]') ||
          el.closest('section[data-turn="user"]') ||
          el.closest('[data-testid^="conversation-turn-"][data-turn="user"]')
      );
    } catch (_) {
      return false;
    }
  }

  function looksLikePrompt(text) {
    const t = String(text || "");
    if (hasRealQaAnswers(t)) return false;
    let hits = 0;
    if (/You are helping complete a job application/i.test(t)) hits += 1;
    if (/You must answer ALL \d+ questions/i.test(t)) hits += 1;
    if (/Candidate answer conditions/i.test(t)) hits += 1;
    if (/CORRECT — array of/i.test(t)) hits += 1;
    if (/Questions \(\d+ total/i.test(t)) hits += 1;
    if (/<answer for question/i.test(t)) hits += 1;
    if (/Respond with ONLY valid JSON/i.test(t) && /Do not include any text outside/i.test(t)) hits += 1;
    return hits >= 2 || /^\s*You are helping complete a job application/i.test(t);
  }

  function hasRealQaAnswers(text) {
    const t = String(text || "");
    const matches = t.match(/"answer"\s*:\s*"(?:\\.|[^"\\])*"/g) || [];
    let real = 0;
    for (let i = 0; i < matches.length; i++) {
      const val = matches[i].replace(/^"answer"\s*:\s*"/, "").replace(/"$/, "").trim();
      if (!val || /^<answer for question/i.test(val) || /^\\<answer for question/i.test(val)) continue;
      real += 1;
    }
    return real > 0;
  }

  function scoreDoc(text) {
    const t = String(text || "");
    let score = Math.min(t.length, 25000);
    if (looksLikePrompt(t)) score -= 500000;
    if (hasRealQaAnswers(t)) score += 80000;
    if (t.includes('"answer"') || t.includes('"answers"')) score += 20000;
    if (t.includes('"uniqids"') && !hasRealQaAnswers(t)) score -= 150000;
    if (t.includes('"original"') && t.includes('"updated"')) score += 50000;
    if (t.includes('"exp_add"') || t.includes('"skills_add"')) score += 25000;
    if (t.includes('"exp"') || t.includes('"experience"')) score += 10000;
    if (t.includes('"jd"') && t.includes('"profile"')) score -= 200000;
    return score;
  }

  function lastAssistantRoot() {
    const selectors = [
      '[data-turn-id-container*="request-WEB"]',
      'section[data-turn="assistant"]',
      'article[data-turn="assistant"]',
      '[data-testid^="conversation-turn-"][data-turn="assistant"]',
      '[data-message-author-role="assistant"]',
    ];
    const seen = new Set();
    const turns = [];
    const byTurnId = document.querySelectorAll("[data-turn-id-container]");
    for (let i = 0; i < byTurnId.length; i++) {
      const el = byTurnId[i];
      if (!/request-WEB/i.test(el.getAttribute("data-turn-id-container") || "")) continue;
      if (seen.has(el) || isUserOrComposerNode(el)) continue;
      seen.add(el);
      turns.push(el);
    }
    for (let s = 0; s < selectors.length && !turns.length; s++) {
      const nodes = document.querySelectorAll(selectors[s]);
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        if (seen.has(el) || isUserOrComposerNode(el)) continue;
        seen.add(el);
        turns.push(el);
      }
    }
    if (!turns.length) {
      const nodes = document.querySelectorAll(
        'article, [data-testid*="conversation-turn"], .agent-turn, [class*="markdown"]'
      );
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        if (isUserOrComposerNode(el) || isUserTurnIdContainer(el)) continue;
        const head = String(el.textContent || "").slice(0, 240);
        if (/You are helping complete a job application/i.test(head)) continue;
        if (el.querySelector(".markdown, .cm-editor, pre, code")) turns.push(el);
      }
    }
    if (!turns.length) return null;
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i].querySelector(".cm-editor, .cm-content, pre[data-end], pre, code")) return turns[i];
    }
    return turns[turns.length - 1];
  }

  function docToString(doc) {
    if (!doc) return "";
    try {
      if (typeof doc.toString === "function") {
        const text = String(doc.toString() || "").trim();
        if (text) return text;
      }
      if (typeof doc.sliceString === "function" && typeof doc.length === "number") {
        return String(doc.sliceString(0, doc.length) || "").trim();
      }
    } catch (_) {
      /* ignore */
    }
    return "";
  }

  function editorViewFromCmView(cmView) {
    let cur = cmView;
    for (let i = 0; i < 16 && cur; i++) {
      if (cur.view && cur.view.state && cur.view.state.doc) return cur.view;
      if (cur.state && cur.state.doc) return cur;
      cur = cur.parent;
    }
    return null;
  }

  function cmDocFromUnknown(value, depth, seen) {
    if (!value || depth > 5 || typeof value !== "object") return "";
    if (seen.has(value)) return "";
    seen.add(value);
    try {
      if (value.state && value.state.doc) return docToString(value.state.doc);
      if (value.doc && (typeof value.doc.toString === "function" || typeof value.doc.sliceString === "function")) {
        const text = docToString(value.doc);
        if (text.length > 20) return text;
      }
      const view = editorViewFromCmView(value);
      if (view && view.state) return docToString(view.state.doc);
    } catch (_) {
      /* ignore */
    }
    return "";
  }

  function cmDocFromNode(el) {
    if (!el) return "";
    const seen = new Set();
    try {
      const direct = editorViewFromCmView(el.cmView);
      if (direct && direct.state) {
        const text = docToString(direct.state.doc);
        if (text) return text;
      }
    } catch (_) {
      /* ignore */
    }
    let names = [];
    try {
      names = Object.getOwnPropertyNames(el);
    } catch (_) {
      names = [];
    }
    for (let i = 0; i < names.length; i++) {
      let val;
      try {
        val = el[names[i]];
      } catch (_) {
        continue;
      }
      const text = cmDocFromUnknown(val, 0, seen);
      if (text.length > 20) return text;
    }
    return "";
  }

  function collectCodeMirrorDoc(root) {
    if (!root) return "";
    const texts = [];
    const seenText = new Set();
    const add = (text) => {
      const t = String(text || "").trim();
      if (!t || seenText.has(t)) return;
      seenText.add(t);
      texts.push(t);
    };
    const stack = [root];
    while (stack.length) {
      const el = stack.pop();
      if (!el) continue;
      if (el !== root && el.nodeType === 1 && isUserOrComposerNode(el)) continue;
      add(cmDocFromNode(el));
      const children = el.children;
      if (children) {
        for (let i = 0; i < children.length; i++) stack.push(children[i]);
      }
    }
    texts.sort((a, b) => scoreDoc(b) - scoreDoc(a));
    return texts[0] || "";
  }

  function getFiber(el) {
    if (!el) return null;
    try {
      const names = Object.getOwnPropertyNames(el);
      for (let i = 0; i < names.length; i++) {
        const key = names[i];
        if (key.startsWith("__reactFiber") || key.startsWith("__reactInternalInstance")) {
          return el[key];
        }
      }
    } catch (_) {
      /* ignore */
    }
    for (const key in el) {
      if (key.startsWith("__reactFiber") || key.startsWith("__reactInternalInstance")) {
        return el[key];
      }
    }
    return null;
  }

  function considerString(text, best) {
    const t = String(text || "").trim();
    if (t.length < 40) return;
    if (t.indexOf("{") < 0 && t.indexOf("[") < 0) return;
    if (looksLikePrompt(t)) return;
    const score = scoreDoc(t);
    if (score > best.score) {
      best.score = score;
      best.text = t;
    }
  }

  function scanValue(value, depth, best, seen) {
    if (value == null || depth > 8) return;
    const type = typeof value;
    if (type === "string") {
      considerString(value, best);
      return;
    }
    if (type !== "object") return;
    if (seen.has(value)) return;
    seen.add(value);
    const fromCm = cmDocFromUnknown(value, 0, new Set());
    if (fromCm.length > 20) considerString(fromCm, best);
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length && i < 40; i++) scanValue(value[i], depth + 1, best, seen);
      return;
    }
    if (value.parts && Array.isArray(value.parts)) {
      for (let i = 0; i < value.parts.length; i++) scanValue(value.parts[i], depth + 1, best, seen);
    }
    const keys = [
      "content",
      "message",
      "text",
      "value",
      "source",
      "markdown",
      "code",
      "doc",
      "children",
      "parts",
      "current",
    ];
    for (let i = 0; i < keys.length; i++) {
      if (keys[i] in value) scanValue(value[keys[i]], depth + 1, best, seen);
    }
  }

  function visitFiberTree(start, best, seenFibers, seenValues) {
    if (!start || seenFibers.has(start)) return;
    const stack = [start];
    while (stack.length) {
      const fiber = stack.pop();
      if (!fiber || seenFibers.has(fiber)) continue;
      seenFibers.add(fiber);
      scanValue(fiber.memoizedProps, 0, best, seenValues);
      scanValue(fiber.pendingProps, 0, best, seenValues);
      let hook = fiber.memoizedState;
      let hookN = 0;
      while (hook && hookN < 30) {
        scanValue(hook.memoizedState, 0, best, seenValues);
        hook = hook.next;
        hookN += 1;
      }
      if (fiber.child) stack.push(fiber.child);
      if (fiber !== start && fiber.sibling) stack.push(fiber.sibling);
    }
  }

  function collectReactMessage(root) {
    const best = { text: "", score: -1e9 };
    const seenFibers = new Set();
    const seenValues = new Set();
    const stack = [root];
    while (stack.length) {
      const el = stack.pop();
      if (!el) continue;
      if (el !== root && el.nodeType === 1 && isUserOrComposerNode(el)) continue;
      visitFiberTree(getFiber(el), best, seenFibers, seenValues);
      const children = el.children;
      if (children) {
        for (let i = 0; i < children.length; i++) stack.push(children[i]);
      }
    }
    return best.text || "";
  }

  function readFullAssistantJson() {
    const root = lastAssistantRoot();
    if (!root) return "";
    const fromCm = collectCodeMirrorDoc(root);
    const fromReact = collectReactMessage(root);
    const candidates = [fromCm, fromReact].filter((t) => t && !looksLikePrompt(t));
    candidates.sort((a, b) => scoreDoc(b) - scoreDoc(a));
    return candidates[0] || "";
  }

  window.__herexReadCodeMirror = readFullAssistantJson;
  window.__herexReadCodeMirrorAsync = function herexReadCodeMirrorAsync() {
    return Promise.resolve(readFullAssistantJson());
  };

  if (!window.__herexCmReader) {
    window.__herexCmReader = true;
    window.addEventListener("message", (event) => {
      if (event.source !== window) return;
      const data = event.data;
      if (!data || !data.requestId) return;
      if (
        data.type === "HEREX_READ_CODEMIRROR" ||
        data.type === "HEREX_SCROLL_AND_READ_CODEMIRROR"
      ) {
        const fn = window.__herexReadCodeMirror;
        const text = typeof fn === "function" ? fn() : "";
        window.postMessage({ type: "HEREX_CODEMIRROR_TEXT", text, requestId: data.requestId }, "*");
      }
    });
  }
})();
