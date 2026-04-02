type ContentMessage =
  | { action: "getSelection" }
  | { action: "extractAutoFillJob" }
  | { action: "chatgptPing" }
  | {
      action: "chatgptNewChat";
      initialPrompt?: string;
      delayMsAfterCreate?: number;
      timeoutMs?: number;
    }
  | {
      action: "chatgptSubmitPrompt";
      prompt: string;
      delayMsBeforePoll?: number;
      delayMsAfterDone?: number;
      timeoutMs?: number;
    }
  | {
      action: "highlightKeywords";
      positive: string[];
      negative: string[];
    };

type ContentResponse =
  | {
      ok: true;
      selection?: string;
      isChatGpt?: boolean;
      code?: string;
      negativeCount?: number;
      positiveCount?: number;
      company?: string;
      title?: string;
      description?: string;
      link?: string;
    }
  | { ok: false; error: string };

const HIGHLIGHT_CLASS_NEGATIVE = "mindung-highlight-negative";
const HIGHLIGHT_CLASS_POSITIVE = "mindung-highlight-positive";

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function clearHighlights(): void {
  document.querySelectorAll(`.${HIGHLIGHT_CLASS_NEGATIVE}, .${HIGHLIGHT_CLASS_POSITIVE}`).forEach((el) => {
    const parent = el.parentNode;
    if (!parent) return;
    const text = document.createTextNode(el.textContent ?? "");
    parent.replaceChild(text, el);
    parent.normalize();
  });
}

function wrapMatchesInTextNode(
  textNode: Text,
  regex: RegExp,
  className: string,
  backgroundColor: string
): void {
  const text = textNode.textContent ?? "";
  const matches: { index: number; length: number }[] = [];
  let m: RegExpExecArray | null;
  const re = new RegExp(regex.source, "gi");
  while ((m = re.exec(text)) !== null) {
    matches.push({ index: m.index, length: m[0].length });
  }
  if (matches.length === 0) return;
  const parent = textNode.parentNode;
  if (!parent || parent instanceof HTMLScriptElement || parent instanceof HTMLStyleElement) return;
  const frag = document.createDocumentFragment();
  let lastEnd = 0;
  for (const { index, length } of matches) {
    if (index > lastEnd) {
      frag.appendChild(document.createTextNode(text.slice(lastEnd, index)));
    }
    const span = document.createElement("span");
    span.className = className;
    span.style.backgroundColor = backgroundColor;
    span.textContent = text.slice(index, index + length);
    frag.appendChild(span);
    lastEnd = index + length;
  }
  if (lastEnd < text.length) {
    frag.appendChild(document.createTextNode(text.slice(lastEnd)));
  }
  parent.replaceChild(frag, textNode);
}

function highlightPage(negativeKeywords: string[], positiveKeywords: string[]): { negativeCount: number; positiveCount: number } {
  clearHighlights();
  const negFiltered = negativeKeywords.map((k) => k.trim().toLowerCase()).filter(Boolean);
  const posFiltered = positiveKeywords.map((k) => k.trim().toLowerCase()).filter(Boolean);
  if (negFiltered.length === 0 && posFiltered.length === 0) {
    return { negativeCount: 0, positiveCount: 0 };
  }

  const negRegex = negFiltered.length > 0 ? new RegExp(negFiltered.map(escapeRegex).join("|"), "gi") : null;
  const posRegex = posFiltered.length > 0 ? new RegExp(posFiltered.map(escapeRegex).join("|"), "gi") : null;

  const walker = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (p.closest("script, style, noscript") || p.closest(`.${HIGHLIGHT_CLASS_NEGATIVE}, .${HIGHLIGHT_CLASS_POSITIVE}`)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    }
  );

  const textNodes: Text[] = [];
  let n: Node | null;
  while ((n = walker.nextNode()) !== null) {
    if (n.textContent && n.textContent.trim().length > 0) textNodes.push(n as Text);
  }

  for (const textNode of textNodes) {
    if (negRegex) {
      wrapMatchesInTextNode(textNode, negRegex, HIGHLIGHT_CLASS_NEGATIVE, "rgba(220, 38, 38, 0.35)");
    }
  }

  const textNodesAfterNeg: Text[] = [];
  const walker2 = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (p.closest("script, style, noscript") || p.closest(`.${HIGHLIGHT_CLASS_NEGATIVE}`)) {
          return NodeFilter.FILTER_REJECT;
        }
        if (p.closest(`.${HIGHLIGHT_CLASS_POSITIVE}`)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    }
  );
  while ((n = walker2.nextNode()) !== null) {
    if (n.textContent && n.textContent.trim().length > 0) textNodesAfterNeg.push(n as Text);
  }

  for (const textNode of textNodesAfterNeg) {
    if (posRegex) {
      wrapMatchesInTextNode(textNode, posRegex, HIGHLIGHT_CLASS_POSITIVE, "rgba(22, 163, 74, 0.35)");
    }
  }

  return {
    negativeCount: document.querySelectorAll(`.${HIGHLIGHT_CLASS_NEGATIVE}`).length,
    positiveCount: document.querySelectorAll(`.${HIGHLIGHT_CLASS_POSITIVE}`).length,
  };
}

