import type { BidFillResult, BidFormField } from "../../shared/types";
import type { BidJobProfileInfo } from "../../shared/api";
import { prepareBidPage } from "../../shared/navigate";
import { maybeAutoSubmitBidApplication } from "../../shared/submit";
import { mapFreeformAnswerToChoiceOptions, matchPersonalAnswerToOptions, profileFieldAnswerFromInfo, isGreenhouseAsyncLocationLabel } from "../../../answer-bank-classify";
import {
  findAnswerByLabelVariants,
  findBatchAnswerForLabel,
  findAnswerForInputName,
  findVisaSponsorshipAnswer,
  isAnswerEchoOfFieldLabel,
  isDirectProfileFieldLabel,
  isLinkedInProfileLabel,
  isVisaSponsorshipQuestionLabel,
  isWorkAuthorizationWithoutSponsorshipLabel,
  normalizeQuestionKey,
  normalizeStableFieldId,
  questionLabelForMatch,
  questionLabelsMatchForFuzzy,
} from "../../../chatgpt-parse";
import { normalizeEmail, normalizeLinkedInUrl } from "../../../linkedin-url";
import {
  collectGreenhouseFormFields,
  collectGreenhouseFormFieldsAsync,
  waitForGreenhouseApplicationReady,
  greenhouseAnswerForField,
  resolveGreenhouseBlock,
  resolveGreenhouseInput,
  setInputValue,
  setReactInputValue,
  fillGreenhousePhoneField,
  isGreenhousePhoneTelField,
  isFieldFilled,
  pushUnanswered,
  fillGreenhouseCustomSelect,
  fillGreenhouseSelectLikeScan,
  fillGreenhouseRemixStaticSelect,
  fillGreenhouseTypeaheadSelect,
  isGreenhouseAsyncTypeaheadSelect,
  isGreenhouseLocationField,
  greenhouseTypeaheadSearchText,
  fillGreenhouseRequiredCheckboxFields,
  ensureGreenhouseConsentChecked,
  isGreenhouseConsentCheckbox,
  fillNativeSelectField,
  setRadioFromAnswer,
  setCheckboxFromAnswer,
  setCheckboxGroupFromAnswer,
  refreshGreenhouseCheckboxGroup,
  isGreenhouseFileFilled,
  isGreenhouseResumeField,
  uploadPdfToInput,
  uploadGreenhouseCoverLetterDocx,
  isGreenhouseSelectFilled,
  dismissOpenGreenhouseMenus,
  readGreenhouseSelectOptions,
  matchLiveGreenhouseField,
  sortGreenhouseFieldsDocumentOrder,
  greenhouseScanOptionsForField,
  isGreenhouseProfileFieldKey,
  isGreenhouseCustomQuestionKey,
  isGreenhouseConditionalEeocFieldId,
  isGreenhouseRaceFieldApplicable,
  isGreenhouseRaceFieldLabel,
  tryFillGreenhouseProfileField,
  tryFillGreenhouseAsyncLocationField,
  greenhouseLocationAccepts,
} from "./index";

type RemixScanField = {
  key: string;
  label: string;
  type?: string;
  required?: boolean;
  options?: string[];
  choiceMode?: "single" | "multi" | "dropdown";
  maxLength?: number;
  resolvedAnswer?: string;
};

const REMIX_GH = {
  betweenFields: 35,
  retryGap: 150,
  medium: 110,
  micro: 35,
} as const;

const REMIX_LOG = "[HereX Remix]";

function remixLog(msg: string, data?: Record<string, unknown>): void {
  if (data) console.log(REMIX_LOG, msg, data);
  else console.log(REMIX_LOG, msg);
}

function remixFieldLabel(snap: RemixScanField | BidFormField): string {
  const label = snap.label.trim();
  return label.length > 60 ? `${label.slice(0, 57)}...` : label;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Greenhouse Remix embed application form (`/embed/job_app`, `form.application--form`). */
export function isGreenhouseRemixEmbedForm(): boolean {
  try {
    if (/\/embed\/job_app\b/i.test(`${window.location.pathname}${window.location.search}`)) {
      return true;
    }
  } catch {
    /* ignore */
  }

  const form = document.querySelector("form.application--form, .application--form");
  if (!form) return false;

  const win = window as unknown as { __remixContext?: { state?: { loaderData?: unknown } } };
  if (win.__remixContext?.state?.loaderData) return true;

  for (const script of document.querySelectorAll("script")) {
    if (script.textContent?.includes("__remixContext")) return true;
  }

  return !!form.querySelector(".field-wrapper .select-shell, .select-shell.remix-css-b62m3t-container");
}

export function isGreenhouseRemixEmbedUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return /\/embed\/job_app\b/i.test(parsed.pathname);
  } catch {
    return /\/embed\/job_app\b/i.test(url);
  }
}

/** Prefix used in prepare/scan errors so the bid worker can delete JSON+PDF and move on. */
export const GREENHOUSE_JOB_UNAVAILABLE_PREFIX = "GREENHOUSE_JOB_UNAVAILABLE";

/**
 * URL-only check (safe in background + content). Covers dead Greenhouse postings that
 * redirect away from a real application form, including:
 * - my.greenhouse.io/users/sign_in?job_board=…
 * - job-boards.greenhouse.io/embed/job_board?for=…&error=true
 * - any greenhouse URL with error=true
 */
export function isGreenhouseJobUnavailableUrl(url: string): boolean {
  const raw = (url || "").trim();
  if (!raw || !/greenhouse/i.test(raw)) return false;
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    const search = parsed.search.toLowerCase();
    const errorFlag =
      parsed.searchParams.get("error") === "true" || /(?:^|[?&])error=true(?:&|$)/i.test(search);

    // Explicit error flag — e.g. …/embed/job_board?for=company&error=true
    if (errorFlag) return true;

    // Board listing embed is never an application form (job_app is the form).
    if (/\/embed\/job_board\b/i.test(path)) return true;

    // MyGreenhouse account / marketing — never an application form for auto-apply.
    if (host === "my.greenhouse.io" || /^my\./i.test(host)) {
      if (
        /\/users\/sign_in/i.test(path) ||
        /\/users\/sign_up/i.test(path) ||
        /\/users\/password/i.test(path) ||
        /\/users\/confirmation/i.test(path) ||
        path === "/" ||
        path === ""
      ) {
        return true;
      }
    }

    // Dead board links sometimes bounce to a generic sign-in with job_board=…
    if (/\/users\/sign_in/i.test(path) && /job_board=/i.test(search)) {
      return true;
    }

    return false;
  } catch {
    return (
      /my\.greenhouse\.io\/users\/sign_in/i.test(raw) ||
      /\/embed\/job_board\b/i.test(raw) ||
      /[?&]error=true\b/i.test(raw)
    );
  }
}

/**
 * Greenhouse invalid/expired posting — embed 404, error board, or MyGreenhouse sign-in.
 */
