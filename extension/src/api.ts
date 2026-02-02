const BASE_URL_KEY = "resumeAppBaseUrl";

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

async function getSessionCookie(): Promise<string> {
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

export async function fetchWithAuth(
  path: string,
  options: RequestInit = {}
): Promise<Response> {
  const baseUrl = await getBaseUrl();
  const cookie = await getSessionCookie();
  const url = path.startsWith("http") ? path : `${baseUrl.replace(/\/$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
  const headers = new Headers(options.headers);
  if (cookie) headers.set("Cookie", cookie);
  return fetch(url, { ...options, headers, credentials: "include" });
}

export async function checkAuth(): Promise<boolean> {
  const res = await fetchWithAuth("/api/profiles");
  return res.ok;
}
