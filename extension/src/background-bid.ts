import {
  deleteBidJobApi,
  fetchBidJobPdf,
  fetchBidJobs,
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

function resolveFieldWithoutGpt(
  _field: {
    label: string;
    key: string;
    type: string;
    options?: string[];
  },
  _profile: Record<string, unknown> | null
): string | null {
  return null;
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
  const bareKey = field.key.replace(/^gh-/, "");
  if (bareKey) answers[bareKey] = trimmed;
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

function isGreenhouseRemixEmbedUrl(url: string): boolean {
  try {
    return /\/embed\/job_app\b/i.test(new URL(url).pathname);
  } catch {
    return /\/embed\/job_app\b/i.test(url);
  }
}

function isGreenhouseCustomQuestionKey(keyOrId: string): boolean {
  return /^question_/i.test(keyOrId.replace(/^gh-/, ""));
}

function shouldResolveField(
  field: {
    label: string;
    key: string;
    type: string;
    required?: boolean;
  },
  platform: BidPlatform,
  useChatGpt = false,
  opts?: { greenhouseRemixEmbed?: boolean }
): boolean {
  if (field.type === "file") return false;
  if (useChatGpt) {
    if (platform === "rippling") return field.required === true;
    if (platform === "workable") return field.required === true;
    if (platform === "greenhouse" && opts?.greenhouseRemixEmbed) {
      if (!field.required) return false;
      if (isDirectProfileFieldLabel(field.label)) return false;
      const bareKey = field.key.replace(/^gh-/, "");
      if (/^(first_name|last_name|preferred_name|email|phone|resume|resume_text)$/i.test(bareKey)) {
        return false;
      }
      return true;
    }
    return field.required === true;
  }
  if (platform === "rippling") return field.required === true;
  if (platform === "workable") return field.required === true;
  const scope = gptScopeForPlatform(platform);
  if (scope === "all_non_profile") return true;
  if (!field.required) return false;
  // Remix embed: GPT for application questions only — profile fields filled from profile pass.
  if (platform === "greenhouse" && opts?.greenhouseRemixEmbed) {
    if (isDirectProfileFieldLabel(field.label)) return false;
    const bareKey = field.key.replace(/^gh-/, "");
    if (/^(first_name|last_name|preferred_name|email|phone|resume|resume_text)$/i.test(bareKey)) {
      return false;
    }
    return true;
  }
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

/** One GPT prompt entry per unique question label (DOM + remix loader can surface the same question twice). */
function dedupeFieldsByQuestionLabel<T extends { label: string; key: string }>(fields: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const field of fields) {
    const norm = normalizeQuestionKey(questionLabelForMatch(field.label));
    if (norm && seen.has(norm)) continue;
    if (norm) seen.add(norm);
    out.push(field);
  }
  return out;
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
  promptConditions?: string,
  opts?: { greenhouseRemixEmbed?: boolean }
): Promise<{
  answers: Record<string, string>;
  gptQuestionLabels: string[];
  meta: {
    waitedForGpt: boolean;
    earlyReturnReason?: "useChatGpt_disabled" | "no_pending_questions";
    pendingCount: number;
    parsedKeyCount: number;
    qaJobId?: string;
  };
}> {
  const answers: Record<string, string> = {};
  const uniqueFields = dedupeScanFields(fields);
  const platform = job.platform;
  const resolveOpts = { greenhouseRemixEmbed: opts?.greenhouseRemixEmbed };

  for (const field of uniqueFields) {
    if (!shouldResolveField(field, platform, useChatGpt, resolveOpts)) continue;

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

      const resolved = resolveFieldWithoutGpt(field, job.profile);
      if (resolved) storeAnswer(answers, field, resolved);
    }
  }

  const pending = dedupeFieldsByQuestionLabel(
    uniqueFields.filter(
      (field) =>
        shouldResolveField(field, platform, useChatGpt, resolveOpts) &&
        !answers[field.key] &&
        !answers[normalizeQuestionKey(field.label)]
    )
  );
  if (pending.length === 0 || !useChatGpt) {
    console.log("[Udung BG] resolveBatchQuestionAnswers early return", {
      useChatGpt,
      pendingCount: pending.length,
      answerKeyCount: Object.keys(answers).length,
      reason: !useChatGpt ? "useChatGpt_disabled" : "no_pending_questions",
      pendingLabels: pending.slice(0, 8).map((f) => ({
        key: f.key,
        label: f.label.slice(0, 70),
      })),
    });
    return {
      answers,
      gptQuestionLabels: pending.map((field) => field.label),
      meta: {
        waitedForGpt: false,
        earlyReturnReason: !useChatGpt ? "useChatGpt_disabled" : "no_pending_questions",
        pendingCount: pending.length,
        parsedKeyCount: 0,
      },
    };
  }

  const prompt = buildBatchQuestionsJsonPrompt({
    questions: pending.map((field) => ({
      label: field.label,
      type: field.type,
      options: field.options,
      choiceMode: field.choiceMode,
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

  console.log("[Udung BG] waiting for GPT QA job", {
    qaJobId: qaJob.id,
    pendingCount: pending.length,
    pendingLabels: pending.map((f) => f.label.slice(0, 70)),
  });

  const answered = await waitForQaAnswer(qaJob.id, { timeoutMs: 240000 });
  const raw = answered.rawChatGptResponse || answered.answer || "";
  const questionLabels = pending.map((field) => field.label);
  const batchAnswers = parseBatchQaJsonResponse(raw, { questionLabels });

  console.log("[Udung BG] GPT raw response from QA job", {
    qaJobId: qaJob.id,
    status: answered.status,
    rawLength: raw.length,
    usedRawChatGptResponse: Boolean(answered.rawChatGptResponse?.trim()),
    answerFieldLength: answered.answer?.length ?? 0,
    rawPreview: raw.slice(0, 800),
    parsedKeyCount: Object.keys(batchAnswers).length,
    parsedEntries: Object.entries(batchAnswers).map(([key, value]) => ({
      key: key.slice(0, 80),
      answer: value.slice(0, 80),
    })),
  });
  for (const [key, value] of Object.entries(batchAnswers)) {
    const trimmed = value?.trim();
    if (trimmed) answers[key] = trimmed;
  }
  const gptFields = uniqueFields.filter((field) =>
    shouldResolveField(field, platform, useChatGpt, resolveOpts)
  );
  // Map batch JSON using the same field order/indexes sent to GPT (`pending`).
  Object.assign(answers, applyBatchAnswersToFields(pending, batchAnswers, answers));

  for (const [index, field] of pending.entries()) {
    const ans =
      findBatchAnswerForLabel(batchAnswers, field.label, { index, questionLabels }) ??
      batchAnswers[String(index + 1)]?.trim() ??
      batchAnswers[String(index)]?.trim();
    if (ans) storeAnswer(answers, field, ans);
  }

  for (const field of uniqueFields) {
    if (answers[field.key]?.trim()) continue;
    const pendingIndex = pending.findIndex(
      (p) => p.key === field.key || normalizeQuestionKey(p.label) === normalizeQuestionKey(field.label)
    );
    if (pendingIndex < 0) continue;
    const ans =
      answers[String(pendingIndex + 1)]?.trim() ??
      answers[String(pendingIndex)]?.trim() ??
      findBatchAnswerForLabel(batchAnswers, field.label, {
        index: pendingIndex,
        questionLabels,
      });
    if (ans) storeAnswer(answers, field, ans);
  }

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

  // Map every GPT label key onto scan field keys (handles label-key JSON from ChatGPT).
  for (const field of uniqueFields) {
    if (answers[field.key]?.trim()) continue;
    if (!shouldResolveField(field, platform, useChatGpt, resolveOpts)) continue;
    const pendingIndex = pending.findIndex(
      (p) =>
        p.key === field.key ||
        normalizeQuestionKey(p.label) === normalizeQuestionKey(field.label)
    );
    const ans =
      findBatchAnswerForLabel(batchAnswers, field.label, {
        index: pendingIndex >= 0 ? pendingIndex : undefined,
        questionLabels,
      }) ??
      findBatchAnswerForLabel(answers, field.label, {
        index: pendingIndex >= 0 ? pendingIndex : undefined,
        questionLabels,
      });
    if (ans) storeAnswer(answers, field, ans);
  }

  const fieldMapping = pending.map((field) => ({
    key: field.key,
    label: field.label.slice(0, 70),
    mappedAnswer: answers[field.key]?.slice(0, 80) || "",
    fromBatch: findBatchAnswerForLabel(batchAnswers, field.label, {
      questionLabels,
    })?.slice(0, 80),
  }));

  console.log("[Udung BG] GPT answers mapped", {
    batchKeyCount: Object.keys(batchAnswers).length,
    answerKeyCount: Object.keys(answers).length,
    pendingCount: pending.length,
    fieldMapping,
    sampleFieldKeys: uniqueFields
      .filter((f) => answers[f.key]?.trim())
      .slice(0, 8)
      .map((f) => ({ key: f.key, answer: answers[f.key]?.slice(0, 40) })),
  });

  return {
    answers,
    gptQuestionLabels: pending.map((field) => field.label),
    meta: {
      waitedForGpt: true,
      pendingCount: pending.length,
      parsedKeyCount: Object.keys(batchAnswers).length,
      qaJobId: qaJob.id,
    },
  };
}

function attachResolvedAnswersToScanFields<
  T extends {
    key: string;
    label: string;
    type?: string;
    required?: boolean;
    options?: string[];
    choiceMode?: "single" | "multi" | "dropdown";
    maxLength?: number;
  }
>(
  fields: T[],
  answers: Record<string, string>,
  gptQuestionLabels: string[]
): Array<T & { resolvedAnswer?: string }> {
  const pendingIndexForField = (field: T): number => {
    if (!gptQuestionLabels.length) return -1;
    const snapNorm = normalizeQuestionKey(questionLabelForMatch(field.label));
    const exact = gptQuestionLabels.findIndex(
      (label) =>
        normalizeQuestionKey(questionLabelForMatch(label)) === snapNorm
    );
    if (exact >= 0) return exact;

    if (snapNorm.includes("sponsor") || snapNorm.includes("immigration") || snapNorm.includes("h1b")) {
      const idx = gptQuestionLabels.findIndex((label) => {
        const ln = normalizeQuestionKey(questionLabelForMatch(label));
        return ln.includes("sponsor") || ln.includes("immigration") || ln.includes("h1b");
      });
      if (idx >= 0) return idx;
    }

    if (
      snapNorm.includes("learn") &&
      (snapNorm.includes("opportun") || snapNorm.includes("hear") || snapNorm.includes("find"))
    ) {
      const idx = gptQuestionLabels.findIndex((label) => {
        const ln = normalizeQuestionKey(questionLabelForMatch(label));
        return (
          ln.includes("how did you learn") ||
          ln.includes("how did you hear") ||
          (ln.includes("learn") && ln.includes("opportun"))
        );
      });
      if (idx >= 0) return idx;
    }

    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < gptQuestionLabels.length; i++) {
      const ln = normalizeQuestionKey(questionLabelForMatch(gptQuestionLabels[i]));
      if (!ln) continue;
      if (ln === snapNorm || ln.includes(snapNorm) || snapNorm.includes(ln)) {
        const score = Math.min(ln.length, snapNorm.length);
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
    }
    return bestIdx;
  };

  return fields.map((field) => {
    const bareKey = field.key.replace(/^gh-/, "");
    let resolved =
      answers[field.key]?.trim() ||
      (bareKey ? answers[bareKey]?.trim() : "") ||
      "";

    const pendingIndex = pendingIndexForField(field);
    if (!resolved && pendingIndex >= 0) {
      resolved =
        findBatchAnswerForLabel(answers, field.label, {
          index: pendingIndex,
          questionLabels: gptQuestionLabels,
        })?.trim() ||
        answers[String(pendingIndex + 1)]?.trim() ||
        answers[String(pendingIndex)]?.trim() ||
        "";
    }

    if (!resolved) {
      resolved = findBatchAnswerForLabel(answers, field.label)?.trim() || "";
    }

    if (!resolved && gptQuestionLabels.length) {
      resolved =
        findBatchAnswerForLabel(answers, field.label, {
          questionLabels: gptQuestionLabels,
        })?.trim() || "";
    }

    if (!resolved && pendingIndex >= 0 && gptQuestionLabels[pendingIndex]) {
      const labelAnswer =
        answers[gptQuestionLabels[pendingIndex].toLowerCase()]?.trim() ||
        answers[normalizeQuestionKey(gptQuestionLabels[pendingIndex])]?.trim();
      if (labelAnswer) resolved = labelAnswer;
    }

    if (!resolved && (field.type === "select" || field.options?.length)) {
      const core = normalizeQuestionKey(questionLabelForMatch(field.label));
      if (core.includes("sponsor") || core.includes("immigration") || core.includes("h1b")) {
        for (const [rawKey, value] of Object.entries(answers)) {
          const v = value.trim();
          if (!v || rawKey === "country" || rawKey === "gh-country") continue;
          const mapped = mapFreeformAnswerToChoiceOptions(field.label, v, field.options ?? ["Yes", "No"]);
          if (mapped) {
            resolved = mapped;
            break;
          }
        }
      }
    }

    if (!resolved) return field;

    if (field.type === "select" || field.options?.length) {
      const mapped = mapFreeformAnswerToChoiceOptions(
        field.label,
        resolved,
        field.options ?? ["Yes", "No"]
      );
      if (mapped) resolved = mapped;
    }

    return { ...field, resolvedAnswer: resolved };
  });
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

    type ScanBidFormResult = {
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
      greenhouseRemixEmbed?: boolean;
      error?: string;
    };

    const remixEmbedUpfront =
      job.platform === "greenhouse" && isGreenhouseRemixEmbedUrl(job.link);

    let scanRes: ScanBidFormResult;

    if (remixEmbedUpfront) {
      status("Preparing application form...");
      const prep = await sendTabMessage<{
        ok?: boolean;
        error?: string;
        formReady?: boolean;
      }>(tab.id, {
        action: "prepareBidPage",
        platform: job.platform,
      });
      if (!prep?.ok) {
        return finish({
          status: "failed",
          error: prep?.error || "Could not reach application form",
        });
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
        greenhouseRemixEmbed: true,
      });

      if (!profileFillRes?.ok) {
        const err = profileFillRes?.error || "Failed to fill profile/resume";
        await updateBidJobStatusApi(job.runFolder, job.filename, "failed", err);
        return finish({ status: "failed", error: err });
      }

      status("Scanning application form...");
      await sleep(800);
      scanRes = await sendTabMessage<ScanBidFormResult>(tab.id, {
        action: "scanBidForm",
        platform: job.platform,
      });
    } else {
      status("Scanning application form...");
      scanRes = await sendTabMessage<ScanBidFormResult>(tab.id, {
        action: "scanBidForm",
        platform: job.platform,
      });

      if (!scanRes?.ok || !scanRes.fields?.length) {
        return finish({
          status: "failed",
          error: scanRes?.error || "Could not scan application form",
        });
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
        greenhouseRemixEmbed: scanRes.greenhouseRemixEmbed === true,
      });

      if (!profileFillRes?.ok) {
        const err = profileFillRes?.error || "Failed to fill profile/resume";
        await updateBidJobStatusApi(job.runFolder, job.filename, "failed", err);
        return finish({ status: "failed", error: err });
      }
    }

    if (!scanRes?.ok || !scanRes.fields?.length) {
      return finish({ status: "failed", error: scanRes?.error || "Could not scan application form" });
    }

    const greenhouseRemixEmbed =
      job.platform === "greenhouse" &&
      (remixEmbedUpfront || scanRes.greenhouseRemixEmbed === true || isGreenhouseRemixEmbedUrl(job.link));

    status(
      options.useChatGpt
        ? "Waiting for ChatGPT answers (ensure worker is running)..."
        : "Filling custom answers..."
    );
    const { answers, gptQuestionLabels, meta: resolveMeta } = await resolveBatchQuestionAnswers(
      job,
      scanRes.fields,
      options.useChatGpt,
      options.promptConditions,
      { greenhouseRemixEmbed }
    );

    const gptResolvableFields = dedupeScanFields(scanRes.fields).filter((field) =>
      shouldResolveField(field, job.platform, options.useChatGpt, { greenhouseRemixEmbed })
    );
    const gptFieldsStillEmpty = gptResolvableFields.filter((field) => !answers[field.key]?.trim());
    console.log("[Udung BG] answers pass prep", {
      useChatGpt: options.useChatGpt,
      greenhouseRemixEmbed,
      resolveMeta,
      answerKeyCount: Object.keys(answers).length,
      gptResolvableCount: gptResolvableFields.length,
      gptFieldsStillEmpty: gptFieldsStillEmpty.length,
      sampleLabels: gptFieldsStillEmpty.slice(0, 4).map((f) => f.label.slice(0, 50)),
    });
    if (gptFieldsStillEmpty.length > 0 && Object.keys(answers).length === 0) {
      let err: string;
      if (!options.useChatGpt || resolveMeta.earlyReturnReason === "useChatGpt_disabled") {
        err =
          'No answers for application questions — enable "Use ChatGPT" in the bid panel or answer them manually.';
      } else if (resolveMeta.earlyReturnReason === "no_pending_questions") {
        err =
          "No application questions were queued for ChatGPT (form scan may be incomplete). Wait for the full form to load, then re-run the bid.";
      } else if (resolveMeta.waitedForGpt && resolveMeta.parsedKeyCount === 0) {
        err =
          "ChatGPT responded but the answer JSON could not be parsed. Check the service worker console for [Udung BG] GPT raw response, then re-run.";
      } else if (!resolveMeta.waitedForGpt) {
        err =
          "ChatGPT was not consulted for this bid (no pending questions). Re-run after the apply form fully loads.";
      } else {
        err =
          "ChatGPT answers could not be mapped to form fields. Ensure the QA worker is running on chatgpt.com and re-run the bid.";
      }
      await updateBidJobStatusApi(job.runFolder, job.filename, "failed", err);
      return finish({ status: "failed", error: err });
    }

    const scanFieldsForFill =
      greenhouseRemixEmbed && scanRes.fields?.length
        ? attachResolvedAnswersToScanFields(scanRes.fields, answers, gptQuestionLabels)
        : scanRes.fields;

    console.log("[Udung BG] sending fillBidForm answers pass", {
      answerKeyCount: Object.keys(answers).length,
      gptQuestionLabelCount: gptQuestionLabels.length,
      answerSample: Object.entries(answers)
        .slice(0, 15)
        .map(([key, value]) => ({
          key: key.slice(0, 80),
          answer: value.slice(0, 80),
        })),
      customQuestions:
        scanFieldsForFill
          ?.filter((f) => isGreenhouseCustomQuestionKey(f.key))
          .map((f) => ({
            key: f.key,
            label: f.label.slice(0, 70),
            resolvedAnswer:
              (f as { resolvedAnswer?: string }).resolvedAnswer?.slice(0, 80) || "",
            answerByKey: answers[f.key]?.slice(0, 80) || "",
          })) ?? [],
    });

    status("Filling remaining answers...");
    let fillRes: {
      ok?: boolean;
      filledCount?: number;
      unanswered?: { label: string; key?: string }[];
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
        scanFields: scanFieldsForFill,
        greenhouseRemixEmbed,
        gptQuestionLabels: options.useChatGpt ? gptQuestionLabels : undefined,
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
    const applicationUnanswered = unanswered.filter(
      (field) =>
        !isDirectProfileFieldLabel(field.label) &&
        ((field.key ? isGreenhouseCustomQuestionKey(field.key) : false) ||
          /sponsor|immigration|learn about|how did you learn|how did you hear/i.test(field.label))
    );
    const reportUnanswered = applicationUnanswered.length ? applicationUnanswered : unanswered;
    if (reportUnanswered.length > 0) {
      const err = `Needs manual answers: ${reportUnanswered.map((u) => u.label).slice(0, 3).join(", ")}`;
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
