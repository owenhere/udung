import {
  deleteBidJobApi,
  fetchBidJobPdf,
  fetchBidJobs,
  lookupAnswerBank,
  updateBidJobStatusApi,
  type BidJob,
  type BidPlatform,
} from "./bid-api";
import {
  buildBatchQuestionsJsonPrompt,
  createQaJob,
  waitForQaAnswer,
} from "./qa-api";
import {
  isPersonalQuestion,
  profileTextAnswerFromJob,
  profileChoiceIntent,
  personalAnswerIntent,
  matchPersonalAnswerToOptions,
} from "./answer-bank-classify";
import { applyBatchAnswersToFields, findBatchAnswerForLabel, normalizeQuestionKey, parseBatchQaJsonResponse } from "./chatgpt-parse";
import { isConnectionError, sendTabMessage } from "./tab-messaging";

/** Keep in sync with bid-platform.ts STRATEGIES (background SW must not import bid-platform — shared chunk breaks MV3). */
function getBidPlatformStrategy(platform: BidPlatform): {
  fillScope: "required_only" | "all_fields";
  gptScope: "required_only" | "all_non_profile" | "all_required";
} {
  if (platform === "ashby") {
    return { fillScope: "required_only", gptScope: "all_required" };
  }
  if (platform === "lever") {
    return { fillScope: "required_only", gptScope: "all_required" };
  }
  if (platform === "greenhouse") {
    return { fillScope: "required_only", gptScope: "required_only" };
  }
  return { fillScope: "required_only", gptScope: "required_only" };
}

export interface BidBatchProgress {
  running: boolean;
  currentIndex: number;
  total: number;
  currentJob: BidJob | null;
  status: string;
  lastError: string;
  results: Array<{ filename: string; company: string; status: string; error?: string }>;
}

let bidAbort = false;
let bidRunning = false;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForTabComplete(tabId: number, timeoutMs = 45000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "complete") return;
    await sleep(500);
  }
}

async function ensureContentScript(tabId: number): Promise<void> {
  await sendTabMessage(tabId, { action: "bidPing" }, { retries: 6 });
}

function isCurrentLocationLabel(label: string): boolean {
  const key = label.trim().toLowerCase();
  if (/relocation|relocate|willing to relocate|open for relocation|on-?site|hybrid|remote work|work remotely/i.test(key)) {
    return false;
  }
  return (
    key === "location" ||
    key === "current location" ||
    key.startsWith("current location") ||
    key.includes("where are you located") ||
    key.includes("your location") ||
    (key.includes("city") && !key.includes("capacity"))
  );
}

function isProfileFieldLabel(label: string): boolean {
  const key = label.trim().toLowerCase();
  return (
    key.includes("full name") ||
    key === "name" ||
    /legal name/i.test(key) ||
    /preferred name/i.test(key) ||
    key.includes("first name") ||
    key.includes("last name") ||
    key.includes("email") ||
    key.includes("phone") ||
    key.includes("linkedin") ||
    key.includes("resume") ||
    key.includes("cv") ||
    key.includes("curriculum") ||
    key.includes("attachment") ||
    isCurrentLocationLabel(label) ||
    key.includes("address") ||
    key.includes("website") ||
    key.includes("portfolio") ||
    key.includes("github")
  );
}

function isChoiceField(field: { type: string; options?: string[] }): boolean {
  return (
    (field.type === "radio" || field.type === "select" || field.type === "checkbox") &&
    (field.options?.length ?? 0) > 0
  );
}

function preferredHintForField(
  label: string,
  profile: Record<string, unknown> | null
): string | null {
  return profileChoiceIntent(label, profile) || personalAnswerIntent(label);
}

