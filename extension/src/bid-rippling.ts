import type { BidFormField, BidFillResult } from "./bid-form";
import { AUTOCOMPLETE_OPTIONS_SETTLE_MS } from "./bid-form";
import type { BidJobProfileInfo } from "./bid-api";
import {
  isCustomSelectFilled,
  readCustomSelectOptions,
  setCustomSelectValue,
} from "./bid-custom-select";
import {
  normalizeQuestionKey,
  questionLabelForMatch,
} from "./chatgpt-parse";

/** Rippling bid policy — update here when changing Rippling auto-apply behavior. */
export const RIPPLING_BID_STRATEGY = {
  fillScope: "required_only" as const,
  gptScope: "all_required" as const,
};

function ripplingHasStandardLabel(fieldEl: HTMLElement): boolean {
  return !!fieldEl.querySelector('span[id$="-label"]');
}

function ripplingFieldLabelFromBlock(fieldEl: HTMLElement): string {
  const labelEl = fieldEl.querySelector<HTMLElement>('span[id$="-label"]');
  if (labelEl?.textContent?.trim()) return cleanFieldLabel(labelEl.textContent);
  return "";
}

function ripplingFieldRequiredFromBlock(fieldEl: HTMLElement): boolean {
  const header = fieldEl.querySelector(".css-1w8xq0");
  if (header?.querySelector('span[class*="eun831x2"]') || /[\*✱]/.test(header?.textContent || "")) {
    return true;
  }
  return !!fieldEl.querySelector(
    'input[aria-required="true"], textarea[aria-required="true"], select[aria-required="true"], [role="combobox"][aria-required="true"]'
  );
}

function ripplingSkipFieldBlock(fieldEl: HTMLElement): boolean {
  if (fieldEl.querySelector('[data-testid="externalPlaceId"], [data-testid="input-externalPlaceId"]')) {
    return true;
  }
  if (fieldEl.querySelector('[data-testid="aiOptOut"], [data-testid="input-aiOptOut"]')) {
    return true;
  }
  if (fieldEl.querySelector('[data-testid="phone_number-code"]') && !ripplingFieldLabelFromBlock(fieldEl)) {
    return true;
  }
  const hasControl = fieldEl.querySelector(
    'input:not([type="hidden"]), textarea, select, [role="combobox"], [role="radiogroup"], input[type="file"]'
  );
  return !hasControl;
}

function ripplingRadioOptionsFromGroup(radioGroup: HTMLElement): {
  groupInputs: HTMLElement[];
  options: string[];
} {
  const divRadios = Array.from(radioGroup.querySelectorAll<HTMLElement>('[role="radio"]'));
  const nativeRadios = Array.from(
    radioGroup.querySelectorAll<HTMLInputElement>('input[type="radio"]')
  ).filter((r) => !r.disabled);
  const groupInputs = (divRadios.length >= 2 ? divRadios : nativeRadios) as HTMLElement[];
  const options = groupInputs.map((node) => ripplingRadioOptionLabel(node));
  return { groupInputs, options };
}

function ripplingClickRadio(node: HTMLElement): void {
  if (node.getAttribute("role") === "radio") {
    node.click();
    return;
  }
  const wrapper = node.closest<HTMLElement>('[role="radio"]');
  (wrapper ?? node).click();
}

function ripplingRadioOptionLabel(node: HTMLElement): string {
  const aria = node.getAttribute("aria-label")?.trim();
  if (aria) return aria;
  const dataValue = node.getAttribute("data-value")?.trim();
  if (dataValue && dataValue.length < 40) return dataValue;
  if (node instanceof HTMLInputElement) return optionLabelForRipplingInput(node);
  const text = node.querySelector("p")?.textContent?.trim();
  if (text) return text;
  return (node.textContent || "").replace(/\s+/g, " ").trim() || "Option";
}

function ripplingIsNoiseLabel(text: string): boolean {
  const key = normalizeText(text);
  return (
    key.length < 12 ||
    /^(clear selection|add comment|apply|submit)$/i.test(key) ||
    /^by clicking/i.test(key)
  );
}

function ripplingCustomQuestionLabel(fieldEl: HTMLElement): string {
  const section =
    fieldEl.closest(".marginY--36") ??
    fieldEl.closest('[class*="marginY"]') ??
    fieldEl.parentElement;

  const candidates: string[] = [];

  if (section) {
    for (const p of section.querySelectorAll<HTMLElement>(".paddingX--16 p, p")) {
      const text = cleanFieldLabel(p.textContent || "");
      if (!ripplingIsNoiseLabel(text)) candidates.push(text);
    }
  }

  let prev: Element | null = fieldEl.previousElementSibling;
  for (let i = 0; i < 4 && prev; i++) {
    const p =
      prev.tagName === "P" ? (prev as HTMLElement) : prev.querySelector<HTMLElement>("p");
    const text = cleanFieldLabel(p?.textContent || "");
    if (!ripplingIsNoiseLabel(text)) candidates.push(text);
    prev = prev.previousElementSibling;
  }

  candidates.sort((a, b) => b.length - a.length);
  return candidates[0] || "";
}

function ripplingQuestionLabelFromSection(section: HTMLElement): string {
  const candidates: string[] = [];
  for (const p of section.querySelectorAll<HTMLElement>(".paddingX--16 p, p")) {
    const text = cleanFieldLabel(p.textContent || "");
    if (!ripplingIsNoiseLabel(text)) candidates.push(text);
  }
  candidates.sort((a, b) => b.length - a.length);
  return candidates[0] || "";
}

function ripplingCustomQuestionRequired(fieldEl: HTMLElement): boolean {
  if (ripplingFieldRequiredFromBlock(fieldEl)) return true;
  // Rippling customQuestions (radio, text, select) are application questions — required by default.
  if (fieldEl.querySelector('[data-testid*="customQuestions"]')) return true;
  return true;
}

