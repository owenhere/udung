import type { BidFormField, BidFillResult } from "./bid-form";
import type { BidJobProfileInfo } from "./bid-api";
import {
  isCustomSelectFilled,
  readCustomSelectOptions,
  setCustomSelectValue,
} from "./bid-custom-select";
import {
  normalizeQuestionKey,
  questionLabelForMatch,
  isDirectProfileFieldLabel,
} from "./chatgpt-parse";
import { mapFreeformAnswerToChoiceOptions } from "./answer-bank-classify";

/** Workable bid policy — update here when changing Workable auto-apply behavior. */
export const WORKABLE_BID_STRATEGY = {
  fillScope: "required_only" as const,
  gptScope: "all_required" as const,
};

type WorkableApiField = {
  id: string;
  required?: boolean;
  label?: string;
  type?: string;
  maxLength?: number;
  options?: Array<{ name?: string; value?: string }>;
  singleOption?: boolean;
};

type WorkableFormSection = {
  name?: string;
  fields?: WorkableApiField[];
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

function cleanFieldLabel(rawLabel: string): string {
  return rawLabel
    .replace(/[\*✱]/g, "")
    .replace(/\(required\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function workableJobShortcode(url?: string): string | null {
  try {
    const u = new URL(url || location.href);
    const m = u.pathname.match(/\/j\/([^/]+)/i);
    return m?.[1] ?? null;
  } catch {
    return null;
  }
}

export function workableApplyUrl(url: string): string {
  try {
    const u = new URL(url);
    if (!/workable\.com/i.test(u.hostname)) return url;
    if (/\/apply\/?$/i.test(u.pathname)) return url;
    const jobMatch = u.pathname.match(/^(.*\/j\/[^/]+)/i);
    if (!jobMatch) return url;
    u.pathname = `${jobMatch[1]}/apply`;
    return u.href;
  } catch {
    return url;
  }
}

async function fetchWorkableFormSchema(): Promise<WorkableApiField[]> {
  const shortcode = workableJobShortcode();
  if (!shortcode) return [];
  try {
    const res = await fetch(`https://apply.workable.com/api/v1/jobs/${shortcode}/form`, {
      credentials: "include",
    });
    if (!res.ok) return [];
    const data = (await res.json()) as WorkableFormSection[] | { form_fields?: WorkableApiField[] };
    if (Array.isArray(data)) {
      return data.flatMap((section) => section.fields ?? []);
    }
    if (Array.isArray(data.form_fields)) return data.form_fields;
    return [];
  } catch {
    return [];
  }
}

function workableApplicationRoot(): HTMLElement {
  return document.querySelector("main") ?? document.querySelector("#app") ?? document.body;
}

function dismissWorkableCookieConsent(): void {
  for (const selector of [
    '[data-ui="cookie-consent-accept"]',
    '[data-ui="cookie-consent-accept-in-modal"]',
  ]) {
    const btn = document.querySelector<HTMLElement>(selector);
    if (btn) {
      btn.click();
      return;
    }
  }
}

export async function waitForWorkableApplicationReady(timeoutMs = 20000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const root = workableApplicationRoot();
    const hasForm =
      !!root.querySelector("#firstname, #email, input[id='firstname'], [class*='field-items'] input") ||
      !!root.querySelector("form input:not([type='hidden'])");
    if (hasForm) return true;
    await sleep(400);
  }
  return !!workableApplicationRoot().querySelector("input:not([type='hidden']), textarea");
}

export async function prepareWorkableApplyPage(): Promise<{
  ok: boolean;
  steps: number;
  error?: string;
}> {
  await sleep(1200);
  dismissWorkableCookieConsent();

  if (/\/apply\/?$/i.test(location.pathname)) {
    const ready = await waitForWorkableApplicationReady();
    return ready
      ? { ok: true, steps: 0 }
      : { ok: false, steps: 0, error: "Workable application form did not finish loading." };
  }

  const applyBtn = findWorkableApplyButton();
  if (applyBtn) {
    applyBtn.scrollIntoView({ block: "center", behavior: "instant" });
    applyBtn.click();
    await sleep(2500);
    dismissWorkableCookieConsent();
    if (await waitForWorkableApplicationReady()) return { ok: true, steps: 1 };
  }

  const applyUrl = workableApplyUrl(location.href);
  if (applyUrl !== location.href) {
    window.location.assign(applyUrl);
    await sleep(3500);
    dismissWorkableCookieConsent();
    if (await waitForWorkableApplicationReady()) return { ok: true, steps: 1 };
  }

  if (await waitForWorkableApplicationReady(5000)) return { ok: true, steps: 1 };

  return {
    ok: false,
    steps: 1,
    error: "Could not open Workable application form. Try opening the /apply URL manually.",
  };
}

function findWorkableApplyButton(): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>("button, a, [role='button']")) {
    const text = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (/^apply for this job$/i.test(text) || /^apply now$/i.test(text) || text === "Apply") {
      return el;
    }
  }
  return null;
}

function workableApplicationForm(): HTMLFormElement | null {
  return document.querySelector('form[data-ui="application-form"]');
}

function findWorkableRadioGroup(fieldId: string): HTMLElement | null {
  const form = workableApplicationForm();
  if (!form) return null;
  return form.querySelector<HTMLElement>(
    `fieldset[data-ui="${CSS.escape(fieldId)}"], [role="radiogroup"][data-ui="${CSS.escape(fieldId)}"]`
  );
}

function findWorkableFieldBlock(fieldId: string, label: string): HTMLElement | null {
  const form = workableApplicationForm();
  if (!form) return null;

  const radioGroup = findWorkableRadioGroup(fieldId);
  if (radioGroup) {
    return (
      (radioGroup.closest('[data-ui="section-fields"] > div') as HTMLElement | null) ??
      (radioGroup.parentElement as HTMLElement | null) ??
      radioGroup
    );
  }

  const fileInput = form.querySelector<HTMLElement>(`input[data-ui="${CSS.escape(fieldId)}"]`);
  if (fileInput) {
    return (
      (fileInput.closest("[data-role='dropzone']") as HTMLElement | null) ??
      (fileInput.closest('[data-ui="section-fields"] > div') as HTMLElement | null) ??
      fileInput.parentElement
    );
  }

  const input = workableFieldInput(fieldId);
  if (input) {
    return (
      (input.closest("label") as HTMLElement | null) ??
      (input.closest('[data-ui="section-fields"] > div') as HTMLElement | null) ??
      (input.closest("div") as HTMLElement | null) ??
      input.parentElement
    );
  }

  const target = normalizeText(cleanFieldLabel(label));
  if (!target) return null;

  for (const labelEl of form.querySelectorAll<HTMLElement>("[id$='_label'], label")) {
    const text = normalizeText(cleanFieldLabel(labelEl.textContent || ""));
    if (text !== target && !text.startsWith(`${target} `) && !target.startsWith(`${text} `)) {
      continue;
    }
    return (
      (labelEl.closest('[data-ui="section-fields"] > div') as HTMLElement | null) ??
      (labelEl.closest("label") as HTMLElement | null) ??
      labelEl.parentElement
    );
  }
  return null;
}

function workableFieldInput(fieldId: string): HTMLElement | null {
  const form = workableApplicationForm();
  const root = form ?? workableApplicationRoot();

  const byId = document.getElementById(fieldId);
  if (
    byId &&
    (byId instanceof HTMLInputElement ||
      byId instanceof HTMLTextAreaElement ||
      byId instanceof HTMLSelectElement)
  ) {
    return byId;
  }

  if (fieldId === "phone") {
    const phone = root.querySelector<HTMLElement>(
      '[data-ui="phone"] input[type="tel"], input[name="phone"][type="tel"]'
    );
    if (phone) return phone;
  }

  return root.querySelector<HTMLElement>(
    `input[data-ui="${CSS.escape(fieldId)}"], textarea[data-ui="${CSS.escape(fieldId)}"], select[data-ui="${CSS.escape(fieldId)}"], input#${CSS.escape(fieldId)}, textarea#${CSS.escape(fieldId)}, select#${CSS.escape(fieldId)}`
  );
}

type WorkableScanSnapshot = {
  key: string;
  label: string;
  type?: string;
  options?: string[];
  choiceMode?: BidFormField["choiceMode"];
};

function workableFieldIdFromBlock(block: HTMLElement): string {
  const radioGroup = block.querySelector<HTMLElement>('[role="radiogroup"][data-ui]');
  if (radioGroup) return radioGroup.getAttribute("data-ui") || "";

  const fileInput = block.querySelector<HTMLInputElement>('input[type="file"][data-ui]');
  if (fileInput?.getAttribute("data-ui")) return fileInput.getAttribute("data-ui")!;

  const control = block.querySelector<HTMLElement>(
    "input[data-ui], textarea[data-ui], select[data-ui]"
  );
  if (control?.getAttribute("data-ui")) return control.getAttribute("data-ui")!;

  const labeled = block.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
  if (labeled?.id) return labeled.id;

  return "";
}

function mergeWorkableDomIntoApiField(existing: BidFormField, dom: BidFormField): void {
  if (
    areCleanBooleanOptions(dom.options) &&
    !areCleanBooleanOptions(existing.options)
  ) {
    existing.options = dom.options;
    existing.groupInputs = dom.groupInputs;
  } else if (dom.groupInputs?.length && !existing.groupInputs?.length) {
    existing.groupInputs = dom.groupInputs;
  }
  if (dom.customSelect && !existing.customSelect) {
    existing.type = "select";
    existing.customSelect = true;
    existing.choiceMode = dom.choiceMode ?? "dropdown";
    if (dom.options?.length) existing.options = dom.options;
  } else if (dom.type === "radio" && existing.type === "text") {
    existing.type = "radio";
    existing.choiceMode = dom.choiceMode ?? "single";
    existing.groupInputs = dom.groupInputs ?? existing.groupInputs;
    if (dom.options?.length) existing.options = dom.options;
  } else if (dom.type === "textarea" && existing.type === "text") {
    existing.type = "textarea";
  }
  if (!existing.input?.id && dom.input?.id) existing.input = dom.input;
  if (dom.element && dom.element !== document.createElement("div")) existing.element = dom.element;
  if (dom.required) existing.required = true;
}

function mergeWorkableScanSnapshot(
  fields: BidFormField[],
  scanFields?: WorkableScanSnapshot[]
): BidFormField[] {
  if (!scanFields?.length) return fields;
  const byKey = new Map(scanFields.map((entry) => [entry.key, entry]));

  for (const field of fields) {
    const snap = byKey.get(field.key);
    if (!snap) continue;

    if (snap.type === "radio" || snap.type === "checkbox") {
      field.type = snap.type;
      field.choiceMode = snap.choiceMode ?? field.choiceMode;
      field.customSelect = false;
    } else if (snap.type === "select") {
      field.type = "select";
      field.customSelect = true;
      field.choiceMode = snap.choiceMode ?? "dropdown";
    } else if (snap.type === "textarea") {
      field.type = "textarea";
      field.customSelect = false;
    } else if (snap.type === "text") {
      field.type = "text";
      field.customSelect = false;
    }

    if (snap.options?.length) field.options = snap.options;
  }

  return fields;
}

function mapWorkableFieldType(apiField: WorkableApiField): {
  type: BidFormField["type"];
  customSelect?: boolean;
  choiceMode?: BidFormField["choiceMode"];
} {
  switch ((apiField.type || "").toLowerCase()) {
    case "file":
      return { type: "file" };
    case "paragraph":
      return { type: "textarea" };
    case "boolean":
      return { type: "radio", choiceMode: "single" };
    case "dropdown":
      return { type: "select", customSelect: true, choiceMode: "dropdown" };
    case "multiple":
      return {
        type: apiField.singleOption ? "radio" : "checkbox",
        choiceMode: apiField.singleOption ? "single" : "multi",
      };
    case "date":
    case "number":
    case "phone":
    case "email":
    case "text":
    default:
      return { type: "text" };
  }
}

function workableOptionsFromApi(apiField: WorkableApiField): string[] | undefined {
  if (apiField.type === "boolean") return ["Yes", "No"];
  const fromApi = (apiField.options ?? [])
    .map((o) => (o.value || o.name || "").trim())
    .filter(Boolean);
  return fromApi.length ? fromApi : undefined;
}

function areCleanBooleanOptions(options?: string[]): boolean {
  if (!options || options.length !== 2) return false;
  const normalized = options.map((option) => normalizeText(option));
  return normalized.includes("yes") && normalized.includes("no");
}

function collectWorkableBooleanOptions(fieldIdOrBlock: string | HTMLElement): HTMLElement[] {
  let group: HTMLElement | null = null;
  if (typeof fieldIdOrBlock === "string") {
    group = findWorkableRadioGroup(fieldIdOrBlock);
  } else if (fieldIdOrBlock.matches('[role="radiogroup"]')) {
    group = fieldIdOrBlock;
  } else {
    group = fieldIdOrBlock.querySelector<HTMLElement>('[role="radiogroup"]');
  }
  if (!group) return [];

  const options = Array.from(
    group.querySelectorAll<HTMLElement>('[data-ui="option"][role="radio"]')
  );
  if (options.length >= 2) return options;

  return Array.from(group.querySelectorAll<HTMLElement>('input[type="radio"]'))
    .map((input) => (input.closest('[data-ui="option"]') as HTMLElement | null) ?? input)
    .filter((node, index, list) => list.indexOf(node) === index);
}

function workableOptionLabel(node: HTMLElement): string {
  const radioLabel = node.querySelector<HTMLElement>('span[id^="radio_label_"]');
  if (radioLabel?.textContent?.trim()) {
    const text = radioLabel.textContent.trim();
    if (/^yes$/i.test(text)) return "Yes";
    if (/^no$/i.test(text)) return "No";
    return text;
  }

  const hiddenRadio =
    node instanceof HTMLInputElement && node.type === "radio"
      ? node
      : node.querySelector<HTMLInputElement>('input[type="radio"]');
  if (hiddenRadio) {
    if (hiddenRadio.value === "true") return "Yes";
    if (hiddenRadio.value === "false") return "No";
  }

  const aria = node.getAttribute("aria-label")?.trim();
  if (aria && /^(yes|no)$/i.test(aria)) {
    return /^yes$/i.test(aria) ? "Yes" : "No";
  }

  return "Option";
}

function apiFieldToBidField(apiField: WorkableApiField): BidFormField | null {
  const label = cleanFieldLabel(apiField.label || apiField.id || "");
  if (!label || apiField.type === "group") return null;

  const mapped = mapWorkableFieldType(apiField);
  const block = findWorkableFieldBlock(apiField.id, label);
  const input = workableFieldInput(apiField.id);
  const stubInput =
    input instanceof HTMLInputElement ||
    input instanceof HTMLTextAreaElement ||
    input instanceof HTMLSelectElement
      ? input
      : (document.createElement("input") as HTMLInputElement);

  let groupInputs: HTMLInputElement[] | undefined;
  let options = workableOptionsFromApi(apiField);

  if (mapped.type === "radio" && apiField.type === "boolean") {
    const boolOptions = collectWorkableBooleanOptions(apiField.id);
    if (boolOptions.length >= 2) {
      groupInputs = boolOptions as unknown as HTMLInputElement[];
      const domOptions = boolOptions.map((node) => workableOptionLabel(node));
      if (areCleanBooleanOptions(domOptions)) options = domOptions;
    }
  }

  return {
    key: `workable-${apiField.id}`,
    label,
    type: mapped.type,
    required: apiField.required === true,
    element: block ?? findWorkableRadioGroup(apiField.id) ?? document.createElement("div"),
    input: stubInput as HTMLInputElement,
    options,
    groupInputs,
    customSelect: mapped.customSelect,
    choiceMode: mapped.choiceMode,
    maxLength: apiField.maxLength,
  };
}

function collectWorkableFormFieldsFromDom(): BidFormField[] {
  const form = workableApplicationForm();
  if (!form) return [];

  const fields: BidFormField[] = [];
  const seen = new Set<string>();

  for (const block of form.querySelectorAll<HTMLElement>('[data-ui="section-fields"] > div')) {
    const labelEl = block.querySelector<HTMLElement>("[id$='_label'], label > span[id$='_label']");
    const rawLabel = labelEl?.textContent || block.querySelector("label")?.textContent || "";
    const label = cleanFieldLabel(rawLabel.replace(/\(optional\)/gi, ""));
    if (!label || seen.has(normalizeText(label))) continue;

    const radioGroup = block.querySelector<HTMLElement>('[role="radiogroup"][data-ui]');
    const fieldId =
      workableFieldIdFromBlock(block) ||
      normalizeText(label).replace(/\s+/g, "-").slice(0, 40);

    const input = workableFieldInput(fieldId);
    const fileInput = block.querySelector<HTMLInputElement>('input[type="file"]');
    const boolOptions = radioGroup
      ? collectWorkableBooleanOptions(radioGroup.getAttribute("data-ui") || fieldId)
      : fieldId.startsWith("QA_")
        ? collectWorkableBooleanOptions(fieldId)
        : [];

    let type: BidFormField["type"] = "text";
    let groupInputs: HTMLInputElement[] | undefined;
    let options: string[] | undefined;
    let customSelect = false;

    if (fileInput) {
      type = "file";
    } else if (boolOptions.length >= 2) {
      type = "radio";
      groupInputs = boolOptions as unknown as HTMLInputElement[];
      options = boolOptions.map((node) => workableOptionLabel(node));
    } else if (block.querySelector("textarea")) {
      type = "textarea";
    } else if (block.querySelector('[role="combobox"]')) {
      type = "select";
      customSelect = true;
    }

    const required =
      !!block.querySelector("strong")?.textContent?.includes("*") ||
      /[\*✱]/.test(rawLabel) ||
      !/\(optional\)/i.test(rawLabel) && !!fileInput?.required ||
      !!input?.getAttribute("aria-required") ||
      !!input?.hasAttribute("required");

    fields.push({
      key: `workable-${fieldId}`,
      label,
      type,
      required,
      element: block,
      input: (input ?? fileInput ?? document.createElement("input")) as HTMLInputElement,
      options,
      groupInputs,
      customSelect,
      choiceMode: type === "radio" ? "single" : undefined,
      maxLength: readInputMaxLength(
        input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement ? input : undefined
      ),
    });
    seen.add(normalizeText(label));
  }

  return fields;
}

function readInputMaxLength(input?: HTMLInputElement | HTMLTextAreaElement): number | undefined {
  if (!input) return undefined;
  const raw = input.getAttribute("maxlength");
  if (!raw) return undefined;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function filterWorkableScanFields(fields: BidFormField[]): BidFormField[] {
  return fields.filter((field) => {
    if (field.type === "file") return false;
    if (isWorkablePhotoField(field)) return false;
    return field.required;
  });
}

export function collectWorkableFormFields(): BidFormField[] {
  const merged = new Map<string, BidFormField>();
  for (const field of collectWorkableFormFieldsFromDom()) {
    merged.set(field.key, field);
  }
  return Array.from(merged.values());
}

async function collectWorkableFormFieldsWithApi(): Promise<BidFormField[]> {
  const apiFields = await fetchWorkableFormSchema();
  const byKey = new Map<string, BidFormField>();

  if (apiFields.length) {
    for (const apiField of apiFields) {
      const field = apiFieldToBidField(apiField);
      if (field) byKey.set(field.key, field);
    }
  }

  for (const field of collectWorkableFormFieldsFromDom()) {
    const existing = byKey.get(field.key);
    if (!existing) {
      byKey.set(field.key, field);
      continue;
    }
    mergeWorkableDomIntoApiField(existing, field);
  }

  return Array.from(byKey.values());
}

export async function collectWorkableFormFieldsAsync(options?: {
  skipOptionDiscovery?: boolean;
}): Promise<BidFormField[]> {
  await waitForWorkableApplicationReady();
  await scrollWorkableFormForScan();
  const fields = await collectWorkableFormFieldsWithApi();

  for (const field of fields) {
    if (field.type === "radio") {
      const fieldId = field.key.replace(/^workable-/, "");
      const options = collectWorkableBooleanOptions(fieldId);
      if (options.length >= 2) {
        field.groupInputs = options as unknown as HTMLInputElement[];
        const domOptions = options.map((node) => workableOptionLabel(node));
        if (areCleanBooleanOptions(domOptions)) field.options = domOptions;
      }
      const block = findWorkableFieldBlock(fieldId, field.label);
      if (block) field.element = block;
      continue;
    }
    if (!field.customSelect || !field.element) continue;
    if (options?.skipOptionDiscovery && field.options?.length) continue;
    const block = findWorkableFieldBlock(field.key.replace(/^workable-/, ""), field.label) ?? field.element;
    const clicked = await readCustomSelectOptions(block);
    if (clicked.length) field.options = clicked;
    await sleep(200);
  }

  return fields;
}

async function scrollWorkableFormForScan(): Promise<void> {
  const maxScroll = document.body.scrollHeight;
  for (let step = 0; step <= 4; step++) {
    window.scrollTo({ top: (maxScroll * step) / 4, behavior: "instant" });
    await sleep(300);
  }
  window.scrollTo({ top: 0, behavior: "instant" });
  await sleep(200);
}

function setReactInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.focus();
  input.click();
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
  input.blur();
}

function stripPhoneCountryCode(phone: string): string {
  let value = phone.trim();
  value = value.replace(/^\+\s*1(?:[-.\s(]|$)/, "");
  const digits = value.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) {
    const local = digits.slice(1);
    return `${local.slice(0, 3)}-${local.slice(3, 6)}-${local.slice(6)}`;
  }
  return value;
}

function profileValueForLabel(label: string, profile: BidJobProfileInfo): string | null {
  const key = normalizeText(label);
  if (key.includes("first name")) return profile.name.split(" ")[0] ?? profile.name;
  if (key.includes("last name")) return profile.name.split(" ").slice(1).join(" ") || profile.name;
  if (key.includes("email")) return profile.email;
  if (key.includes("phone")) return stripPhoneCountryCode(profile.phone);
  if (key.includes("linkedin")) return profile.linkedin;
  if (key.includes("location") || key.includes("city")) return profile.location;
  return null;
}

function workableAnswerForField(field: BidFormField, answers: Record<string, string>): string {
  const matchLabel = questionLabelForMatch(field.label);
  const variants = [
    field.key,
    normalizeQuestionKey(matchLabel),
    normalizeQuestionKey(field.label),
    matchLabel.toLowerCase(),
    field.label.toLowerCase(),
  ];
  for (const key of variants) {
    if (key && answers[key]) return answers[key];
  }
  const normalized = normalizeQuestionKey(matchLabel);
  const fuzzy = Object.entries(answers).find(([k]) => {
    const nk = normalizeQuestionKey(questionLabelForMatch(k));
    return nk === normalized || nk.includes(normalized) || normalized.includes(nk);
  });
  return fuzzy?.[1] || "";
}

function workableAnswerValue(
  field: BidFormField,
  answers: Record<string, string>,
  profile: BidJobProfileInfo
): string {
  const fromAnswers = workableAnswerForField(field, answers);
  if (fromAnswers) {
    if (normalizeText(field.label).includes("phone")) return stripPhoneCountryCode(fromAnswers);
    return fromAnswers;
  }
  if (isDirectProfileFieldLabel(field.label)) {
    return profileValueForLabel(field.label, profile) || "";
  }
  return "";
}

function isWorkableRadioField(field: BidFormField): boolean {
  if (field.type !== "radio") return false;
  const fieldId = field.key.replace(/^workable-/, "");
  return !!findWorkableRadioGroup(fieldId) || (field.groupInputs?.length ?? 0) > 0;
}

function isWorkablePhotoField(field: BidFormField): boolean {
  const fieldId = field.key.replace(/^workable-/, "");
  if (fieldId === "avatar") return true;
  if (normalizeText(field.label) === "photo") return true;
  return !!field.element?.querySelector('input[data-ui="avatar"]');
}

function isWorkableResumeField(field: BidFormField): boolean {
  const fieldId = field.key.replace(/^workable-/, "");
  if (fieldId === "resume") return true;
  if (normalizeText(field.label) === "resume") return true;
  return !!field.element?.querySelector('input[data-ui="resume"]');
}

function workableResumeFileInput(): HTMLInputElement | null {
  return workableApplicationForm()?.querySelector<HTMLInputElement>('input[data-ui="resume"]') ?? null;
}

async function uploadWorkableFile(input: HTMLInputElement, pdfBytes: ArrayBuffer): Promise<void> {
  const file = new File([pdfBytes], "resume.pdf", { type: "application/pdf" });
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function workableRadioEntries(fieldId: string): Array<{
  node: HTMLElement;
  label: string;
  value: string;
}> {
  return collectWorkableBooleanOptions(fieldId).map((node) => ({
    node,
    label: workableOptionLabel(node),
    value: node.querySelector<HTMLInputElement>('input[type="radio"]')?.value ?? "",
  }));
}

function workableScannedOptionsForField(
  field: BidFormField,
  scanFields?: Array<{ key: string; label: string; options?: string[] }>
): string[] | undefined {
  const fromScan = scanFields?.find((entry) => entry.key === field.key)?.options;
  if (fromScan?.length) return fromScan;
  return field.options;
}

function isWorkableOptionSelected(
  wrapper: HTMLElement,
  hiddenRadio: HTMLInputElement | null | undefined
): boolean {
  return wrapper.getAttribute("aria-checked") === "true" || hiddenRadio?.checked === true;
}

function findWorkableRadioEntryForAnswer(
  entries: Array<{ node: HTMLElement; label: string; value: string }>,
  answer: string,
  questionLabel: string,
  scannedOptions?: string[]
): { node: HTMLElement; label: string; value: string } | null {
  const optionLabels = scannedOptions?.length
    ? scannedOptions
    : entries.map((entry) => entry.label);
  const mappedAnswer =
    mapFreeformAnswerToChoiceOptions(questionLabel, answer, optionLabels) ?? answer;

  const normalizedAnswer = normalizeText(mappedAnswer);
  const boolValue = workableBooleanValueForAnswer(mappedAnswer);

  if (boolValue) {
    const byValue = entries.find((entry) => entry.value === boolValue);
    if (byValue) return byValue;
  }

  for (const entry of entries) {
    if (normalizeText(entry.label) === normalizedAnswer) return entry;
  }

  for (const entry of entries) {
    const optionLabel = normalizeText(entry.label);
    if (optionLabel.includes(normalizedAnswer) || normalizedAnswer.includes(optionLabel)) {
      return entry;
    }
  }

  if (optionLabels.length) {
    for (const scanned of optionLabels) {
      const normalizedScanned = normalizeText(scanned);
      if (
        normalizedScanned !== normalizedAnswer &&
        !normalizedAnswer.includes(normalizedScanned) &&
        !normalizedScanned.includes(normalizedAnswer)
      ) {
        continue;
      }
      const match = entries.find((entry) => normalizeText(entry.label) === normalizedScanned);
      if (match) return match;
    }
  }

  if (/^yes/i.test(mappedAnswer)) {
    const match = entries.find((entry) => /^yes$/i.test(entry.label));
    if (match) return match;
  }
  if (/^no/i.test(mappedAnswer)) {
    const match = entries.find((entry) => /^no$/i.test(entry.label));
    if (match) return match;
  }

  return null;
}

function workableBooleanValueForAnswer(answer: string): "true" | "false" | null {
  const target = normalizeText(answer);
  if (/^(yes|y|true)([\s.,!]|$)/i.test(target)) return "true";
  if (/^(no|n|false)([\s.,!]|$)/i.test(target)) return "false";
  return null;
}

function dispatchWorkableMouseClick(element: HTMLElement): void {
  const init = { bubbles: true, cancelable: true, view: window };
  element.dispatchEvent(new MouseEvent("mousedown", init));
  element.dispatchEvent(new MouseEvent("mouseup", init));
  element.dispatchEvent(new MouseEvent("click", init));
  element.click();
}

function workableRadioOptionNode(node: HTMLElement): HTMLElement {
  if (node.getAttribute("role") === "radio" && node.getAttribute("data-ui") === "option") {
    return node;
  }
  return (
    node.closest<HTMLElement>('[data-ui="option"][role="radio"]') ??
    node.closest<HTMLElement>('[role="radio"]') ??
    node
  );
}

async function workableActivateRadioOption(
  option: HTMLElement,
  fieldId: string,
  radioValue: string
): Promise<void> {
  const wrapper = workableRadioOptionNode(option);
  const hiddenRadio =
    wrapper.querySelector<HTMLInputElement>('input[type="radio"]') ??
    workableApplicationForm()?.querySelector<HTMLInputElement>(
      `input[type="radio"][name="${CSS.escape(fieldId)}"][value="${CSS.escape(radioValue)}"]`
    );
  const label = wrapper.querySelector<HTMLElement>("label");

  wrapper.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(100);

  if (label) label.click();
  await sleep(100);
  if (isWorkableOptionSelected(wrapper, hiddenRadio)) return;

  wrapper.focus({ preventScroll: true });
  dispatchWorkableMouseClick(wrapper);
  await sleep(100);
  if (isWorkableOptionSelected(wrapper, hiddenRadio)) return;

  if (hiddenRadio) hiddenRadio.click();
  await sleep(100);
  if (isWorkableOptionSelected(wrapper, hiddenRadio)) return;

  wrapper.dispatchEvent(
    new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true, cancelable: true })
  );
  wrapper.dispatchEvent(
    new KeyboardEvent("keyup", { key: " ", code: "Space", bubbles: true, cancelable: true })
  );
}

