type ContentMessage =
  | { action: "getSelection" }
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
    };

type ContentResponse =
  | { ok: true; selection?: string; isChatGpt?: boolean; code?: string }
  | { ok: false; error: string };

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
  const articles = document.querySelectorAll("article");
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