function ripplingCustomControlTestId(fieldEl: HTMLElement, label: string): string {
  for (const el of fieldEl.querySelectorAll<HTMLElement>("[data-testid]")) {
    const id = el.getAttribute("data-testid") || "";
    if (id.startsWith("input-customQuestions.")) return id.slice("input-".length);
    if (id.startsWith("customQuestions.")) return id;
  }
  return normalizeText(label);
}

function buildRipplingQuestionField(fieldEl: HTMLElement, label: string): BidFormField | null {
  const radioGroup = fieldEl.querySelector<HTMLElement>('[role="radiogroup"]');
  if (radioGroup) {
    const { groupInputs, options } = ripplingRadioOptionsFromGroup(radioGroup);
    if (groupInputs.length >= 2) {
      const testId = radioGroup.getAttribute("data-testid") || radioGroup.id || normalizeText(label);
      return {
        key: `rippling-${testId}`,
        label,
        type: "radio",
        required: ripplingCustomQuestionRequired(fieldEl),
        element: fieldEl,
        input: groupInputs[0] as unknown as HTMLInputElement,
        groupInputs: groupInputs as unknown as HTMLInputElement[],
        options,
        choiceMode: "single",
      };
    }
  }

  const input = ripplingPrimaryInput(fieldEl);
  if (!input) return null;

  const mapped = ripplingFieldTypeFromBlock(fieldEl, input);
  const stubInput =
    input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement || input instanceof HTMLSelectElement
      ? input
      : (document.createElement("input") as HTMLInputElement);
  const testId = ripplingCustomControlTestId(fieldEl, label);

  return {
    key: `rippling-${testId}`,
    label,
    type: mapped.type,
    required: ripplingCustomQuestionRequired(fieldEl),
    element: fieldEl,
    input: stubInput as HTMLInputElement,
    options: mapped.options,
    groupInputs: mapped.groupInputs,
    customSelect: mapped.customSelect,
    choiceMode: mapped.choiceMode,
    ripplingLocation: mapped.ripplingLocation,
    ripplingAsyncListSelect: mapped.ripplingAsyncListSelect,
  };
}

function collectRipplingUnlabeledQuestionFields(seen: Set<string>): BidFormField[] {
  const fields: BidFormField[] = [];
  const root = ripplingApplicationRoot();

  const addField = (fieldEl: HTMLElement, label: string) => {
    const labelKey = normalizeText(label);
    if (!labelKey || seen.has(labelKey)) return;
    if (ripplingHasStandardLabel(fieldEl)) return;
    if (ripplingSkipFieldBlock(fieldEl)) return;

    const field = buildRipplingQuestionField(fieldEl, label);
    if (!field) return;
    seen.add(labelKey);
    fields.push(field);
  };

  root.querySelectorAll<HTMLElement>('form [data-testid="field"]').forEach((fieldEl) => {
    const label = ripplingCustomQuestionLabel(fieldEl);
    if (label) addField(fieldEl, label);
  });

  root.querySelectorAll<HTMLElement>('form [class*="marginY"]').forEach((section) => {
    const label = ripplingQuestionLabelFromSection(section);
    if (!label) return;
    const fieldEl = section.querySelector<HTMLElement>('[data-testid="field"]');
    if (fieldEl) addField(fieldEl, label);
  });

  return fields;
}

function isRipplingResumeField(field: BidFormField): boolean {
  const label = normalizeText(field.label);
  if (label.includes("resume") || label.includes("cv")) return true;
  return !!field.element?.querySelector('input[data-testid="input-resume"]');
}

function isRipplingCoverLetterField(field: BidFormField): boolean {
  const label = normalizeText(field.label);
  if (label.includes("cover letter")) return true;
  return !!field.element?.querySelector('input[data-testid="input-cover_letter"]');
}

function ripplingResumeInput(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>('input[data-testid="input-resume"]');
}

function ripplingListSelectInput(block: HTMLElement): HTMLInputElement | null {
  return block.querySelector<HTMLInputElement>('input[aria-autocomplete="list"]');
}

function ripplingLocationSearchText(location: string): string {
  const trimmed = location.trim();
  return trimmed.split(",")[0]?.trim() || trimmed;
}

async function typeIntoRipplingListInput(input: HTMLInputElement, text: string): Promise<void> {
  input.focus({ preventScroll: true });
  input.click();
  await sleep(80);

  setReactInputValue(input, "");
  input.dispatchEvent(
    new InputEvent("input", { bubbles: true, cancelable: true, inputType: "deleteContentBackward" })
  );
  await sleep(40);

  for (const char of text) {
    const next = `${input.value}${char}`;
    setReactInputValue(input, next);
    input.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: char,
      })
    );
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: char, bubbles: true, cancelable: true })
    );
    input.dispatchEvent(
      new KeyboardEvent("keyup", { key: char, bubbles: true, cancelable: true })
    );
    await sleep(18);
  }
}

function ripplingListOptionElements(block: HTMLElement): HTMLElement[] {
  const listbox =
    block.querySelector<HTMLElement>('[role="listbox"]') ||
    document.querySelector<HTMLElement>('[role="listbox"]');
  if (!listbox) return [];
  return Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]')).filter(
    (el) => !!(el.textContent || "").trim()
  );
}

async function waitForRipplingListOptions(
  block: HTMLElement,
  timeoutMs = 5500
): Promise<HTMLElement[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const options = ripplingListOptionElements(block);
    if (options.length > 0) {
      await sleep(AUTOCOMPLETE_OPTIONS_SETTLE_MS);
      return options;
    }
    await sleep(80);
  }
  return ripplingListOptionElements(block);
}

