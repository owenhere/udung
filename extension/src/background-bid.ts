import {
  deleteBidJobApi,
  fetchBidJobPdf,
  fetchBidJobs,
  lookupAnswerBank,
  parseBidJobLimit,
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
  mapFreeformAnswerToChoiceOptions,
  isGreenhouseAsyncLocationLabel,
} from "./answer-bank-classify";
import {
  applyBatchAnswersToFields,
  findBatchAnswerForLabel,
  isDirectProfileFieldLabel,
  normalizeQuestionKey,
  parseBatchQaJsonResponse,
  questionLabelForMatch,
} from "./chatgpt-parse";
import { ripplingApplyUrl } from "./bid-rippling";
import { isLeverCurrentLocationLabel } from "./bid-lever";
import { workableApplyUrl } from "./bid-workable";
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
  if (platform === "rippling") {
    return { fillScope: "required_only", gptScope: "all_required" };
  }
  if (platform === "workable") {
    return { fillScope: "required_only", gptScope: "all_required" };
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
  results: Array<{
    filename: string;
    company: string;
    status: string;
    error?: string;
    pdfLog?: string;
  }>;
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

  if (isChoiceField(field) && profileAns) {
    const mapped = mapFreeformAnswerToChoiceOptions(field.label, profileAns, field.options);
    if (mapped) return mapped;
  }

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
  const matchLabel = questionLabelForMatch(field.label);
  answers[field.key] = trimmed;
  answers[field.label.toLowerCase()] = trimmed;
  answers[normalizeQuestionKey(field.label)] = trimmed;
  answers[normalizeQuestionKey(matchLabel)] = trimmed;
  answers[matchLabel.toLowerCase()] = trimmed;
  const stripped = matchLabel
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
  platform: BidPlatform,
  useChatGpt = false
): boolean {
  if (field.type === "file") return false;
  if (useChatGpt) {
    if (platform === "rippling") return field.required === true;
    if (platform === "workable") return field.required === true;
    return field.required === true;
  }
  if (platform === "rippling") return field.required === true;
  if (platform === "workable") return field.required === true;
  const scope = gptScopeForPlatform(platform);
  if (scope === "all_non_profile") return true;
  if (!field.required) return false;
  // Standard name/email/phone/resume fields — filled from profile, not GPT.
  // Application questions that mention phone/email (e.g. SMS consent) still go to GPT.
  if (isDirectProfileFieldLabel(field.label)) return false;
  if (platform === "greenhouse" && isGreenhouseAsyncLocationLabel(field.label)) return false;
  if (platform === "lever" && isLeverCurrentLocationLabel(field.label)) return false;
  return true;
}

function dedupeScanFields<
  T extends { label: string; key: string; options?: string[] }
