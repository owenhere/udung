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
    target: { tabId },
    files: ["content.js"],
  });
  await sleep(600);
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

/** Send a message to a tab, re-injecting content.js if the receiver is missing. */
export async function sendTabMessage<T extends Record<string, unknown>>(
  tabId: number,
  message: Record<string, unknown>,
  options?: { retries?: number; injectOnFail?: boolean }
): Promise<T> {
  const retries = options?.retries ?? 4;
  const injectOnFail = options?.injectOnFail !== false;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      return (await chrome.tabs.sendMessage(tabId, message)) as T;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (!injectOnFail || !isConnectionError(err)) break;
      try {
        await injectContentScript(tabId);
        await sleep(400 + attempt * 400);
      } catch {
        break;
      }
    }
  }

  throw lastError ?? new Error("Could not reach tab content script");
}

export async function findChatGptTabId(): Promise<number | null> {
  const tabs = await chrome.tabs.query({});
  const match = tabs.find((t) => {
    const url = t.url ?? "";
    return /^https:\/\/(chatgpt\.com|chat\.openai\.com)\//i.test(url);
  });
  return match?.id ?? null;
}

export async function ensureChatGptTabReady(existingTabId?: number): Promise<number> {
  let tabId = existingTabId ?? (await findChatGptTabId()) ?? undefined;

  if (tabId != null) {
    try {
      const tab = await chrome.tabs.get(tabId);
      const url = tab.url ?? "";
      if (!/^https:\/\/(chatgpt\.com|chat\.openai\.com)\//i.test(url)) {
        tabId = undefined;
      }
    } catch {
      tabId = undefined;
    }
  }

  if (tabId == null) {
    const tab = await chrome.tabs.create({ url: "https://chatgpt.com/", active: true });
    if (!tab.id) throw new Error("Unable to open chatgpt.com tab");
    tabId = tab.id;
    await waitForTabComplete(tabId, 45000);
    await sleep(2000);
  }

  const ping = await sendTabMessage<{ ok?: boolean; isChatGpt?: boolean; error?: string }>(
    tabId,
    { action: "chatgptPing" },
    { retries: 5 }
  );

  if (!ping?.ok || !ping.isChatGpt) {
    throw new Error(
      ping?.error ||
        "ChatGPT page not ready. Open https://chatgpt.com/, log in, refresh the page, then start the worker again."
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
