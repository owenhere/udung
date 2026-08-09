import type { BidFormField, BidFillResult } from "../../shared/types";
import type { BidJobProfileInfo } from "../../shared/api";
import { mapFreeformAnswerToChoiceOptions } from "../../../answer-bank-classify";
import { normalizeQuestionKey } from "../../../chatgpt-parse";
import { filterGptScanFields, GPT_ONLY_BID_STRATEGY } from "../../shared/gpt-policy";
import { findBidSubmitButton, maybeAutoSubmitBidApplication } from "../../shared/submit";

/** JobDiva bid policy — GPT for all non-file fields. */
export const JOBDIVA_BID_STRATEGY = GPT_ONLY_BID_STRATEGY;

export const JOBDIVA_APPLY_OPTIONS_MODAL_ID = "applyOptionsModal";
export const JOBDIVA_QUICK_APPLY_MODAL_ID = "quickApplyModal";
export const JOBDIVA_QUICK_APPLY_SUCCESS_MODAL_ID = "quickApplySuccessModal";

const PROFILE_FIELD_KEYS = new Set([
  "jobdiva-firstname",
  "jobdiva-lastname",
  "jobdiva-email",
  "jobdiva-phone",
  "jobdiva-resume",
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
  if (!node.offsetParent && node.tagName !== "BODY" && getComputedStyle(node).position !== "fixed") {
    return false;
  }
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

function isJobdivaModalOpen(id: string): boolean {
  const modal = document.getElementById(id);
  if (!modal) return false;
  return modal.classList.contains("show") || modal.getAttribute("aria-hidden") === "false";
}

export function jobdivaQuickApplyRoot(): HTMLElement | null {
  const modal = document.getElementById(JOBDIVA_QUICK_APPLY_MODAL_ID);
  if (!modal || !isJobdivaModalOpen(JOBDIVA_QUICK_APPLY_MODAL_ID)) return null;
  return modal;
}

function jobdivaFormLayouts(root: ParentNode = jobdivaQuickApplyRoot() ?? document): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(".jd-form-layout")].filter(isVisible);
}

/** Long legal consent copy → short GPT-friendly label. */
function shortenConsentLabel(raw: string): string {
  const cleaned = cleanFieldLabel(raw).replace(/\s+/g, " ");
  if (!cleaned) return "";
  if (/employment-related text messages/i.test(cleaned)) {
    return "Consent to receive employment-related text messages";
  }
  if (/personal data|informed consent|job application|freely give/i.test(cleaned)) {
    return "Consent to collect and process personal data for this application";
  }
  if (cleaned.length <= 140) return cleaned;
  return `${cleaned.slice(0, 120).trim()}…`;
}

function labelFromLayout(layout: HTMLElement): string {
  const labelEl = layout.querySelector<HTMLElement>(".jd-label");
  if (labelEl) return cleanFieldLabel(labelEl.textContent || "");

  // Consent blocks often have no .jd-label — only .jd-checkbox + nested label.
  const checkbox = layout.querySelector(".jd-checkbox");
  if (checkbox) {
    const nested =
      layout.querySelector<HTMLElement>("label.jd-checkbox label, .jd-checkbox label:not(.jd-checkbox)") ||
      (checkbox instanceof HTMLLabelElement ? checkbox : null);
    const text = nested?.textContent || checkbox.textContent || "";
    return shortenConsentLabel(text);
  }
  return "";
}

function isRequiredLayout(layout: HTMLElement, label: string): boolean {
  if (layout.querySelector(".jd-text-red")) return true;
  const input = layout.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    "input, textarea, select"
  );
  if (input?.required || /[\*✱]/.test(label)) return true;
  // JobDiva consent checkboxes often lack a red asterisk but block Submit.
  if (layout.querySelector(".jd-checkbox") && /consent|agree|personal data/i.test(label)) {
    return true;
  }
  return false;
}

function fieldKeyForLabel(label: string): string {
  const norm = normalizeText(label);
  if (/first\s*name/.test(norm)) return "jobdiva-firstname";
  if (/last\s*name/.test(norm)) return "jobdiva-lastname";
  if (/^e-?mail$/.test(norm) || norm === "email address") return "jobdiva-email";
  if (/^phone/.test(norm)) return "jobdiva-phone";
  if (/referr/.test(norm)) return "jobdiva-referrer";
  return `jobdiva-${normalizeQuestionKey(label)}`;
}