async function fillRipplingAsyncListSelect(
  block: HTMLElement,
  answer: string,
  isLocation: boolean
): Promise<boolean> {
  const trimmed = answer.trim();
  if (!trimmed) return false;

  const input = ripplingListSelectInput(block);
  if (!input) return false;

  if (isLocation) {
    const placeId = document.querySelector<HTMLInputElement>('[data-testid="input-externalPlaceId"]');
    if (input.value?.trim() && placeId?.value?.trim()) return true;
  }

  const searchText = isLocation ? ripplingLocationSearchText(trimmed) : trimmed;
  input.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(100);
  await typeIntoRipplingListInput(input, searchText);
  await sleep(650);

  let options = await waitForRipplingListOptions(block);
  if (options.length === 0) {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true })
    );
    await sleep(150);
    options = await waitForRipplingListOptions(block, 3500);
  }

  if (options.length === 0) {
    input.blur();
    return false;
  }

  options[0].scrollIntoView({ block: "nearest", behavior: "instant" });
  options[0].click();
  await sleep(200);
  input.blur();

  if (isLocation) {
    const placeId = document.querySelector<HTMLInputElement>('[data-testid="input-externalPlaceId"]');
    return !!input.value?.trim() && !!placeId?.value?.trim();
  }
  return !!input.value?.trim();
}

function stripPhoneCountryCode(phone: string): string {
  let value = phone.trim();
  value = value.replace(/^\+\s*1(?:[-.\s(]|$)/, "");
  value = value.replace(/^\+1/, "");
  const digits = value.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) {
    const local = digits.slice(1);
    return `${local.slice(0, 3)}-${local.slice(3, 6)}-${local.slice(6)}`;
  }
  if (digits.length === 10) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  return value.replace(/^\+\s*\d+\s*/, "").trim();
}

function isRipplingPhoneBlock(block: HTMLElement): boolean {
  return !!block.querySelector('input[data-testid="input-phone_number"]');
}

function ripplingPhoneNumberInput(block: HTMLElement): HTMLInputElement | null {
  return block.querySelector<HTMLInputElement>('input[data-testid="input-phone_number"]');
}

function ripplingPhoneCountryCodeBlock(block: HTMLElement): HTMLElement | null {
  return block.querySelector<HTMLElement>('[data-testid="phone_number-code"]');
}

async function ensureRipplingPhoneCountryCode(block: HTMLElement): Promise<boolean> {
  const codeBlock = ripplingPhoneCountryCodeBlock(block);
  if (!codeBlock) return true;

  const combobox = codeBlock.querySelector<HTMLInputElement>(
    'input[role="combobox"][aria-autocomplete="list"]'
  );
  if (!combobox) return true;

  const current = combobox.value?.trim() || "";
  if (/\+\s*1/.test(current) && /US/i.test(current)) return true;

  if (await fillRipplingAsyncListSelect(codeBlock, "+1", false)) return true;
  if (await setCustomSelectValue(codeBlock, "+1 US")) return true;

  const updated = combobox.value?.trim() || "";
  return /\+\s*1/.test(updated);
}

async function fillRipplingPhoneField(block: HTMLElement, answer: string): Promise<boolean> {
  const national = stripPhoneCountryCode(answer);
  if (!national) return false;

  await ensureRipplingPhoneCountryCode(block);

  const phoneInput = ripplingPhoneNumberInput(block);
  if (!phoneInput) return false;

  phoneInput.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(80);
  setReactInputValue(phoneInput, national);
  await sleep(100);
  return !!phoneInput.value?.trim();
}

function ripplingBlockAsyncListInput(block: HTMLElement): HTMLInputElement | null {
  if (isRipplingPhoneBlock(block)) return null;
  return block.querySelector<HTMLInputElement>(
    'input[role="combobox"][aria-autocomplete="list"], input[aria-autocomplete="list"]'
  );
}

function ripplingFieldIsLocation(block: HTMLElement, label: string): boolean {
  const key = normalizeText(label);
  return (
    !!block.querySelector('[data-testid="location"]') ||
    key.includes("location") ||
    key.includes("city") ||
    key.includes("address")
  );
}

function shouldUseRipplingAsyncListFill(field: BidFormField, block: HTMLElement): boolean {
  return !!(field.ripplingAsyncListSelect || ripplingBlockAsyncListInput(block));
}

function ripplingPrimaryInput(block: HTMLElement): HTMLElement | null {
  const resume = block.querySelector<HTMLInputElement>('input[data-testid="input-resume"]');
  if (resume) return resume;
  const cover = block.querySelector<HTMLInputElement>('input[data-testid="input-cover_letter"]');
  if (cover) return cover;
  const phone = block.querySelector<HTMLInputElement>('input[data-testid="input-phone_number"]');
  if (phone) return phone;
  const textarea = block.querySelector<HTMLTextAreaElement>(
    'textarea[data-testid*="customQuestions"], textarea:not([type="hidden"])'
  );
  if (textarea) return textarea;
  const customText = block.querySelector<HTMLInputElement>(
    'input[data-testid*="customQuestions"]:not([type="hidden"]):not([type="file"]):not([type="radio"]):not([type="checkbox"])'
  );
  if (customText) return customText;
  const named = block.querySelector<HTMLInputElement>(
    'input[data-testid^="input-"]:not([type="hidden"]):not([type="file"]):not([type="radio"]):not([type="checkbox"])'
  );
  if (named) return named;
  const location = block.querySelector<HTMLInputElement>(
    '[data-testid="location"] input:not([type="hidden"])'
  );
  if (location) return location;
  const radioGroup = block.querySelector<HTMLElement>('[role="radiogroup"]');
  if (radioGroup) return radioGroup;
  const file = block.querySelector<HTMLInputElement>('input[type="file"]');
  if (file) return file;
  const combobox = block.querySelector<HTMLElement>('[role="combobox"]');
  if (combobox) return combobox;
  return block.querySelector("textarea, select");
}

