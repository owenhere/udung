import type { BidJobProfileInfo, BidPlatform } from "./bid-api";
import {
  isCustomSelectFilled,
  readCustomSelectOptions,
  setCustomSelectValue,
} from "./bid-custom-select";
import { prepareBidPage } from "./bid-navigate";
import {
  collectAshbyFormFields,
  collectAshbyFormFieldsAsync,
  fillAshbyBidForm,
} from "./bid-ashby";
import {
  collectGreenhouseFormFields,
  collectGreenhouseFormFieldsAsync,
  fillGreenhouseBidForm,
} from "./bid-greenhouse";
import {
  collectRipplingFormFields,
  collectRipplingFormFieldsAsync,
  fillRipplingBidForm,
} from "./bid-rippling";
import {
  collectWorkableFormFields,
  collectWorkableFormFieldsAsync,
  fillWorkableBidForm,
} from "./bid-workable";
import {
  collectJobdivaFormFields,
  collectJobdivaFormFieldsAsync,
  fillJobdivaBidForm,
} from "./bid-jobdiva";
import {
  collectApplytojobFormFields,
  collectApplytojobFormFieldsAsync,
  fillApplytojobBidForm,
} from "./bid-applytojob";
import {
  collectGemFormFields,
  collectGemFormFieldsAsync,
  fillGemBidForm,
} from "./bid-gem";
import {
  collectLeverFormFields,
  collectLeverFormFieldsAsync,
  fillLeverBidForm,
} from "./bid-lever";
import { getBidPlatformStrategy, shouldFillFieldInAnswersPass } from "./bid-platform";
import { maybeAutoSubmitBidApplication } from "./bid-submit";

function isDeclineIntent(answer: string): boolean {
  return /decline|do not wish|don't wish|prefer not|choose not|wish to answer|wish to self/i.test(answer);
}

function findDeclineRadioOption(groupInputs: HTMLInputElement[]): HTMLInputElement | null {
  const patterns = [
    /decline/i,
    /do not wish/i,
    /don't wish/i,
    /prefer not/i,
    /choose not/i,
    /wish to answer/i,
    /wish to self/i,
  ];
  for (const input of groupInputs) {
    const label = optionLabelForInput(input);
    if (patterns.some((p) => p.test(label))) return input;
  }
  return null;
}

function findVeteranNoRadioOption(groupInputs: HTMLInputElement[]): HTMLInputElement | null {
  for (const input of groupInputs) {
    const label = optionLabelForInput(input);
    if (/not a (protected )?veteran/i.test(label) && !/identify as one/i.test(label)) return input;
    if (/^no$/i.test(label.trim())) return input;
  }
  return null;
}

export interface BidFormField {
  key: string;
  label: string;
  type: "text" | "textarea" | "select" | "file" | "checkbox" | "radio";
  required: boolean;
  element: HTMLElement;
  input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  options?: string[];
  /** All inputs in a radio/checkbox group (when type is radio or multi-option checkbox). */
  groupInputs?: HTMLInputElement[];
  /** Lever/Greenhouse React-Select style combobox (not a native select). */
  customSelect?: boolean;
  selectControl?: HTMLElement;
  /** How the user selects an answer on the form. */
  choiceMode?: "single" | "multi" | "dropdown";
  /** Ashby Yes/No boolean question (button group, not native radio). */
  ashbyBoolean?: boolean;
  /** Ashby `data-field-path` for stable DOM lookup at fill time. */
  ashbyFieldPath?: string;
  /** Ashby location autocomplete field. */
  ashbyLocation?: boolean;
  /** Ashby async list combobox (`aria-autocomplete="list"`): type to search, pick first option. */
  ashbyAsyncListSelect?: boolean;
  /** Ashby SMS consent radios nested inside another field entry (e.g. Phone Number). */
  ashbyNestedConsent?: boolean;
  /** Rippling location autocomplete field. */
  ripplingLocation?: boolean;
  /** Rippling async list select (`aria-autocomplete="list"`): type to search, pick first option. */
  ripplingAsyncListSelect?: boolean;
  /** Rippling MM/DD/YYYY split date inputs (`data-testid="month|day|year"`). */
  ripplingSplitDate?: boolean;
  /** HTML maxlength attribute on text/textarea inputs. */
  maxLength?: number;
  /** Stable `name` attribute for DOM lookup at fill time (Lever card fields, etc.). */
  inputName?: string;
}

