import { fetchWithAuth } from "../../api";

export type BidPlatform =
  | "lever"
  | "greenhouse"
  | "ashby"
  | "workday"
  | "rippling"
  | "workable"
  | "pinpoint"
  | "hirebridge"
  | "jobdiva"
  | "applytojob"
  | "gem"
  | "adp"
  | "paycom"
  | "paylocity"
  | "generic";

export interface BidJobProfileInfo {
  name: string;
  title: string;
  location: string;
  email: string;
  phone: string;
  linkedin: string;
}

export interface BidJob {
  filename: string;
  runFolder: string;
  company: string;
  title: string;
  link: string;
  jd: string;
  profileId: string;
  templateId: string;
  profileInfo: BidJobProfileInfo;
  profile: Record<string, unknown> | null;
  summary: string;
  platform: BidPlatform;
  pdfFilename: string | null;
  bidStatus: string;
  bidError?: string;
}

async function readApiJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  const trimmed = text.trim();
  if (!trimmed) throw new Error(`Empty response (HTTP ${res.status})`);
  if (trimmed.startsWith("<!DOCTYPE") || trimmed.startsWith("<html")) {
    throw new Error(`Server returned HTML (HTTP ${res.status}). Check Base URL and login.`);
  }
  return JSON.parse(text) as T;
}

export const BID_JOB_LIMIT_MIN = 1;
export const BID_JOB_LIMIT_MAX = 100;

export function parseBidJobLimit(value: string | number | undefined, fallback = 5): number {
  const n = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(BID_JOB_LIMIT_MIN, Math.min(BID_JOB_LIMIT_MAX, Math.trunc(n)));
}

export async function fetchBidJobs(options?: {
  runFolder?: string;
  limit?: number;
  skipSubmitted?: boolean;
}): Promise<{
  runFolder: string | null;
  jobs: BidJob[];
  remaining: number;
  failedCount: number;
  failedSamples: string[];
  folders?: string[];
  runFolderFallback?: boolean;
  requestedRunFolder?: string | null;
}> {
  const params = new URLSearchParams();
  if (options?.runFolder) params.set("runFolder", options.runFolder);
  params.set("limit", String(parseBidJobLimit(options?.limit, 5)));
  if (options?.skipSubmitted === false) params.set("skipSubmitted", "false");
  const res = await fetchWithAuth(`/api/extension/bid-jobs?${params.toString()}`);
  const data = await readApiJson<{
    success?: boolean;
    runFolder?: string | null;
    jobs?: BidJob[];
    remaining?: number;
    failedCount?: number;
    failedSamples?: string[];
    folders?: string[];
    runFolderFallback?: boolean;
    requestedRunFolder?: string | null;
    error?: string;
  }>(res);
  if (!res.ok || !data.success) {
    throw new Error(data.error || "Failed to load bid jobs");
  }
  const jobs = data.jobs ?? [];
  const failedJobs = jobs.filter((job) => job.bidStatus === "failed");
  const folderLabel = data.runFolder || options?.runFolder || "queue";
  const samplesFromJobs = failedJobs.slice(0, 8).map((job) => {
    const err = job.bidError ? ` — ${job.bidError.slice(0, 80)}` : "";
    return `${job.company} [${folderLabel}]${err}`;
  });
  return {
    runFolder: data.runFolder ?? null,
    jobs,
    remaining: data.remaining ?? 0,
    failedCount:
      typeof data.failedCount === "number" && data.failedCount > 0
        ? data.failedCount
        : failedJobs.length,
    failedSamples:
      Array.isArray(data.failedSamples) && data.failedSamples.length > 0
        ? data.failedSamples
        : samplesFromJobs,
    folders: data.folders,
    runFolderFallback: data.runFolderFallback,
    requestedRunFolder: data.requestedRunFolder,
  };
}

export async function fetchBidJobPdf(
  runFolder: string,
  filename: string,
  company?: string
): Promise<ArrayBuffer> {
  const params = new URLSearchParams({ runFolder });
  if (company) params.set("company", company);
  const res = await fetchWithAuth(
    `/api/extension/bid-jobs/${encodeURIComponent(filename)}/pdf?${params.toString()}`
  );
  if (!res.ok) {
    const data = await readApiJson<{ error?: string }>(res).catch(() => ({ error: "PDF not found" }));
    throw new Error(data.error || "PDF not found");
  }
  return res.arrayBuffer();
}