export function isGreenhouseJobUnavailablePage(): boolean {
  if (isGreenhouseJobUnavailableUrl(location.href)) return true;

  const host = location.hostname || "";
  if (!/greenhouse\.io$/i.test(host) && !/\.greenhouse\.io$/i.test(host)) {
    if (!/greenhouse/i.test(host) && !/\/embed\/job_app\b/i.test(location.pathname + location.search)) {
      return false;
    }
  }

  const body = (document.body?.innerText || "").replace(/\s+/g, " ").trim();
  if (!body) return false;

  if (/sorry,?\s+but we can'?t find that page/i.test(body)) return true;
  if (/we can'?t find that page/i.test(body)) return true;
  if (/this job (posting )?is no longer (available|open)/i.test(body)) return true;
  if (/job (posting )?(has been )?(closed|expired|removed|taken down)/i.test(body)) return true;
  if (/position (has )?been filled/i.test(body)) return true;
  if (/no longer accepting applications/i.test(body)) return true;
  if (/application (window|period) has closed/i.test(body)) return true;
  // MyGreenhouse marketing landing ("Apply for what's next") — not a job form.
  if (
    /my\.greenhouse\.io/i.test(host) &&
    /apply for what'?s next/i.test(body) &&
    !document.querySelector("form#application, form.application--form, #application_form")
  ) {
    return true;
  }
  // Job board with no openings / empty board after a dead token redirect.
  if (
    /\/embed\/job_board\b/i.test(location.pathname) ||
    /current openings/i.test(body)
  ) {
    const hasAppForm = Boolean(
      document.querySelector(
        "form#application, form.application--form, #application_form, #main_fields, .application--form"
      )
    );
    const jobLinks = document.querySelectorAll(
      'a[href*="/jobs/"], a[href*="job_app"], a[href*="gh_jid="]'
    ).length;
    if (!hasAppForm && jobLinks === 0 && /current openings|create a job alert|create alert/i.test(body)) {
      return true;
    }
  }
  return false;
}

export function greenhouseJobUnavailableError(): string {
  return `${GREENHOUSE_JOB_UNAVAILABLE_PREFIX}: This Greenhouse job is invalid or expired.`;
}

export function isGreenhouseJobUnavailableError(message?: string): boolean {
  const t = (message || "").trim();
  if (!t) return false;
  return (
    t.includes(GREENHOUSE_JOB_UNAVAILABLE_PREFIX) ||
    /can'?t find that page/i.test(t) ||
    /greenhouse job is invalid or expired/i.test(t) ||
    /job (posting )?is no longer (available|open)/i.test(t) ||
    /no longer accepting applications/i.test(t) ||
    /my\.greenhouse\.io\/users\/sign_in/i.test(t) ||
    /\/embed\/job_board\b/i.test(t) ||
    /[?&]error=true\b/i.test(t)
  );
}

async function fillRemixTextInput(
  input: HTMLInputElement | HTMLTextAreaElement,
  value: string,
  maxLength?: number
): Promise<boolean> {
  const text =
    maxLength && maxLength > 0 ? value.trim().slice(0, maxLength) : value.trim();
  if (!text) return false;

  for (let attempt = 0; attempt < 2; attempt++) {
    input.focus();
    setReactInputValue(input, text);
    input.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
    await sleep(attempt === 0 ? 40 : 80);
    if (input.value.trim() === text || input.value.trim().includes(text)) return true;
  }
  return !!input.value.trim();
}

function remixPendingIndexForSnap(
  snap: RemixScanField,
  gptQuestionLabels?: string[]
): number {
  const id = snap.key.replace(/^gh-/, "");
  if (id && gptQuestionLabels?.length) {
    const byId = gptQuestionLabels.findIndex((key) => key === id);
    if (byId >= 0) return byId;
  }
  if (!gptQuestionLabels?.length) return -1;
  const snapNorm = normalizeQuestionKey(questionLabelForMatch(snap.label));
  const exact = gptQuestionLabels.findIndex(
    (label) =>
      normalizeQuestionKey(questionLabelForMatch(label)) === snapNorm
  );
  if (exact >= 0) return exact;

  if (isWorkAuthorizationWithoutSponsorshipLabel(snap.label)) {
    const idx = gptQuestionLabels.findIndex((label) =>
      isWorkAuthorizationWithoutSponsorshipLabel(label)
    );
    if (idx >= 0) return idx;
  }

  if (isVisaSponsorshipQuestionLabel(snap.label)) {
    const idx = gptQuestionLabels.findIndex((label) =>
      isVisaSponsorshipQuestionLabel(label)
    );
    if (idx >= 0) return idx;
  }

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
    if (!questionLabelsMatchForFuzzy(ln, snapNorm)) continue;
    const score = Math.min(ln.length, snapNorm.length);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function remixAnswerByScanField(
  snap: RemixScanField,
  answers: Record<string, string>,
  gptQuestionLabels?: string[]
): string {
  const id = normalizeStableFieldId(snap.key.replace(/^gh-/, ""));
  const isNa = (v: string) => /^n\/?a$/i.test(v.trim()) || /^n\.?a\.?$/i.test(v.trim());
  const isPhoneDialForCustomCountry = (v: string): boolean =>
    /^question_/i.test(id) &&
    /\bcountry\b/i.test(questionLabelForMatch(snap.label)) &&
    /\+\d+\s*$/.test(v.trim());

  let naFallback = "";

  const fromId = findAnswerForInputName(answers, id)?.trim();
  if (fromId && !isPhoneDialForCustomCountry(fromId)) {
    if (!isNa(fromId)) return fromId;
    naFallback = fromId;
  }

  for (const key of [
    snap.key,
    id,
    `gh-${id}`,
    snap.label,
    snap.label.toLowerCase(),
    normalizeQuestionKey(snap.label),
    normalizeQuestionKey(questionLabelForMatch(snap.label)),
  ]) {
    const value = answers[key]?.trim();
    if (!value || isAnswerEchoOfFieldLabel(value, snap.label) || isPhoneDialForCustomCountry(value)) {
      continue;
    }
    // Avoid phone-country profile key colliding with custom "Country" text questions.
    if (/^question_/i.test(id) && /^(country|phone|gh-country)$/i.test(key)) continue;
    if (!isNa(value)) return value;
    if (!naFallback) naFallback = value;
  }

  const fromVariants = findAnswerByLabelVariants(answers, snap.label);
  if (fromVariants && !isNa(fromVariants) && !isPhoneDialForCustomCountry(fromVariants)) {
    return fromVariants;
  }

  const pendingIndex = remixPendingIndexForSnap(snap, gptQuestionLabels);
  if (pendingIndex >= 0) {
    const numeric =
      answers[String(pendingIndex + 1)]?.trim() ||
      answers[String(pendingIndex)]?.trim();
    if (numeric && !isNa(numeric) && !isPhoneDialForCustomCountry(numeric)) return numeric;

    const fromBatch = findBatchAnswerForLabel(answers, snap.label, {
      index: pendingIndex,
      questionLabels: gptQuestionLabels,
      preferNonDial:
        /^question_/i.test(id) && /\bcountry\b/i.test(questionLabelForMatch(snap.label)),
    });
    if (
      fromBatch?.trim() &&
      !isNa(fromBatch) &&
      !isPhoneDialForCustomCountry(fromBatch)
    ) {
      return fromBatch.trim();
    }
  }

  const fromKeywords = remixKeywordAnswerFromMap(snap, answers);
  if (fromKeywords && !isPhoneDialForCustomCountry(fromKeywords)) return fromKeywords;

  const fromAny = remixAnswerFromAnyEntry(snap, answers);
  if (fromAny && !isPhoneDialForCustomCountry(fromAny)) return fromAny;

  const eeocDefault = remixDefaultEeocAnswer(snap, answers);
  if (eeocDefault) return eeocDefault;

  const snapNorm = normalizeQuestionKey(questionLabelForMatch(snap.label));
  let best: { score: number; value: string } | null = null;
  for (const [rawKey, value] of Object.entries(answers)) {
    if (!value.trim() || isAnswerEchoOfFieldLabel(value, snap.label)) continue;
    if (isNa(value.trim()) || isPhoneDialForCustomCountry(value)) continue;
    if (/^question_/i.test(id) && /^(country|phone|gh-country)$/i.test(rawKey.trim())) continue;
    const keyNorm = normalizeQuestionKey(questionLabelForMatch(rawKey));
    if (!keyNorm || !questionLabelsMatchForFuzzy(keyNorm, snapNorm)) continue;
    const score = Math.min(keyNorm.length, snapNorm.length);
    if (!best || score > best.score) best = { score, value: value.trim() };
  }
  if (best?.value) return best.value;
  if (fromVariants?.trim() && !isPhoneDialForCustomCountry(fromVariants)) {
    return fromVariants.trim();
  }
  return naFallback;
}

const GREENHOUSE_EEOC_DECLINE_OPTIONS = [
  "Decline To Self Identify",
  "Decline to Self Identify",
  "I do not wish to answer",
  "I don't wish to answer",
];

function remixDefaultEeocAnswer(
  snap: RemixScanField,
  answers?: Record<string, string>
): string {
  const id = snap.key.replace(/^gh-/, "");
  if (id === "race" || normalizeQuestionKey(snap.label).includes("identify your race")) {
    if (answers && !isGreenhouseRaceFieldApplicable(answers)) return "";
  } else if (!isGreenhouseConditionalEeocFieldId(id)) {
    return "";
  }
  return (
    matchPersonalAnswerToOptions(snap.label, snap.options ?? GREENHOUSE_EEOC_DECLINE_OPTIONS) ?? ""
  );
}

function remixAnswerFromAnyEntry(
  snap: RemixScanField,
  answers: Record<string, string>
): string {
  const core = normalizeQuestionKey(questionLabelForMatch(snap.label));
  const isSponsor = isVisaSponsorshipQuestionLabel(snap.label);
  const isLearn =
    (core.includes("learn") || core.includes("hear") || core.includes("find")) &&
    (core.includes("opportun") || core.includes("about") || core.includes("this"));

  if (!isSponsor && !isLearn) return "";

  if (isSponsor) {
    const sponsorship = findVisaSponsorshipAnswer(answers);
    if (sponsorship) {
      const mapped = mapFreeformAnswerToChoiceOptions(snap.label, sponsorship, ["Yes", "No"]);
      if (mapped) return mapped;
      if (/^(yes|no)\b/i.test(sponsorship)) return sponsorship;
    }
    return "";
  }

  for (const [rawKey, value] of Object.entries(answers)) {
    const v = value.trim();
    if (!v) continue;

    if (isLearn && v.length >= 2 && v.length <= 255 && !/^(yes|no)\b/i.test(v)) {
      const nk = normalizeQuestionKey(questionLabelForMatch(rawKey));
      if (
        nk.includes("learn") ||
        nk.includes("hear") ||
        (nk.includes("opportun") && nk.includes("about")) ||
        /^\d+$/.test(rawKey.trim())
      ) {
        return v;
      }
    }
  }

  return "";
}

function remixResolveAnswer(
  snap: RemixScanField,
  answers: Record<string, string>,
  gptQuestionLabels?: string[]
): string {
  const id = normalizeStableFieldId(snap.key.replace(/^gh-/, ""));
  const isPhoneDialForCustomCountry = (v: string): boolean =>
    /^question_/i.test(id) &&
    /\bcountry\b/i.test(questionLabelForMatch(snap.label)) &&
    /\+\d+\s*$/.test(v.trim());

  if (snap.resolvedAnswer?.trim() && !isAnswerEchoOfFieldLabel(snap.resolvedAnswer, snap.label)) {
    const resolved = snap.resolvedAnswer.trim();
    const looksLikeNa = /^n\/?a$/i.test(resolved) || /^n\.?a\.?$/i.test(resolved);
    if (!looksLikeNa && !isPhoneDialForCustomCountry(resolved)) {
      remixLog("answer: resolvedAnswer", {
        id: snap.key,
        label: remixFieldLabel(snap),
        answer: resolved.slice(0, 80),
      });
      return resolved;
    }
    // Fall through — "N/A" or phone-dial bleed on resolvedAnswer; try id/label maps.
  }

  const fromScan = remixAnswerByScanField(snap, answers, gptQuestionLabels);
  if (fromScan) {
    remixLog("answer: scan map", {
      id: snap.key,
      label: remixFieldLabel(snap),
      answer: fromScan.slice(0, 80),
    });
    return fromScan;
  }
  const fromBatch = findBatchAnswerForLabel(answers, snap.label, {
    questionLabels: gptQuestionLabels,
    preferNonDial:
      /^question_/i.test(id) && /\bcountry\b/i.test(questionLabelForMatch(snap.label)),
  });
  if (fromBatch?.trim() && !isPhoneDialForCustomCountry(fromBatch)) {
    remixLog("answer: findBatchAnswerForLabel", {
      id: snap.key,
      label: remixFieldLabel(snap),
      answer: fromBatch.trim().slice(0, 80),
    });
    return fromBatch.trim();
  }
  const fromAny = remixAnswerFromAnyEntry(snap, answers);
  if (fromAny && !isPhoneDialForCustomCountry(fromAny)) {
    remixLog("answer: keyword fallback", {
      id: snap.key,
      label: remixFieldLabel(snap),
      answer: fromAny.slice(0, 80),
    });
    return fromAny;
  }
  remixLog("answer: NOT FOUND", {
    id: snap.key,
    label: remixFieldLabel(snap),
    hadResolvedAnswer: !!snap.resolvedAnswer?.trim(),
    answerKeysInMap: Object.keys(answers).length,
  });
  return "";
}

async function remixWaitForFieldElement(
  id: string,
  timeoutMs = 4000
): Promise<HTMLElement | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const el = document.getElementById(id);
    if (el) return el;
    await sleep(100);
  }
  const el = document.getElementById(id);
  if (!el) {
    remixLog("skip: element not in DOM", { id, waitedMs: timeoutMs });
  }
  return el;
}

function remixIsProfileSnap(snap: RemixScanField): boolean {
  const id = snap.key.replace(/^gh-/, "");
  if (isGreenhouseCustomQuestionKey(id)) return false;
  return isGreenhouseProfileFieldKey(id) || isDirectProfileFieldLabel(snap.label);
}

function remixIsProfileField(field: BidFormField): boolean {
  const id = field.input?.id || field.key.replace(/^gh-/, "");
  if (isGreenhouseCustomQuestionKey(id)) return false;
  return isGreenhouseProfileFieldKey(id) || isDirectProfileFieldLabel(field.label);
}

function remixIsCustomQuestionSnap(snap: RemixScanField): boolean {
  const id = snap.key.replace(/^gh-/, "");
  return isGreenhouseCustomQuestionKey(id);
}

function remixSnapAlreadyFilled(snap: RemixScanField, live: HTMLElement): boolean {
  const isSelect =
    snap.type === "select" ||
    live.getAttribute("role") === "combobox" ||
    live.classList.contains("select__input");
  if (isSelect) {
    const block = live.closest(".select__container") as HTMLElement | null;
    return block ? isGreenhouseSelectFilled(block) : false;
  }
  if (live instanceof HTMLInputElement || live instanceof HTMLTextAreaElement) {
    return !!live.value.trim();
  }
  return false;
}

async function fillGreenhouseRemixProfilePass(params: {
  pdfBytes?: ArrayBuffer | null;
  pdfFilename?: string | null;
}): Promise<number> {
  let filledCount = 0;
  for (const field of collectGreenhouseFormFields()) {
    if (field.type !== "file") continue;
    const block = resolveGreenhouseBlock(field);
    if (!params.pdfBytes || !params.pdfFilename || !isGreenhouseResumeField(field)) continue;
    if (!isGreenhouseFileFilled(block)) {
      const fileInput = block.querySelector<HTMLInputElement>('input[type="file"]');
      if (fileInput) {
        await uploadPdfToInput(fileInput, params.pdfBytes);
      }
    }
    if (isGreenhouseFileFilled(block)) filledCount++;
  }
  return filledCount;
}

function liveStubForRemixOptions(id: string): HTMLElement {
  return document.getElementById(id) ?? document.createElement("div");
}

function remixSelectOptionsForSnap(
  snap: RemixScanField,
  options?: string[],
  scanFields?: RemixScanField[]
): string[] {
  const id = snap.key.replace(/^gh-/, "");
  const isEeoc =
    id === "hispanic_ethnicity" ||
    id === "gender" ||
    id === "veteran_status" ||
    id === "disability_status" ||
    isGreenhouseConditionalEeocFieldId(id);
  if (isEeoc) {
    return [...new Set([...(options ?? []), "Yes", "No", ...GREENHOUSE_EEOC_DECLINE_OPTIONS])];
  }
  if (options?.length) return options;
  const fromRemix = greenhouseScanOptionsForField(
    {
      key: snap.key,
      label: snap.label,
      type: "select",
      required: snap.required === true,
      customSelect: true,
      element: liveStubForRemixOptions(id),
      input: { id } as HTMLInputElement,
    },
    scanFields
  );
  if (fromRemix?.length) return fromRemix;
  if (isGreenhouseCustomQuestionKey(id)) return [];
  return ["Yes", "No"];
}

async function fillRemixSnapField(
  snap: RemixScanField,
  live: HTMLElement,
  answer: string,
  unanswered: BidFillResult["unanswered"],
  unansweredKeys: Set<string>,
  scanFields?: RemixScanField[],
  answers?: Record<string, string>,
  gptQuestionLabels?: string[]
): Promise<boolean> {
  const id = snap.key.replace(/^gh-/, "");
  const isSelect =
    snap.type === "select" ||
    live.getAttribute("role") === "combobox" ||
    live.classList.contains("select__input");

  remixLog("fill attempt", {
    id,
    label: remixFieldLabel(snap),
    type: isSelect ? "select" : snap.type ?? "text",
    answer: answer.slice(0, 80),
  });

  if (isSelect) {
    const block = live.closest(".select__container") as HTMLElement | null;
    if (!block) {
      remixLog("fill FAIL: no .select__container", { id, label: remixFieldLabel(snap) });
      return false;
    }
    if (isGreenhouseSelectFilled(block)) {
      remixLog("fill skip: select already filled", { id, label: remixFieldLabel(snap) });
      return true;
    }

    const combobox =
      live instanceof HTMLInputElement
        ? live
        : block.querySelector<HTMLInputElement>(
            'input.select__input[role="combobox"], input[role="combobox"]'
          );
    if (!combobox) {
      remixLog("fill FAIL: no combobox input", { id, label: remixFieldLabel(snap) });
      return false;
    }

    block.scrollIntoView({ block: "center", behavior: "instant" });
    await dismissOpenGreenhouseMenus();
    await sleep(REMIX_GH.micro);

    const field: BidFormField = {
      key: snap.key,
      label: snap.label,
      type: "select",
      required: true,
      element: block,
      input: combobox,
      customSelect: true,
      options: snap.options,
    };

    const options = remixSelectOptionsForSnap(snap, snap.options, scanFields);
    let resolved =
      mapFreeformAnswerToChoiceOptions(snap.label, answer, options.length ? options : undefined) ??
      answer.trim();
    if (isAnswerEchoOfFieldLabel(resolved, snap.label) && answers) {
      const retry =
        greenhouseAnswerForField(
          {
            key: snap.key,
            label: snap.label,
            type: "select",
            required: true,
            element: block,
            input: combobox,
            customSelect: true,
          },
          answers
        ) || remixResolveAnswer(snap, answers, gptQuestionLabels);
      if (retry && !isAnswerEchoOfFieldLabel(retry, snap.label)) resolved = retry;
    }

    let ok = false;
    let method = "";
    if (isGreenhouseAsyncTypeaheadSelect(field)) {
      method = "typeahead";
      ok = await fillGreenhouseTypeaheadSelect(block, resolved, {
        searchText: greenhouseTypeaheadSearchText(field, resolved),
      });
    } else {
      method = "selectLikeScan";
      ok = await fillGreenhouseSelectLikeScan(block, resolved, options);
    }
    if (!ok) {
      method = "customSelect";
      ok = await fillGreenhouseCustomSelect(field, resolved, options, false);
    }
    if (!ok && options?.length && options.length <= 12) {
      method = "staticSelect";
      ok = await fillGreenhouseRemixStaticSelect(block, resolved, options);
    }
    if (!ok && remixIsCustomQuestionSnap(snap)) {
      method = "staticSelect(custom)";
      ok = await fillGreenhouseRemixStaticSelect(
        block,
        resolved,
        options?.length ? options : ["Yes", "No"]
      );
    }

    remixLog(ok ? "fill OK: select" : "fill FAIL: select", {
      id,
      label: remixFieldLabel(snap),
      method,
      resolved,
      options: options?.slice(0, 6),
    });

    if (!ok && remixIsCustomQuestionSnap(snap)) {
      pushUnanswered(unanswered, field, unansweredKeys);
    }
    return ok;
  }

  if (!(live instanceof HTMLInputElement || live instanceof HTMLTextAreaElement)) {
    remixLog("fill FAIL: not text input", { id, label: remixFieldLabel(snap), tag: live.tagName });
    return false;
  }
  if (live.getAttribute("role") === "combobox" || live.classList.contains("select__input")) {
    remixLog("fill FAIL: looks like combobox but not handled as select", {
      id,
      label: remixFieldLabel(snap),
    });
    return false;
  }
  if (live.value.trim()) {
    remixLog("fill skip: text already has value", {
      id,
      label: remixFieldLabel(snap),
      value: live.value.trim().slice(0, 40),
    });
    return true;
  }

  live.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(REMIX_GH.micro);

  const field: BidFormField = {
    key: snap.key,
    label: snap.label,
    type: snap.type === "textarea" ? "textarea" : "text",
    required: true,
    element: live.closest(".field-wrapper, .input-wrapper") ?? live,
    input: live,
    maxLength: snap.maxLength,
  };

  let ok = await fillRemixTextInput(live, answer, snap.maxLength);
  if (!ok) {
    setInputValue(live, answer, { maxLength: snap.maxLength });
    live.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
    await sleep(80);
    ok = !!live.value.trim();
  }

  remixLog(ok ? "fill OK: text" : "fill FAIL: text", {
    id,
    label: remixFieldLabel(snap),
    valueAfter: live.value.trim().slice(0, 80),
  });

  if (!ok && remixIsCustomQuestionSnap(snap)) {
    pushUnanswered(unanswered, field, unansweredKeys);
  }
  return ok;
}

function remixSnapDocumentTop(snap: RemixScanField): number {
  const id = snap.key.replace(/^gh-/, "");
  const el = document.getElementById(id);
  if (!el) return 99999;
  return el.getBoundingClientRect().top + window.scrollY;
}

/** Fill using scan snapshot + same open-menu click path as `readGreenhouseSelectOptions`. */
async function fillGreenhouseRemixFromScanSnapshot(params: {
  answers: Record<string, string>;
  scanFields?: RemixScanField[];
  gptQuestionLabels?: string[];
  unanswered: BidFillResult["unanswered"];
  unansweredKeys: Set<string>;
  customQuestionsOnly?: boolean;
}): Promise<number> {
  if (!params.scanFields?.length) return 0;

  remixLog("scan snapshot start", {
    customQuestionsOnly: params.customQuestionsOnly === true,
    scanFieldCount: params.scanFields.length,
  });

  let filledCount = 0;
  await dismissOpenGreenhouseMenus();

  const snaps = params.scanFields
    .filter((snap) => {
      if (!snap.required || snap.type === "file") return false;
      if (remixIsProfileSnap(snap)) return false;
      if (params.customQuestionsOnly && !remixIsCustomQuestionSnap(snap)) return false;
      const id = snap.key.replace(/^gh-/, "");
      if (
        (id === "race" || isGreenhouseRaceFieldLabel(snap.label)) &&
        !isGreenhouseRaceFieldApplicable(params.answers)
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      const aId = a.key.replace(/^gh-/, "");
      const bId = b.key.replace(/^gh-/, "");
      if (aId === "hispanic_ethnicity" && bId === "race") return -1;
      if (aId === "race" && bId === "hispanic_ethnicity") return 1;
      return remixSnapDocumentTop(a) - remixSnapDocumentTop(b);
    });

  remixLog("scan snapshot fields", {
    count: snaps.length,
    ids: snaps.map((s) => s.key.replace(/^gh-/, "")),
  });

  for (const snap of snaps) {
    const id = snap.key.replace(/^gh-/, "");
    if (!id || id === "country" || id === "phone") {
      remixLog("skip: phone/country id", { id, label: remixFieldLabel(snap) });
      continue;
    }

    const live = await remixWaitForFieldElement(
      id,
      isGreenhouseConditionalEeocFieldId(id) ? 8000 : 4000
    );
    if (!live) {
      if (
        (remixIsCustomQuestionSnap(snap) || isGreenhouseConditionalEeocFieldId(id)) &&
        !(id === "race" && !isGreenhouseRaceFieldApplicable(params.answers))
      ) {
        remixLog("skip: unanswered — DOM missing", { id, label: remixFieldLabel(snap) });
        const stub = document.createElement("input");
        stub.id = id;
        pushUnanswered(params.unanswered, {
          key: snap.key,
          label: snap.label,
          type: snap.type === "select" ? "select" : "text",
          required: true,
          element: stub,
          input: stub,
        }, params.unansweredKeys);
      }
      continue;
    }

    const answer = remixResolveAnswer(snap, params.answers, params.gptQuestionLabels);

    if (id === "candidate-location" || isGreenhouseAsyncLocationLabel(snap.label)) {
      const block = live.closest(".select__container") as HTMLElement | null;
      if (block && answer && greenhouseLocationAccepts(block, answer)) {
        remixLog("skip: location already correct", { id, answer: answer.slice(0, 40) });
        filledCount++;
        continue;
      }
    } else if (remixSnapAlreadyFilled(snap, live)) {
      remixLog("skip: already filled", { id, label: remixFieldLabel(snap) });
      filledCount++;
      continue;
    }

    if (!answer) {
      if (remixIsCustomQuestionSnap(snap)) {
        remixLog("skip: unanswered — no answer", { id, label: remixFieldLabel(snap) });
        const stub = document.createElement("input");
        stub.id = id;
        pushUnanswered(params.unanswered, {
          key: snap.key,
          label: snap.label,
          type: snap.type === "select" ? "select" : "text",
          required: true,
          element: stub,
          input: stub,
        }, params.unansweredKeys);
      }
      continue;
    }

    if (
      await fillRemixSnapField(
        snap,
        live,
        answer,
        params.unanswered,
        params.unansweredKeys,
        params.scanFields,
        params.answers,
        params.gptQuestionLabels
      )
    ) {
      filledCount++;
      if (id === "hispanic_ethnicity") {
        await sleep(450);
      }
    }
    await sleep(REMIX_GH.betweenFields);
  }

  remixLog("scan snapshot done", { filledCount });
  return filledCount;
}

function remixKeywordAnswerFromMap(
  snap: RemixScanField,
  answers: Record<string, string>
): string {
  const core = normalizeQuestionKey(questionLabelForMatch(snap.label));
  const id = snap.key.replace(/^gh-/, "");

  if (isVisaSponsorshipQuestionLabel(snap.label)) {
    return findVisaSponsorshipAnswer(answers) ?? "";
  }

  if (id === "country" && !core.includes("reside") && !core.includes("work")) {
    for (const key of [snap.key, "gh-country", "country"]) {
      const value = answers[key]?.trim();
      if (value) return value;
    }
  }

  const matchers: Array<{ field: (c: string) => boolean; key: (k: string) => boolean }> = [
    {
      field: (c) => c.includes("sponsor") || c.includes("immigration") || c.includes("h1b"),
      key: (k) => k.includes("sponsor") || k.includes("immigration") || k.includes("h1b"),
    },
    {
      field: (c) =>
        c.includes("learn about") ||
        c.includes("how did you learn") ||
        c.includes("how did you hear") ||
        c.includes("how did you find"),
      key: (k) =>
        k.includes("learn about") ||
        k.includes("how did you learn") ||
        k.includes("how did you hear") ||
        (k.includes("learn") && k.includes("opportun")),
    },
  ];

  for (const matcher of matchers) {
    if (!matcher.field(core)) continue;
    for (const [rawKey, value] of Object.entries(answers)) {
      if (!value.trim()) continue;
      const nk = normalizeQuestionKey(questionLabelForMatch(rawKey));
      if (matcher.key(nk) || matcher.key(normalizeQuestionKey(rawKey))) return value.trim();
    }
    // Batch JSON may only store numeric keys — match by pending order via bare question id.
    if (id.startsWith("question_") && answers[id]?.trim()) return answers[id].trim();
  }

  return "";
}

async function remixEnsurePhoneCountryFilled(
  answers: Record<string, string>,
  profileInfo?: BidJobProfileInfo
): Promise<void> {
  const countryInput = document.getElementById("country");
  if (!(countryInput instanceof HTMLInputElement)) return;
  const block = countryInput.closest(
    ".phone-input__country, .select__container"
  ) as HTMLElement | null;
  if (!block || isGreenhouseSelectFilled(block)) return;

  const fallbackInfo =
    profileInfo ??
    ({ name: "", title: "", location: "", email: "", phone: "", linkedin: "" } satisfies BidJobProfileInfo);
  const answer =
    answers["gh-country"]?.trim() ||
    answers["country"]?.trim() ||
    profileFieldAnswerFromInfo("Country", fallbackInfo)?.trim() ||
    "United States";

  const snap: RemixScanField = { key: "gh-country", label: "Country", type: "select" };
  const field: BidFormField = {
    key: "gh-country",
    label: "Country",
    type: "select",
    required: true,
    element: block,
    input: countryInput,
    customSelect: true,
  };
  block.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(REMIX_GH.micro);
  const resolved = await remixResolveSelectAnswer(field, snap, answer, block);
  if (await fillGreenhouseCustomSelect(field, resolved, field.options, false)) return;
  await fillGreenhouseTypeaheadSelect(block, resolved, { searchText: resolved });
}

async function remixResolveSelectAnswer(
  field: BidFormField,
  snap: RemixScanField,
  answer: string,
  block: HTMLElement
): Promise<string> {
  let options = field.options ?? snap.options ?? [];
  if (!options.length) {
    try {
      options = await readGreenhouseSelectOptions(block);
    } catch {
      /* menu read failed */
    }
  }

  let resolved = answer;
  if (options.length) {
    const mapped = mapFreeformAnswerToChoiceOptions(field.label, answer, options);
    if (mapped) resolved = mapped;
  }

  const labelKey = normalizeQuestionKey(questionLabelForMatch(field.label));
  const yesNoSelect =
    labelKey.includes("sponsor") ||
    labelKey.includes("immigration") ||
    isWorkAuthorizationWithoutSponsorshipLabel(field.label);
  if (yesNoSelect && options.length) {
    if (/^no\b/i.test(answer.trim())) {
      const noOpt = options.find((o) => /^no\b/i.test(o.trim()));
      if (noOpt) return noOpt;
    }
    if (/^yes\b/i.test(answer.trim())) {
      const yesOpt = options.find((o) => /^yes\b/i.test(o.trim()));
      if (yesOpt) return yesOpt;
    }
  }

  if (
    (field.key === "gh-country" || field.input?.id === "country") &&
    options.length &&
    /united states|^us$/i.test(resolved.trim())
  ) {
    const usOpt = options.find((o) => /united states|^us\b/i.test(o.trim()));
    if (usOpt) return usOpt;
  }

  return resolved;
}

function isRemixFieldFilled(field: BidFormField): boolean {
  if (field.customSelect) {
    return isGreenhouseSelectFilled(resolveGreenhouseBlock(field));
  }
  if (field.type === "radio" && field.groupInputs?.length) {
    return field.groupInputs.some((input) => input.checked);
  }
  if (field.type === "checkbox") {
    const group = refreshGreenhouseCheckboxGroup(field);
    if (group.length >= 1) return group.some((input) => input.checked);
  }
  const input = resolveGreenhouseInput(field);
  if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
    return !!input.value?.trim();
  }
  return isFieldFilled(field);
}

function remixSnapForField(
  field: BidFormField,
  scanFields?: RemixScanField[]
): RemixScanField {
  const id = normalizeStableFieldId(field.input?.id || field.key.replace(/^gh-/, ""));
  const labelKey = normalizeQuestionKey(questionLabelForMatch(field.label));

  const byId = scanFields?.find(
    (snap) =>
      snap.key === field.key ||
      normalizeStableFieldId(snap.key.replace(/^gh-/, "")) === id
  );
  if (byId) return byId;

  // Label-only match is unsafe for colliding labels (phone Country vs text Country).
  // Only use it when the candidate snap shares the same id class (both custom or both not).
  const byLabel = scanFields?.find((snap) => {
    if (normalizeQuestionKey(questionLabelForMatch(snap.label)) !== labelKey) return false;
    const snapId = normalizeStableFieldId(snap.key.replace(/^gh-/, ""));
    const fieldIsCustom = /^question_/i.test(id);
    const snapIsCustom = /^question_/i.test(snapId);
    if (fieldIsCustom !== snapIsCustom) return false;
    // Never bind the phone dial select (id=country) to a custom question.
    if (fieldIsCustom && (snapId === "country" || snapId === "phone")) return false;
    if ((id === "country" || id === "phone") && snapIsCustom) return false;
    return true;
  });

  return (
    byLabel ?? {
      key: field.key,
      label: field.label,
      type: field.type,
      options: field.options,
    }
  );
}

function remixIsLiveSelectField(field: BidFormField): boolean {
  if (field.customSelect) return true;
  const input = field.input;
  if (input instanceof HTMLInputElement && input.getAttribute("role") === "combobox") return true;
  const block = resolveGreenhouseBlock(field);
  return !!block.querySelector(
    '.select-shell, .select__control, input.select__input[role="combobox"]'
  );
}

function remixAnswerForLiveField(
  field: BidFormField,
  answers: Record<string, string>,
  gptQuestionLabels?: string[],
  profileInfo?: BidJobProfileInfo,
  scanFields?: RemixScanField[]
): string {
  const id = normalizeStableFieldId(field.input?.id || field.key.replace(/^gh-/, ""));
  const isNa = (v: string) => /^n\/?a$/i.test(v.trim()) || /^n\.?a\.?$/i.test(v.trim());
  const isPhoneDialForCustomCountry = (v: string): boolean =>
    /^question_/i.test(id) &&
    /\bcountry\b/i.test(questionLabelForMatch(field.label)) &&
    /\+\d+\s*$/.test(v.trim());

  let naFallback = "";
  for (const key of [field.key, `gh-${id}`, id].filter(Boolean)) {
    const direct = answers[key]?.trim();
    if (!direct || isAnswerEchoOfFieldLabel(direct, field.label) || isPhoneDialForCustomCountry(direct)) {
      continue;
    }
    if (!isNa(direct)) return direct;
    if (!naFallback) naFallback = direct;
  }

  // Stable Greenhouse question ids must win before fuzzy label overlap
  // (e.g. "country of residence" inside a work-authorization question).
  const byStableId = findAnswerForInputName(answers, id)?.trim();
  if (byStableId && !isPhoneDialForCustomCountry(byStableId)) {
    if (!isNa(byStableId)) return byStableId;
    if (!naFallback) naFallback = byStableId;
  }
  if (id.startsWith("question_") && answers[id]?.trim()) {
    const byId = answers[id].trim();
    if (!isPhoneDialForCustomCountry(byId)) {
      if (!isNa(byId)) return byId;
      if (!naFallback) naFallback = byId;
    }
  }
  if (id && answers[`gh-${id}`]?.trim()) {
    const byGh = answers[`gh-${id}`].trim();
    if (!isPhoneDialForCustomCountry(byGh)) {
      if (!isNa(byGh)) return byGh;
      if (!naFallback) naFallback = byGh;
    }
  }

  const snap = remixSnapForField(field, scanFields);
  const fromSnap = remixResolveAnswer(snap, answers, gptQuestionLabels);
  if (fromSnap && !isNa(fromSnap) && !isPhoneDialForCustomCountry(fromSnap)) return fromSnap;

  const fromField = greenhouseAnswerForField(field, answers).trim();
  if (fromField && !isNa(fromField) && !isPhoneDialForCustomCountry(fromField)) return fromField;

  if (gptQuestionLabels?.length) {
    const labelIndex = remixPendingIndexForSnap(snap, gptQuestionLabels);
    const preferNonDial =
      /^question_/i.test(id) && /\bcountry\b/i.test(questionLabelForMatch(field.label));
    const fromBatch = findBatchAnswerForLabel(answers, field.label, {
      index: labelIndex >= 0 ? labelIndex : undefined,
      questionLabels: gptQuestionLabels,
      preferNonDial,
    });
    if (fromBatch?.trim() && !isPhoneDialForCustomCountry(fromBatch)) return fromBatch.trim();
    const fromSnapLabel = findBatchAnswerForLabel(answers, snap.label, {
      index: labelIndex >= 0 ? labelIndex : undefined,
      questionLabels: gptQuestionLabels,
      preferNonDial,
    });
    if (fromSnapLabel?.trim() && !isPhoneDialForCustomCountry(fromSnapLabel)) {
      return fromSnapLabel.trim();
    }
  }

  const fromKeywords = remixKeywordAnswerFromMap(snap, answers);
  if (fromKeywords) return fromKeywords;

  if (profileInfo) {
    const fromProfile = profileFieldAnswerFromInfo(field.label, profileInfo)?.trim();
    if (fromProfile) return fromProfile;
    if (id === "first_name" && profileInfo.name?.trim()) {
      return profileInfo.name.trim().split(/\s+/)[0] ?? profileInfo.name.trim();
    }
    if (id === "last_name" && profileInfo.name?.trim()) {
      const parts = profileInfo.name.trim().split(/\s+/);
      return parts.length > 1 ? parts.slice(1).join(" ") : profileInfo.name.trim();
    }
    if (id === "email" && profileInfo.email?.trim()) return normalizeEmail(profileInfo.email);
    if (id === "phone" && profileInfo.phone?.trim()) return profileInfo.phone.trim();
    if (
      (id.startsWith("question_") && field.label.toLowerCase().includes("linkedin")) ||
      id === "linkedin"
    ) {
      if (profileInfo.linkedin?.trim()) return normalizeLinkedInUrl(profileInfo.linkedin);
    }
  }

  if (fromSnap?.trim()) return fromSnap.trim();
  if (fromField) return fromField;
  return naFallback;
}

async function fillRemixLiveSelectField(
  field: BidFormField,
  answer: string,
  scanFields?: RemixScanField[]
): Promise<boolean> {
  const block = resolveGreenhouseBlock(field);
  if (isGreenhouseSelectFilled(block)) return true;

  block.scrollIntoView({ block: "center", behavior: "instant" });
  await dismissOpenGreenhouseMenus();
  await sleep(REMIX_GH.micro);

  const snap = remixSnapForField(field, scanFields);
  field.customSelect = true;
  field.type = "select";

  let options = greenhouseScanOptionsForField(field, scanFields);
  if (!options?.length) {
    options = field.options ?? snap.options;
  }
  if (!options?.length) {
    try {
      options = await readGreenhouseSelectOptions(block);
    } catch {
      options = undefined;
    }
  }

  const resolved = await remixResolveSelectAnswer(field, snap, answer, block);
  const labelKey = normalizeQuestionKey(questionLabelForMatch(field.label));

  if (isGreenhouseAsyncTypeaheadSelect(field)) {
    const searchText = greenhouseTypeaheadSearchText(field, resolved);
    if (
      await fillGreenhouseTypeaheadSelect(block, resolved, {
        searchText,
        preferFirstOption: isGreenhouseLocationField(field),
      })
    ) {
      return true;
    }
  }

  const staticOptions = options?.length ? options : snap.options;
  if (staticOptions?.length && !isGreenhouseAsyncTypeaheadSelect(field)) {
    if (await fillGreenhouseSelectLikeScan(block, resolved, staticOptions)) return true;
  }

  if (staticOptions?.length && staticOptions.length <= 12) {
    if (await fillGreenhouseRemixStaticSelect(block, resolved, staticOptions)) return true;
  }

  if (
    labelKey.includes("sponsor") ||
    labelKey.includes("immigration") ||
    isWorkAuthorizationWithoutSponsorshipLabel(field.label)
  ) {
    if (
      await fillGreenhouseRemixStaticSelect(
        block,
        resolved,
        staticOptions?.length ? staticOptions : ["Yes", "No"]
      )
    ) {
      return true;
    }
  }

  if (await fillGreenhouseCustomSelect(field, resolved, options, false)) return true;

  if (
    labelKey.includes("sponsor") ||
    isWorkAuthorizationWithoutSponsorshipLabel(field.label)
  ) {
    if (/^no\b/i.test(answer.trim()) && (await fillGreenhouseCustomSelect(field, "No", options, false))) {
      return true;
    }
    if (/^yes\b/i.test(answer.trim()) && (await fillGreenhouseCustomSelect(field, "Yes", options, false))) {
      return true;
    }
  }

  const searchText =
    (labelKey.includes("sponsor") || isWorkAuthorizationWithoutSponsorshipLabel(field.label)) &&
    /^no\b/i.test(resolved.trim())
      ? "No"
      : (labelKey.includes("sponsor") || isWorkAuthorizationWithoutSponsorshipLabel(field.label)) &&
          /^yes\b/i.test(resolved.trim())
        ? "Yes"
        : resolved;
  if (await fillGreenhouseTypeaheadSelect(block, resolved, { searchText })) return true;

  return isGreenhouseSelectFilled(block);
}

async function fillRemixLiveTextField(field: BidFormField, answer: string): Promise<boolean> {
  const block = resolveGreenhouseBlock(field);
  block.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(REMIX_GH.micro);

  const inputId = field.input?.id;
  let target: HTMLInputElement | HTMLTextAreaElement | null = null;
  if (inputId) {
    const byId = document.getElementById(inputId);
    if (
      (byId instanceof HTMLInputElement || byId instanceof HTMLTextAreaElement) &&
      byId.getAttribute("role") !== "combobox" &&
      !byId.classList.contains("select__input")
    ) {
      target = byId;
    }
  }
  if (!target) {
    const found =
      block.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        "input.input__single-line, textarea.input, textarea"
      ) ??
      block.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        'input:not([type="hidden"]):not([type="file"]):not([type="radio"]):not([type="checkbox"]):not([role="combobox"]):not(.select__input):not(.remix-css-1a0ro4n-requiredInput)'
      );
    if (
      found instanceof HTMLInputElement ||
      found instanceof HTMLTextAreaElement
    ) {
      target = found;
    }
  }
  if (target) {
    if (await fillRemixTextInput(target, answer, field.maxLength)) return true;
  }

  setInputValue(resolveGreenhouseInput(field), answer, { maxLength: field.maxLength });
  return isRemixFieldFilled(field);
}

