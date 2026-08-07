import { fetchWithAuth } from "./api";

async function readApiJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error(`Empty response from server (HTTP ${res.status})`);
  }
  if (trimmed.startsWith("<!DOCTYPE") || trimmed.startsWith("<html")) {
    throw new Error(
      `Server returned HTML instead of JSON (HTTP ${res.status}). ` +
        "Check Base URL, log in to HereX in this browser, and restart the app server with the latest code."
    );
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(
      `Invalid JSON from server (HTTP ${res.status}): ${trimmed.slice(0, 120)}`
    );
  }
}

export interface QaJob {
  id: string;
  status: "pending" | "processing" | "answered" | "failed" | "timeout";
  profileId: string | null;
  applicationId: string | null;
  questionLabel: string;
  questionKey: string;
  fieldType: string | null;
  prompt: string;
  context: Record<string, unknown> | null;
  answer: string | null;
  rawChatGptResponse: string | null;
  error: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

interface CreateQaJobInput {
  questionLabel: string;
  prompt: string;
  profileId?: string;
  applicationId?: string;
  fieldType?: string;
  context?: Record<string, unknown>;
}

export async function createQaJob(input: CreateQaJobInput): Promise<QaJob> {
  const res = await fetchWithAuth("/api/extension/qa-jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = await readApiJson<{ success?: boolean; job?: QaJob; error?: string }>(res);
  if (!res.ok || !data.success || !data.job) {
    throw new Error(data.error || "Failed to create QA job");
  }
  return data.job;
}

export async function getQaJob(id: string): Promise<QaJob> {
  const res = await fetchWithAuth(`/api/extension/qa-jobs/${encodeURIComponent(id)}`);
  const data = await readApiJson<{ success?: boolean; job?: QaJob; error?: string }>(res);
  if (!res.ok || !data.success || !data.job) {
    throw new Error(data.error || "Failed to fetch QA job");
  }
  return data.job;
}

export async function fetchNextQaJob(): Promise<{ job: QaJob | null; remaining: number }> {
  const res = await fetchWithAuth("/api/extension/qa-jobs/next");
  const data = await readApiJson<{
    success?: boolean;
    job?: QaJob | null;
    remaining?: number;
    error?: string;
  }>(res);
  if (!res.ok || !data.success) {
    throw new Error(data.error || "Failed to fetch next QA job");
  }
  return {
    job: data.job ?? null,
    remaining: data.remaining ?? 0,
  };
}

export async function submitQaAnswer(
  id: string,
  answer: string,
  rawChatGptResponse?: string
): Promise<QaJob> {
  const res = await fetchWithAuth(`/api/extension/qa-jobs/${encodeURIComponent(id)}/answer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ answer, rawChatGptResponse }),
  });
  const data = await readApiJson<{ success?: boolean; job?: QaJob; error?: string }>(res);
  if (!res.ok || !data.success || !data.job) {
    throw new Error(data.error || "Failed to submit QA answer");
  }
  return data.job;
}

export async function failQaJob(id: string, error: string): Promise<void> {
  await fetchWithAuth(`/api/extension/qa-jobs/${encodeURIComponent(id)}/fail`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ error }),
  });
}

export async function waitForQaAnswer(
  id: string,
  options?: { timeoutMs?: number; intervalMs?: number }
): Promise<QaJob> {
  const timeoutMs = options?.timeoutMs ?? 180000;
  const intervalMs = options?.intervalMs ?? 1500;
  const started = Date.now();

  while (Date.now() - started < timeoutMs) {
    const job = await getQaJob(id);
    if (job.status === "answered" && job.answer) {
      return job;
    }
    if (job.status === "failed" || job.status === "timeout") {
      throw new Error(job.error || "QA job failed");
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw new Error("Timed out waiting for ChatGPT answer");
}

export {
  buildBatchQuestionsJsonPrompt,
  buildPaylocityBatchQuestionsJsonPrompt,
  buildSingleQuestionJsonPrompt,
  parseBatchQaJsonResponse,
  parseSingleQaJsonResponse,
  paylocityGptPromptLabel,
} from "./chatgpt-parse";

export { buildSingleQuestionJsonPrompt as buildApplicationQuestionPrompt } from "./chatgpt-parse";
