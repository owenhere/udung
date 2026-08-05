/** Helpers to drive chatgpt.com iframes on the extension dashboard (or legacy chatgpt.html). */

const CHATGPT_URL_RE = /^https:\/\/(chatgpt\.com|chat\.openai\.com)\//i;

export type ChatGptFrameSlot = "resume" | "bidqa";

export function getChatGptFramesPageUrl(): string {
  return `${chrome.runtime.getURL("dashboard.html")}#/resume`;
}

function dashboardBaseUrl(): string {
  return chrome.runtime.getURL("dashboard.html");
}

function legacyFramesUrl(): string {
  return chrome.runtime.getURL("chatgpt.html");
}

export function isChatGptFramesPageUrl(url: string): boolean {
  if (!url) return false;
  const dash = dashboardBaseUrl();
  const legacy = legacyFramesUrl();
  return (
    url === dash ||
    url.startsWith(`${dash}?`) ||
    url.startsWith(`${dash}#`) ||
    url === legacy ||
    url.startsWith(`${legacy}?`) ||
    url.startsWith(`${legacy}#`)
  );
}

export async function openOrFocusChatGptFramesPage(): Promise<chrome.tabs.Tab> {
  const dash = dashboardBaseUrl();
  const legacy = legacyFramesUrl();
  const existing = await chrome.tabs.query({ url: [`${dash}*`, `${legacy}*`] });
  const preferred =
    existing.find((t) => (t.url || "").startsWith(dash)) || existing[0] || null;

  if (preferred?.id != null) {
    await activateChatGptFramesTab(preferred.id);
    const url = preferred.url || "";
    // Already on dashboard — nudge hash to Resume without tearing down iframes.
    if (url.startsWith(dash)) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId: preferred.id },
          func: () => {
            if (location.hash !== "#/resume") location.hash = "#/resume";
          },
        });
      } catch {
        // ignore
      }
      return preferred;
    }
    // Legacy chatgpt.html → migrate to dashboard once.
    try {
      await chrome.tabs.update(preferred.id, { url: getChatGptFramesPageUrl() });
    } catch {
      // ignore
    }
    return preferred;
  }
  return chrome.tabs.create({ url: getChatGptFramesPageUrl(), active: true });
}

/**
 * Optional: bring frames tab forward. Prefer chrome.debugger for background drive.
 */
export async function activateChatGptFramesTab(tabId: number): Promise<void> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    throw new Error("ChatGPT frames tab was closed");
  }

  try {
    await chrome.tabs.update(tabId, { active: true, autoDiscardable: false });
  } catch {
    await chrome.tabs.update(tabId, { active: true });
  }

  if (tab.windowId != null) {
    try {
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch {
      // ignore
    }
  }
}

function slotFromFrameUrl(url: string): ChatGptFrameSlot | null {
  try {
    const u = new URL(url);
    const slot = u.searchParams.get("herex_slot");
    if (slot === "resume" || slot === "bidqa") return slot;
  } catch {
    // ignore
  }
  return null;
}

export type ChatGptFrameInfo = {
  frameId: number;
  url: string;
  slot: ChatGptFrameSlot | null;
};

export async function listChatGptFrames(tabId: number): Promise<ChatGptFrameInfo[]> {
  const frames = await chrome.webNavigation.getAllFrames({ tabId });
  return (frames || [])
    .filter((f) => f.frameId !== 0 && CHATGPT_URL_RE.test(f.url || ""))
    .map((f) => ({
      frameId: f.frameId,
      url: f.url || "",
      slot: slotFromFrameUrl(f.url || ""),
    }));
}

/** @deprecated Prefer listChatGptFrames + resolveChatGptFrameId (slot-tagged URLs). */
export async function listChatGptFrameIds(tabId: number): Promise<number[]> {
  const frames = await listChatGptFrames(tabId);
  return frames.map((f) => f.frameId);
}

/**
 * Resolve the iframe for Session A (resume) or Session B (bidqa).
 * Uses ?herex_slot= on the iframe src — never falls back to the other session.
 */
export async function resolveChatGptFrameId(
  tabId: number,
  slot: ChatGptFrameSlot = "resume"
): Promise<number> {
  const frames = await listChatGptFrames(tabId);
  const tagged = frames.find((f) => f.slot === slot);
  if (tagged) return tagged.frameId;

  const labeled = frames.filter((f) => f.slot != null);
  if (labeled.length > 0) {
    throw new Error(
      `ChatGPT Session ${slot === "resume" ? "A (resume)" : "B (bidqa)"} iframe is not loaded yet. ` +
        `Open the herex dashboard → Resume, wait until Session A/B show ready, then retry. ` +
        `(Found slots: ${labeled.map((f) => f.slot).join(", ") || "none"})`
    );
  }

  // Legacy untagged iframes: refuse ambiguous mapping.
  if (frames.length > 0) {
    throw new Error(
      "ChatGPT frames are missing herex_slot tags. Reload the herex extension and open dashboard → Resume."
    );
  }

  throw new Error(
    "No chatgpt.com iframes found. Open herex dashboard → Resume, wait until both sessions show ready, and log in."
  );
}

/** Wait until the requested session iframe exists and is reachable. */
export async function waitForChatGptSlotFrame(
  tabId: number,
  slot: ChatGptFrameSlot,
  timeoutMs = 60000
): Promise<number> {
  const started = Date.now();
  let lastErr = "";
  while (Date.now() - started < timeoutMs) {
    try {
      const frameId = await resolveChatGptFrameId(tabId, slot);
      return frameId;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
      await new Promise((r) => setTimeout(r, 700));
    }
  }
  throw new Error(lastErr || `Timed out waiting for ChatGPT Session ${slot}`);
}

export async function sendToChatGptFrame(
  tabId: number,
  frameId: number,
  message: Record<string, unknown>
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, { frameId }, (response) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve((response || {}) as Record<string, unknown>);
    });
  });
}

export async function sendToChatGptSlot(
  tabId: number,
  slot: ChatGptFrameSlot,
  message: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const frameId = await resolveChatGptFrameId(tabId, slot);
  return sendToChatGptFrame(tabId, frameId, message);
}