const SELECTORS = {
  input: [
    "textarea#prompt-textarea",
    "textarea[data-id='root']",
    "[contenteditable='true'][data-placeholder]",
    "p[data-placeholder='Ask anything']",
  ],
  sendBtn: [
    "#composer-submit-button",
    "button[data-testid='send-button']",
    "button[aria-label='Send prompt']",
    "button[aria-label='Send message']",
  ],
  stopBtn: [
    "button[data-testid='stop-button']",
    "button[aria-label='Stop streaming']",
    "button[aria-label='Stop generating']",
  ],
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFirstElement<T extends Element>(selectors: string[]): T | null {
  for (const selector of selectors) {
    const el = document.querySelector(selector);
    if (el) return el as T;
  }
  return null;
}

function isChatGptPage(): boolean {
  return /(^|\.)chatgpt\.com$/i.test(location.hostname) || /(^|\.)chat\.openai\.com$/i.test(location.hostname);
}

function isJobrightPage(): boolean {
  return /(^|\.)jobright\.ai$/i.test(location.hostname);
}

function isIndeedPage(): boolean {
  return /(^|\.)indeed\.com$/i.test(location.hostname);
}

function innerTextTrim(el: Element | null | undefined): string {
  if (!el) return "";
  return (el as HTMLElement).innerText?.trim() ?? "";
}

/** DOM scrape for jobright.ai job detail pages (selectors match their current layout). */
function extractJobrightJobFromDom(): { company: string; title: string; description: string; link: string } {
  const company = innerTextTrim(document.querySelector("h2 span"));
  const title = innerTextTrim(document.querySelector("h1"));
  const companySummary = innerTextTrim(document.querySelector('div[class^="index_company-summary"]'));
  const sections = document.querySelectorAll("section");
  const responsibilities = innerTextTrim(sections[3]);
  const qualification = innerTextTrim(document.querySelector("section #skills-section"));
  const linkEl = document.querySelector('a[class^="index_origin"]') as HTMLAnchorElement | null;
  const link = linkEl?.href?.trim() ?? "";

  const parts = [companySummary, responsibilities, qualification].filter((p) => p.length > 0);
  const description = parts.join("\n\n");

  return { company, title, description, link };
}

/** DOM scrape for indeed.com job view pages. */
function extractIndeedJobFromDom(): { company: string; title: string; description: string; link: string } {
  const companyEl = document.querySelector(
    'div[data-testid="inlineHeader-companyName"] a'
  ) as HTMLAnchorElement | null;
  const company = innerTextTrim(companyEl);

  const title = document.querySelector('[data-testid="jobsearch-JobInfoHeader-title"] span')?.firstChild?.textContent ?? "";

  const description = innerTextTrim(document.querySelector("#jobDescriptionText"));

  let link = "";
  if (companyEl?.href) {
    try {
      const fromjk = new URL(companyEl.href, location.origin).searchParams.get("fromjk");
      if (fromjk) {
        link = `https://www.indeed.com/viewjob?jk=${encodeURIComponent(fromjk)}`;
      }
    } catch {
      /* ignore */
    }
  }
  if (!link) {
    try {
      const jk = new URL(location.href).searchParams.get("jk");
      if (jk) {
        link = `https://www.indeed.com/viewjob?jk=${encodeURIComponent(jk)}`;
      }
    } catch {
      /* ignore */
    }
  }

  return { company, title, description, link };
}

type ExtractedJob = { company: string; title: string; description: string; link: string };

function extractJobForAutoFill():
  | { ok: true; data: ExtractedJob; linkForForm: string }
  | { ok: false; error: string } {
  if (isJobrightPage()) {
    const data = extractJobrightJobFromDom();
    return { ok: true, data, linkForForm: "" };
  }
  if (isIndeedPage()) {
    const data = extractIndeedJobFromDom();
    return { ok: true, data, linkForForm: data.link };
  }
  return {
    ok: false,
    error: "Auto-fill works on JobRight or Indeed job pages. Open one of those tabs.",
  };
}

async function waitUntil(
  condition: () => boolean,
  { timeoutMs = 60000, intervalMs = 250 }: { timeoutMs?: number; intervalMs?: number } = {}
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (condition()) return true;
    await sleep(intervalMs);
  }
  return false;
}