async function fillRemixLiveField(params: {
  field: BidFormField;
  answers: Record<string, string>;
  gptQuestionLabels?: string[];
  profileInfo?: BidJobProfileInfo;
  scanFields?: RemixScanField[];
  unanswered: BidFillResult["unanswered"];
  unansweredKeys: Set<string>;
}): Promise<boolean> {
  const { field } = params;
  const id = field.input?.id || field.key.replace(/^gh-/, "");
  if (isRemixFieldFilled(field)) {
    remixLog("live skip: already filled", { id, label: remixFieldLabel(field) });
    return true;
  }

  await dismissOpenGreenhouseMenus();

  if (
    field.type === "checkbox" &&
    isGreenhouseConsentCheckbox(field) &&
    field.required
  ) {
    return ensureGreenhouseConsentChecked(field);
  }

  let answer = remixAnswerForLiveField(
    field,
    params.answers,
    params.gptQuestionLabels,
    params.profileInfo,
    params.scanFields
  );
  if (isLinkedInProfileLabel(field.label) || isLinkedInProfileLabel(remixFieldLabel(field))) {
    answer = normalizeLinkedInUrl(answer);
  }
  if (!answer) {
    remixLog("live skip: no answer", { id, label: remixFieldLabel(field) });
    return false;
  }

  remixLog("live fill attempt", {
    id,
    label: remixFieldLabel(field),
    type: field.type,
    answer: answer.slice(0, 80),
  });

  let ok = false;

  if (remixIsLiveSelectField(field)) {
    ok = await fillRemixLiveSelectField(field, answer, params.scanFields);
  } else if (field.type === "radio" && field.groupInputs?.length) {
    let resolved = answer;
    if (field.options?.length) {
      const mapped = mapFreeformAnswerToChoiceOptions(field.label, answer, field.options);
      if (mapped) resolved = mapped;
    }
    ok = setRadioFromAnswer(field.groupInputs, resolved, field.label);
  } else if (field.type === "checkbox" && field.input instanceof HTMLInputElement) {
    const groupInputs = refreshGreenhouseCheckboxGroup(field);
    ok =
      groupInputs.length > 1
        ? setCheckboxGroupFromAnswer(groupInputs, answer, field.label)
        : setCheckboxFromAnswer(field.input, answer, field.options);
  } else if (field.type === "select" && field.input instanceof HTMLSelectElement && !field.customSelect) {
    const selectEl = resolveGreenhouseInput(field);
    ok =
      selectEl instanceof HTMLSelectElement &&
      fillNativeSelectField(selectEl, answer, field.label, field.options);
  } else if (isGreenhousePhoneTelField(field)) {
    await remixEnsurePhoneCountryFilled(params.answers, params.profileInfo);
    const digits = answer.replace(/\D/g, "");
    const national = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
    const phoneEl = document.getElementById("phone");
    if (phoneEl instanceof HTMLInputElement) {
      ok = await fillRemixTextInput(phoneEl, national);
    }
    if (!ok) {
      fillGreenhousePhoneField(field, answer);
      ok = isRemixFieldFilled(field);
    }
  } else {
    ok = await fillRemixLiveTextField(field, answer);
  }

  if (!ok && !remixIsProfileField(field)) {
    remixLog("live fill FAIL", { id, label: remixFieldLabel(field) });
    pushUnanswered(params.unanswered, field, params.unansweredKeys);
  } else if (ok) {
    remixLog("live fill OK", { id, label: remixFieldLabel(field) });
  }
  return ok;
}