function resolveFieldWithoutGpt(
  field: {
    label: string;
    key: string;
    type: string;
    options?: string[];
  },
  profile: Record<string, unknown> | null
): string | null {
  const profileAns = profileTextAnswerFromJob(field.label, profile);
  if (profileAns && !isChoiceField(field)) return profileAns;

  const matched = matchPersonalAnswerToOptions(field.label, field.options);
  if (matched) return matched;

  if (profileAns && isChoiceField(field)) {
    const fromOptions = matchPersonalAnswerToOptions(field.label, [
      profileAns,
      ...(field.options ?? []),
    ]);
    if (fromOptions) return fromOptions;
    return profileAns;
  }

  return personalAnswerIntent(field.label);
}

function truncateAnswer(value: string, maxLength?: number): string {
  if (!maxLength || maxLength <= 0 || value.length <= maxLength) return value;
  return value.slice(0, maxLength);
}

function storeAnswer(
  answers: Record<string, string>,
  field: { key: string; label: string; maxLength?: number },
  value: string
): void {
  const trimmed = truncateAnswer(value.trim(), field.maxLength);
  answers[field.key] = trimmed;
  answers[field.label.toLowerCase()] = trimmed;
  answers[normalizeQuestionKey(field.label)] = trimmed;
  const stripped = field.label
    .replace(/\s*\[[^\]]*\]\s*/g, " ")
    .replace(/\s*\(preferred:\s*[^)]*\)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (stripped) answers[stripped] = trimmed;
}

function gptScopeForPlatform(
  platform: BidPlatform
): "required_only" | "all_non_profile" | "all_required" {
  return getBidPlatformStrategy(platform).gptScope;
}

function shouldResolveField(
  field: {
    label: string;
    key: string;
    type: string;
    required?: boolean;
  },
  platform: BidPlatform
): boolean {
  if (field.type === "file") return false;
  const scope = gptScopeForPlatform(platform);
  if (scope === "all_non_profile") return true;
  if (scope === "all_required") return field.required === true;
  if (!field.required) return false;
  if (isProfileFieldLabel(field.label)) return false;
  return true;
}

function dedupeScanFields<
  T extends { label: string; key: string; options?: string[] }
>(fields: T[]): T[] {
  const byLabel = new Map<string, T>();
  for (const field of fields) {
    const k = normalizeQuestionKey(field.label);
    const existing = byLabel.get(k);
    if (!existing || (field.options?.length ?? 0) > (existing.options?.length ?? 0)) {
      byLabel.set(k, field);
    }
  }
  return Array.from(byLabel.values());
}

async function resolveBatchQuestionAnswers(
  job: BidJob,
  fields: {
    label: string;
    key: string;
    type: string;
    required?: boolean;
    options?: string[];
    choiceMode?: "single" | "multi" | "dropdown";
    maxLength?: number;
  }[],
  useChatGpt: boolean,
  promptConditions?: string
): Promise<Record<string, string>> {
  const answers: Record<string, string> = {};
  const uniqueFields = dedupeScanFields(fields);
  const platform = job.platform;

  for (const field of uniqueFields) {
    if (!shouldResolveField(field, platform)) continue;

    if (isPersonalQuestion(field.label)) {
      const bank = await lookupAnswerBank(field.label, job.profileId);
      if (bank.found && bank.answer) {
        storeAnswer(answers, field, bank.answer);
        continue;
      }
    }

    if (!useChatGpt) {
      const resolved = resolveFieldWithoutGpt(field, job.profile);
      if (resolved) storeAnswer(answers, field, resolved);
    }
  }

  const pending = uniqueFields.filter(
    (field) => shouldResolveField(field, platform) && !answers[field.key]
  );
  if (pending.length === 0 || !useChatGpt) return answers;

  const prompt = buildBatchQuestionsJsonPrompt({
    questions: pending.map((field) => ({
      label: field.label,
      type: field.type,
      options: field.options,
      choiceMode: field.choiceMode,
      preferredAnswer: preferredHintForField(field.label, job.profile) ?? undefined,
      maxLength: field.maxLength,
    })),
    company: job.company,
    title: job.title,
    jdSnippet: job.jd.slice(0, 2500),
    profile: job.profile,
    conditions: promptConditions,
  });

  const qaJob = await createQaJob({
    questionLabel: `Application questions (${job.company})`,
    prompt,
    profileId: job.profileId,
    fieldType: "batch",
    context: {
      batch: true,
      company: job.company,
      title: job.title,
      platform: job.platform,
      bidFilename: job.filename,
      questionCount: pending.length,
      questionLabels: pending.map((field) => field.label),
    },
  });

  const answered = await waitForQaAnswer(qaJob.id, { timeoutMs: 240000 });
  const raw = answered.rawChatGptResponse || answered.answer || "";
  const questionLabels = pending.map((field) => field.label);
  const batchAnswers = parseBatchQaJsonResponse(raw, { questionLabels });
  const gptFields = fields.filter((field) => shouldResolveField(field, platform));
  Object.assign(answers, applyBatchAnswersToFields(gptFields, batchAnswers, answers));

  for (const field of gptFields) {
    if (answers[field.key]) continue;
    const pendingIndex = pending.findIndex(
      (p) => normalizeQuestionKey(p.label) === normalizeQuestionKey(field.label)
    );
    const ans = findBatchAnswerForLabel(batchAnswers, field.label, {
      index: pendingIndex >= 0 ? pendingIndex : undefined,
      questionLabels,
    });
    if (ans) storeAnswer(answers, field, ans);
  }

  return answers;
}

