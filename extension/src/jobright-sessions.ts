/**
 * Per-Mindung-profile JobRight cookie jars (Connect → Save session → swap before bulk save).
 */

const STORAGE_KEY = "jobRightSessions";
const JR_ORIGIN = "https://jobright.ai";
const JR_RECOMMEND = "https://jobright.ai/jobs/recommend";

export type StoredCookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: chrome.cookies.SameSiteStatus;
  expirationDate?: number;
};

export type JobRightSession = {
  profileId: string;
  profileName: string;
  savedAt: string;
  cookies: StoredCookie[];
};

export type JobRightSessionSummary = {
  profileId: string;
  profileName: string;
  savedAt: string;
  cookieCount: number;
};

type SessionsMap = Record<string, JobRightSession>;

function cookieUrl(c: { domain: string; path: string; secure: boolean }): string {
  const host = c.domain.startsWith(".") ? c.domain.slice(1) : c.domain;
  const protocol = c.secure ? "https://" : "http://";
  const path = c.path || "/";
  return `${protocol}${host}${path.startsWith("/") ? path : `/${path}`}`;
}

async function readMap(): Promise<SessionsMap> {
  const data = await chrome.storage.local.get(STORAGE_KEY);
  const raw = data[STORAGE_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw as SessionsMap;
}

async function writeMap(map: SessionsMap): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEY]: map });
}

function toStored(c: chrome.cookies.Cookie): StoredCookie {
  const stored: StoredCookie = {
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path || "/",
    secure: Boolean(c.secure),
    httpOnly: Boolean(c.httpOnly),
    sameSite: c.sameSite ?? "unspecified",
  };
  if (typeof c.expirationDate === "number") {
    stored.expirationDate = c.expirationDate;
  }
  return stored;
}

/** List saved sessions (no cookie payloads). */
export async function listJobRightSessions(): Promise<JobRightSessionSummary[]> {
  const map = await readMap();
  return Object.values(map).map((s) => ({
    profileId: s.profileId,
    profileName: s.profileName,
    savedAt: s.savedAt,
    cookieCount: Array.isArray(s.cookies) ? s.cookies.length : 0,
  }));
}

export async function hasJobRightSession(profileId: string): Promise<boolean> {
  const map = await readMap();
  const s = map[profileId];
  return Boolean(s && Array.isArray(s.cookies) && s.cookies.length > 0);
}

export async function getJobRightSession(profileId: string): Promise<JobRightSession | null> {
  const map = await readMap();
  const s = map[profileId];
  if (!s || !Array.isArray(s.cookies) || s.cookies.length === 0) return null;
  return s;
}

/** Open/focus jobright.ai so the user can log into that profile’s account. */
export async function openJobRightForConnect(): Promise<{ tabId: number; url: string }> {
  const existing = await chrome.tabs.query({
    url: ["*://jobright.ai/*", "*://*.jobright.ai/*"],
  });
  const tab = existing[0];
  if (tab?.id != null) {
    await chrome.tabs.update(tab.id, { active: true, url: JR_RECOMMEND });
    if (tab.windowId != null) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    return { tabId: tab.id, url: JR_RECOMMEND };
  }
  const created = await chrome.tabs.create({ url: JR_RECOMMEND, active: true });
  if (created.id == null) throw new Error("Could not open jobright.ai");
  return { tabId: created.id, url: JR_RECOMMEND };
}

/** Capture current jobright.ai cookies for this Mindung profile. */
export async function saveJobRightSession(
  profileId: string,
  profileName: string
): Promise<JobRightSessionSummary> {
  const id = profileId.trim();
  if (!id) throw new Error("profileId required");

  const cookies = await chrome.cookies.getAll({ domain: "jobright.ai" });
  if (cookies.length === 0) {
    throw new Error(
      "No jobright.ai cookies found. Open jobright.ai, log in to this profile’s account, then Save session."
    );
  }

  const session: JobRightSession = {
    profileId: id,
    profileName: profileName.trim() || id,
    savedAt: new Date().toISOString(),
    cookies: cookies.map(toStored),
  };

  const map = await readMap();
  map[id] = session;
  await writeMap(map);

  return {
    profileId: session.profileId,
    profileName: session.profileName,
    savedAt: session.savedAt,
    cookieCount: session.cookies.length,
  };
}

export async function forgetJobRightSession(profileId: string): Promise<void> {
  const id = profileId.trim();
  if (!id) return;
  const map = await readMap();
  if (!(id in map)) return;
  delete map[id];
  await writeMap(map);
}

/** Remove all jobright.ai cookies from the browser cookie jar. */
export async function clearJobRightCookies(): Promise<void> {
  const cookies = await chrome.cookies.getAll({ domain: "jobright.ai" });
  await Promise.all(
    cookies.map((c) =>
      chrome.cookies.remove({ url: cookieUrl(c), name: c.name }).catch(() => null)
    )
  );
}

/** Clear current JobRight cookies and install the saved jar for this profile. */
export async function applyJobRightSession(profileId: string): Promise<void> {
  const session = await getJobRightSession(profileId);
  if (!session) {
    throw new Error(
      `No JobRight session for this profile. Connect → log in → Save session first.`
    );
  }

  await clearJobRightCookies();

  for (const c of session.cookies) {
    const details: chrome.cookies.SetDetails = {
      url: cookieUrl(c),
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path || "/",
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: c.sameSite,
    };
    if (typeof c.expirationDate === "number") {
      details.expirationDate = c.expirationDate;
    }
    try {
      await chrome.cookies.set(details);
    } catch {
      // Retry without domain (host-only) if domain form is rejected.
      try {
        const { domain: _d, ...rest } = details;
        await chrome.cookies.set({ ...rest, url: `${JR_ORIGIN}${c.path || "/"}` });
      } catch {
        // skip individual cookie failures
      }
    }
  }
}

/** Apply session cookies and reload/open JobRight recommend so the feed matches the account. */
export async function prepareJobRightTabForProfile(profileId: string): Promise<void> {
  await applyJobRightSession(profileId);

  const tabs = await chrome.tabs.query({
    url: ["*://jobright.ai/*", "*://*.jobright.ai/*"],
  });
  if (tabs.length === 0) {
    await chrome.tabs.create({ url: JR_RECOMMEND, active: false });
    await new Promise((r) => setTimeout(r, 2500));
    return;
  }

  for (const tab of tabs) {
    if (tab.id == null) continue;
    await chrome.tabs.update(tab.id, { url: JR_RECOMMEND });
  }
  await new Promise((r) => setTimeout(r, 2500));
}