function ripplingFieldTypeFromBlock(block: HTMLElement, input: HTMLElement | null): {
  type: BidFormField["type"];
  customSelect?: boolean;
  choiceMode?: BidFormField["choiceMode"];
  groupInputs?: HTMLInputElement[];
  options?: string[];
  ripplingLocation?: boolean;
  ripplingAsyncListSelect?: boolean;
} {
  if (block.querySelector('input[data-testid="input-resume"], input[data-testid="input-cover_letter"]')) {
    return { type: "file" };
  }
  if (isRipplingPhoneBlock(block)) {
    return { type: "text" };
  }
  const asyncListInput = ripplingBlockAsyncListInput(block);
  if (asyncListInput) {
    const label = ripplingFieldLabelFromBlock(block);
    return {
      type: "select",
      ripplingAsyncListSelect: true,
      ripplingLocation: ripplingFieldIsLocation(block, label),
      choiceMode: "dropdown",
    };
  }
  const radioGroup = block.querySelector<HTMLElement>('[role="radiogroup"]');
  if (radioGroup) {
    const { groupInputs, options } = ripplingRadioOptionsFromGroup(radioGroup);
    return {
      type: "radio",
      choiceMode: "single",
      groupInputs: groupInputs as unknown as HTMLInputElement[],
      options,
    };
  }
  if (
    input?.getAttribute("role") === "combobox" ||
    (block.querySelector('[data-testid="select-controller"]') && !isRipplingPhoneBlock(block))
  ) {
    return { type: "select", customSelect: true, choiceMode: "dropdown" };
  }
  if (input instanceof HTMLTextAreaElement) return { type: "textarea" };
  return { type: "text" };
}

function ripplingFieldKeyFromBlock(block: HTMLElement, label: string): string {
  const testContainer = block.querySelector<HTMLElement>("[data-testid]");
  const testId = testContainer?.getAttribute("data-testid");
  if (testId && !["field", "select-controller", "screen-reader-only"].includes(testId)) {
    return `rippling-${testId}`;
  }
  return `rippling-${normalizeText(label)}`;
}

function collectRipplingFormFieldsFromDom(): BidFormField[] {
  const root = ripplingApplicationRoot();
  const fields: BidFormField[] = [];
  const seen = new Set<string>();

  root.querySelectorAll<HTMLElement>('form [data-testid="field"]').forEach((fieldEl) => {
    if (ripplingSkipFieldBlock(fieldEl)) return;

    const label = ripplingFieldLabelFromBlock(fieldEl);
    if (!label) return;
    const labelKey = normalizeText(label);
    if (seen.has(labelKey)) return;
    seen.add(labelKey);

    const input = ripplingPrimaryInput(fieldEl);
    if (!input) return;

    const mapped = ripplingFieldTypeFromBlock(fieldEl, input);
    const stubInput =
      input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement || input instanceof HTMLSelectElement
        ? input
        : (document.createElement("input") as HTMLInputElement);

    fields.push({
      key: ripplingFieldKeyFromBlock(fieldEl, label),
      label,
      type: mapped.type,
      required: ripplingFieldRequiredFromBlock(fieldEl),
      element: fieldEl,
      input: stubInput as HTMLInputElement,
      options: mapped.options,
      groupInputs: mapped.groupInputs,
      customSelect: mapped.customSelect,
      choiceMode: mapped.choiceMode,
      ripplingLocation: mapped.ripplingLocation,
      ripplingAsyncListSelect: mapped.ripplingAsyncListSelect,
    });
  });

  for (const field of collectRipplingUnlabeledQuestionFields(seen)) {
    fields.push(field);
  }

  return fields;
}

export function filterRipplingScanFields(fields: BidFormField[]): BidFormField[] {
  return fields.filter((field) => {
    if (isRipplingCoverLetterField(field)) return false;
    if (field.type === "file") return false;
    return field.required;
  });
}

type RipplingApiQuestion = {
  oid?: string;
  fieldType?: string;
  title?: string;
  required?: boolean;
  options?: Array<{ label?: string; value?: string; title?: string }>;
};

