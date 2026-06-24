import type { BidFormField, BidFillResult } from "./bid-form";
import type { BidJobProfileInfo } from "./bid-api";
import { normalizeQuestionKey, isDirectProfileFieldLabel } from "./chatgpt-parse";
import { maybeAutoSubmitBidApplication } from "./bid-submit";

/** Gem (jobs.gem.com) bid policy. */
export const GEM_BID_STRATEGY = {
  fillScope: "required_only" as const,
  gptScope: "all_required" as const,
};

const PROFILE_KEYS = new Set([
  "gem-firstname",
  "gem-lastname",
  "gem-email",
  "gem-linkedin",
  "gem-phone",
  "gem-resume",
]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function cleanFieldLabel(rawLabel: string): string {
  return rawLabel
    .replace(/[\*✱]/g, "")
    .replace(/\(required\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isVisible(el: Element): boolean {
  const node = el as HTMLElement;
  const rect = node.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;
  const style = window.getComputedStyle(node);
  return style.visibility !== "hidden" && style.display !== "none" && parseFloat(style.opacity) !== 0;
}

function splitProfileName(name: string): { first: string; last: string } {
  const parts = (name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { first: "", last: "" };
  if (parts.length === 1) return { first: parts[0]!, last: parts[0]! };
  return { first: parts[0]!, last: parts.slice(1).join(" ") };
}

function setReactInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.focus();
  const prototype =
    input instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (nativeSetter) nativeSetter.call(input, value);
  else input.value = value;
  input.dispatchEvent(
    new InputEvent("input", { bubbles: true, cancelable: true, inputType: "insertText", data: value })
  );
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function clickElement(el: HTMLElement): void {
  el.scrollIntoView({ block: "center", behavior: "instant" });
  el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
  el.click();
}

export function gemFormRoot(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>('[class*="formContainer-"]') ||
    document.querySelector<HTMLElement>('[class*="formLayout-"]')
  );
}

export function gemFormFieldsContainer(): HTMLElement | null {
  const root = gemFormRoot();
  if (!root) return null;
  return root.querySelector<HTMLElement>('[class*="form-42"]') || root;
}

export function isGemFormReady(): boolean {
  const form = gemFormFieldsContainer();
  if (!form || !isVisible(form)) return false;
  const labels = Array.from(form.querySelectorAll<HTMLElement>('[class*="bodyImportant-"]')).map((el) =>
    normalizeText(el.textContent || "")
  );
  return labels.some((label) => label.includes("first name")) && labels.some((label) => label.includes("email"));
}

function isGemFieldRequired(block: HTMLElement): boolean {
  if (block.querySelector('[class*="requiredAsterisk-"]')) return true;
  return /\*/.test(block.querySelector('[class*="bodyImportant-"]')?.textContent || "");
}

function gemFieldKey(label: string, type: string): string {
  const norm = normalizeText(label);
  if (norm === "first name" || norm.startsWith("first name")) return "gem-firstname";
  if (norm === "last name" || norm.startsWith("last name")) return "gem-lastname";
  if (norm === "email" || norm.startsWith("email")) return "gem-email";
  if (norm.includes("linkedin")) return "gem-linkedin";
  if (norm.includes("phone")) return "gem-phone";
  if ((norm === "resume" || norm.includes("resume")) && type === "file") return "gem-resume";
  if (norm.includes("cover letter")) return "gem-cover-letter";
  return `gem-${normalizeQuestionKey(label)}`;
}

function gemFieldLabel(block: HTMLElement): string {
  const labelEl = block.querySelector<HTMLElement>('[class*="bodyImportant-"]');
  return cleanFieldLabel(labelEl?.textContent || "");
}

function collectGemFieldFromBlock(block: HTMLElement): BidFormField | null {
  const label = gemFieldLabel(block);
  if (!label) return null;

  const fileInput = block.querySelector<HTMLInputElement>('input[type="file"]');
  if (fileInput) {
    const key = gemFieldKey(label, "file");
    return {
      key,
      label,
      type: "file",
      required: isGemFieldRequired(block),
      element: block,
      input: fileInput,
    };
  }

  const textarea = block.querySelector<HTMLTextAreaElement>('textarea[class*="textarea-"]');
  if (textarea) {
    return {
      key: gemFieldKey(label, "textarea"),
      label,
      type: "textarea",
      required: isGemFieldRequired(block),
      element: block,
      input: textarea,
    };
  }

  const textInput = block.querySelector<HTMLInputElement>('input[class*="input-"]:not([type="file"])');
  if (textInput) {
    return {
      key: gemFieldKey(label, "text"),
      label,
      type: "text",
      required: isGemFieldRequired(block),
      element: block,
      input: textInput,
    };
  }

  return null;
}

export function collectGemFormFields(): BidFormField[] {
  const form = gemFormFieldsContainer();
  if (!form) return [];

  const fields: BidFormField[] = [];
  const seen = new Set<string>();

  for (const block of form.querySelectorAll<HTMLElement>(':scope > [class*="flex-"]')) {
    if (!isVisible(block)) continue;
    const field = collectGemFieldFromBlock(block);
    if (!field || seen.has(field.key)) continue;
    seen.add(field.key);
    fields.push(field);
  }

  return fields;
}

export async function collectGemFormFieldsAsync(): Promise<BidFormField[]> {
  return collectGemFormFields();
}

export function filterGemScanFields(fields: BidFormField[]): BidFormField[] {
  return fields.filter((field) => {
    if (field.key === "gem-cover-letter") return false;
    if (field.type === "file" && field.key !== "gem-resume") return false;
    if (PROFILE_KEYS.has(field.key)) return false;
    return field.required;
  });
}

export function gemShouldSendToGpt(field: {
  type: string;
  required?: boolean;
  key: string;
}): boolean {
  if (field.type === "file") return false;
  if (PROFILE_KEYS.has(field.key)) return false;
  return field.required === true;
}

function gemLocationAnswer(info: Pick<BidJobProfileInfo, "location">, fallback?: string): string {
  const raw = (info.location?.trim() || fallback?.trim() || "").replace(/\s+/g, " ");
  if (!raw) return "";
  const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const city = parts[parts.length - 2] || parts[0]!;
    const country = parts[parts.length - 1]!;
    if (/united states|usa\b|u\.s\./i.test(country)) {
      return `${city}, United States`;
    }
    return `${city}, ${country}`;
  }
  if (/united states|usa\b|u\.s\./i.test(raw)) return raw;
  return `${raw}, United States`;
}

function profileAnswer(field: BidFormField, profileInfo: BidJobProfileInfo): string {
  const { first, last } = splitProfileName(profileInfo.name || "");
  switch (field.key) {
    case "gem-firstname":
      return first;
    case "gem-lastname":
      return last;
    case "gem-email":
      return profileInfo.email?.trim() || "";
    case "gem-linkedin":
      return profileInfo.linkedin?.trim() || "";
    case "gem-phone":
      return profileInfo.phone?.trim() || "";
    default:
      return "";
  }
}

function answerForField(field: BidFormField, answers: Record<string, string>): string {
  const variants = [
    field.key,
    normalizeQuestionKey(field.label),
    field.label.toLowerCase(),
    normalizeText(field.label),
  ];
  for (const key of variants) {
    if (key && answers[key]) return answers[key];
  }
  return (
    Object.entries(answers).find(
      ([k]) => normalizeQuestionKey(k) === normalizeQuestionKey(field.label)
    )?.[1] || ""
  );
}

async function uploadGemFile(input: HTMLInputElement, pdfBytes: ArrayBuffer): Promise<boolean> {
  const file = new File([pdfBytes], "resume.pdf", { type: "application/pdf" });
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await sleep(400);
  return (input.files?.length ?? 0) > 0;
}

async function fillGemField(
  field: BidFormField,
  value: string,
  pdfBytes?: ArrayBuffer | null
): Promise<boolean> {
  if (field.type === "file") {
    if (!pdfBytes || field.key !== "gem-resume") return false;
    if (!(field.input instanceof HTMLInputElement)) return false;
    return uploadGemFile(field.input, pdfBytes);
  }

  if (!value.trim()) return false;

  if (field.input instanceof HTMLInputElement || field.input instanceof HTMLTextAreaElement) {
    setReactInputValue(field.input, value.trim());
    await sleep(120);
    return !!field.input.value?.trim();
  }

  return false;
}

/** Scroll to the Gem application form on the job page. */
export async function prepareGemApplyPage(): Promise<{
  ok: boolean;
  steps: number;
  error?: string;
}> {
  await sleep(1200);

  if (isGemFormReady()) {
    gemFormRoot()?.scrollIntoView({ block: "start", behavior: "instant" });
    return { ok: true, steps: 0 };
  }

  const applyBtn = [...document.querySelectorAll<HTMLElement>("button, a, [role='button']")].find(
    (el) => isVisible(el) && /^apply(\s+now)?$/i.test((el.textContent || "").trim())
  );
  if (applyBtn) {
    clickElement(applyBtn);
    await sleep(2000);
  }

  if (isGemFormReady()) {
    gemFormRoot()?.scrollIntoView({ block: "start", behavior: "instant" });
    return { ok: true, steps: applyBtn ? 1 : 0 };
  }

  return {
    ok: false,
    steps: applyBtn ? 1 : 0,
    error: "Could not reach Gem application form",
  };
}

export function isGemApplicationSubmitted(): boolean {
  const successRoot =
    document.querySelector<HTMLElement>('[class*="appSuccessContainer-"]') ||
    document.querySelector<HTMLElement>('[class*="primaryBackgroundContainer-"]');
  if (successRoot && isVisible(successRoot)) {
    const text = (successRoot.textContent || "").replace(/\s+/g, " ").trim();
    if (/congratulations!/i.test(text) && /your application for .+ has been received!/i.test(text)) {
      return true;
    }
    if (/your application for .+ has been received!/i.test(text)) return true;
  }

  const body = (document.body.innerText || "").replace(/\s+/g, " ");
  if (/congratulations!/i.test(body) && /your application for .+ has been received!/i.test(body)) {
    return true;
  }
  if (/\byour application (for .+ )?has been (submitted|received|sent)\b/i.test(body)) return true;
  if (/\b(thank you|thanks)\b[^.!?]{0,80}\b(apply|application)\b/i.test(body)) return true;
  if (/\b(we have|we've) (received|got) your application\b/i.test(body)) return true;
  if (/\bapplication (complete|successful|confirmed|received)\b/i.test(body)) return true;
  if (/\bsuccessfully submitted\b/i.test(body)) return true;
  return false;
}

export async function fillGemBidForm(params: {
  profileInfo: BidJobProfileInfo;
  answers: Record<string, string>;
  pdfBytes?: ArrayBuffer | null;
  autoSubmit?: boolean;
  skipNavigate?: boolean;
  fillMode?: "all" | "profile" | "answers";
  scanFields?: Array<{
    key: string;
    label: string;
    type?: string;
    required?: boolean;
    options?: string[];
    resolvedAnswer?: string;
  }>;
  profileId?: string;
  companyName?: string;
}): Promise<BidFillResult> {
  const {
    profileInfo,
    answers,
    pdfBytes,
    autoSubmit,
    skipNavigate,
    fillMode = "all",
    scanFields,
    profileId,
    companyName,
  } = params;

  if (!skipNavigate) {
    const prep = await prepareGemApplyPage();
    if (!prep.ok) {
      return {
        ok: false,
        platform: "gem",
        filledCount: 0,
        unanswered: [],
        submitted: false,
        error: prep.error || "Could not reach Gem application form",
      };
    }
  } else {
    await sleep(800);
  }

  if (!isGemFormReady()) {
    return {
      ok: false,
      platform: "gem",
      filledCount: 0,
      unanswered: [],
      submitted: false,
      error: "Gem application form not found",
    };
  }

  let fields = collectGemFormFields();
  if (scanFields?.length && fillMode === "answers") {
    const byKey = new Map(scanFields.map((f) => [f.key, f]));
    for (const field of fields) {
      const snap = byKey.get(field.key);
      if (snap?.type === "textarea") field.type = "textarea";
    }
  }

  let filledCount = 0;
  const unanswered: BidFillResult["unanswered"] = [];
  const unansweredSeen = new Set<string>();
  const shouldFillProfile = fillMode === "all" || fillMode === "profile";
  const shouldFillAnswers = fillMode === "all" || fillMode === "answers";

  for (const field of fields) {
    if (field.type === "file") {
      if (field.key === "gem-cover-letter") continue;
      if (!shouldFillProfile || !pdfBytes) continue;
      if (await fillGemField(field, "resume.pdf", pdfBytes)) filledCount++;
      continue;
    }

    if (PROFILE_KEYS.has(field.key) || isDirectProfileFieldLabel(field.label)) {
      if (!shouldFillProfile) continue;
      const value = profileAnswer(field, profileInfo);
      if (!value.trim()) {
        if (field.required) {
          unanswered.push({ label: field.label, key: field.key, suggestedCategory: "profile" });
        }
        continue;
      }
      if (await fillGemField(field, value)) filledCount++;
      continue;
    }

    if (!shouldFillAnswers) continue;

    let value = answerForField(field, answers);
    if (!value.trim() && /residing|city and country/i.test(field.label)) {
      value = gemLocationAnswer(profileInfo);
    }
    if (!value.trim() && /linkedin/i.test(field.label) && profileInfo.linkedin?.trim()) {
      value = profileInfo.linkedin.trim();
    }

    if (!value.trim()) {
      if (field.required && !unansweredSeen.has(field.key)) {
        unansweredSeen.add(field.key);
        unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
      }
      continue;
    }

    if (await fillGemField(field, value)) filledCount++;
  }

  if (fillMode === "profile") {
    return {
      ok: true,
      platform: "gem",
      filledCount,
      unanswered: [],
      submitted: false,
    };
  }

  const submitResult = await maybeAutoSubmitBidApplication({
    platform: "gem",
    autoSubmit,
    unanswered,
    fillMode,
    settleMs: 1500,
    profileEmail: profileInfo.email,
    profileId,
    companyName,
  });

  return {
    ok: true,
    platform: "gem",
    filledCount,
    unanswered,
    submitted: submitResult.submitted,
    submitClicked: submitResult.submitClicked === true,
    captchaRequired: submitResult.captchaRequired === true,
    verificationRequired: submitResult.verificationRequired === true,
    error: submitResult.error,
  };
}
