import {
  fetchBidJobPdf,
  fetchBidJobs,
  BID_JOB_LIMIT_MAX,
  updateBidJobStatusApi,
  deleteBidJobApi,
  type BidJob,
  type BidPlatform,
} from "./bid/shared/api";
import { fetchWithAuth } from "./api";
import {
  buildBatchQuestionsJsonPrompt,
  buildPaylocityBatchQuestionsJsonPrompt,
  createQaJob,
  waitForQaAnswer,
  paylocityGptPromptLabel,
} from "./qa-api";

import {
  mapFreeformAnswerToChoiceOptions,
  isGreenhouseAsyncLocationLabel,
  inferCountryFromLocation,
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
  normalizeStableFieldId,
  parseBatchQaJsonResponse,
  parseLeverBatchQaJsonResponse,
  parseRawBatchJson,
  questionLabelForMatch,
  questionLabelsMatchForFuzzy,
} from "./chatgpt-parse";
import {
  ripplingApplyUrl,
} from "./bid/platforms/rippling";
import {
  isLeverAddressComponentLabel,
  isLeverCardInputName,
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
} from "./bid/platforms/lever";
import { workableApplyUrl } from "./bid/platforms/workable";
import { paylocityApplyUrl } from "./bid/platforms/paylocity";
import {
  isGreenhouseCustomQuestionKey,
} from "./bid/platforms/greenhouse";
import { isGreenhouseJobUnavailableError, isGreenhouseJobUnavailableUrl, greenhouseJobUnavailableError } from "./bid/platforms/greenhouse/remix";
import { isConnectionError, sendTabMessage } from "./tab-messaging";
import {
  bidSubmitConfirmationTimeoutMs,
  isAlreadySubmittedApplicationText,
  isBidSubmitConfirmationUrl,
  isGreenhouseSubmitConfirmationUrl,
} from "./bid/shared/submit";
import {
  buildCoverLetterDocx,
  extractCoverLetterTextFromAnswers,
  isCoverLetterQuestionLabel,
} from "./cover-letter-docx";

/** Sticky ChatGPT UI — worker opens a new chat; bid may requeue the QA job once. */
function isStickyChatGptError(message: string): boolean {
  return /CHATGPT_STUCK|still generating|Prompt input not found|Unable to set prompt|Could not insert|Send button not|did not start generating|message channel closed|timed out|frame response/i.test(
    message
  );
}

/** Detect dead Greenhouse pages from tab URL and/or content script. */
async function resolveGreenhouseUnavailableReason(tabId: number): Promise<string | null> {
  try {
    const tabInfo = await chrome.tabs.get(tabId);
    const href = tabInfo.url || "";
    if (isGreenhouseJobUnavailableUrl(href)) {
      return greenhouseJobUnavailableError();
    }
  } catch {
    // tab closed
  }

  const pageState = await sendTabMessage<{
    ok?: boolean;
    unavailable?: boolean;
    error?: string;
  }>(tabId, {
    action: "checkBidJobPage",
    platform: "greenhouse",
  }).catch(() => null);

  if (pageState?.unavailable || isGreenhouseJobUnavailableError(pageState?.error)) {
    return pageState?.error || greenhouseJobUnavailableError();
  }
  return null;
}

function isAshbyLocationScanField(field: {
  key?: string;
  label?: string;
  ashbyLocation?: boolean;
}): boolean {
  if (field.ashbyLocation) return true;
  const key = field.key || "";
  const label = (field.label || "").trim();
  return /_systemfield_location/i.test(key) || (/^ashby-/i.test(key) && /^location$/i.test(label));
}

export interface BidBatchProgress {
  running: boolean;
  currentIndex: number;
  total: number;
  currentJob: BidJob | null;
  status: string;
  lastError: string;
  lastGptAnswer?: string;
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

function isTransientTabEditError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /tabs cannot be edited|user may be dragging a tab|dragging a tab/i.test(msg);
}

