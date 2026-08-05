import { promises as fs } from "fs";
import path from "path";
import { config } from "./config.js";

export type StoredCookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires?: number;
  size?: number;
  httpOnly?: boolean;
  secure?: boolean;
  session?: boolean;
  sameSite?: "Strict" | "Lax" | "None";
};

export type StoredSession = {
  profileId: string;
  profileName: string;
  savedAt: string;
  cookies: StoredCookie[];
};

export function normalizeProfileId(id: string): string {
  return String(id || "").trim();
}

function sessionPath(profileId: string): string {
  const safe = normalizeProfileId(profileId).replace(/[^a-zA-Z0-9_-]/g, "_");
  return path.join(config.sessionsDir, `${safe}.json`);
}

export async function ensureSessionsDir(): Promise<void> {
  await fs.mkdir(config.sessionsDir, { recursive: true });
}

export async function saveSession(session: StoredSession): Promise<void> {
  await ensureSessionsDir();
  const normalized: StoredSession = {
    ...session,
    profileId: normalizeProfileId(session.profileId),
  };
  await fs.writeFile(sessionPath(normalized.profileId), JSON.stringify(normalized, null, 2), "utf8");
}

export async function loadSession(profileId: string): Promise<StoredSession | null> {
  try {
    const raw = await fs.readFile(sessionPath(profileId), "utf8");
    const data = JSON.parse(raw) as StoredSession;
    if (!data?.cookies || !Array.isArray(data.cookies)) return null;
    return data;
  } catch {
    return null;
  }
}

export async function deleteSession(profileId: string): Promise<boolean> {
  try {
    await fs.unlink(sessionPath(profileId));
    return true;
  } catch {
    return false;
  }
}

export async function listSessionMeta(): Promise<
  { profileId: string; profileName: string; savedAt: string; cookieCount: number }[]
> {
  await ensureSessionsDir();
  const files = await fs.readdir(config.sessionsDir);
  const out: { profileId: string; profileName: string; savedAt: string; cookieCount: number }[] =
    [];
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    try {
      const raw = await fs.readFile(path.join(config.sessionsDir, file), "utf8");
      const data = JSON.parse(raw) as StoredSession;
      out.push({
        profileId: normalizeProfileId(data.profileId),
        profileName: data.profileName || data.profileId,
        savedAt: data.savedAt,
        cookieCount: Array.isArray(data.cookies) ? data.cookies.length : 0,
      });
    } catch {
      // skip
    }
  }
  return out;
}
