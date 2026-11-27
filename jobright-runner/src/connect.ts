import puppeteer, { type Browser, type Page } from "puppeteer";
import { withChromeExecutable } from "./chrome.js";
import { normalizeProfileId, saveSession, type StoredCookie } from "./sessions.js";

const activeConnects = new Map<
  string,
  { browser: Browser; profileId: string; profileName: string }
>();

const TRACKING_COOKIE_RE =
  /^(_ga|_gid|_gat|_gcl|_fbp|_fbc|_hj|ph_|ajs_|mp_|__utm|AMP_|_clck|_clsk)/i;

function isTrackingCookie(name: string): boolean {
  return TRACKING_COOKIE_RE.test(name);
}

async function pickJobRightPage(browser: Browser): Promise<Page> {
  const pages = await browser.pages();
  const scored = pages
    .map((page) => {
      const url = page.url();
      let score = 0;
      if (/jobright\.ai\/jobs/i.test(url)) score += 100;
      else if (/jobright\.ai/i.test(url)) score += 50;
      else if (url && url !== "about:blank") score += 1;
      return { page, score, url };
    })
    .sort((a, b) => b.score - a.score);

  if (scored[0] && scored[0].score > 0) return scored[0].page;
  return pages[0] || browser.newPage();
}

/** All cookies for jobright.ai via CDP (works even if current tab is Google OAuth). */
async function collectJobRightCookies(browser: Browser): Promise<StoredCookie[]> {
  const page = await pickJobRightPage(browser);
  const client = await page.createCDPSession();
  const result = (await client.send("Network.getAllCookies")) as {
    cookies: Array<{
      name: string;
      value: string;
      domain: string;
      path: string;
      expires: number;
      size: number;
      httpOnly: boolean;
      secure: boolean;
      session: boolean;
      sameSite?: string;
    }>;
  };

  return (result.cookies || [])
    .filter((c) => /(^|\.)jobright\.ai$/i.test(c.domain.replace(/^\./, "")) || /jobright\.ai/i.test(c.domain))
    .map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
      expires: c.expires,
      size: c.size,
      httpOnly: c.httpOnly,
      secure: c.secure,
      session: c.session,
      sameSite:
        c.sameSite === "Strict" || c.sameSite === "Lax" || c.sameSite === "None"
          ? c.sameSite
          : undefined,
    }));
}

function cookiesLookAuthed(cookies: StoredCookie[]): boolean {
  const meaningful = cookies.filter((c) => !isTrackingCookie(c.name) && c.value);
  if (meaningful.length === 0) return false;
  const names = meaningful.map((c) => c.name.toLowerCase());
  if (names.some((n) => /token|session|auth|user|jwt|access|refresh|sid|login|uid|account/.test(n))) {
    return true;
  }
  // JobRight often sets several app cookies after login even without those names.
  return meaningful.length >= 2;
}

async function pageLooksLoggedIn(page: Page): Promise<boolean> {
  const url = page.url();
  if (/jobright\.ai\/jobs/i.test(url)) return true;

  try {
    await Promise.race([
      page.goto("https://jobright.ai/jobs/recommend", {
        waitUntil: "domcontentloaded",
        timeout: 20000,
      }),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("goto timeout")), 22000)
      ),
    ]);
  } catch {
    // Fall through — cookies may still be enough.
  }

  await new Promise((r) => setTimeout(r, 1500));

  try {
    return await page.evaluate(() => {
      const path = location.pathname || "";
      const text = document.body?.innerText || "";
      if (/\/jobs\//i.test(path)) return true;
      if (document.querySelectorAll("a[href*='/jobs/info/']").length > 0) return true;
      if (/Welcome back to Jobright/i.test(text)) return false;
      return false;
    });
  } catch {
    return false;
  }
}