type RipplingApplicationData = {
  basicQuestions?: RipplingApiQuestion[];
  customQuestions?: Record<string, RipplingApiQuestion>;
  additionalQuestions?: Record<string, RipplingApiQuestion>;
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

function ripplingApplicationRoot(): HTMLElement {
  return document.querySelector("main") ?? document.body;
}

export function ripplingApplyUrl(url: string): string {
  try {
    const u = new URL(url);
    if (!/rippling\.com/i.test(u.hostname)) return url;
    if (/\/apply\/?$/i.test(u.pathname)) return url;
    const jobMatch = u.pathname.match(/^(.*\/jobs\/[^/]+)/i);
    if (!jobMatch) return url;
    u.pathname = `${jobMatch[1]}/apply`;
    return u.href;
  } catch {
    return url;
  }
}

function parseRipplingApplicationData(): RipplingApplicationData | null {
  try {
    const script = document.getElementById("__NEXT_DATA__");
    if (!script?.textContent) return null;
    const data = JSON.parse(script.textContent) as {
      props?: { pageProps?: { apiData?: { jobPost?: { activeJobApplication?: RipplingApplicationData } } } };
    };
    return data.props?.pageProps?.apiData?.jobPost?.activeJobApplication ?? null;
  } catch {
    return null;
  }
}

function ripplingApiQuestions(data: RipplingApplicationData | null): RipplingApiQuestion[] {
  if (!data) return [];
  const out: RipplingApiQuestion[] = [...(data.basicQuestions ?? [])];
  for (const q of Object.values(data.customQuestions ?? {})) out.push(q);
  for (const q of Object.values(data.additionalQuestions ?? {})) out.push(q);
  return out;
}

function mapRipplingFieldType(fieldType?: string): {
  type: BidFormField["type"];
  customSelect?: boolean;
  choiceMode?: BidFormField["choiceMode"];
} {
  switch ((fieldType || "").toUpperCase()) {
    case "FILE":
      return { type: "file" };
    case "LONG_ANSWER":
      return { type: "textarea" };
    case "SINGLE_SELECT":
    case "DROPDOWN":
    case "SELECT":
      return { type: "select", customSelect: true, choiceMode: "dropdown" };
    case "MULTI_SELECT":
      return { type: "checkbox", choiceMode: "multi" };
    case "YES_NO":
    case "BOOLEAN":
      return { type: "radio", choiceMode: "single" };
    default:
      return { type: "text" };
  }
}

function ripplingOptionsFromQuestion(question: RipplingApiQuestion): string[] | undefined {
  const fromApi = (question.options ?? [])
    .map((o) => (o.label || o.title || o.value || "").trim())
    .filter(Boolean);
  if (fromApi.length) return fromApi;
  return undefined;
}

function ripplingFieldKey(question: RipplingApiQuestion, index: number): string {
  if (question.oid) return `rippling-${question.oid}`;
  return `rippling-${index}-${normalizeText(question.title || "field")}`;
}

function findRipplingFieldBlock(labelText: string): HTMLElement | null {
  const target = normalizeText(cleanFieldLabel(labelText));
  if (!target) return null;
  const root = ripplingApplicationRoot();

  for (const fieldEl of root.querySelectorAll<HTMLElement>('form [data-testid="field"]')) {
    const label = ripplingFieldLabelFromBlock(fieldEl) || ripplingCustomQuestionLabel(fieldEl);
    const text = normalizeText(label);
    if (text === target || text.startsWith(`${target} `) || target.startsWith(`${text} `)) {
      return fieldEl;
    }
  }

  for (const el of root.querySelectorAll<HTMLElement>("label, h3, h4, h5, p, span, div")) {
    const raw = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (!raw || raw.length > 220) continue;
    const text = normalizeText(cleanFieldLabel(raw));
    if (text !== target && !text.startsWith(`${target} `)) continue;

    let node: HTMLElement | null = el;
    for (let depth = 0; depth < 8 && node; depth++) {
      if (
        node.querySelector(
          'input:not([type="hidden"]), textarea, select, [role="combobox"], [role="radiogroup"], input[type="file"]'
        )
      ) {
        return node;
      }
      node = node.parentElement;
    }
  }
  return null;
}

function ripplingInputForQuestion(question: RipplingApiQuestion): HTMLElement | null {
  const title = question.title || "";
  if (question.oid) {
    const byId = document.getElementById(question.oid);
    if (byId) return byId;
    const byName = document.querySelector<HTMLElement>(
      `[name="${CSS.escape(question.oid)}"], [data-testid="${CSS.escape(question.oid)}"]`
    );
    if (byName) return byName;
  }

  const block = findRipplingFieldBlock(title);
  if (!block) return null;
  return ripplingPrimaryInput(block);
}

function optionLabelForRipplingInput(input: HTMLInputElement): string {
  const labelId = input.getAttribute("aria-labelledby")?.split(/\s+/)[0];
  if (labelId) {
    const el = document.getElementById(labelId);
    const text = el?.textContent?.trim();
    if (text) return text;
  }
  if (input.id) {
    const label = document.querySelector<HTMLLabelElement>(`label[for="${CSS.escape(input.id)}"]`);
    if (label?.textContent?.trim()) return label.textContent.trim();
  }
  return input.value || input.getAttribute("aria-label") || "Option";
}

function collectRipplingSmsField(): BidFormField | null {
  const radioGroup = ripplingApplicationRoot().querySelector<HTMLElement>(
    '[data-testid="sms_opt_in"][role="radiogroup"]'
  );
  if (!radioGroup) return null;

  const fieldEl =
    (radioGroup.closest('[data-testid="field"]') as HTMLElement | null) ?? radioGroup.parentElement;
  if (!fieldEl) return null;

  let label = "SMS text message consent";
  const container = fieldEl.closest(".paddingX--16") ?? fieldEl.parentElement;
  const consentParagraph = container?.querySelector("p");
  if (consentParagraph?.textContent?.trim()) {
    label = cleanFieldLabel(consentParagraph.textContent.slice(0, 160));
  }

  const radios = ripplingRadioOptionsFromGroup(radioGroup).groupInputs;
  if (radios.length < 2) return null;

  return {
    key: "rippling-sms_opt_in",
    label,
    type: "radio",
    required: ripplingFieldRequiredFromBlock(fieldEl),
    element: fieldEl,
    input: radios[0] as unknown as HTMLInputElement,
    groupInputs: radios as unknown as HTMLInputElement[],
    options: ripplingRadioOptionsFromGroup(radioGroup).options,
    choiceMode: "single",
  };
}

function questionToRipplingField(question: RipplingApiQuestion, index: number): BidFormField | null {
  const label = cleanFieldLabel(question.title || "");
  if (!label) return null;

  const block = findRipplingFieldBlock(label);
  const input = ripplingInputForQuestion(question);
  const element = block ?? input ?? document.createElement("input");
  const stubInput = input ?? (document.createElement("input") as HTMLInputElement);

  if (!input && question.oid) stubInput.id = question.oid;

  const domRequired = block ? ripplingFieldRequiredFromBlock(block) : false;
  const domMapped = block ? ripplingFieldTypeFromBlock(block, input) : null;
  const apiMapped = mapRipplingFieldType(question.fieldType);

  return {
    key: ripplingFieldKey(question, index),
    label,
    type: domMapped?.type ?? apiMapped.type,
    required: domRequired || question.required === true,
    element: element as HTMLElement,
    input: stubInput as HTMLInputElement,
    options: domMapped?.options ?? ripplingOptionsFromQuestion(question),
    groupInputs: domMapped?.groupInputs,
    customSelect: domMapped ? !!domMapped.customSelect : !!apiMapped.customSelect,
    choiceMode: domMapped?.choiceMode ?? apiMapped.choiceMode,
    ripplingLocation: domMapped?.ripplingLocation,
    ripplingAsyncListSelect: !!domMapped?.ripplingAsyncListSelect,
  };
}

export async function waitForRipplingApplicationReady(timeoutMs = 20000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const root = ripplingApplicationRoot();
    const hasFile = !!root.querySelector('input[type="file"]');
    const hasText = !!root.querySelector(
      'input:not([type="hidden"]), textarea, [role="combobox"], [role="radiogroup"]'
    );
    const apiCount = ripplingApiQuestions(parseRipplingApplicationData()).length;
    if (hasFile && hasText) return true;
    if (apiCount > 0 && (hasText || hasFile)) return true;
    if (/\/apply/i.test(location.pathname) && (hasText || hasFile)) return true;
    await sleep(400);
  }
  return !!ripplingApplicationRoot().querySelector(
    'input[type="file"], [role="combobox"], [role="radiogroup"], input'
  );
}