function isJobdivaProfileLabel(label: string): boolean {
  const norm = normalizeText(label);
  return (
    /first\s*name/.test(norm) ||
    /last\s*name/.test(norm) ||
    /^e-?mail$/.test(norm) ||
    /^phone/.test(norm)
  );
}

function isJobdivaSmsConsentBlock(el: Element): boolean {
  const text = (el.textContent || "").toLowerCase();
  return text.includes("employment-related text messages") || text.includes("phoneconsent");
}

function collectCustomDropdownField(layout: HTMLElement, label: string): BidFormField | null {
  // JobDiva screening questions use Bootstrap dropdowns, not <select>.
  const customSelect = layout.querySelector<HTMLElement>(".jd-form-select");
  if (!customSelect) return null;

  const options = [...customSelect.querySelectorAll<HTMLElement>(".dropdown-item")]
    .map((item) => cleanFieldLabel(item.textContent || ""))
    .filter(Boolean);
  if (!options.length) return null;

  const button =
    customSelect.querySelector<HTMLElement>("button[data-bs-toggle='dropdown'], button.jd-form") ||
    customSelect.querySelector<HTMLElement>("button");
  if (!button) return null;

  return {
    key: fieldKeyForLabel(label),
    label,
    type: "select",
    required: isRequiredLayout(layout, label),
    element: layout,
    input: button as unknown as HTMLInputElement,
    options,
    choiceMode: "dropdown",
  };
}

