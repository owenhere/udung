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

let offscreenReady: Promise<void> | null = null;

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
  let idx = 0;
  while (iframeSessions.has(sessionKey(tabId, idx))) idx += 1;
  iframeSessions.set(sessionKey(tabId, idx), p.sessionId);

  const slot = slotFromTargetUrl(url);
  if (slot) {
    iframeSessionsBySlot.set(slotSessionKey(tabId, slot), p.sessionId);
  }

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
  await sendCommand({ tabId }, "Emulation.setFocusEmulationEnabled", { enabled: true });
  await sendCommand({ tabId }, "Page.setWebLifecycleState", { state: "active" });

  await sendCommand({ tabId }, "Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
    filter: [{ type: "iframe", exclude: false }],
  });

  await sleep(400);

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

async function ensureOffscreenDocument(): Promise<void> {
  if (offscreenReady) return offscreenReady;
  offscreenReady = (async () => {
    const existing = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    });
    if (existing.length > 0) return;
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: [chrome.offscreen.Reason.CLIPBOARD],
      justification: "Copy prompt/JSON once, then paste into ChatGPT composer",
    });
  })().catch((err) => {
    offscreenReady = null;
    throw err;
  });
  return offscreenReady;
}

/** Write the full string to the system clipboard in one shot (offscreen page). */
export async function writeClipboardText(
  text: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    await ensureOffscreenDocument();
    const res = (await chrome.runtime.sendMessage({
      action: "offscreenWriteClipboard",
      text,
    })) as { ok?: boolean; error?: string } | undefined;
    if (!res?.ok) return { ok: false, error: res?.error || "Clipboard write failed" };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function dispatchCtrlKey(
  tabId: number,
  sessionId: string,
  key: string,
  code: string,
  windowsVirtualKeyCode: number
): Promise<void> {
  await sendCommand(debuggee(tabId, sessionId), "Input.dispatchKeyEvent", {
    type: "keyDown",
    modifiers: 2,
    key,
    code,
    windowsVirtualKeyCode,
  });
  await sendCommand(debuggee(tabId, sessionId), "Input.dispatchKeyEvent", {
    type: "keyUp",
    modifiers: 2,
    key,
    code,
    windowsVirtualKeyCode,
  });
}

async function clearComposer(tabId: number, sessionId: string): Promise<void> {
  try {
    await dispatchCtrlKey(tabId, sessionId, "a", "KeyA", 65);
    await sleep(40);
    await sendCommand(debuggee(tabId, sessionId), "Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Backspace",
      code: "Backspace",
      windowsVirtualKeyCode: 8,
    });
    await sendCommand(debuggee(tabId, sessionId), "Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Backspace",
      code: "Backspace",
      windowsVirtualKeyCode: 8,
    });
    await sleep(40);
  } catch {
    // ignore
  }
}

async function pasteOnceViaCtrlV(tabId: number, sessionId: string): Promise<void> {
  await sendCommand(debuggee(tabId, sessionId), "Input.dispatchKeyEvent", {
    type: "keyDown",
    modifiers: 2,
    key: "v",
    code: "KeyV",
    windowsVirtualKeyCode: 86,
  });
  await sendCommand(debuggee(tabId, sessionId), "Input.dispatchKeyEvent", {
    type: "keyUp",
    modifiers: 2,
    key: "v",
    code: "KeyV",
    windowsVirtualKeyCode: 86,
  });
}