export interface BidFillResult {
  ok: boolean;
  platform: BidPlatform;
  filledCount: number;
  unanswered: { label: string; key: string; suggestedCategory: string }[];
  submitted: boolean;
  captchaRequired?: boolean;
  submitClicked?: boolean;
  verificationRequired?: boolean;
  error?: string;
}

/** Extra pause after autocomplete dropdown options appear, before selecting the first. */
export const AUTOCOMPLETE_OPTIONS_SETTLE_MS = 400;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeQuestionKey(label: string): string {
  return (label || "")
    .trim()
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Parse positive maxlength from a text/textarea input (HTML attribute only). */
export function readInputMaxLength(
  input: HTMLInputElement | HTMLTextAreaElement | null | undefined
): number | undefined {
  if (!input) return undefined;
  const raw = input.getAttribute("maxlength");
  if (!raw) return undefined;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function truncateToMaxLength(value: string, maxLength?: number): string {
  if (!maxLength || maxLength <= 0 || value.length <= maxLength) return value;
  return value.slice(0, maxLength);
}

function detectFieldRequired(
  labelEl: Element | null,
  input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  rawLabel: string
): boolean {
  if (/[\*✱]/.test(rawLabel) || /\(required\)/i.test(rawLabel)) return true;
  if (input.required || input.getAttribute("aria-required") === "true") return true;

  const container =
    labelEl?.closest(".application-question, .field, .form-group, .question, [class*='field']") ||
    input.closest(".application-question, .field, .form-group, .question, [class*='field']");
  if (container) {
    if (container.querySelector(".application-field.required-field, .required-field")) return true;
    if (
      container.querySelector(
        ".required, .asterisk, abbr.required, [class*='required'], [aria-required='true']"
      )
    ) {
      return true;
    }
    const cls = container.className?.toString() || "";
    if (/required/i.test(cls)) return true;
    const appLabel = container.querySelector(".application-label");
    if (appLabel?.textContent && /[\*✱]/.test(appLabel.textContent)) return true;
    const labelRow = appLabel?.parentElement;
    if (labelRow && [...labelRow.children].some((ch) => /^[\*✱]$/.test(ch.textContent?.trim() || ""))) {
      return true;
    }
  }

  const htmlRequired = input.closest("label")?.querySelector(".required, .asterisk, abbr");
  return !!htmlRequired;
}

function isGroupRequired(
  inputs: HTMLInputElement[],
  block: HTMLElement | null,
  questionLabel: string
): boolean {
  if (inputs.some((i) => i.required || i.getAttribute("aria-required") === "true")) return true;
  if (/[\*✱]/.test(questionLabel)) return true;

  const roots = new Set<HTMLElement>();
  if (block) roots.add(block);
  for (const input of inputs) {
    const b = input.closest(".application-question, fieldset, .field, .form-group") as HTMLElement | null;
    if (b) roots.add(b);
  }

  for (const root of roots) {
    if (
      root.querySelector(
        'span.required, abbr.required, [data-qa*="required-asterisk"], [data-qa*="question-required"]'
      )
    ) {
      return true;
    }
    if (root.querySelector(".application-field.required-field")) return true;
    if (root.querySelector('input[required], select[required], textarea[required]')) return true;
    const appLabel = root.querySelector(".application-label");
    if (appLabel?.textContent && /[\*✱]/.test(appLabel.textContent)) return true;
    const row = appLabel?.parentElement;
    if (row && [...row.children].some((ch) => /^[\*✱]$/.test(ch.textContent?.trim() || ""))) return true;
  }
  return false;
}

function labelLooksLikeOption(label: string, options: string[]): boolean {
  const n = normalizeText(label);
  return options.some((o) => normalizeText(o) === n);
}

function resolveChoiceGroupLabel(
  field: BidFormField,
  inputs: HTMLInputElement[],
  options: string[]
): string {
  const block = inputs[0]?.closest(".application-question, .field") as HTMLElement | null;
  const fromBlock = cleanFieldLabel(
    block?.querySelector(".application-label, legend")?.textContent?.trim() || ""
  );
  const candidates = [fromBlock, field.label].filter(Boolean);
  for (const candidate of candidates) {
    const cleaned = cleanFieldLabel(candidate);
    if (cleaned.length > 3 && !labelLooksLikeOption(cleaned, options)) {
      return cleaned;
    }
  }
  return fromBlock || field.label || options[0] || "Question";
}

function cleanFieldLabel(rawLabel: string): string {
  return rawLabel
    .replace(/[\*✱]/g, "")
    .replace(/\(required\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function stripPromptDecorations(label: string): string {
  return label
    .replace(/\s*\[[^\]]*\]\s*/g, " ")
    .replace(/\s*\(preferred:\s*[^)]*\)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function setReactInputValue(
  input: HTMLInputElement | HTMLTextAreaElement,
  value: string
): void {
  input.focus();
  input.click();
  const prototype =
    input instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (nativeSetter) {
    nativeSetter.call(input, value);
  } else {
    input.value = value;
  }
  input.dispatchEvent(
    new InputEvent("input", { bubbles: true, cancelable: true, inputType: "insertText", data: value })
  );
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function setInputValue(
  input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
  options?: { maxLength?: number }
): void {
  const textValue = truncateToMaxLength(
    value,
    options?.maxLength ??
      (input instanceof HTMLSelectElement ? undefined : readInputMaxLength(input))
  );
  input.focus();
  if (input instanceof HTMLSelectElement) {
    if (setNativeSelectValue(input, textValue)) {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      input.blur();
      return;
    }
  } else {
    setReactInputValue(input, textValue);
  }
  input.blur();
}

function getSelectOptions(input: HTMLSelectElement): string[] {
  return Array.from(input.options)
    .map((o) => (o.textContent?.trim() || o.value).trim())
    .filter((text) => text && !/^(select|choose|--)/i.test(text));
}

function resolveSelectOptionText(desired: string, options: string[]): string | null {
  const target = normalizeText(desired);
  if (!target || options.length === 0) return null;

  for (const opt of options) {
    if (normalizeText(opt) === target || opt.trim() === desired.trim()) return opt;
  }

  const numMatch = target.match(/^(\d+)\+?$/);
  if (numMatch) {
    const num = parseInt(numMatch[1], 10);
    const exactNum = options.find((o) => normalizeText(o) === String(num) || o.trim() === String(num));
    if (exactNum) return exactNum;
    const plusOpt = options.find((o) => /^\d+\+$/.test(o.trim()));
    if (plusOpt && num >= parseInt(plusOpt, 10)) return plusOpt;
  }

  const sorted = [...options].sort((a, b) => b.trim().length - a.trim().length);
  for (const opt of sorted) {
    const n = normalizeText(opt);
    if (n.includes(target)) return opt;
  }

  if (/decline|do not wish|prefer not|wish to answer|choose not/i.test(desired)) {
    const match = options.find((o) => /decline/i.test(o));
    if (match) return match;
  }
  if (/^male$/i.test(desired.trim())) {
    const match = options.find((o) => /^male$/i.test(o.trim()));
    if (match) return match;
  }
  if (/^female$/i.test(desired.trim())) {
    const match = options.find((o) => /^female$/i.test(o.trim()));
    if (match) return match;
  }
  if (/no.*disability/i.test(desired)) {
    const match = options.find((o) => /no.*disability/i.test(o));
    if (match) return match;
  }
  return null;
}

function setNativeSelectValue(
  input: HTMLSelectElement,
  value: string,
  knownOptions?: string[]
): boolean {
  const trimmed = value.trim();
  const target = normalizeText(trimmed);

  for (const opt of input.options) {
    const text = (opt.textContent || "").trim();
    if (
      opt.value === trimmed ||
      text === trimmed ||
      normalizeText(text) === target
    ) {
      input.value = opt.value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }
  }

  const options =
    knownOptions && knownOptions.length > 0 ? knownOptions : getSelectOptions(input);
  const resolved = resolveSelectOptionText(trimmed, options);
  if (!resolved) return false;

  for (const opt of input.options) {
    const text = (opt.textContent || "").trim();
    if (text === resolved || opt.value === resolved || normalizeText(text) === normalizeText(resolved)) {
      input.value = opt.value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }
  }
  return false;
}

function fillNativeSelectField(
  input: HTMLSelectElement,
  value: string,
  _label: string,
  options?: string[]
): boolean {
  return setNativeSelectValue(input, value, options);
}

function optionLabelForInput(input: HTMLInputElement): string {
  const label = input.closest("label")?.querySelector(".application-answer-alternative");
  if (label?.textContent?.trim()) return label.textContent.trim();
  return input.labels?.[0]?.textContent?.trim() || input.value || "Option";
}

function consolidateChoiceFields(fields: BidFormField[]): BidFormField[] {
  const result: BidFormField[] = [];
  const radioByName = new Map<string, BidFormField & { groupInputs: HTMLInputElement[] }>();
  const checkboxByName = new Map<string, BidFormField & { groupInputs: HTMLInputElement[] }>();

  for (const field of fields) {
    if (field.type === "radio") {
      const inputs = field.groupInputs?.length
        ? field.groupInputs
        : [field.input as HTMLInputElement];
      const name = inputs[0]?.name || field.key;
      const existing = radioByName.get(name);
      if (existing) {
        for (const inp of inputs) {
          if (!existing.groupInputs.includes(inp)) existing.groupInputs.push(inp);
        }
        existing.required = existing.required || field.required;
      } else {
        radioByName.set(name, { ...field, groupInputs: [...inputs] });
      }
      continue;
    }

    if (field.type === "checkbox") {
      const input = field.input as HTMLInputElement;
      const name = input.name;
      if (name) {
        const existing = checkboxByName.get(name);
        if (existing) {
          if (!existing.groupInputs.includes(input)) existing.groupInputs.push(input);
          existing.required = existing.required || field.required;
        } else {
          checkboxByName.set(name, { ...field, groupInputs: [input] });
        }
        continue;
      }
    }

    result.push(field);
  }

  for (const [name, field] of radioByName) {
    const inputs = field.groupInputs;
    const options = inputs.map((input) => optionLabelForInput(input));
    const block = inputs[0]?.closest(".application-question") as HTMLElement | null;
    const label = resolveChoiceGroupLabel(field, inputs, options);
    field.label = label;
    field.options = options;
    field.groupInputs = inputs;
    field.input = inputs[0];
    field.element = block ?? field.element;
    field.type = "radio";
    field.choiceMode = "single";
    field.required =
      field.required ||
      isGroupRequired(inputs, block, label) ||
      inputs.some((i) => i.required);
    field.key = `radio-${normalizeText(label)}-${name}`;
    result.push(field);
  }

  for (const [name, field] of checkboxByName) {
    const inputs = field.groupInputs;
    if (inputs.length <= 1) {
      result.push(field);
      continue;
    }
    const options = inputs.map((input) => optionLabelForInput(input));
    const block = inputs[0]?.closest(".application-question, .field") as HTMLElement | null;
    const label = resolveChoiceGroupLabel(field, inputs, options);
    field.label = label;
    field.options = options;
    field.groupInputs = inputs;
    field.input = inputs[0];
    field.element = block ?? field.element;
    field.choiceMode = "multi";
    field.required =
      field.required ||
      isGroupRequired(inputs, block, label) ||
      inputs.some((i) => i.required);
    field.key = `checkbox-${normalizeText(label)}-${name}`;
    result.push(field);
  }

  return result;
}

function setRadioFromAnswer(
  groupInputs: HTMLInputElement[],
  answer: string,
  questionLabel?: string
): boolean {
  const target = normalizeText(answer);
  if (!target) return false;

  const trySelect = (input: HTMLInputElement): boolean => {
    input.scrollIntoView({ block: "nearest" });
    const labelEl = input.id
      ? document.querySelector<HTMLLabelElement>(`label[for="${CSS.escape(input.id)}"]`)
      : null;
    if (labelEl) {
      labelEl.click();
    } else {
      input.closest("label")?.click();
      input.closest('[class*="_option"]')?.querySelector("label")?.click();
      input.click();
    }
    return true;
  };

  for (const input of groupInputs) {
    const label = normalizeText(optionLabelForInput(input));
    const value = normalizeText(input.value);
    if (label === target || value === target) {
      if (trySelect(input)) return true;
    }
  }
  const sorted = [...groupInputs].sort(
    (a, b) => optionLabelForInput(b).length - optionLabelForInput(a).length
  );
  for (const input of sorted) {
    const label = normalizeText(optionLabelForInput(input));
    if (label.includes(target) || target.includes(label)) {
      if (trySelect(input)) return true;
    }
  }

  if (isDeclineIntent(answer)) {
    const decline = findDeclineRadioOption(groupInputs);
    if (decline) {
      decline.click();
      return true;
    }
  }

  const qKey = normalizeText(questionLabel || "");
  if (qKey.includes("veteran")) {
    const notVeteran = findVeteranNoRadioOption(groupInputs);
    if (notVeteran) {
      notVeteran.click();
      return true;
    }
  }

  return false;
}

function setCheckboxGroupFromAnswer(groupInputs: HTMLInputElement[], answer: string): boolean {
  const parts = answer.split(/[,;|]/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  let clicked = 0;
  for (const part of parts) {
    for (const input of groupInputs) {
      const label = normalizeText(optionLabelForInput(input));
      const target = normalizeText(part);
      if (label === target || label.includes(target) || target.includes(label)) {
        if (!input.checked) input.click();
        clicked++;
        break;
      }
    }
  }
  return clicked > 0;
}

function setCheckboxFromAnswer(input: HTMLInputElement, answer: string, options?: string[]): boolean {
  const target = normalizeText(answer);
  if (!target) return false;

  if (options && options.length > 1) {
    const match = options.find(
      (opt) => normalizeText(opt) === target || normalizeText(opt).includes(target) || target.includes(normalizeText(opt))
    );
    if (match) {
      const wantYes = /yes|true|agree|accept|authorized|eligible|male|female|select/i.test(match);
      if (wantYes && !input.checked) input.click();
      else if (!wantYes && input.checked) input.click();
      return true;
    }
  }

  const wantChecked = /yes|true|agree|accept|authorized|eligible|checked|select/i.test(target);
  const wantUnchecked = /no|false|decline|uncheck|deselect|not/i.test(target);
  if (wantChecked && !input.checked) {
    input.click();
    return true;
  }
  if (wantUnchecked && input.checked) {
    input.click();
    return true;
  }
  return false;
}

function isCurrentLocationLabel(label: string): boolean {
  const key = normalizeText(label);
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

function profileValueForLabel(label: string, profile: BidJobProfileInfo): string | null {
  const key = normalizeText(label);
  if (key.includes("full name") || key === "name") return profile.name;
  if (/legal name/i.test(key)) return profile.name;
  if (/preferred name/i.test(key)) {
    const parts = profile.name.trim().split(/\s+/);
    return parts[0] ?? profile.name;
  }
  if (key.includes("first name")) return profile.name.split(" ")[0] ?? profile.name;
  if (key.includes("last name")) return profile.name.split(" ").slice(1).join(" ") || profile.name;
  if (key.includes("email")) return profile.email;
  if (key.includes("phone")) return profile.phone;
  if (key.includes("linkedin")) return profile.linkedin;
  if (isCurrentLocationLabel(label)) return profile.location;
  if (key.includes("current title") || key.includes("job title")) return profile.title;
  return null;
}

function collectGenericFields(): BidFormField[] {
  const fields: BidFormField[] = [];
  const seen = new Set<HTMLElement>();
  document.querySelectorAll("input, textarea, select").forEach((el, index) => {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)) {
      return;
    }
    const input = el;
    if (input.type === "hidden" || input.type === "submit" || input.type === "button") return;
    if (seen.has(input)) return;
    seen.add(input);
    const labelEl =
      input.labels?.[0] ||
      input.closest("label") ||
      input.closest(".field, .form-group, .application-question")?.querySelector("label");
    const rawLabel = (labelEl?.textContent || input.name || input.id || `Field ${index + 1}`).trim();
    const label = cleanFieldLabel(rawLabel);
    const type =
      input instanceof HTMLSelectElement
        ? "select"
        : input instanceof HTMLTextAreaElement
          ? "textarea"
          : input.type === "file"
            ? "file"
            : input.type === "checkbox"
              ? "checkbox"
              : input.type === "radio"
                ? "radio"
                : "text";
    fields.push({
      key: `generic-${index}-${normalizeText(label)}`,
      label,
      type,
      required: detectFieldRequired(labelEl ?? null, input, rawLabel),
      element: input.closest(".field, .form-group, .application-question") || input,
      input,
      options: input instanceof HTMLSelectElement ? getSelectOptions(input) : undefined,
      maxLength:
        input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement
          ? readInputMaxLength(input)
          : undefined,
    });
  });
  return fields;
}

function dedupeFormFields(fields: BidFormField[]): BidFormField[] {
  const byLabel = new Map<string, BidFormField>();
  for (const field of fields) {
    const k = normalizeText(field.label);
    const existing = byLabel.get(k);
    if (!existing || (field.options?.length ?? 0) > (existing.options?.length ?? 0)) {
      byLabel.set(k, field);
    }
  }
  return Array.from(byLabel.values());
}

export function collectFormFields(platform: BidPlatform): BidFormField[] {
  if (platform === "lever") return collectLeverFormFields();
  if (platform === "ashby") return collectAshbyFormFields();
  if (platform === "greenhouse") return collectGreenhouseFormFields();
  if (platform === "rippling") return collectRipplingFormFields();
  if (platform === "workable") return collectWorkableFormFields();
  if (platform === "jobdiva") return collectJobdivaFormFields();
  if (platform === "applytojob") return collectApplytojobFormFields();
  if (platform === "gem") return collectGemFormFields();
  return dedupeFormFields(consolidateChoiceFields(collectGenericFields()));
}

export async function collectFormFieldsAsync(platform: BidPlatform): Promise<BidFormField[]> {
  if (platform === "ashby") return collectAshbyFormFieldsAsync();
  if (platform === "lever") return collectLeverFormFieldsAsync();
  if (platform === "greenhouse") return collectGreenhouseFormFieldsAsync();
  if (platform === "rippling") return collectRipplingFormFieldsAsync();
  if (platform === "workable") return collectWorkableFormFieldsAsync();
  if (platform === "jobdiva") return collectJobdivaFormFieldsAsync();
  if (platform === "applytojob") return collectApplytojobFormFieldsAsync();
  if (platform === "gem") return collectGemFormFieldsAsync();
  const fields = collectFormFields(platform);
  for (const field of fields) {
    if (field.customSelect && field.element) {
      field.options = await readCustomSelectOptions(field.element);
    }
  }
  return fields;
}

async function uploadPdfToInput(input: HTMLInputElement, pdfBytes: ArrayBuffer, _filename?: string): Promise<void> {
  const file = new File([pdfBytes], "resume.pdf", { type: "application/pdf" });
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function isFieldFilled(field: BidFormField): boolean {
  if (field.type === "radio" && field.groupInputs?.length) {
    return field.groupInputs.some((r) => r.checked);
  }
  if (field.type === "checkbox" && field.groupInputs && field.groupInputs.length > 1) {
    return field.groupInputs.some((c) => c.checked);
  }
  if (field.type === "checkbox" && field.input instanceof HTMLInputElement) {
    return field.input.checked;
  }
  if (field.customSelect && field.element) {
    return isCustomSelectFilled(field.element);
  }
  if (field.type === "select" && field.input instanceof HTMLSelectElement) {
    const val = field.input.value?.trim();
    if (!val) return false;
    const firstOpt = field.input.options[0];
    if (firstOpt && (firstOpt.value === "" || /select|choose|pick/i.test(firstOpt.textContent || ""))) {
      return field.input.selectedIndex > 0;
    }
    return true;
  }
  if (field.input instanceof HTMLInputElement || field.input instanceof HTMLTextAreaElement) {
    return !!field.input.value?.trim();
  }
  return false;
}

function pushUnanswered(
  unanswered: BidFillResult["unanswered"],
  field: BidFormField,
  seen: Set<string>
): void {
  if (seen.has(field.key)) return;
  seen.add(field.key);
  unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
}

function answerForField(
  field: BidFormField,
  answers: Record<string, string>
): string {
  const coreLabel = stripPromptDecorations(field.label);
  const labelKey = normalizeText(field.label);
  const normalizedKey = normalizeQuestionKey(coreLabel);
  const variants = [
    field.key,
    normalizedKey,
    normalizeQuestionKey(field.label),
    labelKey,
    field.label.toLowerCase(),
    coreLabel.toLowerCase(),
  ];
  for (const key of variants) {
    if (key && answers[key]) return answers[key];
  }
  return (
    Object.entries(answers).find(
      ([k]) =>
        normalizeQuestionKey(stripPromptDecorations(k)) === normalizedKey ||
        labelKey.includes(k) ||
        k.includes(labelKey)
    )?.[1] || ""
  );
}

export async function fillBidForm(params: {
  platform: BidPlatform;
  profileInfo: BidJobProfileInfo;
  resumeProfile?: Record<string, unknown> | null;
  answers: Record<string, string>;
  pdfBytes?: ArrayBuffer | null;
  pdfFilename?: string | null;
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
    maxLength?: number;
    resolvedAnswer?: string;
  }>;
  greenhouseRemixEmbed?: boolean;
  gptQuestionLabels?: string[];
  profileId?: string;
  companyName?: string;
  leverCardAnswers?: Record<string, string>;
  cardTemplates?: Record<string, Array<{ label: string; type: string; options?: string[] }>>;
}): Promise<BidFillResult> {
  const {
    platform,
    profileInfo,
    resumeProfile,
    answers,
    pdfBytes,
    pdfFilename,
    coverLetterDocxBytes,
    autoSubmit,
    skipNavigate,
    fillMode = "all",
    scanFields,
    greenhouseRemixEmbed,
    gptQuestionLabels,
    profileId,
    companyName,
    leverCardAnswers,
    cardTemplates,
  } = params;

  if (platform === "lever") {
    return fillLeverBidForm({
      profileInfo,
      answers,
      pdfBytes,
      pdfFilename,
      autoSubmit,
      skipNavigate,
      fillMode,
      profileRecord: resumeProfile ?? null,
      scanFields,
      gptQuestionLabels,
      leverCardAnswers,
      cardTemplates,
    });
  }

  if (platform === "ashby") {
    return fillAshbyBidForm({
      profileInfo,
      answers,
      pdfBytes,
      pdfFilename,
      autoSubmit,
      skipNavigate,
      fillMode,
      scanFields,
    });
  }

  if (platform === "greenhouse") {
    const { isGreenhouseRemixEmbedForm, fillGreenhouseRemixBidForm } = await import(
      "./bid-greenhouse-remix"
    );
    const remixOnPage = isGreenhouseRemixEmbedForm();
    const useRemix = remixOnPage || greenhouseRemixEmbed === true;
    console.log("[Udung] greenhouse fill route", {
      useRemix,
      remixOnPage,
      greenhouseRemixEmbedFlag: greenhouseRemixEmbed === true,
      fillMode,
      url: typeof location !== "undefined" ? location.href : "",
    });
    const remixParams = {
      profileInfo,
      resumeProfile: resumeProfile ?? null,
      answers,
      pdfBytes,
      pdfFilename,
      coverLetterDocxBytes,
      autoSubmit,
      skipNavigate,
      fillMode,
      scanFields,
      gptQuestionLabels,
      profileId,
      companyName,
    };
    if (isGreenhouseRemixEmbedForm() || greenhouseRemixEmbed === true) {
      return fillGreenhouseRemixBidForm(remixParams);
    }
    console.log("[Udung] using classic fillGreenhouseBidForm (not remix embed)");
    return fillGreenhouseBidForm(remixParams);
  }

  if (platform === "rippling") {
    return fillRipplingBidForm({
      profileInfo,
      answers,
      pdfBytes,
      pdfFilename,
      autoSubmit,
      skipNavigate,
      fillMode,
      scanFields,
    });
  }

  if (platform === "workable") {
    return fillWorkableBidForm({
      profileInfo,
      answers,
      pdfBytes,
      pdfFilename,
      coverLetterDocxBytes,
      autoSubmit,
      skipNavigate,
      fillMode,
      scanFields,
    });
  }

  if (platform === "jobdiva") {
    return fillJobdivaBidForm({
      profileInfo,
      answers,
      pdfBytes,
      autoSubmit,
      skipNavigate,
      fillMode,
      scanFields,
    });
  }

  if (platform === "applytojob") {
    return fillApplytojobBidForm({
      profileInfo,
      answers,
      pdfBytes,
      autoSubmit,
      skipNavigate,
      fillMode,
      scanFields,
    });
  }

  if (platform === "gem") {
    return fillGemBidForm({
      profileInfo,
      answers,
      pdfBytes,
      autoSubmit,
      skipNavigate,
      fillMode,
      scanFields,
      profileId,
      companyName,
    });
  }

  if (!skipNavigate) {
    const prep = await prepareBidPage(platform);
    if (!prep.ok) {
      return {
        ok: false,
        platform,
        filledCount: 0,
        unanswered: [],
        submitted: false,
        error: prep.error || "Could not reach application form",
      };
    }
  } else {
    await sleep(150);
  }

  const fields = collectFormFields(platform);
  if (fields.length === 0) {
    return {
      ok: false,
      platform,
      filledCount: 0,
      unanswered: [],
      submitted: false,
      error: "No application form fields found on this page.",
    };
  }

  let filledCount = 0;
  const unanswered: BidFillResult["unanswered"] = [];
  const unansweredKeys = new Set<string>();
  const fillAllFields = getBidPlatformStrategy(platform).fillScope === "all_fields";

  for (const field of fields) {
    const fromAnswers = answerForField(field, answers);

    if (fillMode === "profile") {
      if (field.type !== "file") continue;
    } else if (fillMode === "answers") {
      if (field.type === "file") continue;
      if (!shouldFillFieldInAnswersPass(platform, field)) continue;
    }

    if (field.type === "file") {
      if (fillMode === "profile" && pdfBytes && pdfFilename && field.input instanceof HTMLInputElement) {
        await uploadPdfToInput(field.input, pdfBytes, pdfFilename);
        filledCount++;
      }
      continue;
    }

    if (field.type === "radio" && field.groupInputs?.length) {
      if (fillMode === "answers") {
        let filled = false;
        if (fromAnswers) {
          filled = setRadioFromAnswer(field.groupInputs, fromAnswers, field.label);
        }
        if (filled) {
          filledCount++;
        } else if (field.required || fromAnswers) {
          pushUnanswered(unanswered, field, unansweredKeys);
        }
      }
      continue;
    }

    if (field.type === "checkbox" && field.input instanceof HTMLInputElement) {
      if (fillMode === "answers") {
        if (field.groupInputs && field.groupInputs.length > 1 && field.choiceMode === "multi") {
          if (fromAnswers && setCheckboxGroupFromAnswer(field.groupInputs, fromAnswers)) {
            filledCount++;
          } else if (field.required || fromAnswers) {
            pushUnanswered(unanswered, field, unansweredKeys);
          }
        } else if (fromAnswers && setCheckboxFromAnswer(field.input, fromAnswers, field.options)) {
          filledCount++;
        } else if (field.required || fromAnswers) {
          pushUnanswered(unanswered, field, unansweredKeys);
        }
      }
      continue;
    }

    if (field.type === "select" && field.input instanceof HTMLSelectElement && !field.customSelect) {
      if (fillMode !== "answers") continue;
      if (fromAnswers && fillNativeSelectField(field.input, fromAnswers, field.label, field.options)) {
        filledCount++;
      } else if (field.required || fromAnswers) {
        pushUnanswered(unanswered, field, unansweredKeys);
      }
      continue;
    }

    if (field.customSelect && field.element) {
      if (fillMode !== "answers") continue;
      if (fromAnswers && (await setCustomSelectValue(field.element, fromAnswers))) {
        filledCount++;
      } else if (field.required || fromAnswers) {
        pushUnanswered(unanswered, field, unansweredKeys);
      }
      continue;
    }

    if (fillMode !== "answers") continue;

    const value = fromAnswers || profileValueForLabel(field.label, profileInfo);
    if (!value) {
      if (field.required) {
        pushUnanswered(unanswered, field, unansweredKeys);
      }
      continue;
    }

    setInputValue(field.input, value, { maxLength: field.maxLength });
    if (isFieldFilled(field)) {
      filledCount++;
    } else if (field.required || fromAnswers) {
      pushUnanswered(unanswered, field, unansweredKeys);
    }
  }

  if (fillMode === "answers") {
    await sleep(150);
    for (const field of fields) {
      if (field.type === "file") continue;
      const hasAnswer = !!answerForField(field, answers);
      if (!fillAllFields && !field.required && !hasAnswer) continue;
      if (!isFieldFilled(field)) {
        pushUnanswered(unanswered, field, unansweredKeys);
      }
    }
  }

  let submitted = false;
  let captchaRequired = false;
  let submitClicked = false;
  const autoResult = await maybeAutoSubmitBidApplication({
    platform,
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
    platform,
    filledCount,
    unanswered,
    submitted,
    captchaRequired,
    submitClicked,
  };
}

export { detectPlatformFromUrl } from "./bid-platform";
