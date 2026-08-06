const BASE_URL_KEY = "resumeAppBaseUrl";
const DEFAULT_BASE = "http://localhost:3000";

let cachedBase = null;

export async function getHerexBaseUrl() {
  if (cachedBase) return cachedBase;
  try {
    const stored = await chrome.storage.local.get(BASE_URL_KEY);
    cachedBase = String(stored[BASE_URL_KEY] || DEFAULT_BASE).replace(/\/$/, "");
  } catch {
    cachedBase = DEFAULT_BASE;
  }
  return cachedBase;
}

export async function setHerexBaseUrl(url) {
  cachedBase = String(url || DEFAULT_BASE).replace(/\/$/, "");
  await chrome.storage.local.set({ [BASE_URL_KEY]: cachedBase });
  return cachedBase;
}

/** @deprecated Use getHerexBaseUrl */
export const getMindungBaseUrl = getHerexBaseUrl;
/** @deprecated Use setHerexBaseUrl */
export const setMindungBaseUrl = setHerexBaseUrl;

async function getSessionCookie() {
  const baseUrl = await getHerexBaseUrl();
  const origin = new URL(baseUrl).origin;
  const cookies = await chrome.cookies.getAll({ url: origin });
  const sessionCookie = cookies.find(
    (c) =>
      c.name === "next-auth.session-token" ||
      c.name === "__Secure-next-auth.session-token"
  );
  return sessionCookie ? `${sessionCookie.name}=${sessionCookie.value}` : "";
}

/** Call HereX (Next.js) APIs with the user's session cookie. */
export async function herexApi(path, opts = {}) {
  const base = await getHerexBaseUrl();
  const url = path.startsWith("http") ? path : `${base}${path.startsWith("/") ? path : `/${path}`}`;
  const cookie = await getSessionCookie();
  const headers = new Headers(opts.headers || {});
  if (!headers.has("Content-Type") && opts.body) {
    headers.set("Content-Type", "application/json");
  }
  if (cookie) headers.set("Cookie", cookie);

  let res;
  try {
    res = await fetch(url, { ...opts, headers, credentials: "include" });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Cannot reach HereX at ${base}. Start the Next.js app. (${msg})`);
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || data.message || res.statusText || `HTTP ${res.status}`);
  }
  return data;
}

/** @deprecated Use herexApi */
export const mindungApi = herexApi;

/** @deprecated Use herexApi — kept so older imports keep working during cutover. */
export async function api(path, opts = {}) {
  return herexApi(path, opts);
}

/** Call the extension service worker. */
export function bg(action, payload = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ action, ...payload }, (response) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      if (response?.ok === false) {
        reject(new Error(response.error || `${action} failed`));
        return;
      }
      resolve(response || { ok: true });
    });
  });
}

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function showFlash(type, msg) {
  const err = document.getElementById("flash-error");
  const ok = document.getElementById("flash-ok");
  if (!err || !ok) return;
  if (!msg) {
    err.hidden = true;
    ok.hidden = true;
    return;
  }
  if (type === "ok") {
    ok.hidden = false;
    ok.textContent = msg;
    err.hidden = true;
  } else {
    err.hidden = false;
    err.textContent = msg;
    ok.hidden = true;
  }
}

export function getChatGptFramesUrl() {
  return `${chrome.runtime.getURL("dashboard.html")}#/resume`;
}

export function getChatGptFramesBaseUrl() {
  return chrome.runtime.getURL("dashboard.html");
}

export async function openChatGptFrames() {
  const base = getChatGptFramesBaseUrl();
  const legacy = chrome.runtime.getURL("chatgpt.html");
  const existing = await chrome.tabs.query({ url: [`${base}*`, `${legacy}*`] });
  if (existing[0]?.id != null) {
    await chrome.tabs.update(existing[0].id, { active: true, url: getChatGptFramesUrl() });
    if (existing[0].windowId != null) {
      await chrome.windows.update(existing[0].windowId, { focused: true });
    }
    return existing[0];
  }
  return chrome.tabs.create({ url: getChatGptFramesUrl(), active: true });
}

/** Dashboard (or legacy chatgpt.html) tab that hosts Session A/B iframes. */
export async function chatGptFramesReady() {
  const base = getChatGptFramesBaseUrl();
  const legacy = chrome.runtime.getURL("chatgpt.html");
  const tabs = await chrome.tabs.query({ url: [`${base}*`, `${legacy}*`] });
  return tabs.length > 0;
}

/** @deprecated Use chatGptFramesReady */
export async function chatGptFramesTabOpen() {
  return chatGptFramesReady();
}