>(fields: T[]): T[] {
  const byKey = new Map<string, T>();
  for (const field of fields) {
    const existing = byKey.get(field.key);
    if (!existing || (field.options?.length ?? 0) > (existing.options?.length ?? 0)) {
      byKey.set(field.key, field);
    }
  }
  return Array.from(byKey.values());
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
    if (!shouldResolveField(field, platform, useChatGpt)) continue;

    if (!useChatGpt) {
      const profileBacked = resolveFieldWithoutGpt(field, job.profile);
      if (profileBacked) {
        const normalized = isChoiceField(field)
          ? mapFreeformAnswerToChoiceOptions(field.label, profileBacked, field.options) ??
            profileBacked
          : profileBacked;
        storeAnswer(answers, field, normalized);
        continue;
      }

      if (isPersonalQuestion(field.label)) {
        const bank = await lookupAnswerBank(field.label, job.profileId);
        if (bank.found && bank.answer) {
          const normalized = isChoiceField(field)
            ? mapFreeformAnswerToChoiceOptions(field.label, bank.answer, field.options) ??
              bank.answer
            : bank.answer;
          storeAnswer(answers, field, normalized);
          continue;
        }
      }

      const resolved = resolveFieldWithoutGpt(field, job.profile);
      if (resolved) storeAnswer(answers, field, resolved);
    }
  }

  const pending = uniqueFields.filter(
    (field) =>
      shouldResolveField(field, platform, useChatGpt) &&
      !answers[field.key] &&
      !answers[normalizeQuestionKey(field.label)]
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
  const gptFields = fields.filter((field) => shouldResolveField(field, platform, useChatGpt));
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

function formatLoadedPdfLog(name: string, bytes: number): string {
  return `Loaded PDF: ${name} (${bytes} bytes)`;
}

function bidStatusWithPdfLog(base: string, pdfLog?: string): string {
  return pdfLog ? `${base} — ${pdfLog}` : base;
}

async function applySingleJob(
  job: BidJob,
  options: {
    autoSubmit: boolean;
    useChatGpt: boolean;
    promptConditions?: string;
    onStatus?: (status: string) => void;
  }
): Promise<{ status: string; error?: string; pdfLog?: string }> {
  const status = (msg: string) => options.onStatus?.(msg);
  let pdfLog: string | undefined;

  const finish = (result: { status: string; error?: string }) =>
    pdfLog ? { ...result, pdfLog } : result;

  if (!job.pdfFilename) {
    return { status: "failed", error: "Resume PDF not found in data/auto/pdf for this company." };
  }

  await updateBidJobStatusApi(job.runFolder, job.filename, "in_progress");
  status(`Opening ${job.company} apply page...`);

  const openUrl =
    job.platform === "rippling"
      ? ripplingApplyUrl(job.link)
      : job.platform === "workable"
        ? workableApplyUrl(job.link)
        : job.link;
  const tab = await chrome.tabs.create({ url: openUrl, active: true });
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

    const loadedPdfName =
      job.pdfFilename?.trim() || job.filename.replace(/\.json$/i, ".pdf");
    pdfLog = formatLoadedPdfLog(loadedPdfName, pdfBytes.byteLength);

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
      return finish({ status: "failed", error: scanRes?.error || "Could not scan application form" });
    }

    status("Uploading resume...");
    const profileFillRes = await sendTabMessage<{
      ok?: boolean;
      filledCount?: number;
      error?: string;
    }>(tab.id, {
      action: "fillBidForm",
      platform: job.platform,
      profileInfo: job.profileInfo,
      resumeProfile: job.profile,
      answers: {},
      pdfBytes: Array.from(new Uint8Array(pdfBytes)),
      pdfFilename: "resume.pdf",
      autoSubmit: false,
      fillMode: "profile",
    });

    if (!profileFillRes?.ok) {
      const err = profileFillRes?.error || "Failed to fill profile/resume";
      await updateBidJobStatusApi(job.runFolder, job.filename, "failed", err);
      return finish({ status: "failed", error: err });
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
        resumeProfile: job.profile,
        answers,
        autoSubmit: options.autoSubmit,
        fillMode: "answers",
        scanFields: scanRes.fields,
      });
    } catch (err) {
      if (options.autoSubmit && isConnectionError(err)) {
        status("Submit likely succeeded (page navigated) — cleaning up...");
        try {
          await deleteBidJobApi(job.runFolder, job.filename, job.pdfFilename);
          return finish({ status: "submitted" });
        } catch (cleanupErr) {
          const msg =
            cleanupErr instanceof Error ? cleanupErr.message : "Cleanup failed after submit";
          await updateBidJobStatusApi(job.runFolder, job.filename, "submitted", msg).catch(() => {});
          return finish({ status: "submitted", error: msg });
        }
      }
      const errMsg = err instanceof Error ? err.message : "Fill failed";
      await updateBidJobStatusApi(job.runFolder, job.filename, "failed", errMsg);
      return finish({ status: "failed", error: errMsg });
    }

    if (!fillRes?.ok) {
      const err = fillRes?.error || "Fill failed";
      await updateBidJobStatusApi(job.runFolder, job.filename, "failed", err);
      return finish({ status: "failed", error: err });
    }

    const unanswered = fillRes.unanswered ?? [];
    if (unanswered.length > 0) {
      const err = `Needs manual answers: ${unanswered.map((u) => u.label).slice(0, 3).join(", ")}`;
      await updateBidJobStatusApi(job.runFolder, job.filename, "filled", err);
      return finish({ status: "filled", error: err });
    }

    if (fillRes.captchaRequired) {
      const err = "Form filled and submit clicked — solve hCaptcha on the page to finish.";
      await updateBidJobStatusApi(job.runFolder, job.filename, "filled", err);
      return finish({ status: "filled", error: err });
    }

    if (fillRes.submitted) {
      status("Application submitted — removing job and resume files...");
      try {
        await deleteBidJobApi(job.runFolder, job.filename, job.pdfFilename);
      } catch (cleanupErr) {
        const msg =
          cleanupErr instanceof Error ? cleanupErr.message : "Cleanup failed after submit";
        await updateBidJobStatusApi(job.runFolder, job.filename, "submitted", msg).catch(() => {});
        return finish({ status: "submitted", error: msg });
      }
      return finish({ status: "submitted" });
    }

    const submitNote =
      options.autoSubmit && fillRes.submitClicked
        ? "Auto-submit clicked but confirmation not detected — review the form."
        : undefined;
    await updateBidJobStatusApi(job.runFolder, job.filename, "filled", submitNote);
    return finish({ status: "filled", error: submitNote });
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
      pdfLog: result.pdfLog,
    });
    if (result.error) progress.lastError = result.error;
    const baseStatus =
      result.status === "submitted"
        ? "Submitted — job and resume removed"
        : result.status === "filled"
          ? "Filled — review tab"
          : result.status === "failed"
            ? "Failed"
            : "Done";
    progress.status = bidStatusWithPdfLog(baseStatus, result.pdfLog);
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
      limit: parseBidJobLimit(options.limit, 5),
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
          pdfLog: result.pdfLog,
        });
        if (result.error) progress.lastError = result.error;
        progress.status = bidStatusWithPdfLog(`${job.company}: ${result.status}`, result.pdfLog);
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
