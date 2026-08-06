/**
 * Client for the local Puppeteer JobRight runner (http://localhost:3847).
 * Separate Chrome per Connect; parallel BrowserContexts on Start.
 */

const RUNNER_URL_KEY = "jobRightRunnerUrl";
const DEFAULT_RUNNER_URL = "http://localhost:3847";

export async function getJobRightRunnerUrl(): Promise<string> {
  const data = await chrome.storage.local.get(RUNNER_URL_KEY);
  const raw = typeof data[RUNNER_URL_KEY] === "string" ? data[RUNNER_URL_KEY].trim() : "";
  return (raw || DEFAULT_RUNNER_URL).replace(/\/$/, "");
}

export async function setJobRightRunnerUrl(url: string): Promise<string> {
  const cleaned = String(url || DEFAULT_RUNNER_URL).replace(/\/$/, "");
  await chrome.storage.local.set({ [RUNNER_URL_KEY]: cleaned });
  return cleaned;
}

export async function runnerFetch<T = Record<string, unknown>>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const base = await getJobRightRunnerUrl();
  const url = `${base}${path.startsWith("/") ? path : `/${path}`}`;
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init.headers || {}),
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Cannot reach JobRight runner at ${base}. Start it with: cd jobright-runner && npm start (${msg})`
    );
  }

  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(
      (data as { error?: string }).error || `Runner HTTP ${res.status}`
    );
  }
  return data;
}

export async function runnerHealth(): Promise<{
  ok: boolean;
  error?: string;
  herexAuthOk?: boolean;
  herexAuthError?: string;
  /** @deprecated Use herexAuthOk */
  mindungAuthOk?: boolean;
  /** @deprecated Use herexAuthError */
  mindungAuthError?: string;
}> {
  try {
    const data = await runnerFetch<{
      ok?: boolean;
      herexAuthOk?: boolean;
      herexAuthError?: string;
      mindungAuthOk?: boolean;
      mindungAuthError?: string;
      userEmail?: string;
    }>("/api/health");
    const herexAuthOk = data.herexAuthOk === true || data.mindungAuthOk === true;
    const herexAuthError = data.herexAuthError || data.mindungAuthError;
    return {
      ok: true,
      herexAuthOk,
      herexAuthError,
      mindungAuthOk: herexAuthOk,
      mindungAuthError: herexAuthError,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Runner unreachable",
    };
  }
}