async function selectWorkableRadioOption(
  fieldId: string,
  questionLabel: string,
  answer: string,
  scannedOptions?: string[]
): Promise<boolean> {
  const entries = workableRadioEntries(fieldId);
  if (entries.length < 2) return false;

  const chosen = findWorkableRadioEntryForAnswer(
    entries,
    answer,
    questionLabel,
    scannedOptions
  );
  if (!chosen) return false;

  await workableActivateRadioOption(chosen.node, fieldId, chosen.value);
  await sleep(150);
  return isWorkableRadioGroupFilled(fieldId);
}

function isWorkableRadioGroupFilled(fieldId: string): boolean {
  const group = findWorkableRadioGroup(fieldId);
  if (!group) return false;
  if (group.querySelector('[data-ui="option"][role="radio"][aria-checked="true"]')) return true;
  return !!group.querySelector<HTMLInputElement>('input[type="radio"]:checked');
}

async function setWorkableRadioFromAnswer(
  fieldId: string,
  questionLabel: string,
  answer: string,
  scannedOptions?: string[]
): Promise<boolean> {
  return selectWorkableRadioOption(fieldId, questionLabel, answer, scannedOptions);
}

function setWorkableNativeSelect(select: HTMLSelectElement, answer: string): boolean {
  const target = normalizeText(answer);
  for (const option of Array.from(select.options)) {
    const optionText = normalizeText(option.textContent || "");
    const optionValue = normalizeText(option.value);
    if (optionText === target || optionValue === target || optionText.includes(target)) {
      select.value = option.value;
      select.dispatchEvent(new Event("input", { bubbles: true }));
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }
  }
  return false;
}

