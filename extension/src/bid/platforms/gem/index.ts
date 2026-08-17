import type { BidFormField, BidFillResult } from "../../shared/types";
import type { BidJobProfileInfo } from "../../shared/api";
import { normalizeQuestionKey } from "../../../chatgpt-parse";
import { normalizeEmail, normalizeLinkedInUrl } from "../../../linkedin-url";
import { filterGptScanFields, GPT_ONLY_BID_STRATEGY } from "../../shared/gpt-policy";
import { maybeAutoSubmitBidApplication } from "../../shared/submit";
import {
  COVER_LETTER_DOCX_FILENAME,
  COVER_LETTER_DOCX_MIME,
  isCoverLetterFileFieldLabel,
} from "../../../cover-letter-docx";

/** Gem (jobs.gem.com) bid policy — GPT for all non-file fields. */
export const GEM_BID_STRATEGY = GPT_ONLY_BID_STRATEGY;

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

/** Whole Gem apply card — do not key off hashed `form-38` / `form-42` / `form-50` classes. */
export function gemFormFieldsContainer(): HTMLElement | null {
  return gemFormRoot();
}

export function isGemFormReady(): boolean {
  const root = gemFormRoot();
  if (!root || !isVisible(root)) return false;
  const labels = Array.from(root.querySelectorAll<HTMLElement>('[class*="bodyImportant-"]')).map((el) =>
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
  if (norm === "location" || norm.startsWith("location")) return "gem-location";
  if ((norm === "resume" || norm.includes("resume")) && type === "file") return "gem-resume";
  if (norm.includes("cover letter")) return "gem-cover-letter";
  return `gem-${normalizeQuestionKey(label)}`;
}

function gemFieldLabel(block: HTMLElement): string {
  const labelEl = block.querySelector<HTMLElement>('[class*="bodyImportant-"]');
  return cleanFieldLabel(labelEl?.textContent || "");
}

function gemRadioOptionLabel(input: HTMLInputElement): string {
  const byFor = input.id
    ? document.querySelector<HTMLElement>(`label[for="${CSS.escape(input.id)}"]`)
    : null;
  const labelEl = byFor || input.closest("label");
  const body = labelEl?.querySelector<HTMLElement>('[class*="body-"]');
  const text = (body?.textContent || labelEl?.textContent || input.value || "").trim();
  return cleanFieldLabel(text);
}

function gemBlockClassName(el: HTMLElement): string {
  return typeof el.className === "string" ? el.className : "";
}

/** True when a node is a large layout shell, not a single question. */
function isGemLayoutShell(el: HTMLElement): boolean {
  const cls = gemBlockClassName(el);
  if (/(^|\s)(formContainer|formLayout|container)-\d+(\s|$)/.test(cls)) return true;
  // Many labeled questions under one node → section wrapper, not a field.
  return el.querySelectorAll('[class*="bodyImportant-"]').length > 2;
}

function gemBlockHasControl(block: HTMLElement): boolean {
  if (block.querySelector('input[type="file"]')) return true;
  if (block.querySelector('input[type="radio"]')) return true;
  if (block.querySelector("textarea")) return true;
  if (
    block.querySelector(
      'input[class*="input-"]:not([type="file"]):not([type="radio"]):not([type="checkbox"]):not([type="hidden"])'
    )
  ) {
    return true;
  }
  const btn = Array.from(block.querySelectorAll<HTMLButtonElement>("button")).find((b) => {
    if (!isVisible(b)) return false;
    const text = normalizeText(b.textContent || "");
    return text.includes("please select") || /^select\b/.test(text);
  });
  return !!btn;
}

/**
 * For each question label, walk up to the nearest non-layout ancestor that owns the control.
 * Independent of hashed class names like form-38 / form-42 / form-50.
 */
function gemFieldBlockForLabel(labelEl: HTMLElement, root: HTMLElement): HTMLElement | null {
  let el: HTMLElement | null = labelEl.parentElement;
  while (el && el !== root && el !== document.body) {
    if (isGemLayoutShell(el)) {
      el = el.parentElement;
      continue;
    }
    if (gemBlockHasControl(el)) return el;
    el = el.parentElement;
  }
  return null;
}

function collectGemFieldFromBlock(block: HTMLElement): BidFormField | null {
  const label = gemFieldLabel(block);
  if (!label) return null;

  const fileInput = block.querySelector<HTMLInputElement>('input[type="file"]');
  if (fileInput) {
    return {
      key: gemFieldKey(label, "file"),
      label,
      type: "file",
      required: isGemFieldRequired(block),
      element: block,
      input: fileInput,
    };
  }

  const radios = Array.from(block.querySelectorAll<HTMLInputElement>('input[type="radio"]')).filter(
    (r) => isVisible(r) || gemBlockClassName(r).includes("radioInput")
  );
  if (radios.length > 0) {
    const options = radios.map((r) => gemRadioOptionLabel(r)).filter(Boolean);
    return {
      key: gemFieldKey(label, "radio"),
      label,
      type: "radio",
      required: isGemFieldRequired(block),
      element: block,
      input: radios[0]!,
      groupInputs: radios,
      options: options.length ? options : undefined,
      choiceMode: "single",
    };
  }

  const selectBtn = Array.from(block.querySelectorAll<HTMLButtonElement>("button")).find((btn) => {
    if (!isVisible(btn)) return false;
    const text = normalizeText(btn.textContent || "");
    return text.includes("please select") || /^select\b/.test(text);
  });
  if (
    selectBtn &&
    !block.querySelector(
      'input[class*="input-"]:not([type="file"]):not([type="radio"]):not([type="hidden"])'
    )
  ) {
    return {
      key: gemFieldKey(label, "select"),
      label,
      type: "select",
      required: isGemFieldRequired(block),
      element: block,
      input: document.createElement("input"),
      customSelect: true,
      selectControl: selectBtn,
      choiceMode: "dropdown",
    };
  }

  const textarea = block.querySelector<HTMLTextAreaElement>("textarea");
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

  const textInput = block.querySelector<HTMLInputElement>(
    'input[class*="input-"]:not([type="file"]):not([type="radio"]):not([type="checkbox"]):not([type="hidden"])'
  );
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
  const root = gemFormRoot();
  if (!root) return [];

  const fields: BidFormField[] = [];
  const seenKeys = new Set<string>();
  const seenBlocks = new Set<HTMLElement>();

  const push = (field: BidFormField | null) => {
    if (!field || seenKeys.has(field.key)) return;
    seenKeys.add(field.key);
    fields.push(field);
  };

  // Discover every question via its label — works for any hashed form-* class.
  for (const labelEl of root.querySelectorAll<HTMLElement>('[class*="bodyImportant-"]')) {
    const labelText = cleanFieldLabel(labelEl.textContent || "");
    if (!labelText) continue;
    // Skip section titles / helper copy that aren't field labels.
    if (/voluntary self-identification|race and ethnicity descriptions|powered by/i.test(labelText)) {
      continue;
    }

    const block = gemFieldBlockForLabel(labelEl, root);
    if (!block || seenBlocks.has(block)) continue;
    seenBlocks.add(block);
    push(collectGemFieldFromBlock(block));
  }

  return fields;
}

export async function collectGemFormFieldsAsync(): Promise<BidFormField[]> {
  return collectGemFormFields();
}

export function filterGemScanFields(fields: BidFormField[]): BidFormField[] {
  return filterGptScanFields(fields);
}

export function gemShouldSendToGpt(field: { type: string }): boolean {
  return field.type !== "file";
}

function answerForField(field: BidFormField, answers: Record<string, string>): string {
  const bareKey = field.key.replace(/^gem-/, "");
  const variants = [
    field.key,
    bareKey,
    field.inputName,
    normalizeQuestionKey(field.label),
    field.label.toLowerCase(),
    normalizeText(field.label),
  ];
  for (const key of variants) {
    const value = key ? answers[key]?.trim() : "";
    if (value) return value;
  }
  return (
    Object.entries(answers).find(
      ([k]) => normalizeQuestionKey(k) === normalizeQuestionKey(field.label)
    )?.[1] || ""
  );
}

function profileValueForGemField(field: BidFormField, profile: BidJobProfileInfo): string {
  const key = field.key;
  if (key === "gem-firstname") return profile.name.trim().split(/\s+/)[0] || "";
  if (key === "gem-lastname") {
    const parts = profile.name.trim().split(/\s+/);
    return parts.length > 1 ? parts.slice(1).join(" ") : "";
  }
  if (key === "gem-email") return normalizeEmail(profile.email);
  if (key === "gem-phone") return (profile.phone || "").replace(/\D/g, "").replace(/^1(\d{10})$/, "$1");
  if (key === "gem-linkedin") return normalizeLinkedInUrl(profile.linkedin);
  if (key === "gem-location") return profile.location || "";
  if (/full legal name/i.test(field.label)) return profile.name || "";
  return "";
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

async function uploadGemBytes(
  input: HTMLInputElement,
  bytes: ArrayBuffer,
  filename: string,
  mime: string
): Promise<boolean> {
  const file = new File([bytes], filename, { type: mime });
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await sleep(400);
  return (input.files?.length ?? 0) > 0;
}

function isGemCoverLetterField(field: BidFormField): boolean {
  if (field.type !== "file") return false;
  if (field.key === "gem-cover-letter") return true;
  return isCoverLetterFileFieldLabel(field.label);
}

function gemOptionMatches(answer: string, optionText: string): boolean {
  const target = normalizeText(answer);
  const option = normalizeText(optionText);
  if (!target || !option) return false;
  if (target === option) return true;
  if (target.includes(option) || option.includes(target)) return true;
  if (/^(yes|y)\b/i.test(answer.trim()) && /^yes\b/i.test(optionText.trim())) return true;
  if (/^(no|n)\b/i.test(answer.trim()) && /^no\b/i.test(optionText.trim())) return true;
  if (/consent/i.test(target) && /consent/i.test(option)) return true;
  return false;
}

function setGemRadioFromAnswer(field: BidFormField, answer: string): boolean {
  const radios =
    field.groupInputs?.filter((r) => r.isConnected) ||
    Array.from(field.element.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
  if (!radios.length) return false;

  let best: { input: HTMLInputElement; score: number } | null = null;
  for (const input of radios) {
    const label = gemRadioOptionLabel(input);
    if (!gemOptionMatches(answer, label) && !gemOptionMatches(answer, input.value || "")) continue;
    const score = normalizeText(label) === normalizeText(answer) ? 2 : 1;
    if (!best || score > best.score) best = { input, score };
  }
  if (!best) return false;

  const input = best.input;
  const labelEl = input.id
    ? document.querySelector<HTMLElement>(`label[for="${CSS.escape(input.id)}"]`)
    : input.closest("label");
  if (labelEl instanceof HTMLElement) clickElement(labelEl);
  else {
    input.checked = true;
    input.click();
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return input.checked || !!labelEl;
}

function gemDropdownOptionElements(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '[role="option"], [role="menuitem"], [class*="menu"] [class*="option"], [class*="dropdown"] [class*="item"], li[class*="option"]'
    )
  ).filter((el) => isVisible(el) && (el.textContent || "").trim().length > 0);
}

async function setGemCustomSelectFromAnswer(field: BidFormField, answer: string): Promise<boolean> {
  const trimmed = answer.trim();
  if (!trimmed) return false;
  const control =
    (field.selectControl?.isConnected ? field.selectControl : null) ||
    field.element.querySelector<HTMLElement>("button");
  if (!control) return false;

  const current = normalizeText(control.textContent || "");
  if (current && !/please select|^select/.test(current) && gemOptionMatches(trimmed, current)) {
    return true;
  }

  clickElement(control);
  await sleep(350);

  let options = gemDropdownOptionElements();
  if (options.length === 0) {
    await sleep(400);
    options = gemDropdownOptionElements();
  }

  const match = options.find((el) => gemOptionMatches(trimmed, (el.textContent || "").trim()));
  if (!match) {
    // Close menu if possible
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    return false;
  }

  clickElement(match);
  await sleep(200);
  const after = normalizeText(
    ((field.selectControl?.isConnected ? field.selectControl : control).textContent || "").trim()
  );
  return !!after && !/please select|^select/.test(after);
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

  if (field.type === "radio" && field.groupInputs?.length) {
    return setGemRadioFromAnswer(field, value);
  }

  if (field.customSelect || field.type === "select") {
    return setGemCustomSelectFromAnswer(field, value);
  }

  // Re-query live input — Gem may re-render after resume upload.
  const liveText =
    field.element.querySelector<HTMLInputElement>(
      'input[class*="input-"]:not([type="file"]):not([type="radio"]):not([type="checkbox"]):not([type="hidden"])'
    ) ||
    field.element.querySelector<HTMLTextAreaElement>("textarea");
  const input = liveText || field.input;
  if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
    setReactInputValue(input, value.trim());
    await sleep(120);
    return !!input.value?.trim();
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
  coverLetterDocxBytes?: ArrayBuffer | null;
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
    coverLetterDocxBytes,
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
      if (isGemCoverLetterField(field)) {
        if (!shouldFillAnswers || !coverLetterDocxBytes) continue;
        if (!(field.input instanceof HTMLInputElement)) continue;
        if (field.input.files?.length) {
          filledCount++;
          continue;
        }
        if (
          await uploadGemBytes(
            field.input,
            coverLetterDocxBytes,
            COVER_LETTER_DOCX_FILENAME,
            COVER_LETTER_DOCX_MIME
          )
        ) {
          filledCount++;
        } else if (field.required && !unansweredSeen.has(field.key)) {
          unansweredSeen.add(field.key);
          unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
        }
        continue;
      }
      if (!shouldFillProfile || !pdfBytes) continue;
      if (await fillGemField(field, "resume.pdf", pdfBytes)) filledCount++;
      continue;
    }

    if (!shouldFillAnswers) continue;

    const value = answerForField(field, answers) || profileValueForGemField(field, profileInfo);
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
