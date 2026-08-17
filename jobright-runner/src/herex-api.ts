import { config } from "./config.js";

export type HerexProfile = {
  _id: string;
  roles?: string[];
  useForJobSave?: boolean;
  profile?: {
    info?: {
      name?: string;
      email?: string;
    };
  };
};

/** Optional NextAuth cookie from the extension (preferred over runner secret alone). */
let activeHerexCookie = "";

export function setHerexSessionCookie(cookie: string): void {
  activeHerexCookie = (cookie || "").trim();
}

export function clearHerexSessionCookie(): void {
  activeHerexCookie = "";
}

/** @deprecated Use setHerexSessionCookie */
export const setMindungSessionCookie = setHerexSessionCookie;
/** @deprecated Use clearHerexSessionCookie */
export const clearMindungSessionCookie = clearHerexSessionCookie;

function runnerHeaders(): HeadersInit {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Runner-Secret": config.runnerSecret,
    "X-Runner-User-Email": config.herexUserEmail,
  };
  if (activeHerexCookie) {
    headers.Cookie = activeHerexCookie;
  }
  return headers;
}

export async function fetchProfiles(): Promise<HerexProfile[]> {
  const res = await fetch(`${config.herexBaseUrl}/api/profiles`, {
    headers: runnerHeaders(),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Failed to load profiles (${res.status}): ${text}`);
  }
  const data = (await res.json()) as HerexProfile[] | { error?: string };
  if (!Array.isArray(data)) {
    throw new Error((data as { error?: string }).error || "Invalid profiles response");
  }
  return data.map((p) => ({
    ...p,
    _id: typeof p._id === "string" ? p._id : String((p as { _id: { $oid?: string } })._id),
  }));
}

export async function storeJob(params: {
  profileId: string;
  company: string;
  title: string;
  jd: string;
  link: string;
  salary?: string;
  duplicateNever?: boolean;
  duplicateGraceMonths?: number;
}): Promise<{
  ok: boolean;
  status: number;
  skipped?: boolean;
  duplicate?: boolean;
  reason?: string;
  error?: string;
  savedCount?: number;
}> {
  const res = await fetch(`${config.herexBaseUrl}/api/extension/store`, {
    method: "POST",
    headers: runnerHeaders(),
    body: JSON.stringify({
      company: params.company,
      title: params.title,
      jd: params.jd,
      link: params.link,
      salary: params.salary || "",
      about: "",
      profileId: params.profileId,
      matchProfiles: true,
      skipGoogleSheet: true,
      duplicateNever: params.duplicateNever === true,
      duplicateGraceMonths: params.duplicateGraceMonths,
    }),
  });

  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    // ignore
  }

  return {
    ok: res.ok && body.ok === true,
    status: res.status,
    skipped: body.skipped === true,
    duplicate: body.duplicate === true || res.status === 409,
    reason: typeof body.reason === "string" ? body.reason : undefined,
    error:
      typeof body.error === "string"
        ? body.error
        : res.status === 401
          ? "Unauthorized (HereX auth — restart Next.js after setting JOBRIGHT_RUNNER_SECRET, or stay logged in)"
          : undefined,
    savedCount: typeof body.savedCount === "number" ? body.savedCount : undefined,
  };
}