export async function startJobRightConnect(params: {
  profileId: string;
  profileName: string;
}): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const profileId = normalizeProfileId(params.profileId);
  const existing = activeConnects.get(profileId);
  if (existing) {
    return { ok: false, error: "Connect already in progress for this profile." };
  }

  try {
    const browser = await puppeteer.launch(
      withChromeExecutable({
        headless: false,
        defaultViewport: { width: 1280, height: 900 },
        args: ["--disable-blink-features=AutomationControlled"],
      })
    );
    activeConnects.set(profileId, {
      browser,
      profileId,
      profileName: params.profileName,
    });

    const page = await browser.newPage();
    await page.goto("https://jobright.ai/", {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });
    await new Promise((r) => setTimeout(r, 1500));
    try {
      const opened = await page.evaluate(() => {
        const modalVisible = Boolean(
          document.body.innerText.includes("Welcome back to Jobright") ||
            document.querySelector('input[placeholder*="Email" i], input[type="email"]')
        );
        if (modalVisible) return true;
        const candidates = Array.from(document.querySelectorAll("button, a, span, div"));
        const signIn = candidates.find((el) => {
          const t = (el.textContent || "").trim().toUpperCase();
          return t === "SIGN IN" || t === "SIGNIN";
        }) as HTMLElement | undefined;
        if (signIn) {
          signIn.click();
          return true;
        }
        return false;
      });
      if (opened) await new Promise((r) => setTimeout(r, 800));
    } catch {
      // User can click SIGN IN manually.
    }

    browser.on("disconnected", () => {
      activeConnects.delete(profileId);
    });

    return {
      ok: true,
      message:
        "Browser opened on JobRight homepage. Sign in (modal / Google / Apple), wait until you see jobs, then click Save session.",
    };
  } catch (err) {
    activeConnects.delete(profileId);
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to open browser",
    };
  }
}

export async function finishJobRightConnect(params: {
  profileId: string;
  profileName: string;
}): Promise<{ ok: true; cookieCount: number } | { ok: false; error: string }> {
  const profileId = normalizeProfileId(params.profileId);
  const active = activeConnects.get(profileId);
  if (!active) {
    return {
      ok: false,
      error: "No connect browser open. Click Connect first, sign in, then Save session.",
    };
  }

  if (!active.browser.connected) {
    activeConnects.delete(profileId);
    return {
      ok: false,
      error: "Connect browser was closed. Click Connect again, sign in, then Save session.",
    };
  }

  try {
    const page = await pickJobRightPage(active.browser);
    const cookies = await collectJobRightCookies(active.browser);
    const pageOk = await pageLooksLoggedIn(page);
    const cookieOk = cookiesLookAuthed(cookies);

    console.log("[connect/save]", {
      profileId,
      pageUrl: page.url(),
      cookieCount: cookies.length,
      meaningful: cookies.filter((c) => !isTrackingCookie(c.name)).map((c) => c.name),
      pageOk,
      cookieOk,
    });

    if (!pageOk && !cookieOk) {
      return {
        ok: false,
        error:
          "Not logged in yet. Finish sign-in in the opened window (you should reach JobRight jobs), then click Save session again.",
      };
    }

    if (cookies.length === 0) {
      return {
        ok: false,
        error: "No jobright.ai cookies found. Stay on JobRight after login, then Save session again.",
      };
    }

    await saveSession({
      profileId,
      profileName: params.profileName || active.profileName,
      savedAt: new Date().toISOString(),
      cookies,
    });

    await active.browser.close().catch(() => {});
    activeConnects.delete(profileId);
    return { ok: true, cookieCount: cookies.length };
  } catch (err) {
    console.error("[connect/save] failed:", err);
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to save session",
    };
  }
}

export async function cancelJobRightConnect(
  profileId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const id = normalizeProfileId(profileId);
  const active = activeConnects.get(id);
  if (!active) return { ok: true };
  await active.browser.close().catch(() => {});
  activeConnects.delete(id);
  return { ok: true };
}

export function isConnectActive(profileId: string): boolean {
  return activeConnects.has(normalizeProfileId(profileId));
}