async function applySingleJob(
  job: BidJob,
  options: {
    autoSubmit: boolean;
    useChatGpt: boolean;
    promptConditions?: string;
    onStatus?: (status: string) => void;
  }
): Promise<{ status: string; error?: string }> {
  const status = (msg: string) => options.onStatus?.(msg);

  if (!job.pdfFilename) {
    return { status: "failed", error: "Resume PDF not found in data/pdf folder for this company." };
  }

  await updateBidJobStatusApi(job.runFolder, job.filename, "in_progress");
  status(`Opening ${job.company} apply page...`);

  const tab = await chrome.tabs.create({ url: job.link, active: true });
  if (!tab.id) {
    return { status: "failed", error: "Could not open tab" };
  }

  try {
    await waitForTabComplete(tab.id);
    await ensureContentScript(tab.id);
    await sleep(2000);

    status("Loading resume PDF...");
    let pdfBytes: ArrayBuffer | null = null;
    try {
      pdfBytes = await fetchBidJobPdf(job.runFolder, job.filename, job.company);
    } catch (e) {
      return {
        status: "failed",
        error: e instanceof Error ? e.message : "Failed to load PDF",
      };
    }

    status("Scanning application form...");
    const scanRes = await sendTabMessage<{
      ok?: boolean;
      fields?: {
        label: string;
        key: string;
        type: string;
        required?: boolean;
        options?: string[];
        choiceMode?: "single" | "multi" | "dropdown";
        maxLength?: number;
      }[];
      error?: string;
    }>(tab.id, {
      action: "scanBidForm",
      platform: job.platform,
    });

    if (!scanRes?.ok || !scanRes.fields?.length) {
      return { status: "failed", error: scanRes?.error || "Could not scan application form" };
    }

    status("Filling profile and uploading resume...");
    const profileFillRes = await sendTabMessage<{
      ok?: boolean;
      filledCount?: number;
      error?: string;
    }>(tab.id, {
      action: "fillBidForm",
      platform: job.platform,
      profileInfo: job.profileInfo,
      answers: {},
      pdfBytes: Array.from(new Uint8Array(pdfBytes)),
      pdfFilename: "resume.pdf",
      autoSubmit: false,
      fillMode: "profile",
    });

    if (!profileFillRes?.ok) {
      const err = profileFillRes?.error || "Failed to fill profile/resume";
      await updateBidJobStatusApi(job.runFolder, job.filename, "failed", err);
      return { status: "failed", error: err };
    }

    status(
      options.useChatGpt
        ? "Waiting for ChatGPT answers (ensure worker is running)..."
        : "Filling custom answers..."
    );
    const answers = await resolveBatchQuestionAnswers(
      job,
      scanRes.fields,
      options.useChatGpt,
      options.promptConditions
    );

    status("Filling remaining answers...");
    let fillRes: {
      ok?: boolean;
      filledCount?: number;
      unanswered?: { label: string }[];
      submitted?: boolean;
      captchaRequired?: boolean;
      submitClicked?: boolean;
      error?: string;
    };
    try {
      fillRes = await sendTabMessage(tab.id, {
        action: "fillBidForm",
        platform: job.platform,
        profileInfo: job.profileInfo,
        answers,
        autoSubmit: options.autoSubmit,
        fillMode: "answers",
      });
    } catch (err) {
      if (options.autoSubmit && isConnectionError(err)) {
        status("Submit likely succeeded (page navigated) — cleaning up...");
        try {
          await deleteBidJobApi(job.runFolder, job.filename, job.pdfFilename);
          return { status: "submitted" };
        } catch (cleanupErr) {
          const msg =
            cleanupErr instanceof Error ? cleanupErr.message : "Cleanup failed after submit";
          await updateBidJobStatusApi(job.runFolder, job.filename, "submitted", msg).catch(() => {});
          return { status: "submitted", error: msg };
        }
      }
      const errMsg = err instanceof Error ? err.message : "Fill failed";
      await updateBidJobStatusApi(job.runFolder, job.filename, "failed", errMsg);
      return { status: "failed", error: errMsg };
    }

    if (!fillRes?.ok) {
      const err = fillRes?.error || "Fill failed";
      await updateBidJobStatusApi(job.runFolder, job.filename, "failed", err);
      return { status: "failed", error: err };
    }

    const unanswered = fillRes.unanswered ?? [];
    if (unanswered.length > 0) {
      const err = `Needs manual answers: ${unanswered.map((u) => u.label).slice(0, 3).join(", ")}`;
      await updateBidJobStatusApi(job.runFolder, job.filename, "filled", err);
      return { status: "filled", error: err };
    }

    if (fillRes.captchaRequired) {
      const err = "Form filled and submit clicked — solve hCaptcha on the page to finish.";
      await updateBidJobStatusApi(job.runFolder, job.filename, "filled", err);
      return { status: "filled", error: err };
    }

    if (fillRes.submitted) {
      status("Application submitted — removing job and resume files...");
      try {
        await deleteBidJobApi(job.runFolder, job.filename, job.pdfFilename);
      } catch (cleanupErr) {
        const msg =
          cleanupErr instanceof Error ? cleanupErr.message : "Cleanup failed after submit";
        await updateBidJobStatusApi(job.runFolder, job.filename, "submitted", msg).catch(() => {});
        return { status: "submitted", error: msg };
      }
      return { status: "submitted" };
    }

    const submitNote =
      options.autoSubmit && fillRes.submitClicked
        ? "Auto-submit clicked but confirmation not detected — review the form."
        : undefined;
    await updateBidJobStatusApi(job.runFolder, job.filename, "filled", submitNote);
    return { status: "filled", error: submitNote };
  } finally {
    // Keep tab open for review when not auto-submitted
  }
}