function resolveWorkableInput(field: BidFormField): HTMLElement | null {
  const fieldId = field.key.replace(/^workable-/, "");
  return workableFieldInput(fieldId) ?? field.input;
}

function isWorkableFieldFilled(field: BidFormField): boolean {
  if (field.type === "file") {
    if (isWorkableResumeField(field)) {
      const input = workableResumeFileInput();
      return !!input?.files?.length;
    }
    const input = field.element.querySelector<HTMLInputElement>('input[type="file"]');
    return !!input?.files?.length;
  }
  if (field.type === "radio") {
    const fieldId = field.key.replace(/^workable-/, "");
    const group = findWorkableRadioGroup(fieldId) ?? field.element;
    if (group?.querySelector('[role="radio"][aria-checked="true"]')) return true;
    if (isWorkableRadioGroupFilled(fieldId)) return true;
    return (field.groupInputs ?? []).some(
      (input) => input instanceof HTMLInputElement && input.checked
    );
  }
  if (field.type === "select" && field.input instanceof HTMLSelectElement && !field.customSelect) {
    return !!field.input.value;
  }
  if (field.customSelect) return isCustomSelectFilled(field.element);
  const input = resolveWorkableInput(field);
  if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
    return !!input.value?.trim();
  }
  return false;
}

function findWorkableSubmitButton(): HTMLElement | null {
  for (const btn of document.querySelectorAll<HTMLElement>("button, [role='button'], input[type='submit']")) {
    const text = (btn.textContent || (btn as HTMLInputElement).value || "").replace(/\s+/g, " ").trim();
    if (/^submit application$/i.test(text) || text === "Submit") return btn;
  }
  return null;
}