function collectLayoutField(layout: HTMLElement): BidFormField | null {
  const label = labelFromLayout(layout);
  if (!label) return null;

  const textarea = layout.querySelector<HTMLTextAreaElement>("textarea.form-control, textarea.jd-form");
  if (textarea) {
    return {
      key: fieldKeyForLabel(label),
      label,
      type: "textarea",
      required: isRequiredLayout(layout, label),
      element: layout,
      input: textarea,
    };
  }

  const select = layout.querySelector<HTMLSelectElement>("select");
  if (select) {
    const options = [...select.options]
      .map((opt) => opt.textContent?.trim() || "")
      .filter(Boolean);
    return {
      key: fieldKeyForLabel(label),
      label,
      type: "select",
      required: isRequiredLayout(layout, label),
      element: layout,
      input: select,
      options,
      choiceMode: "dropdown",
    };
  }

  const customDropdown = collectCustomDropdownField(layout, label);
  if (customDropdown) return customDropdown;

  const radios = [...layout.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
  if (radios.length) {
    const options = radios.map((radio) => {
      const optionLabel =
        radio.closest("label")?.textContent?.trim() ||
        layout.querySelector(`label[for="${radio.id}"]`)?.textContent?.trim() ||
        radio.value;
      return cleanFieldLabel(optionLabel || "");
    });
    return {
      key: fieldKeyForLabel(label),
      label,
      type: "radio",
      required: isRequiredLayout(layout, label),
      element: layout,
      input: radios[0]!,
      groupInputs: radios,
      options,
      choiceMode: "single",
    };
  }

  const checkboxes = [...layout.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  if (checkboxes.length > 1) {
    const options = checkboxes.map((box) => {
      const optionLabel = box.closest("label")?.textContent?.trim() || box.value;
      return cleanFieldLabel(optionLabel || "");
    });
    return {
      key: fieldKeyForLabel(label),
      label,
      type: "checkbox",
      required: isRequiredLayout(layout, label),
      element: layout,
      input: checkboxes[0]!,
      groupInputs: checkboxes,
      options,
      choiceMode: "multi",
    };
  }

  if (checkboxes.length === 1) {
    const box = checkboxes[0]!;
    return {
      key: fieldKeyForLabel(label),
      label,
      type: "checkbox",
      required: isRequiredLayout(layout, label),
      element: layout,
      input: box,
      groupInputs: [box],
      options: ["Yes", "No"],
      choiceMode: "single",
    };
  }

  const fileInput = layout.querySelector<HTMLInputElement>('input[type="file"]');
  if (fileInput) {
    return {
      key: "jobdiva-resume",
      label: label || "Resume",
      type: "file",
      required: isRequiredLayout(layout, label),
      element: layout,
      input: fileInput,
    };
  }

  // Phone uses input.jd-form[type=tel], not .form-control.
  const textInput =
    layout.querySelector<HTMLInputElement>(
      "input.form-control:not([type='hidden']):not([type='checkbox']):not([type='radio']):not([type='file'])"
    ) ||
    layout.querySelector<HTMLInputElement>(
      "input[type='tel'], input[type='email'], input.jd-form:not([type='hidden']):not([type='checkbox']):not([type='radio']):not([type='file']):not([type='button'])"
    );
  if (!textInput) return null;

  return {
    key: fieldKeyForLabel(label),
    label,
    type: textInput.type === "email" ? "text" : textInput.type === "number" ? "text" : "text",
    required: isRequiredLayout(layout, label),
    element: layout,
    input: textInput,
    maxLength: textInput.maxLength > 0 ? textInput.maxLength : undefined,
  };
}

function collectScreeningFields(root: HTMLElement): BidFormField[] {
  const fields: BidFormField[] = [];
  root.querySelectorAll<HTMLElement>(".job-app-text-field").forEach((block, index) => {
    if (isJobdivaSmsConsentBlock(block)) return;
    const layout = block.querySelector<HTMLElement>(".jd-form-layout");
    if (!layout) return;
    const label = labelFromLayout(layout);
    if (!label || isJobdivaProfileLabel(label)) return;
    const field = collectLayoutField(layout);
    if (!field) return;
    if (PROFILE_FIELD_KEYS.has(field.key)) return;
    field.key = `jobdiva-screening-${normalizeQuestionKey(label) || index}`;
    fields.push(field);
  });
  return fields;
}

function collectResumeField(root: HTMLElement): BidFormField | null {
  const dropzone = root.querySelector<HTMLElement>(".jd-dropzone");
  if (!dropzone) return null;
  const fileInput =
    dropzone.querySelector<HTMLInputElement>('input[type="file"]') ||
    root.querySelector<HTMLInputElement>('.jd-dropzone input[type="file"]');
  const label =
    cleanFieldLabel(
      dropzone.closest(".jd-form-layout")?.querySelector(".jd-label")?.textContent ||
        dropzone.parentElement?.querySelector(".jd-label")?.textContent ||
        "Resume"
    ) || "Resume";
  const input =
    fileInput ||
    (dropzone.querySelector("input") as HTMLInputElement | null) ||
    document.createElement("input");
  return {
    key: "jobdiva-resume",
    label,
    type: "file",
    required: true,
    element: dropzone,
    input,
  };
}

export function isJobdivaQuickApplyFormReady(): boolean {
  const root = jobdivaQuickApplyRoot();
  if (!root) return false;
  const layouts = jobdivaFormLayouts(root);
  const hasNameOrEmail = layouts.some((layout) => {
    const label = normalizeText(labelFromLayout(layout));
    return /first\s*name|last\s*name|e-?mail/.test(label);
  });
  return hasNameOrEmail && layouts.length >= 2;
}

/** Post-submit success: in-modal "You've applied! Good luck!" + Return to Open Jobs. */
export function isJobdivaApplicationSubmitted(): boolean {
  if (isJobdivaModalOpen(JOBDIVA_QUICK_APPLY_SUCCESS_MODAL_ID)) return true;

  const modal =
    document.getElementById(JOBDIVA_QUICK_APPLY_MODAL_ID) ||
    document.querySelector<HTMLElement>(".modal.show");
  if (!modal) return false;

  const body = modal.querySelector(".modal-body-main");
  const text = (body?.textContent || modal.textContent || "").replace(/\s+/g, " ").trim();
  if (/you'?ve applied/i.test(text) && /good luck/i.test(text)) return true;

  const returnBtn = modal.querySelector("button.jd-btn-outline");
  if (returnBtn && /return to open jobs/i.test(returnBtn.textContent || "")) return true;

  return false;
}

export function filterJobdivaScanFields(fields: BidFormField[]): BidFormField[] {
  return filterGptScanFields(fields);
}

export function jobdivaShouldSendToGpt(field: { type: string }): boolean {
  return field.type !== "file";
}

async function clickButtonMatching(pattern: RegExp, scope: ParentNode = document): Promise<boolean> {
  const candidates = [...scope.querySelectorAll<HTMLElement>("button, [role='button']")].filter(isVisible);
  const match = candidates.find((el) => pattern.test((el.textContent || "").replace(/\s+/g, " ").trim()));
  if (!match) return false;
  clickElement(match);
  return true;
}

async function waitForJobdivaQuickApplyForm(timeoutMs = 20000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isJobdivaQuickApplyFormReady()) return true;
    await sleep(350);
  }
  return isJobdivaQuickApplyFormReady();
}

/** Apply Now → Quick Apply (No Account) → quick apply form. */
export async function prepareJobdivaApplyPage(): Promise<{
  ok: boolean;
  steps: number;
  error?: string;
}> {
  await sleep(1500);

  if (await waitForJobdivaQuickApplyForm(3000)) {
    return { ok: true, steps: 0 };
  }

  let steps = 0;

  if (!isJobdivaModalOpen(JOBDIVA_APPLY_OPTIONS_MODAL_ID)) {
    const clickedApply = await clickButtonMatching(/\bapply now\b/i);
    if (clickedApply) {
      steps++;
      await sleep(2000);
    }
  }

  if (isJobdivaModalOpen(JOBDIVA_APPLY_OPTIONS_MODAL_ID)) {
    const clickedQuick = await clickButtonMatching(/quick apply/i);
    if (clickedQuick) {
      steps++;
      await sleep(2500);
    }
  } else if (!isJobdivaQuickApplyFormReady()) {
    const clickedApply = await clickButtonMatching(/\bapply now\b/i);
    if (clickedApply) {
      steps++;
      await sleep(2500);
    }
  }

  if (await waitForJobdivaQuickApplyForm(15000)) {
    return { ok: true, steps };
  }

  return {
    ok: false,
    steps,
    error: "Could not open JobDiva Quick Apply form. Click Apply → Quick Apply manually, then retry.",
  };
}

export function collectJobdivaFormFields(): BidFormField[] {
  const root = jobdivaQuickApplyRoot();
  if (!root) return [];

  const fields: BidFormField[] = [];
  const seen = new Set<string>();

  for (const layout of jobdivaFormLayouts(root)) {
    const field = collectLayoutField(layout);
    if (!field || seen.has(field.key)) continue;
    seen.add(field.key);
    fields.push(field);
  }

  const resume = collectResumeField(root);
  if (resume && !seen.has(resume.key)) {
    fields.push(resume);
    seen.add(resume.key);
  }

  for (const field of collectScreeningFields(root)) {
    if (seen.has(field.key)) continue;
    seen.add(field.key);
    fields.push(field);
  }

  return fields;
}

export async function collectJobdivaFormFieldsAsync(): Promise<BidFormField[]> {
  return collectJobdivaFormFields();
}

async function uploadPdfToJobdiva(fileInput: HTMLInputElement, pdfBytes: ArrayBuffer): Promise<void> {
  const file = new File([pdfBytes], "resume.pdf", { type: "application/pdf" });
  const dt = new DataTransfer();
  dt.items.add(file);
  fileInput.files = dt.files;
  fileInput.dispatchEvent(new Event("input", { bubbles: true }));
  fileInput.dispatchEvent(new Event("change", { bubbles: true }));
}

async function uploadResumeViaDropzone(root: HTMLElement, pdfBytes: ArrayBuffer): Promise<boolean> {
  const fileInput = root.querySelector<HTMLInputElement>('.jd-dropzone input[type="file"]');
  if (fileInput) {
    await uploadPdfToJobdiva(fileInput, pdfBytes);
    return true;
  }

  const dropzone = root.querySelector<HTMLElement>(".jd-dropzone");
  if (!dropzone) return false;

  const file = new File([pdfBytes], "resume.pdf", { type: "application/pdf" });
  const dt = new DataTransfer();
  dt.items.add(file);
  dropzone.dispatchEvent(
    new DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      dataTransfer: dt,
    })
  );
  await sleep(400);
  return !!root.querySelector(".jd-dropzone-filecard");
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