export function stopBidBatch(): void {
  bidAbort = true;
}

export function isBidBatchRunning(): boolean {
  return bidRunning;
}

export async function runSingleBidJob(options: {
  runFolder?: string;
  jobIndex?: number;
  autoSubmit?: boolean;
  useChatGpt?: boolean;
  promptConditions?: string;
  onProgress?: (progress: BidBatchProgress) => void;
}): Promise<BidBatchProgress> {
  const notify = (patch: Partial<BidBatchProgress> & { status?: string }) => {
    Object.assign(progress, patch);
    options.onProgress?.({ ...progress, results: [...progress.results] });
  };

  const { jobs } = await fetchBidJobs({
    runFolder: options.runFolder,
    limit: Math.max((options.jobIndex ?? 0) + 1, 1),
  });
  const index = options.jobIndex ?? 0;
  const job = jobs[index];

  bidRunning = true;
  const progress: BidBatchProgress = {
    running: true,
    currentIndex: 0,
    total: job ? 1 : 0,
    currentJob: job ?? null,
    status: job ? `Starting: ${job.company}` : "No job found at that index",
    lastError: "",
    results: [],
  };
  notify({});

  if (!job) {
    progress.running = false;
    bidRunning = false;
    notify({});
    return progress;
  }

  try {
    notify({ status: `Applying: ${job.company}`, currentIndex: 1, currentJob: job });
    const result = await applySingleJob(job, {
      autoSubmit: options.autoSubmit === true,
      useChatGpt: options.useChatGpt !== false,
      promptConditions: options.promptConditions,
      onStatus: (status) => notify({ status }),
    });
    progress.results.push({
      filename: job.filename,
      company: job.company,
      status: result.status,
      error: result.error,
    });
    if (result.error) progress.lastError = result.error;
    progress.status =
      result.status === "submitted"
        ? "Submitted — job and resume removed"
        : result.status === "filled"
          ? "Filled — review tab"
          : result.status === "failed"
            ? "Failed"
            : "Done";
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    progress.lastError = message;
    progress.results.push({
      filename: job.filename,
      company: job.company,
      status: "failed",
      error: message,
    });
    progress.status = "Failed";
    await updateBidJobStatusApi(job.runFolder, job.filename, "failed", message).catch(() => {});
  }

  progress.running = false;
  progress.currentJob = null;
  bidRunning = false;
  notify({});
  return progress;
}