async function fillGreenhouseRemixFromLiveDom(params: {
  answers: Record<string, string>;
  scanFields?: RemixScanField[];
  gptQuestionLabels?: string[];
  profileInfo?: BidJobProfileInfo;
  resumeProfile?: Record<string, unknown> | null;
  unanswered: BidFillResult["unanswered"];
  unansweredKeys: Set<string>;
}): Promise<number> {
  remixLog("live DOM fill start");
  await remixEnsurePhoneCountryFilled(params.answers, params.profileInfo);
  await dismissOpenGreenhouseMenus();

  // Nudge lazy-loaded bottom questions into the DOM (stay at bottom — no scroll back to top).
  window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" });
  await sleep(120);

  let filledCount = 0;

  const locationTemplate = collectGreenhouseFormFields().find(
    (f) =>
      f.required &&
      (f.input?.id === "candidate-location" || isGreenhouseAsyncLocationLabel(f.label))
  );
  if (locationTemplate) {
    const locationField = matchLiveGreenhouseField(
      locationTemplate,
      collectGreenhouseFormFields()
    );
    if (
      await tryFillGreenhouseAsyncLocationField(
        locationField,
        params.answers,
        params.profileInfo
      )
    ) {
      filledCount++;
    }
  }

  // Primary: walk scan snapshot by question id — same click path as scan (`readGreenhouseSelectOptions`).
  filledCount += await fillGreenhouseRemixFromScanSnapshot(params);

  for (let pass = 0; pass < 2; pass++) {
    remixLog(`live DOM pass ${pass + 1}/2`);
    const liveFields = sortGreenhouseFieldsDocumentOrder(collectGreenhouseFormFields());

    for (const template of liveFields) {
      if (template.type === "file" || !template.required) continue;
      const field = matchLiveGreenhouseField(template, liveFields);
      const fieldId = field.input?.id || field.key.replace(/^gh-/, "");
      if (
        fieldId === "candidate-location" ||
        isGreenhouseAsyncLocationLabel(field.label)
      ) {
        if (
          await tryFillGreenhouseAsyncLocationField(
            field,
            params.answers,
            params.profileInfo
          )
        ) {
          filledCount++;
        }
        await sleep(REMIX_GH.betweenFields);
        continue;
      }
      if (isRemixFieldFilled(field)) continue;
      if (
        (fieldId === "race" || isGreenhouseRaceFieldLabel(field.label)) &&
        !isGreenhouseRaceFieldApplicable(params.answers)
      ) {
        continue;
      }

      if (remixIsProfileField(template)) {
        if (
          params.profileInfo &&
          tryFillGreenhouseProfileField(field, params.profileInfo, params.resumeProfile ?? null)
        ) {
          filledCount++;
          continue;
        }
        const fromInfo = params.profileInfo
          ? profileFieldAnswerFromInfo(field.label, params.profileInfo)?.trim()
          : "";
        if (
          fromInfo &&
          (field.type === "text" || field.type === "textarea")
        ) {
          setInputValue(resolveGreenhouseInput(field), fromInfo, { maxLength: field.maxLength });
          if (isFieldFilled(field)) {
            filledCount++;
            continue;
          }
        }
        if (!isLinkedInProfileLabel(template.label)) continue;
      }

      if (
        await fillRemixLiveField({
          field,
          answers: params.answers,
          gptQuestionLabels: params.gptQuestionLabels,
          profileInfo: params.profileInfo,
          scanFields: params.scanFields,
          unanswered: params.unanswered,
          unansweredKeys: params.unansweredKeys,
        })
      ) {
        filledCount++;
      }
      await sleep(REMIX_GH.betweenFields);
    }

    if (pass === 0) await sleep(REMIX_GH.retryGap);
  }

  filledCount += await fillGreenhouseRequiredCheckboxFields({
    answers: params.answers,
    unanswered: params.unanswered,
    unansweredKeys: params.unansweredKeys,
    onlyUnfilled: true,
  });

  window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" });
  await sleep(200);

  remixLog("bottom retry: custom questions only");
  // Retry custom application questions after scrolling to the bottom of the form.
  filledCount += await fillGreenhouseRemixFromScanSnapshot({
    ...params,
    customQuestionsOnly: true,
  });

  remixLog("live DOM fill done", {
    filledCount,
    unanswered: params.unanswered.map((u) => u.label.slice(0, 50)),
  });
  return filledCount;
}