async function scrollRipplingFormForScan(): Promise<void> {
  const form = ripplingApplicationRoot().querySelector("form");
  if (!form) return;
  const maxScroll = Math.max(document.body.scrollHeight, form.scrollHeight);
  for (let step = 0; step <= 4; step++) {
    window.scrollTo({ top: (maxScroll * step) / 4, behavior: "instant" });
    await sleep(350);
  }
  window.scrollTo({ top: 0, behavior: "instant" });
  await sleep(300);
}

export async function prepareRipplingApplyPage(): Promise<{
  ok: boolean;
  steps: number;
  error?: string;
}> {
  await sleep(1200);

  if (/\/apply\/?$/i.test(location.pathname)) {
    const ready = await waitForRipplingApplicationReady();
    return ready
      ? { ok: true, steps: 0 }
      : { ok: false, steps: 0, error: "Rippling application form did not finish loading." };
  }

  const applyBtn = document.querySelector<HTMLElement>('[data-testid="Apply now"]');
  if (applyBtn) {
    applyBtn.scrollIntoView({ block: "center", behavior: "instant" });
    applyBtn.click();
    await sleep(2800);
    if (await waitForRipplingApplicationReady()) return { ok: true, steps: 1 };
  }

  const applyUrl = ripplingApplyUrl(location.href);
  if (applyUrl !== location.href) {
    window.location.assign(applyUrl);
    await sleep(3500);
    if (await waitForRipplingApplicationReady()) return { ok: true, steps: 1 };
  }

  if (await waitForRipplingApplicationReady(5000)) return { ok: true, steps: 1 };

  return {
    ok: false,
    steps: 1,
    error: "Could not open Rippling application form. Try opening the /apply URL manually.",
  };
}

export function collectRipplingFormFields(): BidFormField[] {
  const fields = collectRipplingFormFieldsFromDom();
  const knownLabels = new Set(fields.map((field) => normalizeText(field.label)));

  const sms = collectRipplingSmsField();
  if (sms && !knownLabels.has(normalizeText(sms.label))) {
    fields.push(sms);
    knownLabels.add(normalizeText(sms.label));
  }

  const api = parseRipplingApplicationData();
  ripplingApiQuestions(api).forEach((question, index) => {
    const label = cleanFieldLabel(question.title || "");
    const labelKey = normalizeText(label);
    if (!labelKey || knownLabels.has(labelKey)) return;
    const field = questionToRipplingField(question, index);
    if (!field) return;
    fields.push(field);
    knownLabels.add(labelKey);
  });

  const byKey = new Map<string, BidFormField>();
  for (const field of fields) {
    const existing = byKey.get(field.key);
    if (!existing || (field.options?.length ?? 0) > (existing.options?.length ?? 0)) {
      byKey.set(field.key, field);
    }
  }
  return Array.from(byKey.values());
}

type RipplingScanSnapshot = {
  key: string;
  label: string;
  type?: string;
  options?: string[];
  choiceMode?: BidFormField["choiceMode"];
};