export async function runBidBatch(options: {
  runFolder?: string;
  limit?: number;
  autoSubmit?: boolean;
  useChatGpt?: boolean;
  promptConditions?: string;
  onProgress?: (progress: BidBatchProgress) => void;
}): Promise<BidBatchProgress> {
  if (bidRunning) {
    throw new Error("Bid batch already running");
  }

  bidRunning = true;
  bidAbort = false;

  const progress: BidBatchProgress = {
    running: true,
    currentIndex: 0,
    total: 0,
    currentJob: null,
    status: "Loading jobs...",
    lastError: "",
    results: [],
  };

  const notify = () => options.onProgress?.({ ...progress, results: [...progress.results] });

  try {
    const { jobs } = await fetchBidJobs({
      runFolder: options.runFolder,
      limit: options.limit ?? 5,
    });

    progress.total = jobs.length;
    progress.status = jobs.length ? `Starting ${jobs.length} job(s)...` : "No jobs to apply";
    notify();

    if (jobs.length === 0) {
      progress.running = false;
      return progress;
    }

    for (let i = 0; i < jobs.length; i++) {
      if (bidAbort) {
        progress.status = "Stopped by user";
        break;
      }

      const job = jobs[i];
      progress.currentIndex = i + 1;
      progress.currentJob = job;
      progress.status = `Applying ${i + 1}/${jobs.length}: ${job.company}`;
      notify();

      try {
        const result = await applySingleJob(job, {
          autoSubmit: options.autoSubmit === true,
          useChatGpt: options.useChatGpt !== false,
          promptConditions: options.promptConditions,
        });
        progress.results.push({
          filename: job.filename,
          company: job.company,
          status: result.status,
          error: result.error,
        });
        if (result.error) progress.lastError = result.error;
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unknown error";
        progress.lastError = message;
        progress.results.push({
          filename: job.filename,
          company: job.company,
          status: "failed",
          error: message,
        });
        await updateBidJobStatusApi(job.runFolder, job.filename, "failed", message).catch(() => {});
      }

      notify();
      await sleep(1500);
    }

    progress.status = bidAbort ? "Stopped" : "Batch complete";
    progress.currentJob = null;
    progress.running = false;
    notify();
    return progress;
  } finally {
    bidRunning = false;
    progress.running = false;
    notify();
  }
}