function dispatchInputEvents(el: HTMLElement): void {
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function setPromptValue(prompt: string): boolean {
  const inputEl = getFirstElement<HTMLElement>(SELECTORS.input);
  if (!inputEl) return false;

  if (inputEl instanceof HTMLTextAreaElement) {
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value"
    )?.set;
    nativeInputValueSetter?.call(inputEl, prompt);
    dispatchInputEvents(inputEl);
    return true;
  }

  if (inputEl instanceof HTMLParagraphElement) {
    inputEl.innerText = prompt;
    dispatchInputEvents(inputEl);
    return true;
  }

  inputEl.textContent = prompt;
  dispatchInputEvents(inputEl);
  return true;
}

function clickSendPrompt(): boolean {
  const btn = getFirstElement<HTMLButtonElement>(SELECTORS.sendBtn);
  if (!btn || btn.disabled) return false;
  btn.click();
  return true;
}

function isSendButtonAvailable(): boolean {
  const btn = getFirstElement<HTMLButtonElement>(SELECTORS.sendBtn);
  return Boolean(btn && !btn.disabled);
}

async function waitForSendButton({
  timeoutMs = 15000,
  minDelayMs = 1200,
}: { timeoutMs?: number; minDelayMs?: number } = {}): Promise<boolean> {
  if (minDelayMs > 0) {
    await sleep(minDelayMs);
  }
  return waitUntil(() => isSendButtonAvailable(), { timeoutMs, intervalMs: 200 });
}

function isStreaming(): boolean {
  const stopBtn = getFirstElement<HTMLButtonElement>(SELECTORS.stopBtn);
  return Boolean(stopBtn && !stopBtn.disabled);
}

function getLastArticleCode(): string {
  const articles = document.querySelectorAll("article").length ? document.querySelectorAll("article") : document.querySelectorAll("section");
  const lastArticle = articles[articles.length - 1];
  if (!lastArticle) return "";

  const codeBlocks = lastArticle.querySelectorAll("code");
  const lastCodeBlock =
    codeBlocks.length === 0
      ? lastArticle.querySelector("#code-block-viewer")
      : codeBlocks[codeBlocks.length - 1];

  return (lastCodeBlock?.textContent ?? "").trim();
}

async function createNewChat(initialPrompt?: string, timeoutMs = 60000, delayMsAfterCreate = 1500): Promise<void> {
  document.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "O",
      code: "KeyO",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
    })
  );

  await sleep(delayMsAfterCreate);
  await waitUntil(() => Boolean(getFirstElement(SELECTORS.input)), { timeoutMs, intervalMs: 250 });

  if (initialPrompt?.trim()) {
    const promptSet = setPromptValue(initialPrompt.trim());
    if (!promptSet) throw new Error("Cannot find prompt input to send initial prompt.");

    const sendReady = await waitForSendButton({
      timeoutMs: Math.min(timeoutMs, 15000),
      minDelayMs: 1500,
    });
    if (!sendReady) throw new Error("Send button did not become available for initial prompt.");

    const sent = clickSendPrompt();
    if (!sent) throw new Error("Cannot find send button for initial prompt.");

    await waitUntil(() => isStreaming(), { timeoutMs: Math.min(timeoutMs, 10000), intervalMs: 250 });
    await waitUntil(() => !isStreaming(), { timeoutMs, intervalMs: 350 });
  }
}