/** chrome.tabs.create can fail transiently while the user is dragging a tab — retry briefly. */
async function createBidTab(url: string, attempts = 5): Promise<chrome.tabs.Tab> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await chrome.tabs.create({ url, active: true });
    } catch (err) {
      lastError = err;
      if (!isTransientTabEditError(err) || i === attempts - 1) throw err;
      await sleep(400 + i * 350);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Could not open tab");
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

const EMPTY_REQUIRED_FALLBACK = "N/A";
const NA_FOLLOWUP_LABEL_RE =
  /if you selected|please specify|if other|specify below|if applicable|if none of the above|not applicable|if yes.? please|if you were referred|please elaborate|please explain|if applicable/i;

function isChoiceAnswerField(field: {
  type?: string;
  options?: string[];
  choiceMode?: string;
}): boolean {
  if (
    field.choiceMode === "single" ||
    field.choiceMode === "multi" ||
    field.choiceMode === "dropdown"
  ) {
    return (field.options?.length ?? 0) > 0;
  }
  return field.type === "select" || field.type === "radio" || field.type === "checkbox";
}

function isCoreIdentityField(field: {
  label: string;
  key: string;
  inputName?: string;
}): boolean {
  const blob = `${field.label} ${field.key} ${field.inputName || ""}`.toLowerCase();
  return /\b(first.?name|last.?name|full.?name|email|phone|mobile|country|city|state|province|location|zip|postal|address|street|resume|cover.?letter)\b/.test(
    blob
  );
}

function isNaFallbackAnswer(value: string | undefined): boolean {
  const v = value?.trim();
  if (!v) return true;
  return /^n\/?a$/i.test(v) || /^n\.?a\.?$/i.test(v);
}

function isPaylocityHomePhoneField(field: {
  label?: string;
  key?: string;
  inputName?: string;
}): boolean {
  const blob = `${field.key || ""} ${field.label || ""} ${field.inputName || ""}`.toLowerCase();
  return /home phone/.test(blob) || field.inputName === "phone" || field.key === "paylocity-phone";
}

function isPaylocityResponsibilitiesField(field: {
  label?: string;
  key?: string;
  inputName?: string;
}): boolean {
  const blob = `${field.key || ""} ${field.label || ""} ${field.inputName || ""}`.toLowerCase();
  return /responsibilit/.test(blob);
}

/** Skip GPT for fields we fill locally or always leave empty (keeps batches small). */
function shouldSkipPaylocityGptField(field: {
  label?: string;
  key?: string;
  inputName?: string;
}): boolean {
  if (isPaylocityHomePhoneField(field)) return true;
  if (isPaylocityResponsibilitiesField(field)) return true;
  const blob = `${field.label || ""} ${field.inputName || ""} ${field.key || ""}`.toLowerCase();
  if (/company (website|url|phone)/.test(blob) || /companyUrl|companyPhone/i.test(field.inputName || "")) {
    return true;
  }
  // Available to Start — always today from local fill.
  if (/available to start|date available|dateavailabletostart/i.test(blob)) return true;
  // Personal site-address (and county): GPT often returns "N/A", which blocks profile fill.
  // City/state come from profile.info.location; street/zip only when we actually have them.
  if (/public-site-address/i.test(blob)) return true;
  const label = (field.label || "").toLowerCase().trim();
  if (
    /^(country|state|city|county|zip|postal|zip code)$/i.test(label) ||
    /^address( line [12])?$/i.test(label)
  ) {
    // Only skip bare location labels when they are the personal/site address block —
    // work-history is handled below; education country/state still go to GPT when needed.
    if (/public-site-address|paylocity-(country|state|city|county|zip|address)/i.test(blob)) {
      return true;
    }
  }
  // Work-history county — leave blank.
  if (
    /workhistory|work-history|candidate-work-history/i.test(blob) &&
    (/^county$/i.test((field.label || "").trim()) || /county/i.test(field.inputName || ""))
  ) {
    return true;
  }
  // Employer location: filled from profile.experience — never from home zip conditions.
  if (isPaylocityWorkHistoryLocationField(field)) return true;
  return false;
}

/**
 * Match location tokens without scanning `paylocity-*` keys — the platform
 * prefix contains the substring "city", which wrongly classified every WH field
 * as a city field and prefills "Santa Monica" into company/position/etc.
 */
function paylocityMatchBlob(field: {
  label?: string;
  key?: string;
  inputName?: string;
}): string {
  const key = (field.key || "").replace(/^paylocity-/i, "");
  return `${field.inputName || ""} ${key} ${field.label || ""}`.toLowerCase();
}

function isPaylocityWorkHistoryLocationField(field: {
  label?: string;
  key?: string;
  inputName?: string;
}): boolean {
  const blob = paylocityMatchBlob(field);
  if (!/workhistory|work-history|candidate-work-history/i.test(blob)) return false;
  const label = (field.label || "").toLowerCase().trim();
  if (
    /^(country|state|city|county|zip|postal|zip code)$/i.test(label) ||
    /^address( line [12])?$/i.test(label)
  ) {
    return true;
  }
  const input = (field.inputName || "").toLowerCase();
  return /(^|[.\-_])(country|us-state|state|city|county|zip|address)([.\-_]|$)/i.test(input);
}

function workHistoryIndexFromField(field: {
  key?: string;
  inputName?: string;
}): number {
  const id = `${field.inputName || ""} ${field.key || ""}`;
  const m =
    id.match(/candidate-work-history-address-(\d+)/i) ||
    id.match(/work-history-address-(\d+)/i) ||
    id.match(/workHistory[.\-][a-zA-Z]+[.\-](\d+)/i) ||
    id.match(/workHistory(?:CompanyName|Position)(\d+)/i);
  return m ? Number(m[1]) : -1;
}

function parsePaylocityEmployerLocation(location: string): {
  city: string;
  state: string;
  country: string;
  county: string;
} {
  const cleaned = (location || "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return { city: "", state: "", country: "United States", county: "" };

  // "Santa Monica, CA" / "McLean, VA" / "San Antonio, TX"
  const withAbbr = cleaned.match(/^(.+?),\s*([A-Za-z]{2})\s*$/);
  if (withAbbr) {
    const city = withAbbr[1]!.trim();
    return {
      city,
      state: withAbbr[2]!.toUpperCase(),
      country: "United States",
      county: "",
    };
  }

  // "Santa Monica, California"
  const withName = cleaned.match(/^(.+?),\s*([A-Za-z][A-Za-z\s]+)$/);
  if (withName) {
    const city = withName[1]!.trim();
    const stateRaw = withName[2]!.trim();
    const abbr =
      stateRaw.length === 2
        ? stateRaw.toUpperCase()
        : ({
            alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA",
            colorado: "CO", connecticut: "CT", delaware: "DE", florida: "FL", georgia: "GA",
            hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA", kansas: "KS",
            kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD", massachusetts: "MA",
            michigan: "MI", minnesota: "MN", mississippi: "MS", missouri: "MO", montana: "MT",
            nebraska: "NE", nevada: "NV", "new hampshire": "NH", "new jersey": "NJ",
            "new mexico": "NM", "new york": "NY", "north carolina": "NC", "north dakota": "ND",
            ohio: "OH", oklahoma: "OK", oregon: "OR", pennsylvania: "PA", "rhode island": "RI",
            "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT",
            vermont: "VT", virginia: "VA", washington: "WA", "west virginia": "WV",
            wisconsin: "WI", wyoming: "WY", "district of columbia": "DC",
          } as Record<string, string>)[stateRaw.toLowerCase()] || "";
    if (abbr) {
      return { city, state: abbr, country: "United States", county: "" };
    }
  }

  return {
    city: cleaned,
    state: "",
    country: "United States",
    county: "",
  };
}

function storePaylocityAnswer(
  answers: Record<string, string>,
  field: { label: string; key: string; inputName?: string },
  value: string,
  gptKeyFor: (field: { label: string; key: string; inputName?: string; type?: string }) => string
): void {
  if (!value.trim()) return;
  const key = gptKeyFor(field);
  answers[key] = value;
  if (field.key) answers[field.key] = value;
  if (field.inputName) {
    answers[field.inputName] = value;
    answers[field.inputName.replace(/\./g, "-")] = value;
  }
}

/** Prefill work-history employer location from profile.experience[i].location (not home address). */
function prefillPaylocityWorkHistoryLocationsFromProfile(
  answers: Record<string, string>,
  fields: Array<{ label: string; key: string; inputName?: string }>,
  profile: Record<string, unknown> | null | undefined,
  gptKeyFor: (field: { label: string; key: string; inputName?: string; type?: string }) => string
): void {
  const experience = Array.isArray(profile?.experience)
    ? (profile!.experience as Array<{ location?: string; company?: string }>)
    : [];
  if (!experience.length) return;

  for (const field of fields) {
    if (!isPaylocityWorkHistoryLocationField(field)) continue;
    const idx = workHistoryIndexFromField(field);
    if (idx < 0 || !experience[idx]) continue;
    const loc = parsePaylocityEmployerLocation(experience[idx]!.location || "");
    const label = (field.label || "").toLowerCase().trim();
    const input = (field.inputName || "").toLowerCase();

    // Never prefill employer zip/street/county — leave blank (only city + state).
    if (label.includes("zip") || /(^|[.\-_])zip([.\-_]|$)/i.test(input)) continue;
    if (
      /address line [12]|address-[12]/.test(label) ||
      /address-[12]/.test(input)
    ) {
      continue;
    }
    if (label === "county" || /(^|[.\-_])county([.\-_]|$)/i.test(input)) continue;

    let value = "";
    if (label === "country" || /(^|[.\-_])country([.\-_]|$)/i.test(input)) {
      value = loc.country || "United States";
    } else if (label === "state" || /us-state|(^|[.\-_])state([.\-_]|$)/i.test(input)) {
      value = loc.state;
    } else if (label === "city" || /(^|[.\-_])city([.\-_]|$)/i.test(input)) {
      value = loc.city;
    }

    if (value) storePaylocityAnswer(answers, field, value, gptKeyFor);
  }
}

/** Prefill work-history responsibilities from profile bullets (not GPT — too long for batch). */
function prefillPaylocityResponsibilitiesFromProfile(
  answers: Record<string, string>,
  fields: Array<{ label: string; key: string; inputName?: string }>,
  profile: Record<string, unknown> | null | undefined,
  gptKeyFor: (field: { label: string; key: string; inputName?: string; type?: string }) => string
): void {
  const experience = Array.isArray(profile?.experience)
    ? (profile!.experience as Array<{ company?: string; descriptionLines?: string[] }>)
    : [];
  if (!experience.length) return;

  for (const field of fields) {
    if (!isPaylocityResponsibilitiesField(field)) continue;
    const id = `${field.inputName || ""} ${field.key || ""}`;
    const idxMatch =
      id.match(/workHistory[.\-]responsibilities[.\-](\d+)/i) ||
      id.match(/responsibilities[.\-](\d+)/i);
    const idx = idxMatch ? Number(idxMatch[1]) : -1;
    const exp = idx >= 0 ? experience[idx] : null;
    const lines = exp?.descriptionLines?.filter((l) => l?.trim()) ?? [];
    if (!lines.length) continue;
    const rewritten = lines.join(" ").replace(/\s+/g, " ").trim().slice(0, 4499);
    storePaylocityAnswer(answers, field, rewritten, gptKeyFor);
  }
}

/** Replace thin GPT responsibilities + ensure employer locations from profile. */
function enrichPaylocityBatchAnswers(
  answers: Record<string, string>,
  pending: Array<{ label: string; key: string; inputName?: string }>,
  profile: Record<string, unknown> | null | undefined,
  gptKeyFor: (field: { label: string; key: string; inputName?: string; type?: string }) => string
): void {
  prefillPaylocityResponsibilitiesFromProfile(answers, pending, profile, gptKeyFor);
  prefillPaylocityWorkHistoryLocationsFromProfile(answers, pending, profile, gptKeyFor);
}

/** Essays / URLs / salary — never invent "N/A" when GPT mapping missed field.key. */
function shouldNeverAutofillNA(field: { label: string; type?: string; key?: string; inputName?: string }): boolean {
  const label = field.label || "";
  if (isLinkedInProfileLabel(label)) return true;
  const key = label.toLowerCase();
  if (/\b(linkedin|website|portfolio|github|personal site|url)\b/.test(key)) return true;
  if (/\bcompany (website|url|phone)\b/i.test(label) || /companyUrl|companyPhone/i.test(field.inputName || "")) {
    return true;
  }
  if (/\b(salary|compensation|pay expectation|minimum salary)\b/.test(key)) return true;
  // Required sourcing / pronouns — blank is better than inventing "N/A".
  if (/\b(how did you (hear|learn|find)|where did you (hear|learn)|referred by)\b/i.test(label)) {
    return true;
  }
  if (/\bpreferred pronouns?\b/i.test(label)) return true;
  if (field.type === "textarea" && label.length > 80) return true;
  if (label.length > 160) return true;
  return false;
}

/** Resolve a GPT answer already stored under any alias of this field. */
function existingAnswerForField(
  field: { key: string; label: string; inputName?: string },
  answers: Record<string, string>
): string {
  const bareKey = field.key.replace(
    /^(gh|ashby|lever|workable|gem|jobdiva|applytojob|rippling|paylocity)-/,
    ""
  );
  const candidates = [
    answers[field.key],
    field.inputName ? answers[field.inputName] : "",
    field.inputName ? answers[`lever-${field.inputName}`] : "",
    bareKey ? answers[bareKey] : "",
    bareKey ? answers[`gh-${bareKey}`] : "",
    findAnswerForInputName(answers, field.inputName || bareKey),
    findAnswerByLabelVariants(answers, field.label),
    findBatchAnswerForLabel(answers, field.label),
  ];
  for (const value of candidates) {
    const trimmed = value?.trim();
    if (trimmed && !isNaFallbackAnswer(trimmed)) return trimmed;
  }
  for (const value of candidates) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

/**
 * Required / conditional text left blank by GPT — forms reject empty; use N/A.
 * Never overwrite a real GPT answer that was stored under a stable id / label alias
 * when only `field.key` is missing (that bug filled LinkedIn / essays with "N/A").
 */
function fillEmptyRequiredTextWithNA(
  fields: Array<{
    key: string;
    label: string;
    type?: string;
    required?: boolean;
    options?: string[];
    choiceMode?: string;
    maxLength?: number;
    inputName?: string;
  }>,
  answers: Record<string, string>
): void {
  for (const field of fields) {
    if (field.type === "file") continue;
    if (isChoiceAnswerField(field)) continue;

    const existing = existingAnswerForField(field, answers);
    if (existing && !isNaFallbackAnswer(existing)) {
      if (!answers[field.key]?.trim() || isNaFallbackAnswer(answers[field.key])) {
        storeAnswer(answers, field, existing);
      }
      continue;
    }
    if (answers[field.key]?.trim() && !isNaFallbackAnswer(answers[field.key])) continue;
    if (shouldNeverAutofillNA(field)) continue;

    const followUp = NA_FOLLOWUP_LABEL_RE.test(field.label);
    const requiredFreeText =
      field.required === true &&
      !isCoreIdentityField(field) &&
      (field.type === "text" ||
        field.type === "textarea" ||
        field.type === "input" ||
        !field.type);
    if (!followUp && !requiredFreeText) continue;
    storeAnswer(answers, field, EMPTY_REQUIRED_FALLBACK);
  }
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
  const bareKey = field.key.replace(/^(gh|ashby|lever|workable|gem|jobdiva|applytojob|rippling|paylocity)-/, "");
  const isCustomQuestion = /^question_/i.test(bareKey) || /^question_/i.test(field.inputName || "");

  answers[field.key] = trimmed;
  if (bareKey) answers[bareKey] = trimmed;

  // Custom Greenhouse questions must not clobber profile keys via short labels
  // (e.g. text "Country" overwriting phone-country "United States +1").
  const profileCollisionAlias = (alias: string): boolean => {
    if (!isCustomQuestion) return false;
    const a = alias.toLowerCase().trim();
    return /^(country|phone|email|first name|last name|first_name|last_name|gender|race)$/.test(a);
  };

  const setAlias = (alias: string) => {
    if (!alias || profileCollisionAlias(alias)) return;
    answers[alias] = trimmed;
  };

  setAlias(field.label.toLowerCase());
  setAlias(normalizeQuestionKey(field.label));
  setAlias(normalizeQuestionKey(matchLabel));
  setAlias(matchLabel.toLowerCase());
  const stripped = matchLabel
    .replace(/\s*\[[^\]]*\]\s*/g, " ")
    .replace(/\s*\(preferred:\s*[^)]*\)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  setAlias(stripped);
}

function gptPendingExclusionReason(
  field: { label: string; key: string; type: string; inputName?: string },
  answers: Record<string, string>,
  platform: BidPlatform
): string | null {
  if (!shouldResolveField(field)) {
    return `shouldResolveField=false (type=${field.type})`;
  }
  if (platform === "paylocity" && isPaylocityHomePhoneField(field)) {
    return "paylocity_home_phone_always_empty";
  }
  if (platform === "paylocity" && shouldSkipPaylocityGptField(field)) {
    return "paylocity_skip_gpt_local_fill";
  }
  if (answers[field.key]?.trim()) return `answerAlreadySet:field.key=${field.key}`;
  const stable = platformStableGptKey(platform, field);
  if (stable && answers[stable]?.trim()) return `answerAlreadySet:stable=${stable}`;
  const labelKey = normalizeQuestionKey(field.label);
  if (answers[labelKey]?.trim()) return `answerAlreadySet:normalizeQuestionKey(label)`;
  return null;
}

function isGreenhouseRemixEmbedUrl(url: string): boolean {
  try {
    return /\/embed\/job_app\b/i.test(new URL(url).pathname);
  } catch {
    return /\/embed\/job_app\b/i.test(url);
  }
}

function ashbyGptKeyForField(field: { key: string; label: string }): string | undefined {
  if (!field.key.startsWith("ashby-")) return undefined;
  const bareKey = field.key.replace(/^ashby-/, "");
  return bareKey || undefined;
}

function greenhouseGptKeyForField(field: { key: string; label: string }): string | undefined {
  if (!field.key.startsWith("gh-")) return undefined;
  return field.key.replace(/^gh-/, "") || undefined;
}

function platformStableGptKey(
  platform: BidPlatform,
  field: { key: string; label: string; inputName?: string }
): string | undefined {
  if (platform === "lever") return leverGptKeyForField(field);
  if (platform === "ashby") return ashbyGptKeyForField(field);
  if (platform === "greenhouse") return greenhouseGptKeyForField(field);
  if (platform === "paylocity") {
    const fromInput = field.inputName?.trim();
    if (fromInput) {
      return fromInput.replace(/^info\./, "").replace(/\./g, "-");
    }
    if (field.key.startsWith("paylocity-")) return field.key.slice("paylocity-".length);
    return undefined;
  }
  const prefix = `${platform}-`;
  if (field.key.startsWith(prefix)) return field.key.slice(prefix.length);
  return undefined;
}

function useStableIdGptBatch(platform: BidPlatform, _greenhouseRemixEmbed?: boolean): boolean {
  return (
    platform === "lever" ||
    platform === "ashby" ||
    platform === "greenhouse" ||
    platform === "workable" ||
    platform === "gem" ||
    platform === "jobdiva" ||
    platform === "applytojob" ||
    platform === "rippling" ||
    platform === "paylocity"
  );
}

function shouldResolveField(field: { type: string }, ..._rest: unknown[]): boolean {
  return field.type !== "file";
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
  console.log(`[HereX BG] greenhouse GPT pipeline — ${stage}`, {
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
  _useChatGpt: boolean,
  _resolveOpts: { greenhouseRemixEmbed?: boolean }
): string | null {
  return gptPendingExclusionReason(field, answers, platform);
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
  // Greenhouse / Remix / Ashby / Lever / Paylocity use stable field ids — never label-dedupe them.
  // Paylocity work history repeats "Company Name" / "Responsibilities" per entry.
  if (
    platform === "lever" ||
    platform === "greenhouse" ||
    platform === "ashby" ||
    platform === "paylocity" ||
    greenhouseRemixEmbed
  ) {
    return fields;
  }
  return dedupeFieldsByQuestionLabel(fields);
}

function ensureGptFieldsInPending<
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
    if (!shouldResolveField(field)) continue;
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
    ashbyLocation?: boolean;
    datePicker?: boolean;
  }[],
  useChatGpt: boolean,
  promptConditions?: string,
  opts?: {
    greenhouseRemixEmbed?: boolean;
    onGptAnswer?: (raw: string) => void;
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
    if (!shouldResolveField(field)) continue;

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
    console.log("[HereX BG] greenhouse GPT pipeline — pending filter", {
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

  pending = ensureGptFieldsInPending(uniqueFields, pending);

  if (platform === "paylocity") {
    // Local fill for long responsibilities + employer locations; drop GPT-skipped fields.
    const keyFor = (field: { label: string; key: string; inputName?: string }) =>
      platformStableGptKey(platform, field) || field.inputName || field.key;
    prefillPaylocityResponsibilitiesFromProfile(answers, uniqueFields, job.profile, keyFor);
    prefillPaylocityWorkHistoryLocationsFromProfile(answers, uniqueFields, job.profile, keyFor);
    pending = pending.filter((field) => !shouldSkipPaylocityGptField(field));
  }

  const stableIdBatch = useStableIdGptBatch(platform, resolveOpts.greenhouseRemixEmbed);

  const gptPromptLabel = (field: (typeof pending)[number]) => {
    if (platform === "lever") return leverPromptLabelForField(field, pending);
    if (platform === "paylocity") return paylocityGptPromptLabel(field);
    return field.label;
  };

  const gptAnswerKey = (field: (typeof pending)[number]) => {
    const stable = platformStableGptKey(platform, field);
    if (stable && stableIdBatch) return stable;
    return gptPromptLabel(field);
  };

  if (platform === "greenhouse" && resolveOpts.greenhouseRemixEmbed) {
    logGreenhouseGptPipeline("resolveBatch:pending", pending, {
      stableIdBatch,
      gptKeys: pending.map((field) => gptAnswerKey(field)),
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
    const hasCoverInPending = pending.some(
      (f) =>
        f.key === "cover_letter_text" ||
        f.key === "gh-cover_letter_text" ||
        isCoverLetterQuestionLabel(f.label)
    );
    if (!hasCoverInPending) {
      pending = dedupeFieldsByQuestionLabel([
        ...pending,
        {
          key: "cover_letter_text",
          label: coverLabel,
          type: "textarea",
          required: true,
        },
      ]);
    }
  }

  if (pending.length === 0 || !useChatGpt) {
    console.log("[HereX BG] resolveBatchQuestionAnswers early return", {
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

  // One GPT batch per job — chunking spawned multiple ChatGPT chats per apply and burned rate limits.
  const pendingChunks: (typeof pending)[] = [pending];

  const batchAnswers: Record<string, string> = {};
  let parsedBatch: unknown = null;
  let lastQaJobId: string | undefined;

  for (let chunkIndex = 0; chunkIndex < pendingChunks.length; chunkIndex++) {
    const chunk = pendingChunks[chunkIndex]!;
    const chunkTotal = pendingChunks.length;

    const prompt =
      platform === "paylocity"
        ? buildPaylocityBatchQuestionsJsonPrompt({
            questions: chunk.map((field) => ({
              label: gptPromptLabel(field),
              inputName: gptAnswerKey(field),
              type: field.type,
              options: field.options,
              choiceMode: field.choiceMode,
              maxLength: field.maxLength,
              key: field.key,
            })),
            company: job.company,
            title: job.title,
            jdSnippet: job.jd.slice(0, 1500),
            profile: job.profile,
            conditions: promptConditions,
            batchPart:
              chunkTotal > 1 ? { index: chunkIndex, total: chunkTotal } : undefined,
          })
        : buildBatchQuestionsJsonPrompt({
            questions: chunk.map((field) => {
              const locationCountryOnly =
                platform === "ashby" && isAshbyLocationScanField(field);
              const locationPreferred = locationCountryOnly
                ? inferCountryFromLocation(job.profileInfo?.location || "") || "United States"
                : undefined;
              return {
                label: platform === "lever" ? field.label : gptPromptLabel(field),
                inputName:
                  platform === "lever"
                    ? leverGptKeyForField(field)
                    : gptAnswerKey(field),
                type: field.type,
                options: field.options,
                choiceMode: field.choiceMode,
                maxLength: field.maxLength,
                locationCountryOnly: locationCountryOnly || undefined,
                datePicker: field.datePicker === true ? true : undefined,
                preferredAnswer: locationPreferred,
              };
            }),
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

    const qaJobPayload = {
      questionLabel:
        chunkTotal > 1
          ? `Application questions (${job.company}) ${chunkIndex + 1}/${chunkTotal}`
          : `Application questions (${job.company})`,
      prompt,
      profileId: job.profileId,
      fieldType: "batch" as const,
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
    };

    let qaJob = await createQaJob(qaJobPayload);

    console.log("[HereX BG] waiting for GPT QA job", {
      qaJobId: qaJob.id,
      chunkIndex: chunkIndex + 1,
      chunkTotal,
      pendingCount: chunk.length,
      pendingLabels: chunk.map((f) => f.label.slice(0, 70)),
    });

    let answered;
    try {
      answered = await waitForQaAnswer(qaJob.id, { timeoutMs: 240000 });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!isStickyChatGptError(message)) throw err;
      // Worker already tried a new chat; requeue once so this apply doesn't die on sticky UI.
      console.warn("[HereX BG] QA sticky ChatGPT failure — requeueing batch once", {
        qaJobId: qaJob.id,
        message: message.slice(0, 160),
      });
      qaJob = await createQaJob(qaJobPayload);
      answered = await waitForQaAnswer(qaJob.id, { timeoutMs: 240000 });
    }
    const raw = answered.rawChatGptResponse || answered.answer || "";
    opts?.onGptAnswer?.(raw);
    const chunkPending = chunk.map((field) => ({
      label: field.label,
      inputName: gptAnswerKey(field),
    }));
    const chunkAnswers = stableIdBatch
      ? parseLeverBatchQaJsonResponse(raw, chunkPending)
      : parseBatchQaJsonResponse(raw, {
          questionLabels: chunk.map((field) => gptAnswerKey(field)),
        });

    const expectedIds = new Set(chunk.map((field) => gptAnswerKey(field)));
    const matchedIdCount = [...expectedIds].filter((id) =>
      Boolean(findAnswerForInputName(chunkAnswers, id)?.trim())
    ).length;

    console.log("[HereX BG] GPT answer received", {
      qaJobId: qaJob.id,
      chunkIndex: chunkIndex + 1,
      chunkTotal,
      status: answered.status,
      rawLength: raw.length,
      expectedCount: chunk.length,
      parsedKeyCount: Object.keys(chunkAnswers).length,
      matchedIdCount,
      usedRawChatGptResponse: Boolean(answered.rawChatGptResponse?.trim()),
      raw,
      parsedAnswers: chunkAnswers,
    });

    if (matchedIdCount < Math.min(chunk.length, 3)) {
      console.warn("[HereX BG] GPT batch chunk under-filled", {
        chunkIndex: chunkIndex + 1,
        expected: chunk.length,
        matchedIdCount,
        parsed: Object.keys(chunkAnswers).length,
        rawTail: raw.slice(-400),
      });
    }

    Object.assign(batchAnswers, chunkAnswers);
    parsedBatch = parseRawBatchJson(raw);
    lastQaJobId = qaJob.id;
  }

  if (platform === "paylocity") {
    enrichPaylocityBatchAnswers(
      batchAnswers,
      uniqueFields,
      job.profile,
      (field) => gptAnswerKey(field as (typeof pending)[number])
    );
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
    console.log("[HereX BG] lever template card answers applied", {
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
    // Map every scanned field by stable id / label — pending-only mapping can miss
    // field.key while the bare question_* id still holds the real GPT answer.
    for (const field of uniqueFields) {
      // Paylocity local-fill fields (responsibilities, employer location, website/phone):
      // never overwrite via fuzzy GPT label matching.
      if (platform === "paylocity" && shouldSkipPaylocityGptField(field)) continue;
      if (answers[field.key]?.trim() && !isNaFallbackAnswer(answers[field.key])) continue;
      const stable = platformStableGptKey(platform, field) || field.inputName?.trim();
      const bare = field.key.replace(/^(gh|ashby|lever|workable|gem|jobdiva|applytojob|rippling|paylocity)-/, "");
      const isCustomCountry =
        /^question_/i.test(bare) && /\bcountry\b/i.test(questionLabelForMatch(field.label));
      let ans =
        findAnswerForInputName(batchAnswers, stable) ||
        findAnswerForInputName(answers, stable) ||
        findAnswerForInputName(batchAnswers, bare) ||
        (isCustomCountry
          ? findBatchAnswerForLabel(batchAnswers, field.label, {
              questionLabels,
              preferNonDial: true,
            })
          : findAnswerByLabelVariants(batchAnswers, field.label) ||
            findBatchAnswerForLabel(batchAnswers, field.label, { questionLabels }));
      if (ans && isCustomCountry && /\+\d+\s*$/.test(ans.trim())) ans = undefined;
      if (ans && !isNaFallbackAnswer(ans)) storeAnswer(answers, field, ans);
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
    console.log("[HereX BG] lever personal info answer keys after map", {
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

  fillEmptyRequiredTextWithNA(uniqueFields, answers);

  const fieldMapping = pending.map((field) => ({
    key: field.key,
    inputName: field.inputName?.slice(0, 60) || "",
    label: field.label.slice(0, 70),
    mappedAnswer: answers[field.key]?.slice(0, 80) || "",
    fromBatch: findAnswerForInputName(batchAnswers, gptAnswerKey(field))?.slice(0, 80),
  }));

  console.log("[HereX BG] GPT answers mapped", {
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
      parsedKeyCount: pending.filter((field) =>
        Boolean(findAnswerForInputName(batchAnswers, gptAnswerKey(field))?.trim())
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
    const bareKey = normalizeStableFieldId(field.key.replace(/^gh-/, ""));
    const inputName = normalizeStableFieldId(
      (field as { inputName?: string }).inputName?.trim() || ""
    );
    const isCustomCountry =
      /^question_/i.test(bareKey) &&
      /\bcountry\b/i.test(questionLabelForMatch(field.label));
    const rejectDial = (v: string | undefined): string => {
      const t = v?.trim() || "";
      if (!t) return "";
      if (isCustomCountry && /\+\d+\s*$/.test(t)) return "";
      return t;
    };

    let resolved =
      rejectDial(answers[field.key]) ||
      rejectDial(bareKey ? answers[bareKey] : "") ||
      rejectDial(inputName ? answers[inputName] : "") ||
      rejectDial(inputName ? answers[`lever-${inputName}`] : "") ||
      rejectDial(findAnswerForInputName(answers, bareKey || inputName || field.key)) ||
      "";

    // Prefer a real GPT answer over an accidental "N/A" left on field.key
    if (isNaFallbackAnswer(resolved)) {
      const better =
        rejectDial(bareKey ? answers[bareKey] : "") ||
        rejectDial(inputName ? answers[inputName] : "") ||
        rejectDial(findAnswerForInputName(answers, bareKey || inputName)) ||
        rejectDial(
          findBatchAnswerForLabel(answers, field.label, {
            preferNonDial: isCustomCountry,
          })
        ) ||
        rejectDial(findAnswerByLabelVariants(answers, field.label)) ||
        "";
      if (better && !isNaFallbackAnswer(better)) resolved = better;
    }

    const pendingIndex = pendingIndexForField(field);
    if (!resolved && pendingIndex >= 0) {
      const answerKey = gptQuestionLabels[pendingIndex];
      resolved =
        rejectDial(inputName ? answers[inputName] : "") ||
        rejectDial(answerKey ? answers[answerKey] : "") ||
        rejectDial(findAnswerForInputName(answers, answerKey || bareKey)) ||
        rejectDial(
          findBatchAnswerForLabel(answers, answerKey || field.label, {
            index: pendingIndex,
            questionLabels: gptQuestionLabels,
            preferNonDial: isCustomCountry,
          })
        ) ||
        rejectDial(answers[String(pendingIndex + 1)]) ||
        rejectDial(answers[String(pendingIndex)]) ||
        "";
    }

    if (!resolved) {
      resolved =
        rejectDial(
          findBatchAnswerForLabel(answers, field.label, {
            preferNonDial: isCustomCountry,
          })
        ) || "";
    }

    if (!resolved && gptQuestionLabels.length) {
      resolved =
        rejectDial(
          findBatchAnswerForLabel(answers, field.label, {
            questionLabels: gptQuestionLabels,
            preferNonDial: isCustomCountry,
          })
        ) || "";
    }

    if (!resolved && pendingIndex >= 0 && gptQuestionLabels[pendingIndex]) {
      const labelAnswer =
        answers[gptQuestionLabels[pendingIndex].toLowerCase()]?.trim() ||
        answers[normalizeQuestionKey(gptQuestionLabels[pendingIndex])]?.trim();
      if (labelAnswer) resolved = rejectDial(labelAnswer);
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
      bareKey === "race"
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

/** Cache profile bid conditions for the current extension SW lifetime / batch. */
const profileBidPromptCache = new Map<string, string>();

async function removeJobFilesAfterSubmit(
  job: BidJob,
  onStatus?: (msg: string) => void
): Promise<void> {
  onStatus?.("Submit succeeded — removing job JSON + PDF…");
  try {
    const result = await deleteBidJobApi(job.runFolder, job.filename, job.pdfFilename);
    console.log("[HereX BG] deleted submitted job files", {
      filename: job.filename,
      pdfFilename: job.pdfFilename,
      ...result,
    });
  } catch (err) {
    console.warn("[HereX BG] delete after submit failed; marking submitted instead", err);
    await updateBidJobStatusApi(job.runFolder, job.filename, "submitted").catch(() => {});
  }
}

async function finishAlreadySubmitted(
  job: BidJob,
  status: (msg: string) => void,
  finish: (result: { status: string; error?: string }) => Promise<{ status: string; error?: string; pdfLog?: string }>
): Promise<{ status: string; error?: string; pdfLog?: string }> {
  status("Already submitted — treating as success.");
  await removeJobFilesAfterSubmit(job, status);
  return finish({ status: "submitted" });
}

async function tabLooksAlreadySubmitted(
  tabId: number,
  platform: BidPlatform,
  errorText?: string
): Promise<boolean> {
  if (errorText && isAlreadySubmittedApplicationText(errorText)) return true;
  const recheck = await sendTabMessage<{ submitted?: boolean }>(tabId, {
    action: "checkBidSubmitted",
    platform,
  }).catch(() => null);
  return recheck?.submitted === true;
}

async function fetchProfileBidPromptConditions(profileId: string): Promise<string> {
  const id = profileId.trim();
  if (!id) return "";
  if (profileBidPromptCache.has(id)) return profileBidPromptCache.get(id) || "";
  try {
    const res = await fetchWithAuth(`/api/profiles/${encodeURIComponent(id)}`);
    if (!res.ok) {
      profileBidPromptCache.set(id, "");
      return "";
    }
    const data = (await res.json()) as { bidPromptConditions?: unknown };
    const text =
      typeof data.bidPromptConditions === "string" ? data.bidPromptConditions.trim() : "";
    profileBidPromptCache.set(id, text);
    return text;
  } catch {
    profileBidPromptCache.set(id, "");
    return "";
  }
}

/**
 * Bid GPT conditions come from Admin → Profile (`bidPromptConditions`) for that job's profile.
 * Batch/UI overrides are no longer used.
 */
async function resolveBidPromptConditions(job: BidJob): Promise<string> {
  return job.profileId ? await fetchProfileBidPromptConditions(job.profileId) : "";
}

async function applySingleJob(
  job: BidJob,
  options: {
    autoSubmit: boolean;
    useChatGpt: boolean;
    onStatus?: (status: string) => void;
    onGptAnswer?: (raw: string) => void;
  }
): Promise<{ status: string; error?: string; pdfLog?: string }> {
  const status = (msg: string) => options.onStatus?.(msg);
  let pdfLog: string | undefined;
  /** Leave tab open only when the user must finish captcha / manual steps. */
  let keepTabOpen = false;

  const finish = async (result: { status: string; error?: string }) => {
    // Invalid/expired Greenhouse posting: delete JSON + resume and treat as handled.
    // Never delete for verification / captcha / normal apply failures.
    if (
      result.status === "failed" &&
      job.platform === "greenhouse" &&
      isGreenhouseJobUnavailableError(result.error) &&
      !/security code|verification|Gmail|manual|captcha|hCaptcha|reCAPTCHA/i.test(
        result.error || ""
      )
    ) {
      status("Greenhouse job invalid/expired — removing JSON + PDF…");
      await removeJobFilesAfterSubmit(job, status);
      return pdfLog ? { status: "submitted", pdfLog } : { status: "submitted" };
    }

    if (result.status === "submitted") {
      // success path — tab closed in finally
    } else if (result.status === "failed" || result.status === "filled") {
      // Persist failed so Apply-all skips this job (no infinite pending loop).
      // Do NOT delete JSON/PDF for failed jobs.
      const error = result.error || "Apply did not complete submit";
      if (
        /hCaptcha|reCAPTCHA|Human Check|manual review|enter code manually|security code|verification|Gmail|interrupted|NOT deleted/i.test(
          error
        )
      ) {
        keepTabOpen = true;
      }
      await updateBidJobStatusApi(job.runFolder, job.filename, "failed", error).catch(() => {});
      result = { status: "failed", error };
    }
    return pdfLog ? { ...result, pdfLog } : result;
  };

  if (!job.pdfFilename) {
    return finish({ status: "failed", error: "Resume PDF not found in data/auto/pdf for this company." });
  }

  // Skip opening a tab when the stored link is already a dead MyGreenhouse sign-in URL.
  if (job.platform === "greenhouse" && isGreenhouseJobUnavailableUrl(job.link)) {
    return finish({
      status: "failed",
      error: greenhouseJobUnavailableError(),
    });
  }

  status(`Opening ${job.company} apply page...`);

  const openUrl =
    job.platform === "rippling"
      ? ripplingApplyUrl(job.link)
      : job.platform === "workable"
        ? workableApplyUrl(job.link)
        : job.platform === "paylocity"
          ? paylocityApplyUrl(job.link)
          : job.link;
  const tab = await createBidTab(openUrl);
  if (!tab.id) {
    return finish({ status: "failed", error: "Could not open tab" });
  }

  try {
    await waitForTabComplete(tab.id);
    await ensureContentScript(tab.id);
    await sleep(2000);

    // Fail fast on dead Greenhouse postings before PDF load / Apply clicks.
    // Covers: can't-find-page, my.greenhouse sign-in, job_board?error=true, etc.
    if (job.platform === "greenhouse") {
      for (let attempt = 0; attempt < 6; attempt++) {
        const unavailable = await resolveGreenhouseUnavailableReason(tab.id);
        if (unavailable) {
          return finish({ status: "failed", error: unavailable });
        }
        const submittedCheck = await sendTabMessage<{ submitted?: boolean }>(tab.id, {
          action: "checkBidSubmitted",
          platform: job.platform,
        }).catch(() => null);
        if (submittedCheck?.submitted) {
          return finishAlreadySubmitted(job, status, finish);
        }
        // Redirects to error=true / sign_in can lag after first complete.
        if (attempt < 5) await sleep(400);
      }
    }

    const alreadySubmitted = await sendTabMessage<{ ok?: boolean; submitted?: boolean }>(
      tab.id,
      { action: "checkBidSubmitted", platform: job.platform }
    ).catch(() => null);
    if (alreadySubmitted?.submitted) {
      return finishAlreadySubmitted(job, status, finish);
    }

    status("Loading resume PDF...");
    let pdfBytes: ArrayBuffer | null = null;
    try {
      pdfBytes = await fetchBidJobPdf(job.runFolder, job.filename, job.company);
    } catch (e) {
      return finish({
        status: "failed",
        error: e instanceof Error ? e.message : "Failed to load PDF",
      });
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
        ashbyLocation?: boolean;
        datePicker?: boolean;
      }[];
      cardTemplates?: Record<
        string,
        Array<{ label: string; type: string; options?: string[] }>
      >;
      greenhouseRemixEmbed?: boolean;
      alreadySubmitted?: boolean;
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
        if (await tabLooksAlreadySubmitted(tab.id, job.platform, prep?.error)) {
          return finishAlreadySubmitted(job, status, finish);
        }
        if (job.platform === "greenhouse") {
          const unavailable =
            (isGreenhouseJobUnavailableError(prep?.error) ? prep?.error : null) ||
            (await resolveGreenhouseUnavailableReason(tab.id));
          if (unavailable) {
            return finish({ status: "failed", error: unavailable });
          }
        }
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
        if (await tabLooksAlreadySubmitted(tab.id, job.platform, err)) {
          return finishAlreadySubmitted(job, status, finish);
        }
        return finish({ status: "failed", error: err });
      }

      status("Scanning application form...");
      await sleep(800);
      scanRes = await sendTabMessage<ScanBidFormResult>(tab.id, {
        action: "scanBidForm",
        platform: job.platform,
      });
    } else if (job.platform === "paylocity") {
      // Paylocity parses the resume into work history / education — scan only after upload.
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
        if (await tabLooksAlreadySubmitted(tab.id, job.platform, prep?.error)) {
          return finishAlreadySubmitted(job, status, finish);
        }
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
      });

      if (!profileFillRes?.ok) {
        const err = profileFillRes?.error || "Failed to fill profile/resume";
        if (await tabLooksAlreadySubmitted(tab.id, job.platform, err)) {
          return finishAlreadySubmitted(job, status, finish);
        }
        return finish({ status: "failed", error: err });
      }

      status("Scanning application form (after resume)...");
      await sleep(1000);
      scanRes = await sendTabMessage<ScanBidFormResult>(tab.id, {
        action: "scanBidForm",
        platform: job.platform,
      });
      console.log("[HereX BG] paylocity scan after resume", {
        ok: scanRes?.ok,
        fieldCount: scanRes?.fields?.length ?? 0,
        workHistoryFields:
          scanRes?.fields?.filter((f) => /workHistory|work history|responsibilit/i.test(`${f.key} ${f.label}`))
            .length ?? 0,
      });
    } else {
      status("Scanning application form...");
      scanRes = await sendTabMessage<ScanBidFormResult>(tab.id, {
        action: "scanBidForm",
        platform: job.platform,
      });

      if (!scanRes?.ok || !scanRes.fields?.length) {
        if (
          scanRes?.alreadySubmitted ||
          (await tabLooksAlreadySubmitted(tab.id, job.platform, scanRes?.error))
        ) {
          return finishAlreadySubmitted(job, status, finish);
        }
        if (job.platform === "greenhouse") {
          const unavailable =
            (isGreenhouseJobUnavailableError(scanRes?.error) ? scanRes?.error : null) ||
            (await resolveGreenhouseUnavailableReason(tab.id));
          if (unavailable) {
            return finish({ status: "failed", error: unavailable });
          }
        }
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
        if (await tabLooksAlreadySubmitted(tab.id, job.platform, err)) {
          return finishAlreadySubmitted(job, status, finish);
        }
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
          console.log("[HereX BG] lever rescan after resume", {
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
          console.log("[HereX BG] greenhouse rescan after profile", {
            beforeFieldCount: before,
            afterFieldCount: scanRes.fields?.length ?? 0,
            addedRace: scanRes.fields?.some((f) => f.key === "gh-race") ?? false,
          });
        }
      }
    }

    if (!scanRes?.ok || !scanRes.fields?.length) {
      if (
        scanRes?.alreadySubmitted ||
        (await tabLooksAlreadySubmitted(tab.id, job.platform, scanRes?.error))
      ) {
        return finishAlreadySubmitted(job, status, finish);
      }
      if (job.platform === "greenhouse") {
        const unavailable =
          (isGreenhouseJobUnavailableError(scanRes?.error) ? scanRes?.error : null) ||
          (await resolveGreenhouseUnavailableReason(tab.id));
        if (unavailable) {
          return finish({ status: "failed", error: unavailable });
        }
      }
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
    const promptConditions = await resolveBidPromptConditions(job);
    const { answers, gptQuestionLabels, meta: resolveMeta } = await resolveBatchQuestionAnswers(
      job,
      scanRes.fields,
      options.useChatGpt,
      promptConditions,
      {
        greenhouseRemixEmbed,
        cardTemplates: scanRes.cardTemplates,
        onGptAnswer: options.onGptAnswer,
      }
    );

    const gptResolvableFields = dedupeScanFields(scanRes.fields).filter((field) =>
      shouldResolveField(field, job.platform, options.useChatGpt, { greenhouseRemixEmbed })
    );
    const gptFieldsStillEmpty = gptResolvableFields.filter((field) => !answers[field.key]?.trim());
    console.log("[HereX BG] answers pass prep", {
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
          "ChatGPT responded but the answer JSON could not be parsed. Check the service worker console for [HereX BG] GPT raw response, then re-run.";
      } else if (!resolveMeta.waitedForGpt) {
        err =
          "ChatGPT was not consulted for this bid (no pending questions). Re-run after the apply form fully loads.";
      } else {
        err =
          "ChatGPT answers could not be mapped to form fields. Ensure the QA worker is running on chatgpt.com and re-run the bid.";
      }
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
      console.log("[HereX BG] leverCardAnswers built", {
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
          console.log("[HereX BG] cover letter docx built", {
            label: coverLetterScanField.label.slice(0, 60),
            textChars: coverText.length,
            docxBytes: docxBuf.byteLength,
          });
        } catch (err) {
          console.warn("[HereX BG] cover letter docx build failed", err);
        }
      } else {
        console.warn("[HereX BG] cover letter required but GPT returned no text", {
          label: coverLetterScanField.label.slice(0, 60),
        });
      }
    }

    if (job.platform === "lever" && scanFieldsForFill?.length) {
      const required = scanFieldsForFill.filter((f) => f.required !== false);
      const unresolved = required.filter(
        (f) => !(f as { resolvedAnswer?: string }).resolvedAnswer?.trim()
      );
      console.log("[HereX BG] lever resolvedAnswer audit", {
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
      console.log("[HereX Workable Phone] answers pass payload", {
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

    console.log("[HereX BG] sending fillBidForm answers pass", {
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
      pdfBytes: Array.from(new Uint8Array(pdfBytes)),
      pdfFilename: "resume.pdf",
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
        // Content script often disconnects when Greenhouse shows the security-code UI.
        // Only treat as success when the tab is on a real /confirmation URL.
        const url = await readTabUrl(tab.id);
        if (job.platform === "greenhouse" && url && isGreenhouseSubmitConfirmationUrl(url)) {
          status("Submit succeeded — confirmation page loaded.");
          await removeJobFilesAfterSubmit(job, status);
          return finish({ status: "submitted" });
        }
        if (
          job.platform !== "greenhouse" &&
          (await waitForBidSubmitConfirmationInTab(
            tab.id,
            job.platform,
            bidSubmitConfirmationTimeoutMs(job.platform)
          ))
        ) {
          status("Submit succeeded — confirmation detected.");
          await removeJobFilesAfterSubmit(job, status);
          return finish({ status: "submitted" });
        }

        // Re-inject and check whether the security-code form is on screen.
        let verificationVisible = false;
        if (job.platform === "greenhouse") {
          try {
            await ensureContentScript(tab.id);
            const verifyState = await sendTabMessage<{
              verificationVisible?: boolean;
              submitted?: boolean;
            }>(tab.id, { action: "checkGreenhouseVerificationState" }).catch(() => null);
            verificationVisible = verifyState?.verificationVisible === true;
            if (verifyState?.submitted) {
              await removeJobFilesAfterSubmit(job, status);
              return finish({ status: "submitted" });
            }
          } catch {
            // ignore reinject failures
          }
        }

        keepTabOpen = true;
        const errMsg = verificationVisible
          ? "Greenhouse security code required — tab left open. Enter the code manually (job NOT deleted)."
          : "Apply interrupted (page remounted) — tab left open for review (job NOT deleted).";
        return finish({ status: "failed", error: errMsg });
      }
      const errMsg = err instanceof Error ? err.message : "Fill failed";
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
        await removeJobFilesAfterSubmit(job, status);
        return finish({ status: "submitted" });
      }
      const err = fillRes?.error || "Fill failed";
      if (await tabLooksAlreadySubmitted(tab.id, job.platform, err)) {
        return finishAlreadySubmitted(job, status, finish);
      }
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
      return finish({ status: "failed", error: err });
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
        await removeJobFilesAfterSubmit(job, status);
        return finish({ status: "submitted" });
      }
      const err =
        job.platform === "applytojob"
          ? "Form filled — solve reCAPTCHA (Human Check), then click Submit Application."
          : "Form filled and submit clicked — solve hCaptcha on the page to finish.";
      return finish({ status: "failed", error: err });
    }

    if (fillRes.verificationRequired && !fillRes.submitted) {
      const err =
        fillRes.error ||
        "Greenhouse security code required — check Gmail connection or enter the code manually (tab left open).";
      keepTabOpen = true;
      return finish({ status: "failed", error: err });
    }

    if (fillRes.submitted) {
      status("Submit succeeded.");
      await removeJobFilesAfterSubmit(job, status);
      return finish({ status: "submitted" });
    }

    if (options.autoSubmit && tab.id && !fillRes.submitted) {
      // Only delete after a real confirmation URL/DOM — never on timeout alone.
      if (
        await waitForBidSubmitConfirmationInTab(
          tab.id,
          job.platform,
          bidSubmitConfirmationTimeoutMs(job.platform)
        )
      ) {
        const url = await readTabUrl(tab.id);
        const confirmedUrl =
          job.platform !== "greenhouse" ||
          (url != null && isGreenhouseSubmitConfirmationUrl(url));
        if (confirmedUrl) {
          status("Submit succeeded — confirmation detected.");
          await removeJobFilesAfterSubmit(job, status);
          return finish({ status: "submitted" });
        }
      }
    }

    const submitNote =
      options.autoSubmit && fillRes.submitClicked
        ? "Auto-submit clicked but confirmation not detected — needs manual review (job NOT deleted)."
        : "Form filled but not submitted — needs manual review (job NOT deleted).";
    keepTabOpen =
      keepTabOpen ||
      !!(options.autoSubmit && fillRes.submitClicked && job.platform === "greenhouse");
    return finish({ status: "failed", error: submitNote });
  } finally {
    // Close apply tabs after each job so expired Greenhouse pages cannot pile up.
    // Keep open only for captcha / manual verification.
    if (tab.id && !keepTabOpen) {
      await chrome.tabs.remove(tab.id).catch(() => {});
    }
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
  profileBidPromptCache.clear();
  const notify = (patch: Partial<BidBatchProgress> & { status?: string }) => {
    Object.assign(progress, patch);
    options.onProgress?.({ ...progress, results: [...progress.results] });
  };

  const { jobs } = await fetchBidJobs({
    runFolder: options.runFolder,
    limit: BID_JOB_LIMIT_MAX,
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
      onStatus: (status) => notify({ status }),
      onGptAnswer: (raw) => notify({ lastGptAnswer: raw, status: "ChatGPT answers received" }),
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
  /** @deprecated Ignored — batch applies all pending jobs and waits for new ones. */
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
  profileBidPromptCache.clear();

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
  /** Successful submit only — not fill-only or failed. */
  let appliedCount = 0;
  let attemptedCount = 0;

  try {
    while (!bidAbort) {
      const { jobs, runFolder } = await fetchBidJobs({
        runFolder: options.runFolder,
        limit: BID_JOB_LIMIT_MAX,
      });

      if (jobs.length === 0) {
        progress.currentJob = null;
        progress.status = `Waiting for jobs in ${runFolder || options.runFolder || "folder"}… (applied ${appliedCount})`;
        notify();
        await sleep(3000);
        continue;
      }

      progress.total = appliedCount + jobs.length;
      progress.status = `Found ${jobs.length} pending job(s)…`;
      notify();

      for (let i = 0; i < jobs.length; i++) {
        if (bidAbort) break;

        const job = jobs[i];
        attemptedCount += 1;
        progress.currentIndex = attemptedCount;
        progress.currentJob = job;
        progress.status = `Applying ${attemptedCount}: ${job.company}`;
        notify();

        let resultStatus = "failed";
        try {
          const result = await applySingleJob(job, {
            autoSubmit: options.autoSubmit === true,
            useChatGpt: options.useChatGpt !== false,
            onStatus: (status) => {
              progress.status = status;
              notify();
            },
            onGptAnswer: (raw) => {
              progress.lastGptAnswer = raw;
              progress.status = "ChatGPT answers received";
              notify();
            },
          });
          resultStatus = result.status;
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
          await updateBidJobStatusApi(job.runFolder, job.filename, "failed", message).catch(
            () => {}
          );
        }

        if (resultStatus === "submitted") {
          appliedCount += 1;
        }
        progress.total = Math.max(progress.total, attemptedCount);
        notify();
        await sleep(1500);
      }
    }

    progress.status = `Stopped · applied ${appliedCount}`;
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
