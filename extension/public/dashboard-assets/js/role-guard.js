import { getHerexBaseUrl } from "./api-client.js";

async function sessionCookie(baseUrl) {
  const origin = new URL(baseUrl).origin;
  const cookies = await chrome.cookies.getAll({ url: origin });
  const sessionCookieValue = cookies.find(
    (c) =>
      c.name === "next-auth.session-token" ||
      c.name === "__Secure-next-auth.session-token"
  );
  return sessionCookieValue ? `${sessionCookieValue.name}=${sessionCookieValue.value}` : "";
}

async function guardDashboard() {
  try {
    const base = await getHerexBaseUrl();
    const headers = new Headers();
    const cookie = await sessionCookie(base);
    if (cookie) headers.set("Cookie", cookie);
    const stored = await chrome.storage.local.get("herexExtensionSessionToken");
    if (typeof stored.herexExtensionSessionToken === "string" && stored.herexExtensionSessionToken) {
      headers.set("Authorization", `Bearer ${stored.herexExtensionSessionToken}`);
    }
    const res = await fetch(`${base}/api/extension/me`, {
      headers,
      credentials: "include",
    });
    if (!res.ok) return;
    const data = await res.json().catch(() => ({}));
    if (data?.role === "bidder") {
      document.body.innerHTML =
        '<p style="font:14px system-ui;padding:24px">Bidder accounts use the HereX Bidder extension side panel.</p>';
    }
  } catch {
    // Dashboard stays available when the session cannot be checked.
  }
}

void guardDashboard();
