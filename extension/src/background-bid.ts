import {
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
  matchPersonalAnswerToOptions,
  isGreenhouseAsyncLocationLabel,
  profileTextAnswerFromJob,
} from "./answer-bank-classify";
import {
  applyBatchAnswersToFields,
  findAnswerByLabelVariants,
  findAnswerForInputName,
  findBatchAnswerForLabel,
  findVisaSponsorshipAnswer,
  findAnswerInParsedObject,
  isDirectProfileFieldLabel,
  isLinkedInProfileLabel,
  isAnswerEchoOfFieldLabel,
  isVisaSponsorshipQuestionLabel,
  isWorkAuthorizationQuestionLabel,
  findWorkAuthorizationAnswer,
  normalizeQuestionKey,
  parseBatchQaJsonResponse,
  parseLeverBatchQaJsonResponse,
  parseRawBatchJson,
  LEVER_BATCH_CHUNK_SIZE,
  questionLabelForMatch,
  questionLabelsMatchForFuzzy,
} from "./chatgpt-parse";
import {
  ripplingAddressComponentAnswer,
  ripplingApplyUrl,
  ripplingCurrentlyEmployedAnswer,
  ripplingEmploymentDateAnswer,
} from "./bid-rippling";
import {
  isLeverAddressComponentLabel,
  isLeverCardInputName,
  isLeverCurrentLocationLabel,
  applyLeverTemplateCardAnswers,
  backfillLeverCardAnswersFromLabels,
  buildLeverCardAnswerMap,
  forceLeverAnswersFromPendingIndex,
  hydrateLeverCardAnswers,
  leverGptKeyForField,
  leverPromptLabelForField,
  mapLeverBatchAnswersToNamedFields,
  pickRicherCardTemplates,
  pendingIndexForLeverField,
  storeLeverFieldAnswer,
} from "./bid-lever";
import { workableApplyUrl, workableLocationAnswer } from "./bid-workable";
import { ashbyLocationAnswer, isAshbyLocationLabel } from "./bid-ashby";
import { isConnectionError, sendTabMessage } from "./tab-messaging";
import {
  bidSubmitConfirmationTimeoutMs,
  isBidSubmitConfirmationUrl,
  isGreenhouseSubmitConfirmationUrl,
} from "./bid-submit";
import {
  greenhouseHispanicEthnicityAnswerFromMap,
  isGreenhouseHispanicEthnicityNoAnswer,
  isGreenhouseRaceFieldLabel,
} from "./bid-greenhouse-eeoc";
import { isGreenhouseCustomQuestionKey } from "./bid-greenhouse";
import {
  buildCoverLetterDocx,
  extractCoverLetterTextFromAnswers,
  isCoverLetterQuestionLabel,
} from "./cover-letter-docx";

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
  if (platform === "jobdiva") {
    return { fillScope: "required_only", gptScope: "all_required" };
  }
  if (platform === "applytojob") {
    return { fillScope: "required_only", gptScope: "all_required" };
  }
  if (platform === "gem") {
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

async function readTabUrl(tabId: number): Promise<string | null> {
  try {
    const tab = await chrome.tabs.get(tabId);
    return tab.url ?? null;
  } catch {
    return null;
  }
}

async function waitForGreenhouseConfirmationInTab(
  tabId: number,
  timeoutMs = 15000
): Promise<boolean> {
  const immediate = await readTabUrl(tabId);
  if (immediate && isGreenhouseSubmitConfirmationUrl(immediate)) return true;

  return new Promise((resolve) => {
    let done = false;
    const finish = (value: boolean) => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      resolve(value);
    };

    const onUpdated = (
      updatedId: number,
      info: chrome.tabs.TabChangeInfo,
      tab: chrome.tabs.Tab
    ) => {
      if (updatedId !== tabId) return;
      const nextUrl = tab.url ?? info.url ?? "";
      if (nextUrl && isGreenhouseSubmitConfirmationUrl(nextUrl)) {
        finish(true);
      }
    };

    chrome.tabs.onUpdated.addListener(onUpdated);

    const deadline = Date.now() + timeoutMs;
    const poll = async () => {
      while (!done && Date.now() < deadline) {
        const url = await readTabUrl(tabId);
        if (url && isGreenhouseSubmitConfirmationUrl(url)) {
          finish(true);
          return;
        }
        await sleep(350);
      }
      if (!done) {
        const url = await readTabUrl(tabId);
        finish(Boolean(url && isGreenhouseSubmitConfirmationUrl(url)));
      }
    };

    const timer = setTimeout(() => finish(false), timeoutMs);
    void poll();
  });
}

async function waitForBidSubmitConfirmationInTab(
  tabId: number,
  platform: BidPlatform,
  timeoutMs = 15000
): Promise<boolean> {
  if (platform === "greenhouse") {
    return waitForGreenhouseConfirmationInTab(tabId, timeoutMs);
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const url = await readTabUrl(tabId);
    if (url && isBidSubmitConfirmationUrl(platform, url)) return true;
    try {
      const res = await sendTabMessage<{ submitted?: boolean }>(tabId, {
        action: "checkBidSubmitted",
        platform,
      });
      if (res.submitted) return true;
    } catch (err) {
      if (isConnectionError(err)) {
        await sleep(500);
        const urlAfter = await readTabUrl(tabId);
        if (urlAfter && isBidSubmitConfirmationUrl(platform, urlAfter)) return true;
      }
    }
    await sleep(350);
  }

  const finalUrl = await readTabUrl(tabId);
  if (finalUrl && isBidSubmitConfirmationUrl(platform, finalUrl)) return true;
  try {
    const res = await sendTabMessage<{ submitted?: boolean }>(tabId, {
      action: "checkBidSubmitted",
      platform,
    });
    return res.submitted === true;
  } catch {
    return false;
  }
}

type FillBidFormMessageResult = {
  ok?: boolean;
  filledCount?: number;
  unanswered?: { label: string; key?: string }[];
  submitted?: boolean;
  captchaRequired?: boolean;
  submitClicked?: boolean;
  verificationRequired?: boolean;
  error?: string;
};

function greenhouseConfirmationFillSuccess(): FillBidFormMessageResult {
  return { ok: true, submitted: true, filledCount: 0, unanswered: [] };
}

