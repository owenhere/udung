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

export async function openOrFocusChatGptFramesPage(options?: {
  activate?: boolean;
}): Promise<chrome.tabs.Tab> {
  const activate = options?.activate !== false;
  const dash = dashboardBaseUrl();
  const legacy = legacyFramesUrl();
  const existing = await chrome.tabs.query({ url: [`${dash}*`, `${legacy}*`] });
  const preferred =
    existing.find((t) => (t.url || "").startsWith(dash)) || existing[0] || null;

  if (preferred?.id != null) {
    if (activate) await activateChatGptFramesTab(preferred.id);
    const url = preferred.url || "";
    if (url.startsWith(dash)) {
      if (activate) {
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
      }
      return preferred;
    }
    if (activate) {
      try {
        await chrome.tabs.update(preferred.id, { url: getChatGptFramesPageUrl() });
      } catch {
        // ignore
      }
    }
    return preferred;
  }
  return chrome.tabs.create({ url: getChatGptFramesPageUrl(), active: activate });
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

const frameIdCache = new Map<string, { frameId: number; at: number }>();
const FRAME_CACHE_MS = 15000;

function frameCacheKey(tabId: number, slot: ChatGptFrameSlot) {
  return `${tabId}:${slot}`;
}

export function clearChatGptFrameIdCache(tabId?: number): void {
  if (tabId == null) {
    frameIdCache.clear();
    return;
  }
  for (const key of [...frameIdCache.keys()]) {
    if (key.startsWith(`${tabId}:`)) frameIdCache.delete(key);
  }
}

/**
 * Resolve the iframe for Session A (resume) or Session B (bidqa).
 * Uses window.name on each chatgpt.com frame (set by dashboard iframe name=…).
 * URL ?herex_slot= is only a hint — ChatGPT SPA nav often strips it.
 */
export async function resolveChatGptFrameId(
  tabId: number,
  slot: ChatGptFrameSlot = "resume"
): Promise<number> {
  const cacheKey = frameCacheKey(tabId, slot);
  const cached = frameIdCache.get(cacheKey);
  if (cached && Date.now() - cached.at < FRAME_CACHE_MS) {
    try {
      const ping = await sendToChatGptFrame(tabId, cached.frameId, { action: "chatgptPing" });
      if (ping?.ok && ping.isChatGpt && (ping.slot === slot || ping.slot == null)) {
        return cached.frameId;
      }
      // slot mismatch → refresh
    } catch {
      // refresh
    }
  }

  const wantName = slot === "resume" ? "chatgpt-resume" : "chatgpt-bidqa";

  // Most reliable: inspect every frame's window.name (per-iframe, survives navigation).
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => {
        const host = location.hostname || "";
        const isChatGpt =
          /(^|\.)chatgpt\.com$/i.test(host) || /(^|\.)chat\.openai\.com$/i.test(host);
        if (!isChatGpt) return null;
        let resolved: "resume" | "bidqa" | null = null;
        if (window.name === "chatgpt-resume") resolved = "resume";
        else if (window.name === "chatgpt-bidqa") resolved = "bidqa";
        else {
          try {
            const q = new URLSearchParams(location.search).get("herex_slot");
            if (q === "resume" || q === "bidqa") resolved = q;
          } catch {
            // ignore
          }
        }
        return { slot: resolved, name: window.name, href: location.href };
      },
    });
    for (const entry of results) {
      const value = entry.result as
        | { slot?: "resume" | "bidqa" | null; name?: string; href?: string }
        | null
        | undefined;
      if (!value) continue;
      if (value.slot === slot || value.name === wantName) {
        if (typeof entry.frameId === "number") {
          frameIdCache.set(cacheKey, { frameId: entry.frameId, at: Date.now() });
          return entry.frameId;
        }
      }
    }
  } catch {
    // fall through to other strategies
  }

  const frames = await listChatGptFrames(tabId);
  if (frames.length === 0) {
    throw new Error(
      "No chatgpt.com iframes found. Open herex dashboard → Resume, wait until both sessions show ready, and log in."
    );
  }

  // URL still tagged (fresh load)
  const tagged = frames.find((f) => f.slot === slot);
  if (tagged) {
    frameIdCache.set(cacheKey, { frameId: tagged.frameId, at: Date.now() });
    return tagged.frameId;
  }

  // Ping content script (also uses window.name)
  for (const frame of frames) {
    try {
      const res = await sendToChatGptFrame(tabId, frame.frameId, { action: "chatgptPing" });
      if (res?.ok && res.slot === slot) {
        frameIdCache.set(cacheKey, { frameId: frame.frameId, at: Date.now() });
        return frame.frameId;
      }
    } catch {
      // try next
    }
  }

  const known: string[] = [];
  for (const frame of frames) {
    if (frame.slot) known.push(`url:${frame.slot}`);
    try {
      const res = await sendToChatGptFrame(tabId, frame.frameId, { action: "chatgptPing" });
      if (typeof res.slot === "string") known.push(`ping:${res.slot}`);
    } catch {
      known.push("ping:fail");
    }
  }

  throw new Error(
    `ChatGPT Session ${slot === "resume" ? "A (resume)" : "B (bidqa)"} iframe not found. ` +
      `Click Reload A on Resume (keeps iframe name=chatgpt-resume), then retry. ` +
      `(seen: ${known.join(", ") || "none"}; frames: ${frames.length})`
  );
}

/** Wait until the requested session iframe exists and is reachable. */
export async function waitForChatGptSlotFrame(
  tabId: number,
  slot: ChatGptFrameSlot,
  timeoutMs = 25000
): Promise<number> {
  const started = Date.now();
  let lastErr = "";
  while (Date.now() - started < timeoutMs) {
    try {
      const frameId = await resolveChatGptFrameId(tabId, slot);
      return frameId;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 350));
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