async function pasteOnceViaClipboardEvent(
  tabId: number,
  sessionId: string,
  text: string
): Promise<boolean> {
  // One-shot synthetic paste with the full payload (no chunking).
  const result = await sendCommand(debuggee(tabId, sessionId), "Runtime.evaluate", {
    expression: `(() => {
      const el =
        document.querySelector('form[data-type="unified-composer"] #prompt-textarea') ||
        document.querySelector("#prompt-textarea") ||
        document.querySelector('.ProseMirror[contenteditable="true"]');
      if (!el) return { ok: false, reason: "no-composer" };
      el.focus();
      const text = ${JSON.stringify(text)};
      const dt = new DataTransfer();
      dt.setData("text/plain", text);
      const ev = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt });
      el.dispatchEvent(ev);
      const len = (el.innerText || el.textContent || "").trim().length;
      return { ok: len >= Math.min(40, text.trim().length), len };
    })()`,
    returnByValue: true,
    awaitPromise: false,
  });
  const value = (result as { result?: { value?: { ok?: boolean; len?: number } } }).result
    ?.value;
  return Boolean(value?.ok);
}

async function readComposerLength(tabId: number, sessionId: string): Promise<number> {
  try {
    const result = await sendCommand(debuggee(tabId, sessionId), "Runtime.evaluate", {
      expression: `(() => {
        const el =
          document.querySelector('form[data-type="unified-composer"] #prompt-textarea') ||
          document.querySelector("#prompt-textarea");
        return (el?.innerText || el?.textContent || "").trim().length;
      })()`,
      returnByValue: true,
    });
    return Number((result as { result?: { value?: number } }).result?.value || 0);
  } catch {
    return 0;
  }
}

/**
 * Copy the full text once, then paste once into the ChatGPT composer (no chunk typing).
 * Used for both the initial master prompt and job JSON.
 */
export async function insertTextViaDebugger(
  tabId: number,
  text: string,
  options?: { preferSlot?: ChatGptFrameSlot }
): Promise<{ ok: boolean; error?: string; chars?: number }> {
  if (!text) return { ok: false, error: "Empty text" };
  await attachChatGptDebugger(tabId);
  await pulseChatGptDebugger(tabId);

  const sessions = await listIframeSessionIds(tabId);
  if (sessions.length === 0) {
    return { ok: false, error: "No ChatGPT iframe debugger sessions attached" };
  }

  const targetSession = await resolveSessionForSlot(tabId, options?.preferSlot);
  if (!targetSession) {
    return { ok: false, error: "Could not focus ChatGPT composer in any iframe" };
  }

  await focusComposerInSession(tabId, targetSession);
  await sleep(100);
  await clearComposer(tabId, targetSession);

  const need = Math.min(40, text.trim().length);

  // 1) System clipboard copy (full text) + one Ctrl+V paste
  const clip = await writeClipboardText(text);
  if (clip.ok) {
    await focusComposerInSession(tabId, targetSession);
    await sleep(60);
    await pasteOnceViaCtrlV(tabId, targetSession);
    await sleep(250);
    let len = await readComposerLength(tabId, targetSession);
    if (len >= need) return { ok: true, chars: text.length };

    // Retry paste once more after a short wait (ChatGPT sometimes ignores the first paste).
    await focusComposerInSession(tabId, targetSession);
    await pasteOnceViaCtrlV(tabId, targetSession);
    await sleep(350);
    len = await readComposerLength(tabId, targetSession);
    if (len >= need) return { ok: true, chars: text.length };
  }

  // 2) One-shot in-page ClipboardEvent with the full payload
  await clearComposer(tabId, targetSession);
  if (await pasteOnceViaClipboardEvent(tabId, targetSession, text)) {
    return { ok: true, chars: text.length };
  }

  // 3) Last resort: one Input.insertText call with the entire string (still not chunked)
  await clearComposer(tabId, targetSession);
  await focusComposerInSession(tabId, targetSession);
  await sendCommand(debuggee(tabId, targetSession), "Input.insertText", { text });
  await sleep(200);
  const len = await readComposerLength(tabId, targetSession);
  if (len >= need) return { ok: true, chars: text.length };

  return {
    ok: false,
    error: `Paste-at-once failed (composerLen=${len}, expected~${text.length}${
      clip.ok ? "" : `; clipboard: ${clip.error || "failed"}`
    })`,
    chars: len,
  };
}