export async function fetchFailedBidJobs(options?: {
  runFolder?: string;
}): Promise<{ count: number; samples: string[]; runFolder: string | null }> {
  const params = new URLSearchParams();
  if (options?.runFolder) params.set("runFolder", options.runFolder);
  const qs = params.toString();
  const res = await fetchWithAuth(
    `/api/extension/bid-jobs/reset-failed${qs ? `?${qs}` : ""}`
  );
  const data = await readApiJson<{
    success?: boolean;
    count?: number;
    samples?: string[];
    runFolder?: string | null;
    error?: string;
  }>(res);
  if (!res.ok || !data.success) {
    throw new Error(data.error || "Failed to count failed apply jobs");
  }
  return {
    count: typeof data.count === "number" ? data.count : 0,
    samples: Array.isArray(data.samples) ? data.samples : [],
    runFolder: data.runFolder ?? null,
  };
}

export async function resetFailedBidJobsApi(options?: {
  runFolder?: string;
}): Promise<{ resetCount: number; files: string[] }> {
  const res = await fetchWithAuth("/api/extension/bid-jobs/reset-failed", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ runFolder: options?.runFolder || undefined }),
  });
  const data = await readApiJson<{
    success?: boolean;
    resetCount?: number;
    files?: string[];
    error?: string;
  }>(res);
  if (!res.ok || !data.success) {
    throw new Error(data.error || "Failed to reset failed apply jobs");
  }
  return {
    resetCount: typeof data.resetCount === "number" ? data.resetCount : 0,
    files: Array.isArray(data.files) ? data.files : [],
  };
}

export async function updateBidJobStatusApi(
  runFolder: string,
  filename: string,
  status: string,
  error?: string
): Promise<void> {
  const res = await fetchWithAuth(`/api/extension/bid-jobs/${encodeURIComponent(filename)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ runFolder, status, error }),
  });
  const data = await readApiJson<{ success?: boolean; error?: string }>(res);
  if (!res.ok || !data.success) {
    throw new Error(data.error || "Failed to update bid status");
  }
}

export async function deleteBidJobApi(
  runFolder: string,
  filename: string,
  pdfFilename?: string | null
): Promise<{ deletedJson: boolean; deletedPdf: boolean }> {
  const params = new URLSearchParams({ runFolder });
  if (pdfFilename) params.set("pdfFilename", pdfFilename);
  const res = await fetchWithAuth(
    `/api/extension/bid-jobs/${encodeURIComponent(filename)}?${params.toString()}`,
    { method: "DELETE" }
  );
  const data = await readApiJson<{
    success?: boolean;
    deletedJson?: boolean;
    deletedPdf?: boolean;
    error?: string;
  }>(res);
  if (!res.ok || !data.success) {
    throw new Error(data.error || "Failed to delete job files");
  }
  if (!data.deletedJson) {
    throw new Error(data.error || "Job JSON file was not deleted");
  }
  return {
    deletedJson: data.deletedJson === true,
    deletedPdf: data.deletedPdf === true,
  };
}

export async function fetchGreenhouseVerificationCode(
  email: string,
  requestedAfter: string,
  profileId?: string,
  companyName?: string
): Promise<string | null> {
  const res = await fetchWithAuth("/api/extension/greenhouse-verification-code", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email,
      requestedAfter,
      profileId: profileId?.trim() || undefined,
      companyName: companyName?.trim() || undefined,
    }),
  });
  const data = await readApiJson<{
    success?: boolean;
    found?: boolean;
    code?: string;
    error?: string;
  }>(res);
  if (!res.ok || !data.success) {
    throw new Error(data.error || "Failed to fetch Greenhouse verification code");
  }
  return data.found && data.code?.trim() ? data.code.trim() : null;
}

export async function lookupAnswerBank(
  questionLabel: string,
  profileId?: string
): Promise<{ found: boolean; answer: string | null; suggestedCategory: string }> {
  const params = new URLSearchParams({ question: questionLabel });
  if (profileId) params.set("profileId", profileId);
  const res = await fetchWithAuth(`/api/extension/answer-bank?${params.toString()}`);
  const data = await readApiJson<{
    success?: boolean;
    found?: boolean;
    entry?: { answer?: string; suggestedCategory?: string } | null;
    suggestedCategory?: string;
    error?: string;
  }>(res);
  if (!res.ok || !data.success) {
    throw new Error(data.error || "Answer bank lookup failed");
  }
  return {
    found: !!data.found,
    answer: data.entry?.answer ?? null,
    suggestedCategory: data.suggestedCategory ?? "other",
  };
}

export async function saveAnswerBank(
  questionLabel: string,
  answer: string,
  profileId?: string,
  category?: string
): Promise<void> {
  const res = await fetchWithAuth("/api/extension/answer-bank", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ questionLabel, answer, profileId, category }),
  });
  const data = await readApiJson<{ success?: boolean; error?: string }>(res);
  if (!res.ok || !data.success) {
    throw new Error(data.error || "Failed to save answer");
  }
}
