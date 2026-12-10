const BASE_URL_KEY = "resumeAppBaseUrl";
const EXTENSION_ROLE_KEY = "extensionRole";
const SESSION_TOKEN_KEY = "herexExtensionSessionToken";

export type ExtensionRole = "bid" | "chatgpt_worker";

export function getBaseUrl(): Promise<string> {
  return new Promise((resolve) => {
    chrome.storage.local.get([BASE_URL_KEY], (data) => {
      resolve((data[BASE_URL_KEY] as string) || "http://localhost:3000");
    });
  });
}

export function setBaseUrl(url: string): Promise<void> {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [BASE_URL_KEY]: url }, resolve);
  });
}

export function getExtensionRole(): Promise<ExtensionRole> {
  return new Promise((resolve) => {
    chrome.storage.local.get([EXTENSION_ROLE_KEY], (data) => {
      const role = data[EXTENSION_ROLE_KEY];
      resolve(role === "chatgpt_worker" ? "chatgpt_worker" : "bid");
    });
  });
}

export function setExtensionRole(role: ExtensionRole): Promise<void> {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [EXTENSION_ROLE_KEY]: role }, resolve);
  });
}

function getStoredSessionToken(): Promise<string> {
  return new Promise((resolve) => {
    chrome.storage.local.get([SESSION_TOKEN_KEY], (data) => {
      resolve(typeof data[SESSION_TOKEN_KEY] === "string" ? data[SESSION_TOKEN_KEY] : "");
    });
  });
}

function setStoredSessionToken(token: string): Promise<void> {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [SESSION_TOKEN_KEY]: token }, resolve);
  });
}

function clearStoredSessionToken(): Promise<void> {
  return new Promise((resolve) => {
    chrome.storage.local.remove([SESSION_TOKEN_KEY], resolve);
  });
}

async function getSessionCookie(): Promise<string> {
  if (typeof chrome === "undefined" || !chrome.cookies?.getAll) return "";
  const baseUrl = await getBaseUrl();
  const origin = new URL(baseUrl).origin;
  const cookies = await chrome.cookies.getAll({ url: origin });
  const sessionCookie = cookies.find(
    (c) =>
      c.name === "next-auth.session-token" ||
      c.name === "__Secure-next-auth.session-token"
  );
  return sessionCookie ? `${sessionCookie.name}=${sessionCookie.value}` : "";
}

/** HereX NextAuth cookie string for the local JobRight runner to call store APIs. */
export async function getHerexSessionCookieHeader(): Promise<string> {
  return getSessionCookie();
}

/** @deprecated Use getHerexSessionCookieHeader */
export const getMindungSessionCookieHeader = getHerexSessionCookieHeader;

export async function fetchWithAuth(
  path: string,
  options: RequestInit = {}
): Promise<Response> {
  const baseUrl = await getBaseUrl();
  const cookie = await getSessionCookie();
  const token = await getStoredSessionToken();
  const url = path.startsWith("http") ? path : `${baseUrl.replace(/\/$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
  const headers = new Headers(options.headers);
  if (cookie) headers.set("Cookie", cookie);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return fetch(url, { ...options, headers, credentials: "include" });
}

export async function checkAuth(): Promise<boolean> {
  const res = await fetchWithAuth("/api/extension/me");
  if (res.ok) return true;
  const fallback = await fetchWithAuth("/api/profiles");
  return fallback.ok;
}

export type ExtensionSessionUser = {
  id: string;
  email: string;
  username: string;
  role: string;
  isAdmin: boolean;
  accessibleProfiles: string[];
};

export async function fetchExtensionMe(): Promise<ExtensionSessionUser | null> {
  const res = await fetchWithAuth("/api/extension/me");
  if (!res.ok) return null;
  const data = (await res.json()) as ExtensionSessionUser;
  if (!data || typeof data.role !== "string") return null;
  return data;
}

async function setSessionCookie(
  baseUrl: string,
  cookieName: string,
  sessionToken: string
): Promise<void> {
  const origin = new URL(baseUrl).origin;
  const secure = origin.startsWith("https://");
  await chrome.cookies.set({
    url: origin,
    name: cookieName,
    value: sessionToken,
    path: "/",
    secure,
    httpOnly: true,
    sameSite: secure ? "no_restriction" : "lax",
  });
  // Also set the other common name in case protocol detection differs.
  const alt =
    cookieName === "next-auth.session-token"
      ? "__Secure-next-auth.session-token"
      : "next-auth.session-token";
  try {
    await chrome.cookies.set({
      url: origin,
      name: alt,
      value: sessionToken,
      path: "/",
      secure: alt.startsWith("__Secure"),
      httpOnly: true,
      sameSite: alt.startsWith("__Secure") ? "no_restriction" : "lax",
    });
  } catch {
    // ignore alt cookie failures
  }
}

export async function loginWithCredentials(
  email: string,
  password: string
): Promise<ExtensionSessionUser> {
  const baseUrl = await getBaseUrl();
  const url = `${baseUrl.replace(/\/$/, "")}/api/extension/login`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ email: email.trim(), password }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    cookieName?: string;
    sessionToken?: string;
    user?: ExtensionSessionUser;
  };
  if (!res.ok) {
    throw new Error(data.error || "Login failed");
  }
  if (data.sessionToken) {
    await setStoredSessionToken(data.sessionToken);
  }
  if (data.cookieName && data.sessionToken) {
    await setSessionCookie(baseUrl, data.cookieName, data.sessionToken);
  }
  const me = await fetchExtensionMe();
  if (me) return me;
  if (data.user) {
    return {
      ...data.user,
      accessibleProfiles: data.user.accessibleProfiles ?? [],
    };
  }
  throw new Error("Logged in, but session could not be verified");
}

export async function logoutExtension(): Promise<void> {
  await clearStoredSessionToken();
  const baseUrl = await getBaseUrl();
  const origin = new URL(baseUrl).origin;
  const cookies = await chrome.cookies.getAll({ url: origin });
  await Promise.all(
    cookies
      .filter(
        (c) =>
          c.name === "next-auth.session-token" ||
          c.name === "__Secure-next-auth.session-token"
      )
      .map((c) => chrome.cookies.remove({ url: origin, name: c.name }))
  );
}
