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

  function findCodeScroller(root) {
    if (!root) return null;
    const candidates = root.querySelectorAll(
      ".cm-scroller, .cm-editor, #code-block-viewer, pre[data-end], [class*='overflow-auto'], [class*='overflow-y']"
    );
    let best = null;
    let bestScore = 0;
    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i];
      if (isUserOrComposerNode(el)) continue;
      const style = window.getComputedStyle(el);
      const canScroll =
        el.scrollHeight > el.clientHeight + 20 ||
        /auto|scroll/i.test(style.overflowY || "") ||
        /auto|scroll/i.test(style.overflow || "");
      if (!canScroll && !el.querySelector(".cm-content, pre.cm-content, code")) continue;
      const score = (el.scrollHeight || 0) + (el.querySelector(".cm-content, code") ? 1000 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best;
  }

  function visibleCodeText(root) {
    if (!root) return "";
    const nodes = root.querySelectorAll(
      "pre.cm-content, .cm-content, #code-block-viewer pre, #code-block-viewer code, pre code, pre"
    );
    let best = "";
    for (let i = 0; i < nodes.length; i++) {
      if (isUserOrComposerNode(nodes[i])) continue;
      const t = String(nodes[i].textContent || "").trim();
      if (t.length > best.length) best = t;
    }
    return best;
  }

  function expectedLenFromRoot(root) {
    let max = 0;
    if (!root) return 0;
    const pres = root.querySelectorAll("pre[data-end]");
    for (let i = 0; i < pres.length; i++) {
      const end = Number(pres[i].getAttribute("data-end") || 0);
      const start = Number(pres[i].getAttribute("data-start") || 0);
      if (Number.isFinite(end) && Number.isFinite(start) && end > start) {
        max = Math.max(max, end - start);
      }
    }
    return max;
  }

  /** Virtualized ChatGPT code viewers only paint a window of lines — scroll and stitch. */
  function scrollAndReadCodeMirror() {
    const root = lastAssistantRoot();
    if (!root) return "";
    const expected = expectedLenFromRoot(root);
    let best = readFullAssistantJson();
    if (best.length >= Math.max(500, expected * 0.85)) return best;

    const scroller = findCodeScroller(root);
    if (!scroller) return best || visibleCodeText(root);

    const chunks = [];
    const seen = new Set();
    const addVisible = () => {
      const t = visibleCodeText(root) || visibleCodeText(scroller);
      if (!t || seen.has(t)) return;
      // Prefer accumulating unique line windows
      const lines = t.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const key = line.length > 80 ? line.slice(0, 40) + "…" + line.slice(-40) : line;
        if (!seen.has(key)) {
          seen.add(key);
          chunks.push(line);
        }
      }
      seen.add(t);
      if (t.length > best.length) best = t;
    };

    const maxScroll = Math.max(scroller.scrollHeight, 1);
    const step = Math.max(Math.floor((scroller.clientHeight || 240) * 0.7), 120);
    const startTop = scroller.scrollTop;
    try {
      scroller.scrollTop = 0;
      addVisible();
      let guard = 0;
      while (scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 4 && guard < 80) {
        scroller.scrollTop = Math.min(scroller.scrollTop + step, scroller.scrollHeight);
        addVisible();
        guard += 1;
      }
      addVisible();
      // Prefer stitched lines if longer than any single window
      const stitched = chunks.join("\n").trim();
      if (stitched.length > best.length) best = stitched;
      // Final attempt: native CM/React doc after scrolling forced layout
      const after = readFullAssistantJson();
      if (after.length > best.length) best = after;
    } finally {
      try {
        scroller.scrollTop = startTop;
      } catch (_) {
        /* ignore */
      }
    }
    return best;
  }

  function ensureClipboardWriteHook() {
    window.__herexLastClipboardWrite = window.__herexLastClipboardWrite || "";

    var capture = function (text) {
      try {
        var s = String(text || "");
        if (s) window.__herexLastClipboardWrite = s;
      } catch (_) {
        /* ignore */
      }
    };

    if (!window.__herexClipboardWriteTextHooked) {
      window.__herexClipboardWriteTextHooked = true;
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          var originalWriteText = navigator.clipboard.writeText.bind(navigator.clipboard);
          navigator.clipboard.writeText = function herexClipboardWriteText(text) {
            capture(text);
            return originalWriteText(text);
          };
        }
      } catch (_) {
        /* ignore */
      }
    }

    // ChatGPT often uses clipboard.write(ClipboardItem) — not writeText.
    if (!window.__herexClipboardWriteApiHooked) {
      window.__herexClipboardWriteApiHooked = true;
      try {
        if (navigator.clipboard && typeof navigator.clipboard.write === "function") {
          var originalWrite = navigator.clipboard.write.bind(navigator.clipboard);
          navigator.clipboard.write = async function herexClipboardWrite(items) {
            try {
              var list = items || [];
              for (var i = 0; i < list.length; i++) {
                var item = list[i];
                if (!item || typeof item.getType !== "function") continue;
                var types = item.types || [];
                if (types.indexOf("text/plain") >= 0) {
                  try {
                    var blob = await item.getType("text/plain");
                    capture(await blob.text());
                  } catch (_) {
                    /* ignore */
                  }
                }
              }
            } catch (_) {
              /* ignore */
            }
            return originalWrite(items);
          };
        }
      } catch (_) {
        /* ignore */
      }
    }

    if (!window.__herexClipboardCopyEventHooked) {
      window.__herexClipboardCopyEventHooked = true;
      try {
        document.addEventListener(
          "copy",
          function (event) {
            try {
              var data = event.clipboardData && event.clipboardData.getData("text/plain");
              if (data) capture(data);
            } catch (_) {
              /* ignore */
            }
          },
          true
        );
      } catch (_) {
        /* ignore */
      }
    }

    // Legacy flag used by older injected builds.
    window.__herexClipboardWriteHooked = true;
  }

  function looksLikeJobInputOnly(text) {
    var t = String(text || "");
    if (!(t.includes('"jd"') && t.includes('"profile"'))) return false;
    // Generate/update replies often reuse the outer job schema with a real profile inside.
    if (t.includes('"original"') && t.includes('"updated"')) return false;
    if (t.includes('"exp_add"') || t.includes('"skills_add"')) return false;
    if (/"info"\s*:\s*\{/.test(t) && (/"exp"\s*:\s*\[/.test(t) || /"experience"\s*:\s*\[/.test(t) || /"skills"\s*:\s*\[/.test(t))) {
      return false;
    }
    return t.includes('"company"') || t.includes('"title"');
  }

  function copyButtonLabel(btn) {
    return [
      btn.getAttribute("aria-label") || "",
      btn.getAttribute("title") || "",
      btn.getAttribute("data-testid") || "",
      btn.textContent || "",
    ]
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function isCopyActionButton(btn) {
    if (!btn || btn.disabled) return false;
    const label = copyButtonLabel(btn);
    if (!/\bcopy\b/.test(label)) return false;
    if (/copied|copy link|copy conversation|share|bookmark/.test(label)) return false;
    return true;
  }

  function findAssistantCopyButtons(root) {
    if (!root) return [];
    const buttons = Array.from(root.querySelectorAll("button"));
    const scored = [];
    for (let i = 0; i < buttons.length; i++) {
      const btn = buttons[i];
      if (!isCopyActionButton(btn)) continue;
      const label = copyButtonLabel(btn);
      let score = 10;
      // Prefer code-block Copy (clean JSON) over message-footer Copy.
      if (btn.closest("pre, .cm-editor, #code-block-viewer, [class*='code-block']")) score += 100;
      if (/copy code/.test(label)) score += 40;
      if (/^copy$/.test((btn.getAttribute("aria-label") || "").trim().toLowerCase())) score += 20;
      // Message-end Copy (user-facing icon after the answer) still useful.
      if (btn.closest('[class*="action"], [class*="toolbar"], nav, footer')) score += 15;
      // Prefer later buttons in the turn (footer actions).
      score += i * 0.01;
      scored.push({ btn: btn, score: score });
    }
    scored.sort(function (a, b) {
      return b.score - a.score;
    });
    return scored.map(function (row) {
      return row.btn;
    });
  }

  function sleepMs(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  /**
   * Click ChatGPT's Copy control and capture what the page writes to the clipboard.
   * More reliable than reading clipboard from the extension isolated world.
   */
  async function copyAssistantJsonViaClipboard() {
    ensureClipboardWriteHook();
    const root = lastAssistantRoot() || document.body;
    const buttons = findAssistantCopyButtons(root);
    if (!buttons.length) return "";

    const before = String(window.__herexLastClipboardWrite || "");
    for (let b = 0; b < buttons.length; b++) {
      const btn = buttons[b];
      try {
        window.__herexLastClipboardWrite = "";
        btn.focus();
        btn.click();
      } catch (_) {
        continue;
      }
      for (let i = 0; i < 30; i++) {
        await sleepMs(100);
        let text = String(window.__herexLastClipboardWrite || "").trim();
        // After Click, MAIN-world clipboard read often works (user-gesture).
        if (!text || text === before) {
          try {
            text = String((await navigator.clipboard.readText()) || "").trim();
          } catch (_) {
            text = "";
          }
        }
        if (!text || text === before) continue;
        if (looksLikePrompt(text)) continue;
        if (looksLikeJobInputOnly(text)) continue;
        if (text.includes("{") || text.includes("[")) return text;
      }
    }
    return "";
  }

  window.__herexReadCodeMirror = readFullAssistantJson;
  window.__herexScrollAndReadCodeMirror = scrollAndReadCodeMirror;
  window.__herexCopyAssistantJson = copyAssistantJsonViaClipboard;
  window.__herexReadCodeMirrorAsync = function herexReadCodeMirrorAsync() {
    return Promise.resolve(readFullAssistantJson());
  };

  // V4: clipboard.write + copy-event capture (ChatGPT no longer only uses writeText).
  if (!window.__herexCmReaderV4) {
    window.__herexCmReaderV4 = true;
    window.__herexCmReaderV3 = true;
    window.__herexCmReaderV2 = true;
    window.__herexCmReader = true;
    ensureClipboardWriteHook();
    window.addEventListener("message", (event) => {
      if (event.source !== window) return;
      const data = event.data;
      if (!data || !data.requestId) return;
      if (data.type === "HEREX_READ_CODEMIRROR") {
        const fn = window.__herexReadCodeMirror;
        const text = typeof fn === "function" ? fn() : "";
        window.postMessage({ type: "HEREX_CODEMIRROR_TEXT", text, requestId: data.requestId }, "*");
      } else if (data.type === "HEREX_SCROLL_AND_READ_CODEMIRROR") {
        const fn = window.__herexScrollAndReadCodeMirror || window.__herexReadCodeMirror;
        const text = typeof fn === "function" ? fn() : "";
        window.postMessage({ type: "HEREX_CODEMIRROR_TEXT", text, requestId: data.requestId }, "*");
      } else if (data.type === "HEREX_COPY_ASSISTANT_JSON") {
        const fn = window.__herexCopyAssistantJson;
        Promise.resolve(typeof fn === "function" ? fn() : "")
          .then(function (text) {
            window.postMessage(
              { type: "HEREX_CODEMIRROR_TEXT", text: String(text || ""), requestId: data.requestId },
              "*"
            );
          })
          .catch(function () {
            window.postMessage(
              { type: "HEREX_CODEMIRROR_TEXT", text: "", requestId: data.requestId },
              "*"
            );
          });
      }
    });
  }
})();