function isWorkableApplicationSubmitted(): boolean {
  const body = document.body.innerText || "";
  return /application (has been )?submitted|thanks for applying|thank you for applying|we received your application/i.test(
    body
  );
}

function isWorkableTurnstileVisible(): boolean {
  return !!document.querySelector('iframe[src*="challenges.cloudflare.com"], [class*="turnstile"]');
}

async function submitWorkableApplication(): Promise<{
  submitted: boolean;
  captchaRequired?: boolean;
  submitClicked?: boolean;
}> {
  if (isWorkableApplicationSubmitted()) return { submitted: true };
  const submitBtn = findWorkableSubmitButton();
  if (!submitBtn) return { submitted: false };
  submitBtn.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(200);
  submitBtn.click();
  await sleep(1200);
  if (isWorkableTurnstileVisible()) {
    return { submitted: false, captchaRequired: true, submitClicked: true };
  }
  return { submitted: isWorkableApplicationSubmitted() || true, submitClicked: true };
}

async function fillWorkableAnswerField(
  field: BidFormField,
  answers: Record<string, string>,
  profileInfo: BidJobProfileInfo,
  scanFields?: Array<{ key: string; label: string; options?: string[] }>
): Promise<boolean> {
  const fieldId = field.key.replace(/^workable-/, "");
  const block = findWorkableFieldBlock(fieldId, field.label) ?? field.element;
  const value = workableAnswerValue(field, answers, profileInfo);
  if (!value) return false;

  if (field.customSelect) {
    return setCustomSelectValue(block, value);
  }

  if (isWorkableRadioField(field)) {
    const scannedOptions = workableScannedOptionsForField(field, scanFields);
    return setWorkableRadioFromAnswer(fieldId, field.label, value, scannedOptions);
  }

  if (field.type === "select" && field.input instanceof HTMLSelectElement && !field.customSelect) {
    return setWorkableNativeSelect(field.input, value);
  }

  const input = resolveWorkableInput(field);
  if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
    setReactInputValue(input, value);
    return isWorkableFieldFilled(field);
  }
  return false;
}

