(() => {
  function scoreDoc(text) {
    const t = String(text || "");
    let score = t.length;
    if (t.includes('"answer"') || t.includes('"answers"') || t.includes('"uniqids"')) score += 50000;
    if (t.includes('"original"') && t.includes('"updated"')) score += 50000;
    if (t.includes('"exp_add"') || t.includes('"skills_add"')) score += 25000;
    if (t.includes('"exp"') || t.includes('"experience"')) score += 10000;
    if (t.includes('"jd"') && t.includes('"profile"')) score -= 200000;
    return score;
  }

  function lastAssistantRoot() {
    const turns = document.querySelectorAll('[data-message-author-role="assistant"]');
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i].querySelector(".cm-editor, .cm-content, pre[data-end]")) return turns[i];
    }
    return turns[turns.length - 1] || document.body;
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
    if (t.indexOf("{") < 0) return;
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
    const fromCm = collectCodeMirrorDoc(root);
    if (fromCm && scoreDoc(fromCm) > 1000) {
      const fromReact = collectReactMessage(root);
      return scoreDoc(fromReact) > scoreDoc(fromCm) ? fromReact : fromCm;
    }
    const fromReact = collectReactMessage(root);
    const candidates = [fromCm, fromReact].filter(Boolean);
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
        const text = readFullAssistantJson();
        window.postMessage({ type: "HEREX_CODEMIRROR_TEXT", text, requestId: data.requestId }, "*");
      }
    });
  }
})();
