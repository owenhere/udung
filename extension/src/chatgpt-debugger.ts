/**
 * Interviewly-style ChatGPT drive: attach chrome.debugger so iframes keep
 * working in a background tab (no need to steal window focus).
 */

import { listChatGptFrameIds, type ChatGptFrameSlot } from "./chatgpt-frames-api";

const CHATGPT_URL_RE = /^https:\/\/(chatgpt\.com|chat\.openai\.com)\//i;

type Debuggee = chrome.debugger.Debuggee & { sessionId?: string };

const attachedTabs = new Set<number>();
const iframeSessions = new Map<string, string>(); // `${tabId}:idx:N` -> sessionId

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function sessionKey(tabId: number, index: number) {
  return `${tabId}:idx:${index}`;
}

function debuggee(tabId: number, sessionId?: string): Debuggee {
  return sessionId ? { tabId, sessionId } : { tabId };
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (method !== "Target.attachedToTarget" || source.tabId == null) return;
  const p = params as {
    sessionId?: string;
    targetInfo?: { type?: string; url?: string };
  };
  if (!p.sessionId || p.targetInfo?.type !== "iframe") return;
  const url = p.targetInfo.url || "";
  if (!CHATGPT_URL_RE.test(url)) return;

  const tabId = source.tabId;
  // Assign by order of chatgpt iframes we already know, else append.
  let idx = 0;
  while (iframeSessions.has(sessionKey(tabId, idx))) idx += 1;
  iframeSessions.set(sessionKey(tabId, idx), p.sessionId);

  // Keep child session alive / focused-emulated too.
  void chrome.debugger
    .sendCommand(debuggee(tabId, p.sessionId), "Page.enable")
    .catch(() => {});
  void chrome.debugger
    .sendCommand(debuggee(tabId, p.sessionId), "Runtime.enable")
    .catch(() => {});
  void chrome.debugger
    .sendCommand(debuggee(tabId, p.sessionId), "Emulation.setFocusEmulationEnabled", {
      enabled: true,
    })
    .catch(() => {});
  void chrome.debugger
    .sendCommand(debuggee(tabId, p.sessionId), "Page.setWebLifecycleState", {
      state: "active",
    })
    .catch(() => {});
});

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId == null) return;
  attachedTabs.delete(source.tabId);
  for (const key of [...iframeSessions.keys()]) {
    if (key.startsWith(`${source.tabId}:`)) iframeSessions.delete(key);
  }
});

async function sendCommand(
  debuggee: Debuggee,
  method: string,
  params?: Record<string, unknown>
): Promise<Record<string, unknown>> {
  return (await chrome.debugger.sendCommand(debuggee, method, params)) as Record<
    string,
    unknown
  >;
}

export function isChatGptDebuggerAttached(tabId: number): boolean {
  return attachedTabs.has(tabId);
}

export async function attachChatGptDebugger(tabId: number): Promise<void> {
  if (!attachedTabs.has(tabId)) {
    try {
      await chrome.debugger.attach({ tabId }, "1.3");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/already attached/i.test(msg)) throw err;
    }
    attachedTabs.add(tabId);
  }

  await sendCommand({ tabId }, "Page.enable");
  await sendCommand({ tabId }, "Runtime.enable");
  // Critical: emulate focus so ChatGPT works while the tab is in the background.
  await sendCommand({ tabId }, "Emulation.setFocusEmulationEnabled", { enabled: true });
  await sendCommand({ tabId }, "Page.setWebLifecycleState", { state: "active" });

  await sendCommand({ tabId }, "Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
    filter: [{ type: "iframe", exclude: false }],
  });

  // Wait briefly for iframe attach events after enabling auto-attach.
  await sleep(400);

  // Refresh known chatgpt frame count (content still uses frameId messaging).
  try {
    await listChatGptFrameIds(tabId);
  } catch {
    // ignore
  }
}

export async function detachChatGptDebugger(tabId: number): Promise<void> {
  if (!attachedTabs.has(tabId)) return;
  try {
    await chrome.debugger.detach({ tabId });
  } catch {
    // ignore
  }
  attachedTabs.delete(tabId);
  for (const key of [...iframeSessions.keys()]) {
    if (key.startsWith(`${tabId}:`)) iframeSessions.delete(key);
  }
}

/** Re-assert background-friendly lifecycle (call periodically while driving). */
export async function pulseChatGptDebugger(tabId: number): Promise<void> {
  if (!attachedTabs.has(tabId)) {
    await attachChatGptDebugger(tabId);
    return;
  }
  await sendCommand({ tabId }, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(
    () => {}
  );
  await sendCommand({ tabId }, "Page.setWebLifecycleState", { state: "active" }).catch(() => {});

  for (let idx = 0; idx < 4; idx++) {
    const sessionId = iframeSessions.get(sessionKey(tabId, idx));
    if (!sessionId) continue;
    await sendCommand(debuggee(tabId, sessionId), "Emulation.setFocusEmulationEnabled", {
      enabled: true,
    }).catch(() => {});
    await sendCommand(debuggee(tabId, sessionId), "Page.setWebLifecycleState", {
      state: "active",
    }).catch(() => {});
  }
}

export async function ensureChatGptDebuggerForSlot(
  tabId: number,
  _slot: ChatGptFrameSlot = "resume"
): Promise<void> {
  await attachChatGptDebugger(tabId);
  await pulseChatGptDebugger(tabId);
}
