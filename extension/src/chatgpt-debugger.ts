/**
 * Interviewly-style ChatGPT drive: attach chrome.debugger so iframes keep
 * working in a background tab (no need to steal window focus).
 */

import { listChatGptFrameIds, type ChatGptFrameSlot } from "./chatgpt-frames-api";

const CHATGPT_URL_RE = /^https:\/\/(chatgpt\.com|chat\.openai\.com)\//i;

type Debuggee = chrome.debugger.Debuggee & { sessionId?: string };

const attachedTabs = new Set<number>();
const iframeSessions = new Map<string, string>(); // `${tabId}:idx:N` -> sessionId
const iframeSessionsBySlot = new Map<string, string>(); // `${tabId}:slot:resume|bidqa` -> sessionId

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function sessionKey(tabId: number, index: number) {
  return `${tabId}:idx:${index}`;
}

function slotSessionKey(tabId: number, slot: ChatGptFrameSlot) {
  return `${tabId}:slot:${slot}`;
}

function debuggee(tabId: number, sessionId?: string): Debuggee {
  return sessionId ? { tabId, sessionId } : { tabId };
}

function slotFromTargetUrl(url: string): ChatGptFrameSlot | null {
  try {
    const u = new URL(url);
    const slot = u.searchParams.get("herex_slot");
    if (slot === "resume" || slot === "bidqa") return slot;
    if (u.hash.includes("herex_slot=resume")) return "resume";
    if (u.hash.includes("herex_slot=bidqa")) return "bidqa";
  } catch {
    // ignore
  }
  return null;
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

  const slot = slotFromTargetUrl(url);
  if (slot) {
    iframeSessionsBySlot.set(slotSessionKey(tabId, slot), p.sessionId);
  }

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
  for (const key of [...iframeSessionsBySlot.keys()]) {
    if (key.startsWith(`${source.tabId}:`)) iframeSessionsBySlot.delete(key);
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
  for (const key of [...iframeSessionsBySlot.keys()]) {
    if (key.startsWith(`${tabId}:`)) iframeSessionsBySlot.delete(key);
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

async function listIframeSessionIds(tabId: number): Promise<string[]> {
  const ids: string[] = [];
  for (let idx = 0; idx < 8; idx++) {
    const sessionId = iframeSessions.get(sessionKey(tabId, idx));
    if (sessionId) ids.push(sessionId);
  }
  return ids;
}

async function sessionHasFocusedComposer(
  tabId: number,
  sessionId: string
): Promise<boolean> {
  try {
    const result = await sendCommand(debuggee(tabId, sessionId), "Runtime.evaluate", {
      expression: `(() => {
        const ae = document.activeElement;
        if (!ae) return false;
        if (ae.id === "prompt-textarea") return true;
        if (ae.closest?.("#prompt-textarea, .ProseMirror[contenteditable='true']")) return true;
        return false;
      })()`,
      returnByValue: true,
    });
    return Boolean((result as { result?: { value?: boolean } }).result?.value);
  } catch {
    return false;
  }
}

async function focusComposerInSession(tabId: number, sessionId: string): Promise<boolean> {
  try {
    const result = await sendCommand(debuggee(tabId, sessionId), "Runtime.evaluate", {
      expression: `(() => {
        const el =
          document.querySelector('form[data-type="unified-composer"] #prompt-textarea') ||
          document.querySelector("#prompt-textarea") ||
          document.querySelector('.ProseMirror[contenteditable="true"]');
        if (!el) return false;
        el.focus();
        el.click?.();
        return true;
      })()`,
      returnByValue: true,
    });
    return Boolean((result as { result?: { value?: boolean } }).result?.value);
  } catch {
    return false;
  }
}

async function sessionHref(tabId: number, sessionId: string): Promise<string> {
  try {
    const result = await sendCommand(debuggee(tabId, sessionId), "Runtime.evaluate", {
      expression: "location.href",
      returnByValue: true,
    });
    return String((result as { result?: { value?: string } }).result?.value || "");
  } catch {
    return "";
  }
}

async function resolveSessionForSlot(
  tabId: number,
  preferSlot?: ChatGptFrameSlot
): Promise<string | null> {
  if (preferSlot) {
    const mapped = iframeSessionsBySlot.get(slotSessionKey(tabId, preferSlot));
    if (mapped) return mapped;

    // Refresh slot mapping from live hrefs (SPA may keep or drop query).
    for (const sessionId of await listIframeSessionIds(tabId)) {
      const href = await sessionHref(tabId, sessionId);
      const slot = slotFromTargetUrl(href);
      if (slot) {
        iframeSessionsBySlot.set(slotSessionKey(tabId, slot), sessionId);
      }
      if (slot === preferSlot) return sessionId;
    }
  }

  for (const sessionId of await listIframeSessionIds(tabId)) {
    if (await sessionHasFocusedComposer(tabId, sessionId)) return sessionId;
  }
  for (const sessionId of await listIframeSessionIds(tabId)) {
    if (await focusComposerInSession(tabId, sessionId)) return sessionId;
  }
  return null;
}

/**
 * Type into the ChatGPT composer via CDP Input.insertText (trusted).
 * Prefer the requested slot, else the iframe whose composer is focused.
 */
export async function insertTextViaDebugger(
  tabId: number,
  text: string,
  options?: { preferSlot?: ChatGptFrameSlot; chunkSize?: number }
): Promise<{ ok: boolean; error?: string; chars?: number }> {
  if (!text) return { ok: false, error: "Empty text" };
  const chunkSize = options?.chunkSize ?? 800;
  await attachChatGptDebugger(tabId);
  await pulseChatGptDebugger(tabId);

  const sessions = await listIframeSessionIds(tabId);
  if (sessions.length === 0) {
    return { ok: false, error: "No ChatGPT iframe debugger sessions attached" };
  }

  let targetSession = await resolveSessionForSlot(tabId, options?.preferSlot);
  if (!targetSession) {
    return { ok: false, error: "Could not focus ChatGPT composer in any iframe" };
  }

  // Ensure composer focused in the chosen session.
  await focusComposerInSession(tabId, targetSession);
  await sleep(80);

  // Select-all + delete so we replace any leftover composer text.
  try {
    await sendCommand(debuggee(tabId, targetSession), "Input.dispatchKeyEvent", {
      type: "keyDown",
      modifiers: 2, // Ctrl
      key: "a",
      code: "KeyA",
      windowsVirtualKeyCode: 65,
    });
    await sendCommand(debuggee(tabId, targetSession), "Input.dispatchKeyEvent", {
      type: "keyUp",
      modifiers: 2,
      key: "a",
      code: "KeyA",
      windowsVirtualKeyCode: 65,
    });
    await sleep(40);
    await sendCommand(debuggee(tabId, targetSession), "Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Backspace",
      code: "Backspace",
      windowsVirtualKeyCode: 8,
    });
    await sendCommand(debuggee(tabId, targetSession), "Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Backspace",
      code: "Backspace",
      windowsVirtualKeyCode: 8,
    });
    await sleep(40);
  } catch {
    // continue — insert may still work on empty composer
  }

  for (let i = 0; i < text.length; i += chunkSize) {
    const chunk = text.slice(i, i + chunkSize);
    await sendCommand(debuggee(tabId, targetSession), "Input.insertText", { text: chunk });
    if (i + chunkSize < text.length) await sleep(8);
  }

  // Verify via CDP that composer has text.
  try {
    const result = await sendCommand(debuggee(tabId, targetSession), "Runtime.evaluate", {
      expression: `(() => {
        const el =
          document.querySelector('form[data-type="unified-composer"] #prompt-textarea') ||
          document.querySelector("#prompt-textarea");
        const t = (el?.innerText || el?.textContent || "").trim();
        return t.length;
      })()`,
      returnByValue: true,
    });
    const len = Number((result as { result?: { value?: number } }).result?.value || 0);
    if (len < Math.min(40, text.trim().length)) {
      return {
        ok: false,
        error: `CDP insert did not stick (composerLen=${len}, expected~${text.length})`,
        chars: len,
      };
    }
  } catch {
    // ignore verify errors — content script will re-check
  }

  return { ok: true, chars: text.length };
}