async function fillTextField(input: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  if (!value.trim()) return;
  setReactInputValue(input, value.trim());
  await sleep(120);
}

async function fillSelectField(select: HTMLSelectElement, value: string, options?: string[]): Promise<void> {
  const target = value.trim();
  if (!target) return;
  const match =
    [...select.options].find((opt) => normalizeText(opt.textContent || "") === normalizeText(target)) ||
    [...select.options].find((opt) => opt.value === target) ||
    (options
      ? [...select.options].find((opt) =>
          options.some((o) => normalizeText(o) === normalizeText(opt.textContent || ""))
        )
      : undefined);
  if (!match) return;
  select.value = match.value;
  select.dispatchEvent(new Event("input", { bubbles: true }));
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await sleep(120);
}

async function fillRadioField(field: BidFormField, value: string): Promise<void> {
  const inputs = field.groupInputs || [];
  if (!inputs.length) return;
  const mapped =
    mapFreeformAnswerToChoiceOptions(field.label, value, field.options || []) || value.trim();
  const target = normalizeText(mapped);
  const radio =
    inputs.find((input) => {
      const label =
        input.closest("label")?.textContent?.trim() ||
        field.element.querySelector(`label[for="${input.id}"]`)?.textContent?.trim() ||
        input.value;
      return normalizeText(label || "") === target;
    }) || inputs.find((input) => normalizeText(input.value) === target);
  if (!radio) return;
  if (!radio.checked) {
    clickElement(radio);
    await sleep(100);
  }
}