async function submitPromptAndGetCode(
  prompt: string,
  timeoutMs = 180000,
  delayMsBeforePoll = 2000,
  delayMsAfterDone = 1200
): Promise<string> {
  const hasInput = await waitUntil(() => Boolean(getFirstElement(SELECTORS.input)), {
    timeoutMs,
    intervalMs: 250,
  });
  if (!hasInput) throw new Error("Prompt input not found.");

  const promptSet = setPromptValue(prompt);
  if (!promptSet) throw new Error("Unable to set prompt text.");

  const sendReady = await waitForSendButton({
    timeoutMs: Math.min(timeoutMs, 20000),
    minDelayMs: 1200,
  });
  if (!sendReady) throw new Error("Send button not available after setting prompt.");

  const sent = clickSendPrompt();
  if (!sent) throw new Error("Send button not available.");

  await sleep(delayMsBeforePoll);
  await waitUntil(() => isStreaming(), { timeoutMs: Math.min(timeoutMs, 10000), intervalMs: 250 });
  const finished = await waitUntil(() => !isStreaming(), { timeoutMs, intervalMs: 400 });
  if (!finished) throw new Error("Timed out waiting for response to finish.");

  await sleep(delayMsAfterDone);
  return getLastArticleCode();
}

chrome.runtime.onMessage.addListener((msg: ContentMessage, _sender, sendResponse: (response: ContentResponse) => void) => {
  (async () => {
    if (msg.action === "getSelection") {
      const selection = window.getSelection()?.toString()?.trim() ?? "";
      sendResponse({ ok: true, selection });
      return;
    }

    if (msg.action === "highlightKeywords") {
      try {
        const positive = Array.isArray(msg.positive) ? msg.positive : [];
        const negative = Array.isArray(msg.negative) ? msg.negative : [];
        const { negativeCount, positiveCount } = highlightPage(negative, positive);
        sendResponse({ ok: true, negativeCount, positiveCount });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Highlight failed",
        });
      }
      return;
    }

    if (msg.action === "extractAutoFillJob") {
      try {
        const result = extractJobForAutoFill();
        if (!result.ok) {
          sendResponse({ ok: false, error: result.error });
          return;
        }
        const { company, title, description } = result.data;
        const hasContent = Boolean(company || title || description);
        if (!hasContent) {
          sendResponse({
            ok: false,
            error: "Could not find job details on this page.",
          });
          return;
        }
        sendResponse({
          ok: true,
          company,
          title,
          description,
          link: result.linkForForm,
        });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Failed to read job page.",
        });
      }
      return;
    }

    if (msg.action === "chatgptPing") {
      sendResponse({ ok: true, isChatGpt: isChatGptPage() });
      return;
    }

    if (!isChatGptPage()) {
      sendResponse({ ok: false, error: "This tab is not chatgpt.com." });
      return;
    }

    if (msg.action === "chatgptNewChat") {
      await createNewChat(msg.initialPrompt, msg.timeoutMs, msg.delayMsAfterCreate);
      sendResponse({ ok: true });
      return;
    }

    if (msg.action === "chatgptSubmitPrompt") {
      if (!msg.prompt?.trim()) {
        sendResponse({ ok: false, error: "Prompt is empty." });
        return;
      }
      const code = await submitPromptAndGetCode(
        msg.prompt,
        msg.timeoutMs,
        msg.delayMsBeforePoll,
        msg.delayMsAfterDone
      );
      sendResponse({ ok: true, code });
      return;
    }

    sendResponse({ ok: false, error: "Unknown action." });
  })().catch((err: unknown) => {
    sendResponse({
      ok: false,
      error: err instanceof Error ? err.message : "Unknown content script error.",
    });
  });

  return true;
});
