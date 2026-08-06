/** Tab helpers for ChatGPT — prefer extension dashboard iframes (Interviewly-style). */

import {
  openOrFocusChatGptFramesPage,
  resolveChatGptFrameId,
  waitForChatGptSlotFrame,
  type ChatGptFrameSlot,
} from "./chatgpt-frames-api";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitForTabComplete(tabId: number, timeoutMs = 30000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.status === "complete") return;
    } catch {
      throw new Error("Tab was closed");
    }
    await sleep(400);
  }
}

export async function injectContentScript(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    files: ["content.js"],
  });
  await sleep(150);
}

export function isConnectionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("Receiving end does not exist") ||
    msg.includes("Could not establish connection") ||
    msg.includes("The message port closed") ||
    msg.includes("message channel closed") ||
    msg.includes("back/forward cache") ||
    msg.includes("asynchronous response")
  );
}

function framesPageUrl(): string {
  return chrome.runtime.getURL("dashboard.html");
}

function legacyFramesPageUrl(): string {
  return chrome.runtime.getURL("chatgpt.html");
}

export function isChatGptFramesPageUrl(url: string): boolean {
  if (!url) return false;
  const dash = framesPageUrl();
  const legacy = legacyFramesPageUrl();
  return (
    url === dash ||
    url.startsWith(`${dash}?`) ||
    url.startsWith(`${dash}#`) ||
    url === legacy ||
    url.startsWith(`${legacy}?`) ||
    url.startsWith(`${legacy}#`)
  );
}

export async function findChatGptFramesTabId(): Promise<number | null> {
  const dash = framesPageUrl();
  const legacy = legacyFramesPageUrl();
  const tabs = await chrome.tabs.query({ url: [`${dash}*`, `${legacy}*`] });
  const preferred = tabs.find((t) => (t.url || "").startsWith(dash)) || tabs[0];
  return preferred?.id ?? null;
}

/** @deprecated Prefer frames page; falls back to a plain chatgpt.com tab. */
export async function findChatGptTabId(): Promise<number | null> {
  const framesId = await findChatGptFramesTabId();
  if (framesId != null) return framesId;

  const tabs = await chrome.tabs.query({});
  const match = tabs.find((t) => {
    const url = t.url ?? "";
    return /^https:\/\/(chatgpt\.com|chat\.openai\.com)\//i.test(url);
  });
  return match?.id ?? null;
}

async function sendToFrame(
  tabId: number,
  frameId: number,
  message: Record<string, unknown>,
  timeoutMs = 120000
): Promise<Record<string, unknown>> {
  const sendPromise = new Promise<Record<string, unknown>>((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, { frameId }, (response) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve((response || {}) as Record<string, unknown>);
    });
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(
          `ChatGPT frame did not respond within ${Math.round(timeoutMs / 1000)}s (action=${String(message.action || "?")}). Try Reload A and keep the Resume tab focused.`
        )
      );
    }, timeoutMs);
  });

  try {
    return await Promise.race([sendPromise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Drive ChatGPT via the content script inside the iframe (no chrome.debugger).
 * Keep the HereX dashboard Resume tab focused while workers run.
 */
export async function sendTabMessage<T extends Record<string, unknown>>(
  tabId: number,
  message: Record<string, unknown>,
  options?: { retries?: number; injectOnFail?: boolean; slot?: ChatGptFrameSlot }
): Promise<T> {
  const retries = options?.retries ?? 3;
  const injectOnFail = options?.injectOnFail !== false;
  const slot = options?.slot ?? "resume";
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      let tab: chrome.tabs.Tab;
      try {
        tab = await chrome.tabs.get(tabId);
      } catch {
        throw new Error("Tab was closed");
      }

      const url = tab.url ?? "";
      if (isChatGptFramesPageUrl(url)) {
        const frameId = await resolveChatGptFrameId(tabId, slot);
        const actionTimeout =
          typeof message.timeoutMs === "number" && message.timeoutMs > 0
            ? message.timeoutMs + 60_000
            : message.action === "chatgptSubmitPrompt"
              ? 660_000
              : 120_000;
        return (await sendToFrame(tabId, frameId, message, actionTimeout)) as T;
      }

      return (await chrome.tabs.sendMessage(tabId, message)) as T;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      const msg = lastError.message;
      const retryable =
        isConnectionError(err) ||
        /not loaded yet|outdated|No chatgpt\.com iframes|Timed out waiting for ChatGPT Session|iframe not found/i.test(
          msg
        );
      if (!injectOnFail || !retryable) {
        if (!retryable) break;
      }
      try {
        const { clearChatGptFrameIdCache } = await import("./chatgpt-frames-api");
        clearChatGptFrameIdCache(tabId);
        await injectContentScript(tabId);
        await sleep(200 + attempt * 150);
      } catch {
        break;
      }
    }
  }

  throw lastError ?? new Error("Could not reach ChatGPT content script");
}

export async function ensureChatGptTabReady(
  existingTabId?: number,
  slot: ChatGptFrameSlot = "resume"
): Promise<number> {
  let tabId = existingTabId;

  if (tabId != null) {
    try {
      const tab = await chrome.tabs.get(tabId);
      const url = tab.url ?? "";
      if (!isChatGptFramesPageUrl(url) && !/^https:\/\/(chatgpt\.com|chat\.openai\.com)\//i.test(url)) {
        tabId = undefined;
      }
    } catch {
      tabId = undefined;
    }
  }

  if (tabId == null) {
    tabId = (await findChatGptFramesTabId()) ?? undefined;
  }

  if (tabId == null) {
    const tab = await openOrFocusChatGptFramesPage({ activate: true });
    if (!tab.id) throw new Error("Unable to open ChatGPT frames page");
    tabId = tab.id;
    await waitForTabComplete(tabId, 20000);
  }

  try {
    await injectContentScript(tabId);
  } catch {
    // ignore
  }

  await waitForChatGptSlotFrame(tabId, slot, 15000);

  const ping = await sendTabMessage<{
    ok?: boolean;
    isChatGpt?: boolean;
    slot?: string;
    error?: string;
  }>(tabId, { action: "chatgptPing" }, { retries: 4, slot });

  if (!ping?.ok || !ping.isChatGpt) {
    throw new Error(
      ping?.error ||
        "ChatGPT frame not ready. Open dashboard → Resume, log in, wait until Session A is ready, then retry."
    );
  }

  return tabId;
}

/** Click #recaptcha-anchor inside the Google reCAPTCHA anchor iframe. */
export async function clickRecaptchaAnchorCheckbox(tabId: number): Promise<boolean> {
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => {
      if (!/recaptcha\/api2\/anchor/i.test(location.href)) return false;
      const anchor = document.querySelector("#recaptcha-anchor") as HTMLElement | null;
      if (!anchor) return false;
      if (anchor.getAttribute("aria-checked") === "true") return true;
      anchor.focus();
      anchor.click();
      const border = document.querySelector(".recaptcha-checkbox-border") as HTMLElement | null;
      border?.click();
      return true;
    },
  });
  return results.some((entry) => entry.result === true);
}