function mergeRipplingScanSnapshot(
  fields: BidFormField[],
  scanFields?: RipplingScanSnapshot[]
): BidFormField[] {
  if (!scanFields?.length) return fields;
  const byKey = new Map(scanFields.map((entry) => [entry.key, entry]));

  for (const field of fields) {
    const snap = byKey.get(field.key);
    if (!snap) continue;

    if (snap.type === "radio") {
      field.type = "radio";
      field.customSelect = false;
      field.choiceMode = snap.choiceMode ?? field.choiceMode ?? "single";
    } else if (snap.type === "select") {
      field.type = "select";
      if (!field.ripplingAsyncListSelect) field.customSelect = true;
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

export async function collectRipplingFormFieldsAsync(options?: {
  skipOptionDiscovery?: boolean;
  skipScroll?: boolean;
}): Promise<BidFormField[]> {
  await waitForRipplingApplicationReady();
  if (!options?.skipScroll) {
    await scrollRipplingFormForScan();
  }
  const fields = collectRipplingFormFields();
  for (const field of fields) {
    const block = findRipplingFieldBlock(field.label) ?? field.element;
    if (block) field.element = block;

    if (field.type === "radio") {
      const radioGroup = block?.querySelector<HTMLElement>('[role="radiogroup"]');
      if (radioGroup) {
        const { groupInputs, options } = ripplingRadioOptionsFromGroup(radioGroup);
        if (options.length) field.options = options;
        if (groupInputs.length) field.groupInputs = groupInputs as unknown as HTMLInputElement[];
      }
      continue;
    }

    if (field.ripplingAsyncListSelect) {
      field.options = undefined;
      continue;
    }

    if (!field.customSelect || !field.element) continue;
    if (options?.skipOptionDiscovery && field.options?.length) continue;
    const clicked = await readCustomSelectOptions(block);
    if (clicked.length) field.options = clicked;
    await sleep(250);
  }
  return fields;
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

function ripplingAnswerForField(field: BidFormField, answers: Record<string, string>): string {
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

function ripplingAnswerValue(
  field: BidFormField,
  answers: Record<string, string>,
  profile: BidJobProfileInfo
): string {
  const fromAnswers = ripplingAnswerForField(field, answers);
  if (fromAnswers) {
    if (normalizeText(field.label).includes("phone")) return stripPhoneCountryCode(fromAnswers);
    return fromAnswers;
  }
  return profileValueForLabel(field.label, profile) || "";
}

async function uploadRipplingFile(input: HTMLInputElement, pdfBytes: ArrayBuffer): Promise<void> {
  const file = new File([pdfBytes], "resume.pdf", { type: "application/pdf" });
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function ripplingLiveRadioInputs(field: BidFormField): HTMLElement[] {
  const block = findRipplingFieldBlock(field.label) ?? field.element;
  const radioGroup = block.querySelector<HTMLElement>('[role="radiogroup"]');
  if (!radioGroup) return (field.groupInputs ?? []) as HTMLElement[];
  return ripplingRadioOptionsFromGroup(radioGroup).groupInputs;
}

function setRipplingRadioFromAnswer(
  groupInputs: HTMLInputElement[] | HTMLElement[],
  answer: string
): boolean {
  const target = normalizeText(answer);
  const nodes = groupInputs as HTMLElement[];

  for (const input of nodes) {
    const label = normalizeText(ripplingRadioOptionLabel(input));
    if (label === target) {
      ripplingClickRadio(input);
      return true;
    }
  }

  for (const input of nodes) {
    const label = normalizeText(ripplingRadioOptionLabel(input));
    if (label === target || label.includes(target) || target.includes(label)) {
      ripplingClickRadio(input);
      return true;
    }
  }
  if (/strong\s*yes/i.test(answer)) {
    for (const input of groupInputs) {
      const label = normalizeText(ripplingRadioOptionLabel(input as HTMLElement));
      if (label.includes("strong yes") || label === "yes") {
        ripplingClickRadio(input as HTMLElement);
        return true;
      }
    }
  }
  if (/strong\s*no/i.test(answer)) {
    for (const input of groupInputs) {
      const label = normalizeText(ripplingRadioOptionLabel(input as HTMLElement));
      if (label.includes("strong no") || label === "no") {
        ripplingClickRadio(input as HTMLElement);
        return true;
      }
    }
  }
  if (/^yes/i.test(answer)) {
    for (const input of groupInputs) {
      const label = normalizeText(ripplingRadioOptionLabel(input as HTMLElement));
      if (label.startsWith("yes") && !label.includes("strong no")) {
        ripplingClickRadio(input as HTMLElement);
        return true;
      }
    }
  }
  if (/^no/i.test(answer)) {
    for (const input of groupInputs) {
      const label = normalizeText(ripplingRadioOptionLabel(input as HTMLElement));
      if (label.startsWith("no") && !label.includes("strong yes")) {
        ripplingClickRadio(input as HTMLElement);
        return true;
      }
    }
  }
  return false;
}

function resolveRipplingInput(field: BidFormField): HTMLElement {
  const block = findRipplingFieldBlock(field.label) ?? field.element;
  const primary = ripplingPrimaryInput(block);
  if (primary) return primary;
  const live = ripplingInputForQuestion({
    oid: field.key.replace(/^rippling-/, ""),
    title: field.label,
    fieldType: field.type === "file" ? "FILE" : undefined,
  });
  return live ?? field.input;
}

function isRipplingFieldFilled(field: BidFormField): boolean {
  if (field.type === "file" && isRipplingResumeField(field)) {
    const input = ripplingResumeInput();
    if (input?.files?.length) return true;
    const resumeLabel = document.querySelector('[data-testid="resume"]');
    return /uploaded successfully|1 file selected/i.test(resumeLabel?.textContent || "");
  }
  if (field.type === "file") return false;

  const block = findRipplingFieldBlock(field.label) ?? field.element;
  if (field.type === "radio" && field.groupInputs?.length) {
    if (field.groupInputs.some((input) => input instanceof HTMLInputElement && input.checked)) {
      return true;
    }
    const radioGroup = block.querySelector('[role="radiogroup"]');
    if (radioGroup?.querySelector('[role="radio"][aria-checked="true"]')) return true;
    return false;
  }
  if (field.ripplingAsyncListSelect || ripplingBlockAsyncListInput(block)) {
    const input = ripplingListSelectInput(block);
    if (!input?.value?.trim()) return false;
    const isLocation = !!field.ripplingLocation || ripplingFieldIsLocation(block, field.label);
    if (isLocation) {
      const placeId = document.querySelector<HTMLInputElement>('[data-testid="input-externalPlaceId"]');
      return !!placeId?.value?.trim();
    }
    return true;
  }
  if (field.ripplingLocation) {
    const input = ripplingListSelectInput(block);
    const placeId = document.querySelector<HTMLInputElement>('[data-testid="input-externalPlaceId"]');
    return !!input?.value?.trim() && !!placeId?.value?.trim();
  }
  if (isRipplingPhoneBlock(block)) {
    return !!ripplingPhoneNumberInput(block)?.value?.trim();
  }
  if (field.customSelect) return isCustomSelectFilled(block);
  const input = resolveRipplingInput(field);
  if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
    return !!input.value?.trim();
  }
  return false;
}

function findRipplingSubmitButton(): HTMLElement | null {
  for (const btn of document.querySelectorAll<HTMLElement>("button")) {
    const text = (btn.textContent || "").replace(/\s+/g, " ").trim();
    if (text === "Apply" && btn.getAttribute("data-testid") !== "Apply now") return btn;
  }
  return document.querySelector<HTMLElement>('[data-testid="Apply"]');
}

function isRipplingApplicationSubmitted(): boolean {
  const body = document.body.innerText || "";
  return /application (has been )?submitted|thanks for applying|thank you for applying/i.test(body);
}

async function submitRipplingApplication(): Promise<{
  submitted: boolean;
  submitClicked?: boolean;
}> {
  if (isRipplingApplicationSubmitted()) return { submitted: true };
  const submitBtn = findRipplingSubmitButton();
  if (!submitBtn) return { submitted: false };
  submitBtn.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(200);
  submitBtn.click();
  await sleep(800);
  return { submitted: isRipplingApplicationSubmitted() || true, submitClicked: true };
}

async function retryRipplingAnswerFields(
  fields: BidFormField[],
  answers: Record<string, string>,
  profileInfo: BidJobProfileInfo
): Promise<number> {
  let filledCount = 0;
  for (const field of fields) {
    if (field.type === "file" || !field.required) continue;
    const block = findRipplingFieldBlock(field.label) ?? field.element;
    const value = ripplingAnswerValue(field, answers, profileInfo);
    if (!value || isRipplingFieldFilled(field)) continue;

    if (field.type === "radio" && field.groupInputs?.length) {
      if (setRipplingRadioFromAnswer(ripplingLiveRadioInputs(field), value)) filledCount++;
      continue;
    }
    if (shouldUseRipplingAsyncListFill(field, block)) {
      if (
        await fillRipplingAsyncListSelect(
          block,
          value,
          !!field.ripplingLocation || ripplingFieldIsLocation(block, field.label)
        )
      ) {
        filledCount++;
      }
      continue;
    }
    if (isRipplingPhoneBlock(block)) {
      if (await fillRipplingPhoneField(block, value)) filledCount++;
      continue;
    }
    if (field.customSelect) {
      if (await setCustomSelectValue(block, value)) filledCount++;
      continue;
    }
    const input = resolveRipplingInput(field);
    if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
      setReactInputValue(input, value);
      if (isRipplingFieldFilled(field)) filledCount++;
    }
  }
  return filledCount;
}

export async function fillRipplingBidForm(params: {
  profileInfo: BidJobProfileInfo;
  answers: Record<string, string>;
  pdfBytes?: ArrayBuffer | null;
  pdfFilename?: string | null;
  autoSubmit?: boolean;
  skipNavigate?: boolean;
  fillMode?: "all" | "profile" | "answers";
  scanFields?: RipplingScanSnapshot[];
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
    const prep = await prepareRipplingApplyPage();
    if (!prep.ok) {
      return {
        ok: false,
        platform: "rippling",
        filledCount: 0,
        unanswered: [],
        submitted: false,
        error: prep.error || "Could not reach Rippling application form",
      };
    }
  } else {
    await sleep(1500);
    await waitForRipplingApplicationReady();
  }

  if (fillMode === "profile") {
    let filledCount = 0;
    if (pdfBytes && pdfFilename) {
      const fileInput = ripplingResumeInput();
      if (fileInput && !fileInput.files?.length) {
        await uploadRipplingFile(fileInput, pdfBytes);
      }
      if (fileInput?.files?.length) filledCount++;
    }
    return {
      ok: true,
      platform: "rippling",
      filledCount,
      unanswered: [],
      submitted: false,
    };
  }

  const useScanSnapshot = fillMode === "answers" && !!scanFields?.length;
  let fields = await collectRipplingFormFieldsAsync({
    skipOptionDiscovery: useScanSnapshot,
    skipScroll: useScanSnapshot,
  });
  if (useScanSnapshot) {
    fields = mergeRipplingScanSnapshot(fields, scanFields);
  }
  if (fields.length === 0) {
    return {
      ok: false,
      platform: "rippling",
      filledCount: 0,
      unanswered: [],
      submitted: false,
      error: "No Rippling application fields found on this page.",
    };
  }

  let filledCount = 0;
  const unanswered: BidFillResult["unanswered"] = [];

  for (const field of fields) {
    const block = findRipplingFieldBlock(field.label) ?? field.element;

    if (field.type === "file") continue;
    if (!field.required) continue;

    const value = ripplingAnswerValue(field, answers, profileInfo);
    if (!value) {
      if (field.required) unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
      continue;
    }

    if (field.type === "radio" && field.groupInputs?.length) {
      const liveRadios = ripplingLiveRadioInputs(field);
      if (setRipplingRadioFromAnswer(liveRadios, value)) filledCount++;
      else unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
      continue;
    }

    if (shouldUseRipplingAsyncListFill(field, block)) {
      if (
        await fillRipplingAsyncListSelect(
          block,
          value,
          !!field.ripplingLocation || ripplingFieldIsLocation(block, field.label)
        )
      ) {
        filledCount++;
      } else {
        unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
      }
      continue;
    }

    if (isRipplingPhoneBlock(block)) {
      if (await fillRipplingPhoneField(block, value)) filledCount++;
      else unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
      continue;
    }

    if (field.customSelect) {
      if (await setCustomSelectValue(block, value)) filledCount++;
      else unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
      continue;
    }

    const input = resolveRipplingInput(field);
    if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
      setReactInputValue(input, value);
      if (isRipplingFieldFilled(field)) filledCount++;
      else if (field.required) unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
    }
  }

  if (fillMode === "answers") {
    await sleep(400);
    filledCount += await retryRipplingAnswerFields(fields, answers, profileInfo);
  }

  let submitted = false;
  let submitClicked = false;
  if (autoSubmit && unanswered.length === 0) {
    await sleep(1500);
    const result = await submitRipplingApplication();
    submitted = result.submitted;
    submitClicked = result.submitClicked === true;
  }

  return {
    ok: true,
    platform: "rippling",
    filledCount,
    unanswered,
    submitted,
    submitClicked,
  };
}