/** Remix embed fill — uses GPT answers only (no profile fallback) after the answers batch returns. */
export async function fillGreenhouseRemixBidForm(params: {
  profileInfo: BidJobProfileInfo;
  resumeProfile?: Record<string, unknown> | null;
  answers: Record<string, string>;
  pdfBytes?: ArrayBuffer | null;
  pdfFilename?: string | null;
  coverLetterDocxBytes?: ArrayBuffer | null;
  autoSubmit?: boolean;
  skipNavigate?: boolean;
  fillMode?: "all" | "profile" | "answers";
  scanFields?: RemixScanField[];
  gptQuestionLabels?: string[];
  profileId?: string;
  companyName?: string;
}): Promise<BidFillResult> {
  const {
    answers,
    profileInfo,
    resumeProfile,
    pdfBytes,
    pdfFilename,
    coverLetterDocxBytes,
    autoSubmit,
    skipNavigate,
    fillMode = "all",
    scanFields,
    gptQuestionLabels,
    profileId,
    companyName,
  } = params;

  if (!skipNavigate) {
    const prep = await prepareBidPage("greenhouse");
    if (!prep.ok) {
      return {
        ok: false,
        platform: "greenhouse",
        filledCount: 0,
        unanswered: [],
        submitted: false,
        error: prep.error || "Could not reach application form",
      };
    }
  } else {
    await sleep(400);
  }

  await waitForGreenhouseApplicationReady();
  await dismissOpenGreenhouseMenus();

  remixLog("fillGreenhouseRemixBidForm", {
    fillMode,
    scanFieldCount: scanFields?.length ?? 0,
    answerKeyCount: Object.keys(answers).length,
    gptQuestionCount: gptQuestionLabels?.length ?? 0,
    answerKeysSample: Object.keys(answers).slice(0, 15),
    scanFieldsWithResolvedAnswer: (scanFields ?? [])
      .filter((s) => s.resolvedAnswer?.trim())
      .map((s) => ({
        id: s.key.replace(/^gh-/, ""),
        answer: s.resolvedAnswer!.trim().slice(0, 60),
      })),
    scanFieldsMissingAnswer: (scanFields ?? [])
      .filter((s) => s.required && s.type !== "file" && !remixIsProfileSnap(s))
      .filter((s) => !s.resolvedAnswer?.trim())
      .map((s) => ({ id: s.key.replace(/^gh-/, ""), label: remixFieldLabel(s) })),
  });

  // Answers pass uses scan snapshot — skip slow per-select option loading.
  if (fillMode === "answers") {
    if (!scanFields?.length) {
      return {
        ok: false,
        platform: "greenhouse",
        filledCount: 0,
        unanswered: [],
        submitted: false,
        error: "No scan fields for answer fill.",
      };
    }
  } else {
    const fields = await collectGreenhouseFormFieldsAsync({ loadSelectOptions: false });
    if (fields.length === 0) {
      return {
        ok: false,
        platform: "greenhouse",
        filledCount: 0,
        unanswered: [],
        submitted: false,
        error: "No application form fields found on this page.",
      };
    }
  }

  let filledCount = 0;
  const unanswered: BidFillResult["unanswered"] = [];
  const unansweredKeys = new Set<string>();

  if (fillMode === "profile" || fillMode === "all") {
    filledCount += await fillGreenhouseRemixProfilePass({ pdfBytes, pdfFilename });
  } else if (fillMode === "answers" && scanFields?.length) {
    filledCount += await fillGreenhouseRemixFromLiveDom({
      answers,
      scanFields,
      gptQuestionLabels,
      profileInfo,
      resumeProfile,
      unanswered,
      unansweredKeys,
    });

    if (coverLetterDocxBytes) {
      if (await uploadGreenhouseCoverLetterDocx(coverLetterDocxBytes)) {
        filledCount++;
        remixLog("cover letter docx uploaded");
      }
    }

    await sleep(REMIX_GH.medium);
    const liveFields = sortGreenhouseFieldsDocumentOrder(collectGreenhouseFormFields());
    for (const template of liveFields) {
      if (template.type === "file" || !template.required) continue;
      const field = matchLiveGreenhouseField(template, liveFields);
      if (isRemixFieldFilled(field)) continue;
      const fieldId = field.input?.id || field.key.replace(/^gh-/, "");
      if (
        (fieldId === "race" || isGreenhouseRaceFieldLabel(field.label)) &&
        !isGreenhouseRaceFieldApplicable(answers)
      ) {
        continue;
      }
      if (remixIsProfileField(template) && !isLinkedInProfileLabel(template.label)) continue;
      if (!isGreenhouseCustomQuestionKey(field.input?.id || field.key) && !isLinkedInProfileLabel(template.label)) continue;
      remixLog("final unanswered: still empty", {
        id: field.input?.id || field.key,
        label: remixFieldLabel(field),
      });
      pushUnanswered(unanswered, field, unansweredKeys);
    }
  }

  remixLog("fillGreenhouseRemixBidForm done", {
    fillMode,
    filledCount,
    unanswered: unanswered.map((u) => ({ key: u.key, label: u.label.slice(0, 50) })),
  });

  let submitted = false;
  let captchaRequired = false;
  let submitClicked = false;
  const autoResult = await maybeAutoSubmitBidApplication({
    platform: "greenhouse",
    autoSubmit,
    unanswered,
    fillMode,
    profileEmail: profileInfo.email,
    profileId,
    companyName,
  });
  submitted = autoResult.submitted;
  captchaRequired = autoResult.captchaRequired === true;
  submitClicked = autoResult.submitClicked === true;

  return {
    ok: true,
    platform: "greenhouse",
    filledCount,
    unanswered,
    submitted,
    captchaRequired,
    submitClicked,
    verificationRequired: autoResult.verificationRequired,
    error: autoResult.error,
  };
}