async function fillCheckboxGroup(field: BidFormField, value: string): Promise<void> {
  const inputs = field.groupInputs || [];
  if (!inputs.length) return;
  const parts = value.split(/[,;|]/).map((part) => part.trim()).filter(Boolean);
  for (const input of inputs) {
    const label = cleanFieldLabel(input.closest("label")?.textContent || input.value);
    const shouldCheck = parts.some((part) => normalizeText(part) === normalizeText(label));
    if (shouldCheck !== input.checked) clickElement(input);
  }
  await sleep(100);
}

async function fillCustomDropdownField(field: BidFormField, value: string): Promise<boolean> {
  const layout = field.element as HTMLElement;
  const customSelect = layout.querySelector<HTMLElement>(".jd-form-select");
  if (!customSelect) return false;

  const mapped =
    mapFreeformAnswerToChoiceOptions(field.label, value, field.options || []) || value.trim();
  if (!mapped.trim()) return false;
  const target = normalizeText(mapped);

  const button =
    customSelect.querySelector<HTMLElement>("button[data-bs-toggle='dropdown'], button.jd-form") ||
    customSelect.querySelector<HTMLElement>("button");
  if (!button) return false;

  const menu = customSelect.querySelector<HTMLElement>(".dropdown-menu");
  const menuOpen = () =>
    !!menu &&
    (menu.classList.contains("show") ||
      getComputedStyle(menu).display !== "none" ||
      button.getAttribute("aria-expanded") === "true");

  if (!menuOpen()) {
    clickElement(button);
    await sleep(280);
  }

  const items = [...customSelect.querySelectorAll<HTMLElement>(".dropdown-item")].filter(isVisible);
  const match =
    items.find((item) => normalizeText(item.textContent || "") === target) ||
    items.find((item) => {
      const t = normalizeText(item.textContent || "");
      return t.includes(target) || target.includes(t);
    });

  if (!match) {
    if (menuOpen()) clickElement(button);
    return false;
  }

  clickElement(match);
  await sleep(200);
  return true;
}

function shouldCheckConsentCheckbox(value: string): boolean {
  const v = normalizeText(value);
  if (!v) return false;
  if (/^(no|false|0|declined|disagree|opt.?out)$/i.test(v)) return false;
  return /^(yes|true|1|on|agree|i agree|consent|authorized|ok)$/i.test(v) || /consent|agree/.test(v);
}

async function fillSingleCheckbox(field: BidFormField, value: string): Promise<boolean> {
  const input = field.groupInputs?.[0] || (field.input instanceof HTMLInputElement ? field.input : null);
  if (!input || input.type !== "checkbox") return false;
  const shouldCheck = shouldCheckConsentCheckbox(value);
  if (shouldCheck !== input.checked) {
    const clickTarget =
      (input.closest("label") as HTMLElement | null) ||
      (field.element.querySelector(`label[for="${input.id}"]`) as HTMLElement | null) ||
      input;
    clickElement(clickTarget);
    await sleep(100);
  }
  return shouldCheck === input.checked || shouldCheck;
}