async function retryWorkableAnswerFields(
  fields: BidFormField[],
  answers: Record<string, string>,
  profileInfo: BidJobProfileInfo,
  scanFields?: Array<{ key: string; label: string; options?: string[] }>
): Promise<number> {
  let filledCount = 0;
  for (const field of fields) {
    if (field.type === "file" || !field.required) continue;
    if (isWorkableFieldFilled(field)) continue;
    if (!workableAnswerValue(field, answers, profileInfo)) continue;
    if (await fillWorkableAnswerField(field, answers, profileInfo, scanFields)) filledCount++;
  }
  return filledCount;
}

export async function fillWorkableBidForm(params: {
  profileInfo: BidJobProfileInfo;
  answers: Record<string, string>;
  pdfBytes?: ArrayBuffer | null;
  pdfFilename?: string | null;
  autoSubmit?: boolean;
  skipNavigate?: boolean;
  fillMode?: "all" | "profile" | "answers";
  scanFields?: Array<{ key: string; label: string; options?: string[] }>;
}): Promise<BidFillResult> {
  const {
    profileInfo,
    answers,
    pdfBytes,
    pdfFilename,
    autoSubmit,
    skipNavigate,
    fillMode = "all",
    scanFields,
  } = params;

  if (!skipNavigate) {
    const prep = await prepareWorkableApplyPage();
    if (!prep.ok) {
      return {
        ok: false,
        platform: "workable",
        filledCount: 0,
        unanswered: [],
        submitted: false,
        error: prep.error || "Could not reach Workable application form",
      };
    }
  } else {
    await sleep(1500);
    await waitForWorkableApplicationReady();
  }

  const useScanSnapshot = fillMode === "answers" && !!scanFields?.length;
  let fields = await collectWorkableFormFieldsAsync({
    skipOptionDiscovery: useScanSnapshot,
  });
  if (useScanSnapshot) {
    fields = mergeWorkableScanSnapshot(fields, scanFields);
  }
  if (fields.length === 0) {
    return {
      ok: false,
      platform: "workable",
      filledCount: 0,
      unanswered: [],
      submitted: false,
      error: "No Workable application fields found on this page.",
    };
  }

  let filledCount = 0;
  const unanswered: BidFillResult["unanswered"] = [];

  for (const field of fields) {
    const fieldId = field.key.replace(/^workable-/, "");
    const block = findWorkableFieldBlock(fieldId, field.label) ?? field.element;

    if (fillMode === "profile") {
      if (!isWorkableResumeField(field) || field.type !== "file") continue;
    } else if (fillMode === "answers") {
      if (field.type === "file") continue;
      if (!field.required) continue;
    }

    if (field.type === "file") {
      if (isWorkablePhotoField(field)) continue;
      if (fillMode === "profile" && pdfBytes && pdfFilename && isWorkableResumeField(field)) {
        const fileInput = workableResumeFileInput();
        if (fileInput && !isWorkableFieldFilled(field)) {
          await uploadWorkableFile(fileInput, pdfBytes);
        }
        if (isWorkableFieldFilled(field)) filledCount++;
      }
      continue;
    }

    if (fillMode !== "answers") continue;

    const value = workableAnswerValue(field, answers, profileInfo);
    if (!value) {
      if (field.required) unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
      continue;
    }

    if (field.customSelect) {
      if (await setCustomSelectValue(block, value)) filledCount++;
      else unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
      continue;
    }

    if (isWorkableRadioField(field)) {
      const scannedOptions = workableScannedOptionsForField(field, scanFields);
      if (await setWorkableRadioFromAnswer(fieldId, field.label, value, scannedOptions)) filledCount++;
      else unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
      continue;
    }

    if (field.type === "select" && field.input instanceof HTMLSelectElement && !field.customSelect) {
      if (setWorkableNativeSelect(field.input, value)) filledCount++;
      else unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
      continue;
    }

    const input = resolveWorkableInput(field);
    if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
      setReactInputValue(input, value);
      if (isWorkableFieldFilled(field)) filledCount++;
      else if (field.required) unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
    }
  }

  if (fillMode === "answers") {
    await sleep(400);
    filledCount += await retryWorkableAnswerFields(fields, answers, profileInfo, scanFields);
  }

  let submitted = false;
  let submitClicked = false;
  let captchaRequired = false;
  if (autoSubmit && unanswered.length === 0 && fillMode !== "profile") {
    await sleep(1500);
    const result = await submitWorkableApplication();
    submitted = result.submitted;
    submitClicked = result.submitClicked === true;
    captchaRequired = result.captchaRequired === true;
  }

  return {
    ok: true,
    platform: "workable",
    filledCount,
    unanswered,
    submitted,
    submitClicked,
    captchaRequired,
  };
}