/** fillBidForm can hang after submit when the tab enters bfcache — watch tab URL in parallel. */
async function sendFillBidFormWatchingGreenhouseConfirmation(
  tabId: number,
  message: Record<string, unknown>,
  onConfirmed?: () => void
): Promise<FillBidFormMessageResult> {
  let settled = false;

  return new Promise((resolve, reject) => {
    const finish = (result: FillBidFormMessageResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    void waitForGreenhouseConfirmationInTab(tabId, 120000).then((confirmed) => {
      if (confirmed && !settled) {
        onConfirmed?.();
        finish(greenhouseConfirmationFillSuccess());
      }
    });

    sendTabMessage<FillBidFormMessageResult>(tabId, message)
      .then(async (res) => {
        if (settled) return;
        if (res.submitted) {
          finish(res);
          return;
        }
        const url = await readTabUrl(tabId);
        if (url && isGreenhouseSubmitConfirmationUrl(url)) {
          onConfirmed?.();
          finish({ ...res, ok: true, submitted: true });
          return;
        }
        finish(res);
      })
      .catch(async (err) => {
        if (settled) return;
        const url = await readTabUrl(tabId);
        if (url && isGreenhouseSubmitConfirmationUrl(url)) {
          onConfirmed?.();
          finish(greenhouseConfirmationFillSuccess());
          return;
        }
        reject(err);
      });
  });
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
  field: { key: string; label: string; maxLength?: number; inputName?: string },
  value: string
): void {
  const trimmed = truncateAnswer(value.trim(), field.maxLength);
  if (field.inputName) {
    storeLeverFieldAnswer(answers, field, trimmed);
    const matchLabel = questionLabelForMatch(field.label);
    answers[normalizeQuestionKey(field.label)] = trimmed;
    answers[normalizeQuestionKey(matchLabel)] = trimmed;
    answers[matchLabel.toLowerCase()] = trimmed;
    return;
  }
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

function greenhouseRemixGptKeyForField(field: { key: string; label: string }): string | undefined {
  const bareKey = field.key.replace(/^gh-/, "");
  if (isGreenhouseCustomQuestionKey(bareKey)) return bareKey;
  if (bareKey === "candidate-location" || isGreenhouseAsyncLocationLabel(field.label)) {
    return "candidate-location";
  }
  if (
    bareKey === "race" ||
    bareKey === "gender" ||
    bareKey === "hispanic_ethnicity" ||
    bareKey === "veteran_status" ||
    bareKey === "disability_status" ||
    isGreenhouseRaceFieldLabel(field.label)
  ) {
    return bareKey === "race" || isGreenhouseRaceFieldLabel(field.label) ? "race" : bareKey;
  }
  return undefined;
}

function useStableIdGptBatch(platform: BidPlatform, greenhouseRemixEmbed?: boolean): boolean {
  return platform === "lever" || (platform === "greenhouse" && greenhouseRemixEmbed === true);
}

function shouldResolveField(
  field: {
    label: string;
    key: string;
    type: string;
    required?: boolean;
    inputName?: string;
  },
  platform: BidPlatform,
  useChatGpt = false,
  opts?: { greenhouseRemixEmbed?: boolean }
): boolean {
  if (field.type === "file") return false;
  if (platform === "greenhouse") {
    const bareKey = field.key.replace(/^gh-/, "");
    if (isGreenhouseCustomQuestionKey(bareKey)) return field.required !== false;
  }
  // Required LinkedIn URL fields go to GPT (profile JSON often has no linkedin).
  if (isLinkedInProfileLabel(field.label)) {
    if (platform === "gem" && field.key === "gem-linkedin") return false;
    return field.required === true;
  }
    if (useChatGpt) {
    if (platform === "rippling") {
      if (field.key === "rippling-sms_opt_in") return false;
      return field.required === true;
    }
    if (platform === "ashby") {
      if (isAshbyLocationLabel(field.label)) return false;
      return field.required === true;
    }
    if (platform === "workable") {
      if (isDirectProfileFieldLabel(field.label)) return false;
      const bareKey = field.key.replace(/^workable-/, "");
      if (/^(firstname|lastname|name|email|phone|address)$/i.test(bareKey)) return false;
      return field.required === true;
    }
    if (platform === "jobdiva") {
      if (/^(jobdiva-firstname|jobdiva-lastname|jobdiva-email|jobdiva-phone|jobdiva-resume)$/i.test(field.key)) {
        return false;
      }
      if (isDirectProfileFieldLabel(field.label)) return false;
      return field.required === true;
    }
    if (platform === "applytojob") {
      if (/^applytojob-(firstname|lastname|email|phone|resume)$/i.test(field.key)) {
        return false;
      }
      if (isDirectProfileFieldLabel(field.label)) return false;
      return field.required === true;
    }
    if (platform === "gem") {
      if (/^gem-(firstname|lastname|email|linkedin|phone|resume)$/i.test(field.key)) {
        return false;
      }
      if (isDirectProfileFieldLabel(field.label)) return false;
      return field.required === true;
    }
    if (platform === "greenhouse" && opts?.greenhouseRemixEmbed) {
      const bareKey = field.key.replace(/^gh-/, "");
      if (/^(first_name|last_name|preferred_name|email|phone|country|resume|resume_text)$/i.test(bareKey)) {
        return false;
      }
      if (isGreenhouseAsyncLocationLabel(field.label) || bareKey === "candidate-location") return false;
      if (isDirectProfileFieldLabel(field.label)) return false;
      if (isGreenhouseCustomQuestionKey(bareKey)) return true;
      if (!field.required) return false;
      return true;
    }
    return field.required === true;
  }
  if (platform === "rippling") {
    if (field.key === "rippling-sms_opt_in") return false;
    return field.required === true;
  }
  if (platform === "ashby" && isAshbyLocationLabel(field.label)) return false;
  if (platform === "workable") return field.required === true;
  if (platform === "jobdiva") return field.required === true;
  if (platform === "applytojob") return field.required === true;
  if (platform === "gem") return field.required === true;
  const scope = gptScopeForPlatform(platform);
  if (scope === "all_non_profile") return true;
  if (!field.required) return false;
  // Remix embed: GPT for application questions only — profile fields filled from profile pass.
  if (platform === "greenhouse" && opts?.greenhouseRemixEmbed) {
    const bareKey = field.key.replace(/^gh-/, "");
    if (/^(first_name|last_name|preferred_name|email|phone|country|resume|resume_text)$/i.test(bareKey)) {
      return false;
    }
    if (isGreenhouseAsyncLocationLabel(field.label) || bareKey === "candidate-location") return false;
    if (isDirectProfileFieldLabel(field.label)) return false;
    if (isGreenhouseCustomQuestionKey(bareKey)) return true;
    if (!field.required) return false;
    return true;
  }
  // Standard name/email/phone/resume fields — filled from profile, not GPT.
  // Application questions that mention phone/email (e.g. SMS consent) still go to GPT.
  if (isDirectProfileFieldLabel(field.label)) {
    if (
      platform === "lever" &&
      isLeverCardInputName(field.inputName) &&
      isLeverAddressComponentLabel(field.label)
    ) {
      return true;
    }
    return false;
  }
  if (platform === "greenhouse" && isGreenhouseAsyncLocationLabel(field.label)) return false;
  if (platform === "lever" && isLeverCurrentLocationLabel(field.label)) return false;
  return true;
}

function dedupeScanFields<
  T extends { label: string; key: string; options?: string[]; required?: boolean; inputName?: string }
>(fields: T[]): T[] {
  const byKey = new Map<string, T>();
  for (const field of fields) {
    const existing = byKey.get(field.key);
    if (!existing) {
      byKey.set(field.key, field);
      continue;
    }
    if ((field.options?.length ?? 0) > (existing.options?.length ?? 0)) {
      byKey.set(field.key, { ...existing, ...field, options: field.options });
    } else if (field.required && !existing.required) {
      byKey.set(field.key, { ...existing, required: true });
    }
  }
  return Array.from(byKey.values());
}

function greenhouseCustomScanFields<
  T extends { key: string; label: string; required?: boolean; options?: string[] }
>(fields: T[]): T[] {
  return fields.filter((field) => isGreenhouseCustomQuestionKey(field.key.replace(/^gh-/, "")));
}

function logGreenhouseGptPipeline<
  T extends { key: string; label: string; required?: boolean; options?: string[] }
>(stage: string, fields: T[], extra?: Record<string, unknown>): void {
  const custom = greenhouseCustomScanFields(fields);
  console.log(`[Udung BG] greenhouse GPT pipeline — ${stage}`, {
    totalFields: fields.length,
    customQuestionCount: custom.length,
    customQuestions: custom.map((field) => ({
      key: field.key,
      required: field.required,
      optionCount: field.options?.length ?? 0,
      label: field.label.slice(0, 72),
    })),
    ...extra,
  });
}

function greenhouseRemixPendingExclusionReason(
  field: { label: string; key: string; type: string; required?: boolean; inputName?: string },
  answers: Record<string, string>,
  platform: BidPlatform,
  useChatGpt: boolean,
  resolveOpts: { greenhouseRemixEmbed?: boolean }
): string | null {
  if (!shouldResolveField(field, platform, useChatGpt, resolveOpts)) {
    const bareKey = field.key.replace(/^gh-/, "");
    return `shouldResolveField=false (required=${String(field.required)}, bareKey=${bareKey})`;
  }
  if (answers[field.key]?.trim()) return `answerAlreadySet:field.key=${field.key}`;
  if (platform === "lever" && field.inputName) return null;
  const bareKey = field.key.replace(/^gh-/, "");
  if (resolveOpts.greenhouseRemixEmbed && isGreenhouseCustomQuestionKey(bareKey)) {
    if (answers[bareKey]?.trim()) return `answerAlreadySet:bareKey=${bareKey}`;
    return null;
  }
  const labelKey = normalizeQuestionKey(field.label);
  if (answers[labelKey]?.trim()) return `answerAlreadySet:normalizeQuestionKey(label)`;
  return null;
}

/** Merge a post-resume scan into the initial scan (Lever may reveal card fields after upload). */
function mergeScanFields<
  T extends {
    label: string;
    key: string;
    inputName?: string;
    options?: string[];
    required?: boolean;
  }
>(base: T[], fresh: T[]): T[] {
  const byKey = new Map<string, T>();
  for (const field of base) byKey.set(field.key, field);
  for (const field of fresh) {
    const existing = byKey.get(field.key);
    if (!existing) {
      byKey.set(field.key, field);
      continue;
    }
    byKey.set(field.key, {
      ...existing,
      ...field,
      required: existing.required === true || field.required === true,
      label: field.label.length > existing.label.length ? field.label : existing.label,
      options:
        (field.options?.length ?? 0) > (existing.options?.length ?? 0)
          ? field.options
          : existing.options,
    });
  }
  return Array.from(byKey.values());
}

function countLeverCardScanFields(
  fields?: Array<{ label: string; key: string; inputName?: string }>
): number {
  return fields?.filter((f) => f.inputName?.startsWith("cards[")).length ?? 0;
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

function dedupeFieldsForGptPending<T extends { label: string; key: string }>(
  fields: T[],
  platform: BidPlatform,
  greenhouseRemixEmbed?: boolean
): T[] {
  // Greenhouse / Remix custom questions use unique `question_*` ids — never label-dedupe them.
  if (platform === "lever" || platform === "greenhouse" || greenhouseRemixEmbed) return fields;
  return dedupeFieldsByQuestionLabel(fields);
}

function ensureGreenhouseRemixCustomQuestionsInPending<
  T extends {
    key: string;
    label: string;
    type: string;
    required?: boolean;
    options?: string[];
    choiceMode?: "single" | "multi" | "dropdown";
    maxLength?: number;
    inputName?: string;
  }
>(uniqueFields: T[], pending: T[]): T[] {
  const pendingKeys = new Set(pending.map((field) => field.key));
  const out = [...pending];
  for (const field of uniqueFields) {
    const bareKey = field.key.replace(/^gh-/, "");
    if (!isGreenhouseCustomQuestionKey(bareKey) || field.required === false) continue;
    if (!pendingKeys.has(field.key)) {
      out.push(field);
      pendingKeys.add(field.key);
    }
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
    inputName?: string;
  }[],
  useChatGpt: boolean,
  promptConditions?: string,
  opts?: {
    greenhouseRemixEmbed?: boolean;
    cardTemplates?: Record<
      string,
      Array<{ label: string; type: string; options?: string[] }>
    >;
  }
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

  if (platform === "greenhouse" && resolveOpts.greenhouseRemixEmbed) {
    logGreenhouseGptPipeline("resolveBatch:input", fields, {
      greenhouseRemixEmbed: resolveOpts.greenhouseRemixEmbed,
    });
    logGreenhouseGptPipeline("resolveBatch:deduped", uniqueFields);
  }

  for (const field of uniqueFields) {
    if (platform === "workable") {
      const bareKey = field.key.replace(/^workable-/, "");
      if (!answers[field.key]?.trim() && bareKey === "address" && job.profileInfo?.location) {
        storeAnswer(answers, field, workableLocationAnswer(job.profileInfo));
        continue;
      }
    }
    if (platform === "ashby") {
      if (
        !answers[field.key]?.trim() &&
        isWorkAuthorizationQuestionLabel(field.label) &&
        (field.type === "radio" ||
          field.options?.some((option) => /^(yes|no)$/i.test(option.trim())))
      ) {
        const workAuth =
          findWorkAuthorizationAnswer(answers) ||
          promptConditions ||
          "Yes, authorized to work in the United States without sponsorship";
        const mapped = mapFreeformAnswerToChoiceOptions(
          field.label,
          workAuth,
          field.options ?? ["Yes", "No"]
        );
        if (mapped) storeAnswer(answers, field, mapped);
        continue;
      }
      if (
        !answers[field.key]?.trim() &&
        isAshbyLocationLabel(field.label) &&
        job.profileInfo?.location
      ) {
        storeAnswer(answers, field, ashbyLocationAnswer(job.profileInfo.location));
        continue;
      }
    }
    if (platform === "greenhouse") {
      const bareKey = field.key.replace(/^gh-/, "");
      if (
        !answers[field.key]?.trim() &&
        (isGreenhouseAsyncLocationLabel(field.label) || bareKey === "candidate-location") &&
        job.profileInfo?.location?.trim()
      ) {
        const loc = job.profileInfo.location.trim();
        storeAnswer(answers, field, loc);
        answers["candidate-location"] = loc;
        answers["gh-candidate-location"] = loc;
        continue;
      }
    }
    if (platform === "workable" && isDirectProfileFieldLabel(field.label)) {
      const fromProfile = profileTextAnswerFromJob(field.label, job.profile);
      if (fromProfile) {
        storeAnswer(answers, field, fromProfile);
        continue;
      }
      const info = job.profileInfo;
      const labelKey = field.label.trim().toLowerCase();
      if (info?.phone && labelKey.includes("phone")) {
        console.log("[Udung Workable Phone] preseed from profileInfo", {
          label: field.label,
          key: field.key,
          phone: info.phone.slice(0, 30),
        });
        storeAnswer(answers, field, info.phone);
      } else if (info?.email && labelKey.includes("email")) {
        storeAnswer(answers, field, info.email);
      } else if (info?.name) {
        if (labelKey.includes("first name")) {
          storeAnswer(answers, field, info.name.split(" ")[0] ?? info.name);
        } else if (labelKey.includes("last name")) {
          storeAnswer(answers, field, info.name.split(" ").slice(1).join(" ") || info.name);
        }
      } else if (info?.location && (labelKey.includes("address") || labelKey.includes("location"))) {
        storeAnswer(answers, field, info.location);
      }
    }
    if (!answers[field.key]?.trim() && isLinkedInProfileLabel(field.label)) {
      const linkedin =
        job.profileInfo?.linkedin?.trim() ||
        profileTextAnswerFromJob(field.label, job.profile)?.trim() ||
        "";
      if (linkedin) {
        storeAnswer(answers, field, linkedin);
        continue;
      }
    }
  }

  if (platform === "greenhouse") {
    const hispanicAnswer = greenhouseHispanicEthnicityAnswerFromMap(answers);
    for (const field of uniqueFields) {
      const labelKey = normalizeQuestionKey(questionLabelForMatch(field.label));
      const isRaceField =
        field.key === "gh-race" || labelKey.includes("identify your race");
      if (!isRaceField) continue;
      if (!isGreenhouseHispanicEthnicityNoAnswer(hispanicAnswer)) {
        delete answers[field.key];
        delete answers[normalizeQuestionKey(field.label)];
        continue;
      }
      if (answers[field.key]?.trim() || answers[normalizeQuestionKey(field.label)]) continue;
      const mapped = matchPersonalAnswerToOptions(
        field.label,
        field.options ?? [
          "Decline To Self Identify",
          "Decline to Self Identify",
          "I do not wish to answer",
          "I don't wish to answer",
        ]
      );
      if (mapped) storeAnswer(answers, field, mapped);
    }
  }

  if (platform === "rippling") {
    for (const field of uniqueFields) {
      if (answers[field.key]?.trim()) continue;
      const addressValue = ripplingAddressComponentAnswer(
        field.label,
        job.profileInfo,
        job.profile
      );
      if (addressValue) storeAnswer(answers, field, addressValue);
    }
    for (const field of uniqueFields) {
      if (answers[field.key]?.trim()) continue;
      const labelKey = normalizeQuestionKey(questionLabelForMatch(field.label));
      if (labelKey.includes("signature") && labelKey.includes("full name") && job.profileInfo.name) {
        storeAnswer(answers, field, job.profileInfo.name);
      }
      if (field.type === "checkbox" && field.options?.length) {
        if (
          /agree|certify|read and agree|acknowledge|consent|legal acknowledgment/i.test(labelKey) ||
          field.options.some((opt) => /read and agree/i.test(opt))
        ) {
          storeAnswer(answers, field, field.options[0]);
        }
      }
      const employedAnswer = ripplingCurrentlyEmployedAnswer(field.label, field.options);
      if (employedAnswer) storeAnswer(answers, field, employedAnswer);
      const employmentDate = ripplingEmploymentDateAnswer(field.label, job.profile);
      if (employmentDate) storeAnswer(answers, field, employmentDate);
      if (field.key === "rippling-sms_opt_in") {
        storeAnswer(
          answers,
          field,
          field.options?.find((opt) => /do not consent/i.test(opt)) ??
            field.options?.find((opt) => /^no\b/i.test(opt.trim())) ??
            "No - I do not consent to receiving text messages"
        );
      }
    }
  }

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

  const filteredPending = uniqueFields.filter((field) => {
    const exclusion = greenhouseRemixPendingExclusionReason(
      field,
      answers,
      platform,
      useChatGpt,
      resolveOpts
    );
    return exclusion === null;
  });

  if (platform === "greenhouse" && resolveOpts.greenhouseRemixEmbed) {
    const excluded = uniqueFields
      .map((field) => ({
        field,
        reason: greenhouseRemixPendingExclusionReason(
          field,
          answers,
          platform,
          useChatGpt,
          resolveOpts
        ),
      }))
      .filter((entry) => entry.reason !== null);
    const customExcluded = excluded.filter((entry) =>
      isGreenhouseCustomQuestionKey(entry.field.key.replace(/^gh-/, ""))
    );
    console.log("[Udung BG] greenhouse GPT pipeline — pending filter", {
      uniqueFieldCount: uniqueFields.length,
      filteredPendingCount: filteredPending.length,
      customPendingCount: greenhouseCustomScanFields(filteredPending).length,
      customExcluded: customExcluded.map((entry) => ({
        key: entry.field.key,
        required: entry.field.required,
        reason: entry.reason,
        label: entry.field.label.slice(0, 72),
      })),
      prefillAnswerKeys: Object.keys(answers).filter((key) => /^question_/i.test(key)),
    });
  }

  let pending = dedupeFieldsForGptPending(
    filteredPending,
    platform,
    resolveOpts.greenhouseRemixEmbed
  );

  if (platform === "greenhouse" && resolveOpts.greenhouseRemixEmbed) {
    const beforeEnsure = pending.length;
    pending = ensureGreenhouseRemixCustomQuestionsInPending(uniqueFields, pending);
    if (pending.length !== beforeEnsure) {
      console.log("[Udung BG] greenhouse GPT pipeline — ensured custom questions in pending", {
        beforeEnsure,
        afterEnsure: pending.length,
        added: pending
          .slice(beforeEnsure)
          .map((field) => field.key.replace(/^gh-/, "")),
      });
    }
  }

  const gptPromptLabel = (field: (typeof pending)[number]) =>
    platform === "lever" ? leverPromptLabelForField(field, pending) : field.label;

  const gptAnswerKey = (field: (typeof pending)[number]) => {
    if (platform === "lever") return leverGptKeyForField(field);
    const remixKey = resolveOpts.greenhouseRemixEmbed
      ? greenhouseRemixGptKeyForField(field)
      : undefined;
    if (remixKey) return remixKey;
    return gptPromptLabel(field);
  };

  const stableIdBatch = useStableIdGptBatch(platform, resolveOpts.greenhouseRemixEmbed);

  if (platform === "greenhouse" && resolveOpts.greenhouseRemixEmbed) {
    logGreenhouseGptPipeline("resolveBatch:pending", pending, {
      stableIdBatch,
      gptKeys: pending.map((field) => greenhouseRemixGptKeyForField(field) ?? field.key),
    });
  }

  const coverLetterFileField = uniqueFields.find(
    (field) =>
      field.type === "file" &&
      field.required === true &&
      isCoverLetterQuestionLabel(field.label)
  );
  if (useChatGpt && coverLetterFileField) {
    const coverLabel = coverLetterFileField.label.trim() || "Cover Letter";
    const hasCoverInPending = pending.some((f) => isCoverLetterQuestionLabel(f.label));
    if (!hasCoverInPending) {
      pending = dedupeFieldsByQuestionLabel([
        ...pending,
        {
          key: "gh-cover_letter_text",
          label: coverLabel,
          type: "textarea",
          required: true,
        },
      ]);
    }
  }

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
      gptQuestionLabels: pending.map((field) => gptAnswerKey(field)),
      meta: {
        waitedForGpt: false,
        earlyReturnReason: !useChatGpt ? "useChatGpt_disabled" : "no_pending_questions",
        pendingCount: pending.length,
        parsedKeyCount: 0,
      },
    };
  }

  const pendingChunks: (typeof pending)[] =
    platform === "lever" && pending.length > LEVER_BATCH_CHUNK_SIZE
      ? Array.from(
          { length: Math.ceil(pending.length / LEVER_BATCH_CHUNK_SIZE) },
          (_, i) =>
            pending.slice(
              i * LEVER_BATCH_CHUNK_SIZE,
              (i + 1) * LEVER_BATCH_CHUNK_SIZE
            )
        )
      : [pending];

  const batchAnswers: Record<string, string> = {};
  let parsedBatch: unknown = null;
  let lastQaJobId: string | undefined;

  for (let chunkIndex = 0; chunkIndex < pendingChunks.length; chunkIndex++) {
    const chunk = pendingChunks[chunkIndex]!;
    const chunkTotal = pendingChunks.length;

    const prompt = buildBatchQuestionsJsonPrompt({
      questions: chunk.map((field) => ({
        label: platform === "lever" ? field.label : gptPromptLabel(field),
        inputName:
          platform === "lever"
            ? leverGptKeyForField(field)
            : greenhouseRemixGptKeyForField(field),
        type: field.type,
        options: field.options,
        choiceMode: field.choiceMode,
        maxLength: field.maxLength,
      })),
      answerKeyField: stableIdBatch ? "inputName" : "label",
      responseFormat: stableIdBatch ? "array" : "object",
      company: job.company,
      title: job.title,
      jdSnippet: job.jd.slice(0, 1500),
      profile: job.profile,
      conditions: promptConditions,
      batchPart:
        chunkTotal > 1 ? { index: chunkIndex, total: chunkTotal } : undefined,
    });

    const qaJob = await createQaJob({
      questionLabel:
        chunkTotal > 1
          ? `Application questions (${job.company}) ${chunkIndex + 1}/${chunkTotal}`
          : `Application questions (${job.company})`,
      prompt,
      profileId: job.profileId,
      fieldType: "batch",
      context: {
        batch: true,
        company: job.company,
        title: job.title,
        platform: job.platform,
        bidFilename: job.filename,
        questionCount: chunk.length,
        batchIndex: chunkIndex,
        batchTotal: chunkTotal,
        questionIds: chunk.map((field) => gptAnswerKey(field)),
        questionLabels: chunk.map((field) => gptAnswerKey(field)),
      },
    });

    console.log("[Udung BG] waiting for GPT QA job", {
      qaJobId: qaJob.id,
      chunkIndex: chunkIndex + 1,
      chunkTotal,
      pendingCount: chunk.length,
      pendingLabels: chunk.map((f) => f.label.slice(0, 70)),
    });

    const answered = await waitForQaAnswer(qaJob.id, { timeoutMs: 240000 });
    const raw = answered.rawChatGptResponse || answered.answer || "";
    const chunkPending = chunk.map((field) => ({
      label: field.label,
      inputName: gptAnswerKey(field),
    }));
    const chunkAnswers = stableIdBatch
      ? parseLeverBatchQaJsonResponse(raw, chunkPending)
      : parseBatchQaJsonResponse(raw, {
          questionLabels: chunk.map((field) => gptAnswerKey(field)),
        });

    const parsedIds = new Set(
      Object.keys(chunkAnswers).filter((k) => k.startsWith("cards[") || k === "name" || k === "email" || k === "phone")
    );

    console.log("[Udung BG] GPT raw response from QA job", {
      qaJobId: qaJob.id,
      chunkIndex: chunkIndex + 1,
      chunkTotal,
      status: answered.status,
      rawLength: raw.length,
      expectedCount: chunk.length,
      parsedKeyCount: parsedIds.size,
      usedRawChatGptResponse: Boolean(answered.rawChatGptResponse?.trim()),
      answerFieldLength: answered.answer?.length ?? 0,
      rawPreview: raw.slice(0, 800),
      parsedEntries: Object.entries(chunkAnswers)
        .filter(([key]) => key.startsWith("cards[") || ["name", "email", "phone"].includes(key))
        .slice(0, 8)
        .map(([key, value]) => ({
          key: key.slice(0, 80),
          answer: value.slice(0, 80),
        })),
    });

    if (parsedIds.size < Math.min(chunk.length, 3)) {
      console.warn("[Udung BG] GPT batch chunk under-filled", {
        chunkIndex: chunkIndex + 1,
        expected: chunk.length,
        parsed: parsedIds.size,
        rawTail: raw.slice(-400),
      });
    }

    Object.assign(batchAnswers, chunkAnswers);
    parsedBatch = parseRawBatchJson(raw);
    lastQaJobId = qaJob.id;
  }

  const questionLabels = pending.map((field) => gptAnswerKey(field));
  for (const [key, value] of Object.entries(batchAnswers)) {
    const trimmed = value?.trim();
    if (trimmed) answers[key] = trimmed;
  }
  if (platform === "lever" && opts?.cardTemplates) {
    const templateMap = applyLeverTemplateCardAnswers({
      answers,
      batchAnswers,
      cardTemplates: opts.cardTemplates,
      pending,
      questionLabels,
      parsedBatch,
      profileInfo: job.profileInfo,
      profileRecord: job.profile,
    });
    console.log("[Udung BG] lever template card answers applied", {
      templateCardCount: Object.keys(opts.cardTemplates).length,
      mappedCount: Object.keys(templateMap).length,
      street: templateMap["cards[2ff575bd-e7c8-4226-b10c-3ee208d63806][field2]"]?.slice(0, 80) || "",
      sponsorship:
        templateMap["cards[2651cb46-966d-4965-9485-9356468fae9b][field4]"]?.slice(0, 40) || "",
      attendanceEnd:
        templateMap["cards[568d9ff2-76d4-42a1-9b30-5786deca7798][field5]"]?.slice(0, 40) || "",
      batchStreet:
        batchAnswers["cards[2ff575bd-e7c8-4226-b10c-3ee208d63806][field2]"] ||
        batchAnswers["Street"] ||
        batchAnswers["street"] ||
        "",
      rawStreet: findAnswerInParsedObject(parsedBatch, "Street")?.slice(0, 80) || "",
    });
  }
  if (platform === "lever") {
    backfillLeverCardAnswersFromLabels(uniqueFields, [batchAnswers, answers], answers);
  }
  const gptFields = uniqueFields.filter((field) =>
    shouldResolveField(field, platform, useChatGpt, resolveOpts)
  );
  if (platform === "lever") {
    for (const field of pending) {
      const inputName = gptAnswerKey(field);
      const ans = findAnswerForInputName(batchAnswers, inputName);
      if (ans) storeAnswer(answers, field, ans);
    }
    for (const field of uniqueFields) {
      if (!field.inputName || answers[field.key]?.trim()) continue;
      const ans = findAnswerForInputName(batchAnswers, field.inputName);
      if (ans) storeAnswer(answers, field, ans);
    }
  } else if (stableIdBatch) {
    Object.assign(answers, applyBatchAnswersToFields(pending, batchAnswers, answers, { questionLabels }));
    for (const field of pending) {
      const inputName = gptAnswerKey(field);
      const ans = findAnswerForInputName(batchAnswers, inputName);
      if (ans) storeAnswer(answers, field, ans);
    }
  } else {
    Object.assign(answers, applyBatchAnswersToFields(pending, batchAnswers, answers, { questionLabels }));

    for (const [index, field] of pending.entries()) {
      const ans =
        findBatchAnswerForLabel(batchAnswers, gptAnswerKey(field), { index, questionLabels }) ??
        batchAnswers[String(index + 1)]?.trim() ??
        batchAnswers[String(index)]?.trim();
      if (ans) storeAnswer(answers, field, ans);
    }

    for (const field of uniqueFields) {
      if (answers[field.key]?.trim()) continue;
      const pendingIndex = pendingIndexForLeverField(field, pending);
      if (pendingIndex < 0) continue;
      const ans =
        answers[String(pendingIndex + 1)]?.trim() ??
        answers[String(pendingIndex)]?.trim() ??
        findBatchAnswerForLabel(batchAnswers, gptAnswerKey(pending[pendingIndex]), {
          index: pendingIndex,
          questionLabels,
        });
      if (ans) storeAnswer(answers, field, ans);
    }

    for (const field of gptFields) {
      if (answers[field.key]) continue;
      const pendingIndex = pendingIndexForLeverField(field, pending);
      const ans = findBatchAnswerForLabel(
        batchAnswers,
        pendingIndex >= 0 ? gptAnswerKey(pending[pendingIndex]) : field.label,
        {
          index: pendingIndex >= 0 ? pendingIndex : undefined,
          questionLabels,
        }
      );
      if (ans) storeAnswer(answers, field, ans);
    }

    for (const field of uniqueFields) {
      if (answers[field.key]?.trim()) continue;
      if (!shouldResolveField(field, platform, useChatGpt, resolveOpts)) continue;
      const pendingIndex = pendingIndexForLeverField(field, pending);
      const promptLabel =
        pendingIndex >= 0 ? gptAnswerKey(pending[pendingIndex]) : field.label;
      const ans =
        findBatchAnswerForLabel(batchAnswers, promptLabel, {
          index: pendingIndex >= 0 ? pendingIndex : undefined,
          questionLabels,
        }) ??
        findBatchAnswerForLabel(answers, promptLabel, {
          index: pendingIndex >= 0 ? pendingIndex : undefined,
          questionLabels,
        });
      if (ans) storeAnswer(answers, field, ans);
    }
  }

  if (platform === "lever") {
    forceLeverAnswersFromPendingIndex(pending, batchAnswers, questionLabels, answers);
    mapLeverBatchAnswersToNamedFields({
      fields: uniqueFields,
      pending,
      batchAnswers,
      answers,
      questionLabels,
      promptLabelFor: (field, index) => gptAnswerKey(pending[index] ?? field),
    });
    backfillLeverCardAnswersFromLabels(uniqueFields, [batchAnswers, answers], answers);
    hydrateLeverCardAnswers(uniqueFields, answers, {
      gptQuestionLabels: questionLabels,
      cardTemplates: opts?.cardTemplates,
    });
    for (const field of uniqueFields) {
      if (field.type !== "radio" && field.type !== "checkbox") continue;
      if (!isLeverCardInputName(field.inputName)) continue;
      if (answers[field.key]?.trim()) continue;
      const ans =
        findAnswerForInputName(batchAnswers, field.inputName) ??
        findAnswerForInputName(answers, field.inputName);
      if (ans) storeLeverFieldAnswer(answers, field, ans);
    }
    const personalLabels = ["Street", "City", "State", "Zip Code", "Country"];
    console.log("[Udung BG] lever personal info answer keys after map", {
      personalFields: uniqueFields
        .filter((f) => personalLabels.includes(f.label) && f.inputName?.startsWith("cards["))
        .map((f) => ({
          label: f.label,
          key: f.key,
          inputName: f.inputName,
          mappedAnswer: answers[f.key]?.slice(0, 80) || "",
          labelKeyAnswer: answers[normalizeQuestionKey(f.label)]?.slice(0, 80) || "",
          inputNameAnswer: f.inputName ? answers[f.inputName]?.slice(0, 80) || "" : "",
        })),
      batchStreet:
        batchAnswers["cards[2ff575bd-e7c8-4226-b10c-3ee208d63806][field2]"] ||
        batchAnswers["Street"] ||
        batchAnswers["street"] ||
        "",
      batchCity: batchAnswers["City"] || batchAnswers["city"] || "",
    });
  }

  const fieldMapping = pending.map((field) => ({
    key: field.key,
    inputName: field.inputName?.slice(0, 60) || "",
    label: field.label.slice(0, 70),
    mappedAnswer: answers[field.key]?.slice(0, 80) || "",
    fromBatch: findAnswerForInputName(batchAnswers, gptAnswerKey(field))?.slice(0, 80),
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
    gptQuestionLabels: pending.map((field) => gptAnswerKey(field)),
    meta: {
      waitedForGpt: true,
      pendingCount: pending.length,
      parsedKeyCount: Object.keys(batchAnswers).filter(
        (k) => k.startsWith("cards[") || k === "name" || k === "email" || k === "phone"
      ).length,
      qaJobId: lastQaJobId,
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
    const bareKey = field.key.replace(/^gh-/, "");
    if (bareKey) {
      const byBareKey = gptQuestionLabels.findIndex((key) => key === bareKey);
      if (byBareKey >= 0) return byBareKey;
    }
    const inputName = (field as { inputName?: string }).inputName?.trim();
    if (inputName) {
      const byName = gptQuestionLabels.findIndex((key) => key === inputName);
      if (byName >= 0) return byName;
    }
    const snapNorm = normalizeQuestionKey(questionLabelForMatch(field.label));
    const exact = gptQuestionLabels.findIndex(
      (label) =>
        normalizeQuestionKey(questionLabelForMatch(label)) === snapNorm
    );
    if (exact >= 0) return exact;

    if (isWorkAuthorizationQuestionLabel(field.label)) {
      const idx = gptQuestionLabels.findIndex((label) =>
        isWorkAuthorizationQuestionLabel(label)
      );
      if (idx >= 0) return idx;
    }

    if (isVisaSponsorshipQuestionLabel(field.label)) {
      const idx = gptQuestionLabels.findIndex((label) =>
        isVisaSponsorshipQuestionLabel(label)
      );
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
      if (!questionLabelsMatchForFuzzy(ln, snapNorm)) continue;
      const score = Math.min(ln.length, snapNorm.length);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  return fields.map((field) => {
    const bareKey = field.key.replace(/^gh-/, "");
    const inputName = (field as { inputName?: string }).inputName?.trim();
    let resolved =
      answers[field.key]?.trim() ||
      (bareKey ? answers[bareKey]?.trim() : "") ||
      (inputName ? answers[inputName]?.trim() : "") ||
      (inputName ? answers[`lever-${inputName}`]?.trim() : "") ||
      "";

    const pendingIndex = pendingIndexForField(field);
    if (!resolved && pendingIndex >= 0) {
      const answerKey = gptQuestionLabels[pendingIndex];
      resolved =
        (inputName ? answers[inputName]?.trim() : "") ||
        (answerKey ? answers[answerKey]?.trim() : "") ||
        findBatchAnswerForLabel(answers, answerKey || field.label, {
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

    if (!resolved && isWorkAuthorizationQuestionLabel(field.label)) {
      resolved = findWorkAuthorizationAnswer(answers)?.trim() || "";
    }

    if (!resolved && (field.type === "select" || field.options?.length)) {
      if (isVisaSponsorshipQuestionLabel(field.label)) {
        const sponsorship = findVisaSponsorshipAnswer(answers);
        if (sponsorship) {
          const mapped = mapFreeformAnswerToChoiceOptions(
            field.label,
            sponsorship,
            field.options ?? ["Yes", "No"]
          );
          if (mapped) resolved = mapped;
        }
        if (!resolved) {
          for (const [rawKey, value] of Object.entries(answers)) {
            const v = value.trim();
            if (!v || rawKey === "country" || rawKey === "gh-country") continue;
            if (!isVisaSponsorshipQuestionLabel(rawKey)) continue;
            const mapped = mapFreeformAnswerToChoiceOptions(
              field.label,
              v,
              field.options ?? ["Yes", "No"]
            );
            if (mapped) {
              resolved = mapped;
              break;
            }
          }
        }
      }
    }

    if (
      !resolved &&
      inputName &&
      isLeverCardInputName(inputName) &&
      isLeverAddressComponentLabel(field.label)
    ) {
      resolved = findAnswerByLabelVariants(answers, field.label)?.trim() || "";
    }

    if (!resolved && isVisaSponsorshipQuestionLabel(field.label)) {
      resolved = findVisaSponsorshipAnswer(answers)?.trim() || "";
    }

    const isRaceField =
      bareKey === "race" || isGreenhouseRaceFieldLabel(field.label);
    if (
      isRaceField &&
      !isGreenhouseHispanicEthnicityNoAnswer(greenhouseHispanicEthnicityAnswerFromMap(answers))
    ) {
      return field;
    }

    if (!resolved) return field;

    if (
      isGreenhouseAsyncLocationLabel(field.label) &&
      isAnswerEchoOfFieldLabel(resolved, field.label)
    ) {
      const answerKey = pendingIndex >= 0 ? gptQuestionLabels[pendingIndex] : field.label;
      resolved =
        findAnswerForInputName(answers, answerKey)?.trim() ||
        findBatchAnswerForLabel(answers, field.label, {
          index: pendingIndex >= 0 ? pendingIndex : undefined,
          questionLabels: gptQuestionLabels,
        })?.trim() ||
        "";
    }

    let matchOptions = field.options ?? ["Yes", "No"];
    if (
      bareKey === "hispanic_ethnicity" ||
      bareKey === "gender" ||
      bareKey === "veteran_status" ||
      bareKey === "disability_status" ||
      isRaceField
    ) {
      matchOptions = [
        ...new Set([
          ...matchOptions,
          "Yes",
          "No",
          "Decline To Self Identify",
          "Decline to Self Identify",
          "I do not wish to answer",
          "I don't wish to answer",
        ]),
      ];
    }

    if (
      (field.type === "select" || field.options?.length) &&
      !isGreenhouseAsyncLocationLabel(field.label)
    ) {
      const mapped = mapFreeformAnswerToChoiceOptions(field.label, resolved, matchOptions);
      if (mapped) resolved = mapped;
    }

    if (!resolved || isAnswerEchoOfFieldLabel(resolved, field.label)) return field;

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
        inputName?: string;
      }[];
      cardTemplates?: Record<
        string,
        Array<{ label: string; type: string; options?: string[] }>
      >;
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

      if (job.platform === "lever") {
        await sleep(1200);
        const rescan = await sendTabMessage<ScanBidFormResult>(tab.id, {
          action: "scanBidForm",
          platform: job.platform,
        });
        if (rescan?.ok && rescan.fields?.length) {
          const before = countLeverCardScanFields(scanRes.fields);
          const after = countLeverCardScanFields(rescan.fields);
          scanRes = {
            ...scanRes,
            fields:
              after > before
                ? rescan.fields
                : mergeScanFields(scanRes.fields ?? [], rescan.fields),
            cardTemplates: pickRicherCardTemplates(scanRes.cardTemplates, rescan.cardTemplates),
          };
          console.log("[Udung BG] lever rescan after resume", {
            beforeCardFields: before,
            afterCardFields: after,
            totalFields: scanRes.fields?.length ?? 0,
          });
        }
      }

      if (job.platform === "greenhouse" && scanRes.greenhouseRemixEmbed === true) {
        await sleep(800);
        const rescan = await sendTabMessage<ScanBidFormResult>(tab.id, {
          action: "scanBidForm",
          platform: job.platform,
        });
        if (rescan?.ok && rescan.fields?.length) {
          const before = scanRes.fields?.length ?? 0;
          scanRes = {
            ...scanRes,
            fields: mergeScanFields(scanRes.fields ?? [], rescan.fields),
            greenhouseRemixEmbed: true,
          };
          console.log("[Udung BG] greenhouse rescan after profile", {
            beforeFieldCount: before,
            afterFieldCount: scanRes.fields?.length ?? 0,
            addedRace: scanRes.fields?.some((f) => f.key === "gh-race") ?? false,
          });
        }
      }
    }

    if (!scanRes?.ok || !scanRes.fields?.length) {
      return finish({ status: "failed", error: scanRes?.error || "Could not scan application form" });
    }

    const greenhouseRemixEmbed =
      job.platform === "greenhouse" &&
      (remixEmbedUpfront ||
        scanRes.greenhouseRemixEmbed === true ||
        isGreenhouseRemixEmbedUrl(job.link) ||
        (scanRes.fields?.some((field) =>
          isGreenhouseCustomQuestionKey(field.key.replace(/^gh-/, ""))
        ) ??
          false));

    if (job.platform === "greenhouse") {
      logGreenhouseGptPipeline("scanRes before GPT", scanRes.fields ?? [], {
        greenhouseRemixEmbed,
        scanRemixFlag: scanRes.greenhouseRemixEmbed === true,
        remixEmbedUpfront,
        jobLinkIsEmbed: isGreenhouseRemixEmbedUrl(job.link),
      });
    }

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
      { greenhouseRemixEmbed, cardTemplates: scanRes.cardTemplates }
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
      scanRes.fields?.length &&
      (job.platform === "lever" || greenhouseRemixEmbed)
        ? attachResolvedAnswersToScanFields(scanRes.fields, answers, gptQuestionLabels)
        : scanRes.fields;

    const leverCardAnswers =
      job.platform === "lever" && scanRes.fields?.length
        ? buildLeverCardAnswerMap(scanRes.fields, answers, {
            gptQuestionLabels,
            scanFields: scanFieldsForFill,
            cardTemplates: scanRes.cardTemplates,
          })
        : undefined;

    if (job.platform === "lever" && leverCardAnswers) {
      console.log("[Udung BG] leverCardAnswers built", {
        count: Object.keys(leverCardAnswers).length,
        street:
          leverCardAnswers["cards[2ff575bd-e7c8-4226-b10c-3ee208d63806][field2]"]?.slice(0, 80) ||
          "",
        sponsorship:
          leverCardAnswers["cards[2651cb46-966d-4965-9485-9356468fae9b][field4]"]?.slice(0, 40) ||
          "",
        sample: Object.entries(leverCardAnswers)
          .slice(0, 8)
          .map(([name, value]) => ({ name: name.slice(0, 70), value: value.slice(0, 60) })),
      });
    }

    let coverLetterDocxBytes: number[] | undefined;
    const coverLetterScanField = scanRes.fields?.find(
      (f) =>
        f.type === "file" &&
        f.required === true &&
        isCoverLetterQuestionLabel(f.label)
    );
    if (coverLetterScanField && options.useChatGpt) {
      const coverText = extractCoverLetterTextFromAnswers(answers, coverLetterScanField.label);
      if (coverText) {
        try {
          const docxBuf = await buildCoverLetterDocx(coverText);
          coverLetterDocxBytes = Array.from(new Uint8Array(docxBuf));
          console.log("[Udung BG] cover letter docx built", {
            label: coverLetterScanField.label.slice(0, 60),
            textChars: coverText.length,
            docxBytes: docxBuf.byteLength,
          });
        } catch (err) {
          console.warn("[Udung BG] cover letter docx build failed", err);
        }
      } else {
        console.warn("[Udung BG] cover letter required but GPT returned no text", {
          label: coverLetterScanField.label.slice(0, 60),
        });
      }
    }

    if (job.platform === "lever" && scanFieldsForFill?.length) {
      const required = scanFieldsForFill.filter((f) => f.required !== false);
      const unresolved = required.filter(
        (f) => !(f as { resolvedAnswer?: string }).resolvedAnswer?.trim()
      );
      console.log("[Udung BG] lever resolvedAnswer audit", {
        requiredCount: required.length,
        resolvedCount: required.length - unresolved.length,
        unresolvedSample: unresolved.slice(0, 12).map((f) => ({
          label: f.label.slice(0, 70),
          key: f.key.slice(0, 80),
          inputName: (f as { inputName?: string }).inputName?.slice(0, 60) || "",
          answerByKey: answers[f.key]?.slice(0, 40) || "",
          answerByInputName: (f as { inputName?: string }).inputName
            ? answers[(f as { inputName?: string }).inputName!]?.slice(0, 40) || ""
            : "",
        })),
      });
    }

    if (job.platform === "workable") {
      console.log("[Udung Workable Phone] answers pass payload", {
        profileInfoPhone: job.profileInfo?.phone?.slice(0, 30) || "",
        phoneAnswerKeys: Object.keys(answers).filter((k) => /phone/i.test(k)),
        phoneAnswers: Object.fromEntries(
          Object.entries(answers)
            .filter(([k]) => /phone/i.test(k))
            .map(([k, v]) => [k, v.slice(0, 40)])
        ),
        scanHasPhoneField: scanRes.fields?.some(
          (f) => f.key === "workable-phone" || /phone/i.test(f.label)
        ),
        scanPhoneFields: scanRes.fields
          ?.filter((f) => f.key === "workable-phone" || /phone/i.test(f.label))
          .map((f) => ({ key: f.key, label: f.label, required: f.required, type: f.type })),
      });
    }

    console.log("[Udung BG] sending fillBidForm answers pass", {
      answerKeyCount: Object.keys(answers).length,
      gptQuestionLabelCount: gptQuestionLabels.length,
      cardTemplateCardCount: Object.keys(scanRes.cardTemplates ?? {}).length,
      leverCardAnswerCount: Object.keys(leverCardAnswers ?? {}).length,
      leverStreet:
        leverCardAnswers?.["cards[2ff575bd-e7c8-4226-b10c-3ee208d63806][field2]"]?.slice(0, 80) ||
        answers["Street"]?.slice(0, 80) ||
        "",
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
    let fillRes: FillBidFormMessageResult;
    const fillMessage = {
      action: "fillBidForm" as const,
      platform: job.platform,
      profileInfo: job.profileInfo,
      resumeProfile: job.profile,
      answers,
      autoSubmit: options.autoSubmit,
      fillMode: "answers" as const,
      profileId: job.profileId,
      companyName: job.company,
      scanFields: scanFieldsForFill,
      greenhouseRemixEmbed,
      gptQuestionLabels: options.useChatGpt ? gptQuestionLabels : undefined,
      coverLetterDocxBytes,
      leverCardAnswers,
      cardTemplates: job.platform === "lever" ? scanRes.cardTemplates : undefined,
      bidDebug:
        job.platform === "lever"
          ? {
              answerKeyCount: Object.keys(answers).length,
              cardTemplateCardCount: Object.keys(scanRes.cardTemplates ?? {}).length,
              leverCardAnswerCount: Object.keys(leverCardAnswers ?? {}).length,
              street:
                leverCardAnswers?.[
                  "cards[2ff575bd-e7c8-4226-b10c-3ee208d63806][field2]"
                ]?.slice(0, 80) ||
                answers["Street"]?.slice(0, 80) ||
                "",
              sponsorship:
                leverCardAnswers?.[
                  "cards[2651cb46-966d-4965-9485-9356468fae9b][field4]"
                ]?.slice(0, 40) ||
                "",
            }
          : undefined,
    };
    try {
      if (options.autoSubmit && job.platform === "greenhouse" && tab.id) {
        fillRes = await sendFillBidFormWatchingGreenhouseConfirmation(
          tab.id,
          fillMessage,
          () => status("Submit succeeded — confirmation page loaded.")
        );
      } else {
        fillRes = await sendTabMessage<FillBidFormMessageResult>(tab.id, fillMessage);
      }
    } catch (err) {
      if (options.autoSubmit && isConnectionError(err) && tab.id) {
        if (
          job.platform === "greenhouse" &&
          (await waitForGreenhouseConfirmationInTab(tab.id, 12000))
        ) {
          status("Submit succeeded — confirmation page loaded.");
          await updateBidJobStatusApi(job.runFolder, job.filename, "submitted").catch(() => {});
          return finish({ status: "submitted" });
        }
        status("Submit likely succeeded (page navigated) — marking submitted...");
        await updateBidJobStatusApi(job.runFolder, job.filename, "submitted").catch(() => {});
        return finish({ status: "submitted" });
      }
      const errMsg = err instanceof Error ? err.message : "Fill failed";
      await updateBidJobStatusApi(job.runFolder, job.filename, "failed", errMsg);
      return finish({ status: "failed", error: errMsg });
    }

    if (!fillRes?.ok) {
      if (
        options.autoSubmit &&
        tab.id &&
        (await waitForBidSubmitConfirmationInTab(
          tab.id,
          job.platform,
          bidSubmitConfirmationTimeoutMs(job.platform)
        ))
      ) {
        status("Submit succeeded — confirmation detected.");
        await updateBidJobStatusApi(job.runFolder, job.filename, "submitted").catch(() => {});
        return finish({ status: "submitted" });
      }
      const err = fillRes?.error || "Fill failed";
      await updateBidJobStatusApi(job.runFolder, job.filename, "failed", err);
      return finish({ status: "failed", error: err });
    }

    const unanswered = fillRes.unanswered ?? [];
    const applicationUnanswered = unanswered.filter(
      (field) =>
        (!isDirectProfileFieldLabel(field.label) || isLinkedInProfileLabel(field.label)) &&
        ((field.key ? isGreenhouseCustomQuestionKey(field.key) : false) ||
          isLinkedInProfileLabel(field.label) ||
          /sponsor|immigration|learn about|how did you learn|how did you hear/i.test(field.label))
    );
    const reportUnanswered = applicationUnanswered.length ? applicationUnanswered : unanswered;
    if (reportUnanswered.length > 0) {
      const err = `Needs manual answers: ${reportUnanswered.map((u) => u.label).slice(0, 3).join(", ")}`;
      await updateBidJobStatusApi(job.runFolder, job.filename, "filled", err);
      return finish({ status: "filled", error: err });
    }

    if (fillRes.captchaRequired && !fillRes.submitted) {
      if (
        options.autoSubmit &&
        tab.id &&
        (await waitForBidSubmitConfirmationInTab(
          tab.id,
          job.platform,
          bidSubmitConfirmationTimeoutMs(job.platform)
        ))
      ) {
        status("Submit succeeded — confirmation detected.");
        await updateBidJobStatusApi(job.runFolder, job.filename, "submitted").catch(() => {});
        return finish({ status: "submitted" });
      }
      const err =
        job.platform === "applytojob"
          ? "Form filled — solve reCAPTCHA (Human Check), then click Submit Application."
          : "Form filled and submit clicked — solve hCaptcha on the page to finish.";
      await updateBidJobStatusApi(job.runFolder, job.filename, "filled", err);
      return finish({ status: "filled", error: err });
    }

    if (fillRes.verificationRequired && !fillRes.submitted) {
      const err =
        fillRes.error ||
        "Greenhouse email verification required — check Gmail config or enter code manually.";
      await updateBidJobStatusApi(job.runFolder, job.filename, "filled", err);
      return finish({ status: "filled", error: err });
    }

    if (fillRes.submitted) {
      status("Submit succeeded.");
      await updateBidJobStatusApi(job.runFolder, job.filename, "submitted").catch(() => {});
      return finish({ status: "submitted" });
    }

    if (options.autoSubmit && tab.id && !fillRes.submitted) {
      if (
        await waitForBidSubmitConfirmationInTab(
          tab.id,
          job.platform,
          bidSubmitConfirmationTimeoutMs(job.platform)
        )
      ) {
        status("Submit succeeded — confirmation detected.");
        await updateBidJobStatusApi(job.runFolder, job.filename, "submitted").catch(() => {});
        return finish({ status: "submitted" });
      }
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
        ? "Submit succeeded"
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