async function fillJobdivaField(
  field: BidFormField,
  value: string,
  pdfBytes?: ArrayBuffer | null
): Promise<boolean> {
  if (!value.trim() && field.type !== "file") return false;

  if (field.type === "file") {
    if (!pdfBytes) return false;
    const root = jobdivaQuickApplyRoot();
    if (!root) return false;
    if (field.input instanceof HTMLInputElement && field.input.type === "file") {
      await uploadPdfToJobdiva(field.input, pdfBytes);
      return true;
    }
    return uploadResumeViaDropzone(root, pdfBytes);
  }

  if (field.type === "radio") {
    await fillRadioField(field, value);
    return true;
  }

  if (field.type === "checkbox") {
    if (field.groupInputs && field.groupInputs.length > 1) {
      await fillCheckboxGroup(field, value);
      return true;
    }
    return fillSingleCheckbox(field, value);
  }

  if (field.type === "select") {
    if (field.input instanceof HTMLSelectElement) {
      await fillSelectField(field.input, value, field.options);
      return true;
    }
    return fillCustomDropdownField(field, value);
  }

  if (field.input instanceof HTMLInputElement || field.input instanceof HTMLTextAreaElement) {
    await fillTextField(field.input, value);
    return true;
  }

  return false;
}

export async function fillJobdivaBidForm(params: {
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
}): Promise<BidFillResult> {
  const { answers, pdfBytes, autoSubmit, skipNavigate, fillMode = "all", scanFields } =
    params;
  void params.profileInfo;

  if (!skipNavigate) {
    const prep = await prepareJobdivaApplyPage();
    if (!prep.ok) {
      return {
        ok: false,
        platform: "jobdiva",
        filledCount: 0,
        unanswered: [],
        submitted: false,
        error: prep.error || "Could not reach JobDiva Quick Apply form",
      };
    }
  } else {
    await sleep(1200);
    if (!(await waitForJobdivaQuickApplyForm(8000))) {
      return {
        ok: false,
        platform: "jobdiva",
        filledCount: 0,
        unanswered: [],
        submitted: false,
        error: "JobDiva Quick Apply form is not open",
      };
    }
  }

  const root = jobdivaQuickApplyRoot();
  if (!root) {
    return {
      ok: false,
      platform: "jobdiva",
      filledCount: 0,
      unanswered: [],
      submitted: false,
      error: "JobDiva Quick Apply modal not found",
    };
  }

  let fields = collectJobdivaFormFields();
  if (scanFields?.length && fillMode === "answers") {
    const byKey = new Map(scanFields.map((field) => [field.key, field]));
    for (const field of fields) {
      const snap = byKey.get(field.key);
      if (snap?.options?.length) field.options = snap.options;
      if (snap?.type) {
        if (snap.type === "radio") field.type = "radio";
        if (snap.type === "select") field.type = "select";
        if (snap.type === "textarea") field.type = "textarea";
      }
    }
  }

  let filledCount = 0;
  const unanswered: BidFillResult["unanswered"] = [];
  const unansweredSeen = new Set<string>();

  const shouldFillAnswers = fillMode === "all" || fillMode === "answers";
  const shouldFillProfile = fillMode === "all" || fillMode === "profile";

  for (const field of fields) {
    if (field.type === "file") {
      if (!shouldFillProfile || !pdfBytes) continue;
      const uploaded = await fillJobdivaField(field, "resume.pdf", pdfBytes);
      if (uploaded) filledCount++;
      continue;
    }

    if (!shouldFillAnswers) continue;

    const answer = answerForField(field, answers);
    if (!answer.trim()) {
      if (field.required && !unansweredSeen.has(field.key)) {
        unansweredSeen.add(field.key);
        unanswered.push({
          label: field.label,
          key: field.key,
          suggestedCategory: "other",
        });
      }
      continue;
    }
    if (await fillJobdivaField(field, answer)) filledCount++;
  }

  if (fillMode === "profile") {
    return {
      ok: true,
      platform: "jobdiva",
      filledCount,
      unanswered: [],
      submitted: false,
    };
  }

  const submitBtn = findBidSubmitButton("jobdiva") as HTMLButtonElement | null;
  if (submitBtn?.disabled) {
    await sleep(800);
  }

  const autoResult = await maybeAutoSubmitBidApplication({
    platform: "jobdiva",
    autoSubmit,
    unanswered,
    fillMode,
    settleMs: 1500,
  });

  const submitted =
    autoResult.submitted || (autoSubmit ? isJobdivaApplicationSubmitted() : false);

  return {
    ok: true,
    platform: "jobdiva",
    filledCount,
    unanswered,
    submitted,
    submitClicked: autoResult.submitClicked === true,
    captchaRequired: autoResult.captchaRequired === true,
    error: autoResult.error,
  };
}
