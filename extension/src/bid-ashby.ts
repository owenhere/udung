import type { BidFormField, BidFillResult } from "./bid-form";
import type { BidJobProfileInfo } from "./bid-api";
import {
  findCustomSelectControl,
  isCustomSelectFilled,
  readCustomSelectOptions,
  setCustomSelectValue,
} from "./bid-custom-select";
import { prepareBidPage } from "./bid-navigate";
import { normalizeQuestionKey } from "./chatgpt-parse";

/** Ashby bid policy — update here when changing Ashby auto-apply behavior. */
export const ASHBY_BID_STRATEGY = {
  fillScope: "required_only" as const,
  gptScope: "all_required" as const,
};

export function ashbyShouldSendToGpt(field: { type: string; required?: boolean }): boolean {
  return field.type !== "file" && field.required === true;
}

/** Only required fields (+ resume file) go to scan/GPT. */
export function filterAshbyScanFields(fields: BidFormField[]): BidFormField[] {
  return fields.filter((field) => field.required || field.type === "file");
}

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

interface AshbyFieldMeta {
  title: string;
  type: string;
  isRequired: boolean;
  options: string[];
  path: string;
}

declare global {
  interface Window {
    __appData?: {
      posting?: {
        applicationForm?: {
          fieldEntries?: Array<{
            isRequired?: boolean;
            field?: {
              title?: string;
              type?: string;
              path?: string;
              selectableValues?: Array<{ label?: string; value?: string }>;
            };
          }>;
        };
      };
    };
  }
}

export function getAshbyFieldMetaMap(): Map<string, AshbyFieldMeta> {
  const map = new Map<string, AshbyFieldMeta>();
  const entries = window.__appData?.posting?.applicationForm?.fieldEntries ?? [];
  for (const entry of entries) {
    const field = entry.field;
    const title = field?.title?.trim();
    if (!title) continue;
    const options =
      field?.selectableValues?.map((o) => (o.label || o.value || "").trim()).filter(Boolean) ?? [];
    const meta: AshbyFieldMeta = {
      title,
      type: field?.type ?? "String",
      isRequired: entry.isRequired === true,
      options,
      path: field?.path ?? title,
    };
    map.set(normalizeText(title), meta);
    if (field?.path) map.set(field.path, meta);
  }
  return map;
}

function ashbyLabelFromBlock(block: HTMLElement): string {
  const titleEl =
    block.querySelector(".ashby-application-form-question-title") ||
    block.querySelector("label[class*='question-title']") ||
    block.querySelector("label[class*='_label_']") ||
    block.querySelector("label");
  return cleanFieldLabel((titleEl?.textContent || "").trim());
}

export function findAshbyFieldEntryBlock(el: HTMLElement): HTMLElement {
  return (el.closest("[data-field-entry-id]") as HTMLElement | null) ?? el;
}

export function getAshbyFieldBlocksForFill(field: {
  label: string;
  ashbyFieldPath?: string;
  element?: HTMLElement;
}): HTMLElement[] {
  if (field.ashbyFieldPath) {
    const escaped = field.ashbyFieldPath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const byPath = document.querySelector<HTMLElement>(`[data-field-path="${escaped}"]`);
    if (byPath) return [findAshbyFieldEntryBlock(byPath)];
  }
  if (field.element?.isConnected) {
    return [findAshbyFieldEntryBlock(field.element)];
  }
  const target = normalizeText(field.label);
  return Array.from(document.querySelectorAll<HTMLElement>("[data-field-entry-id]")).filter(
    (block) => normalizeText(ashbyLabelFromBlock(block)) === target
  );
}

function isAshbyBlockRequired(block: HTMLElement, meta?: AshbyFieldMeta): boolean {
  const titleEl = block.querySelector(
    ".ashby-application-form-question-title, label[class*='question-title'], label[class*='_label_']"
  );
  // Ashby marks required questions with _required_ on the label (e.g. _required_f7cvd_91).
  if (titleEl?.className && /_required_/i.test(titleEl.className)) return true;
  if (titleEl?.textContent && /[\*✱]/.test(titleEl.textContent)) return true;

  const input = block.querySelector(
    'input:not([type="hidden"]):not([type="submit"]), textarea, select'
  );
  if (
    input instanceof HTMLInputElement ||
    input instanceof HTMLTextAreaElement ||
    input instanceof HTMLSelectElement
  ) {
    if (input.required || input.getAttribute("aria-required") === "true") return true;
  }

  if (meta?.isRequired === true) return true;
  return false;
}

/** Ashby Yes/No uses visible Yes/No buttons inside a _yesno_ container. */
export function isAshbyYesNoField(block: HTMLElement, meta?: AshbyFieldMeta): boolean {
  const yesno = block.querySelector('[class*="_yesno_"]');
  if (yesno) {
    const labels = ashbyBooleanOptionsFromElement(block).map((o) => normalizeText(o));
    return labels.includes("yes") && labels.includes("no");
  }
  if (meta?.type === "Boolean") {
    const labels = ashbyBooleanOptionsFromElement(block).map((o) => normalizeText(o));
    return labels.includes("yes") && labels.includes("no");
  }
  return false;
}


export function ashbyBooleanOptionsFromElement(block: HTMLElement): string[] {
  const yesno = block.querySelector('[class*="_yesno_"]');
  if (!yesno) return [];
  const texts: string[] = [];
  yesno.querySelectorAll<HTMLButtonElement>("button[class*='_option'], button").forEach((btn) => {
    const t = cleanFieldLabel((btn.textContent || "").trim());
    if (t && t.length < 24) texts.push(t);
  });
  return texts.length >= 2 ? texts : [];
}

function optionLabelForInput(input: HTMLInputElement): string {
  if (input.id) {
    const byFor = document.querySelector<HTMLLabelElement>(`label[for="${CSS.escape(input.id)}"]`);
    if (byFor?.textContent?.trim()) return cleanFieldLabel(byFor.textContent);
  }
  const optionRow = input.closest('[class*="_option"]');
  const rowLabel = optionRow?.querySelector("label");
  if (rowLabel?.textContent?.trim()) return cleanFieldLabel(rowLabel.textContent);
  const label = input.closest("label")?.textContent?.trim();
  if (label) return cleanFieldLabel(label);
  const sibling = input.nextElementSibling?.textContent?.trim();
  if (sibling) return cleanFieldLabel(sibling);
  return cleanFieldLabel(input.value || "Option");
}

function getAshbyMeta(
  block: HTMLElement,
  label: string,
  metaMap: Map<string, AshbyFieldMeta>
): AshbyFieldMeta | undefined {
  const path = block.getAttribute("data-field-path");
  if (path && metaMap.has(path)) return metaMap.get(path);
  return metaMap.get(normalizeText(label));
}

function isAshbyPlainTextMeta(meta?: AshbyFieldMeta): boolean {
  if (!meta) return false;
  return ["String", "Email", "Phone", "Number", "Url", "SocialProfile"].includes(meta.type);
}

function findAshbyTextInput(block: HTMLElement): HTMLInputElement | null {
  for (const input of block.querySelectorAll<HTMLInputElement>("input")) {
    const type = (input.type || "text").toLowerCase();
    if (["hidden", "file", "radio", "checkbox", "submit", "button"].includes(type)) continue;
    return input;
  }
  return null;
}

function ashbyInputMaxLength(
  input: HTMLInputElement | HTMLTextAreaElement | null | undefined
): number | undefined {
  if (!input) return undefined;
  const raw = input.getAttribute("maxlength");
  if (!raw) return undefined;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function isAshbyValueSelect(block: HTMLElement, meta?: AshbyFieldMeta): boolean {
  if (meta?.type === "Location") return false;
  if (meta?.type === "ValueSelect" || meta?.type === "MultiValueSelect") return true;
  return !!findCustomSelectControl(block);
}

export function collectAshbyFields(): BidFormField[] {
  const fields: BidFormField[] = [];
  const metaMap = getAshbyFieldMetaMap();
  const seenInputs = new Set<HTMLElement>();

  const blocks = document.querySelectorAll<HTMLElement>("[data-field-entry-id]");

  blocks.forEach((block, index) => {
    const label = ashbyLabelFromBlock(block);
    if (!label) return;

    const meta = getAshbyMeta(block, label, metaMap);
    const required = isAshbyBlockRequired(block, meta);
    const fieldPath = block.getAttribute("data-field-path") ?? undefined;
    const key = fieldPath ? `ashby-${fieldPath}` : `ashby-${index}-${normalizeText(label)}`;

    const fileInput = block.querySelector<HTMLInputElement>('input[type="file"]');
    if (fileInput && !seenInputs.has(fileInput)) {
      seenInputs.add(fileInput);
      fields.push({
        key,
        label,
        type: "file",
        required,
        element: block,
        input: fileInput,
      });
      return;
    }

    // Yes/No buttons must be detected before hidden radio/checkbox inputs in the same block.
    if (isAshbyYesNoField(block, meta)) {
      const hiddenInput =
        block.querySelector<HTMLInputElement>('input[type="checkbox"]') ||
        block.querySelector<HTMLInputElement>('input[type="radio"]');
      if (hiddenInput) seenInputs.add(hiddenInput);
      const options = ashbyBooleanOptionsFromElement(block);
      fields.push({
        key,
        label,
        type: "radio",
        required,
        element: block,
        input: hiddenInput ?? document.createElement("input"),
        options: options.length >= 2 ? options : ["Yes", "No"],
        choiceMode: "single",
        ashbyBoolean: true,
        ashbyFieldPath: fieldPath,
      });
      return;
    }

    const radios = Array.from(block.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    if (radios.length > 0) {
      radios.forEach((r) => seenInputs.add(r));
      const domOptions = radios.map((r) => optionLabelForInput(r)).filter((o) => o && !/^option$/i.test(o));
      const options =
        domOptions.length >= 2
          ? domOptions
          : meta?.options?.length
            ? meta.options
            : domOptions;
      fields.push({
        key,
        label,
        type: "radio",
        required,
        element: block,
        input: radios[0],
        options: options.length ? options : radios.map((r) => optionLabelForInput(r)),
        groupInputs: radios,
        choiceMode: "single",
      });
      return;
    }

    const checkboxes = Array.from(
      block.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    ).filter((cb) => cb.name);
    if (checkboxes.length > 1) {
      checkboxes.forEach((cb) => seenInputs.add(cb));
      fields.push({
        key,
        label,
        type: "checkbox",
        required,
        element: block,
        input: checkboxes[0],
        options: checkboxes.map((cb) => optionLabelForInput(cb)),
        groupInputs: checkboxes,
        choiceMode: "multi",
      });
      return;
    }

    const textarea = block.querySelector<HTMLTextAreaElement>("textarea");
    if ((meta?.type === "LongText" || textarea) && textarea && !seenInputs.has(textarea)) {
      seenInputs.add(textarea);
      fields.push({
        key,
        label,
        type: "textarea",
        required,
        element: block,
        input: textarea,
        maxLength: ashbyInputMaxLength(textarea),
      });
      return;
    }

    const textInput = findAshbyTextInput(block);
    if (
      textInput &&
      !seenInputs.has(textInput) &&
      (isAshbyPlainTextMeta(meta) ||
        meta?.type === "Location" ||
        !isAshbyValueSelect(block, meta))
    ) {
      seenInputs.add(textInput);
      const isLocation = meta?.type === "Location" || /location/i.test(label);
      fields.push({
        key,
        label,
        type: "text",
        required,
        element: block,
        input: textInput,
        ashbyLocation: isLocation,
        maxLength: ashbyInputMaxLength(textInput),
      });
      return;
    }

    if (isAshbyValueSelect(block, meta)) {
      const hidden = block.querySelector<HTMLInputElement>('input[type="hidden"]');
      fields.push({
        key,
        label,
        type: "select",
        required,
        element: block,
        input: hidden ?? document.createElement("input"),
        customSelect: true,
        options: meta?.options,
        choiceMode: meta?.type === "MultiValueSelect" ? "multi" : "dropdown",
      });
      return;
    }

    const nativeSelect = block.querySelector<HTMLSelectElement>("select");
    if (nativeSelect && !seenInputs.has(nativeSelect)) {
      seenInputs.add(nativeSelect);
      const options = Array.from(nativeSelect.options)
        .map((o) => (o.textContent || o.value).trim())
        .filter((t) => t && !/^(select|choose)/i.test(t));
      fields.push({
        key,
        label,
        type: "select",
        required,
        element: block,
        input: nativeSelect,
        options,
        choiceMode: "dropdown",
      });
      return;
    }

    if (textInput && !seenInputs.has(textInput)) {
      seenInputs.add(textInput);
      fields.push({
        key,
        label,
        type: "text",
        required,
        element: block,
        input: textInput,
        maxLength: ashbyInputMaxLength(textInput),
      });
    }
  });

  if (fields.length === 0) {
    return collectAshbyFieldsFallback(metaMap);
  }

  return fields;
}

/** Fallback when Ashby CSS classes differ — still use __appData for required/options hints. */
function collectAshbyFieldsFallback(metaMap: Map<string, AshbyFieldMeta>): BidFormField[] {
  const fields: BidFormField[] = [];
  const form = document.querySelector("form");
  if (!form) return fields;

  form.querySelectorAll<HTMLLabelElement>("label").forEach((labelEl, index) => {
    const raw = (labelEl.textContent || "").trim();
    const label = cleanFieldLabel(raw);
    if (!label || label.length < 2) return;

    const block = labelEl.closest("[data-field-entry-id], .ashby-application-form-field-entry") || labelEl;
    const meta = getAshbyMeta(block as HTMLElement, label, metaMap);
    const input =
      labelEl.querySelector<HTMLInputElement>("input, textarea, select") ||
      (labelEl.htmlFor ? document.getElementById(labelEl.htmlFor) : null);
    if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement || input instanceof HTMLSelectElement)) {
      return;
    }

    const required = isAshbyBlockRequired(block as HTMLElement, meta);
    const type =
      input instanceof HTMLSelectElement
        ? "select"
        : input instanceof HTMLTextAreaElement
          ? "textarea"
          : input.type === "file"
            ? "file"
            : "text";

    fields.push({
      key: `ashby-fb-${index}-${normalizeText(label)}`,
      label,
      type,
      required,
      element: block as HTMLElement,
      input,
      maxLength:
        input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement
          ? ashbyInputMaxLength(input)
          : undefined,
    });
  });

  return fields;
}

export function findAshbySubmitButton(): HTMLButtonElement | null {
  const direct =
    document.querySelector<HTMLButtonElement>("button.ashby-application-form-submit-button") ||
    document.querySelector<HTMLButtonElement>("[class*='application-form-submit-button']");
  if (direct) return direct;

  for (const btn of document.querySelectorAll<HTMLButtonElement>("button")) {
    const text = (btn.textContent || "").trim();
    if (/^submit application$/i.test(text) || /^submit$/i.test(text)) return btn;
  }
  return null;
}

export function setAshbyBooleanFromAnswer(block: HTMLElement, answer: string): boolean {
  const entry = findAshbyFieldEntryBlock(block);
  const yesno = entry.querySelector('[class*="_yesno_"]');
  if (!yesno) return false;

  const target = normalizeText(answer);
  const wantYes = /\byes\b|true/.test(target);
  const wantNo = /\bno\b|false/.test(target);
  if (!wantYes && !wantNo) {
    const exact = ashbyBooleanOptionsFromElement(entry).map((o) => normalizeText(o));
    if (!exact.includes(target)) return false;
  }

  const buttons = Array.from(
    yesno.querySelectorAll<HTMLButtonElement>("button[class*='_option'], button")
  ).filter((btn) => {
    const t = normalizeText(btn.textContent || "");
    return t === "yes" || t === "no";
  });

  for (const btn of buttons) {
    const t = normalizeText(btn.textContent || "");
    const matches =
      target === t ||
      (wantYes && t === "yes") ||
      (wantNo && t === "no");
    if (!matches) continue;

    if (btn.className.includes("_active") || btn.getAttribute("aria-pressed") === "true") {
      return true;
    }

    entry.scrollIntoView({ block: "nearest" });
    btn.scrollIntoView({ block: "nearest" });
    btn.focus();
    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    btn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    btn.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true }));
    btn.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
    btn.click();

    const hidden = entry.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (hidden) {
      hidden.dispatchEvent(new Event("input", { bubbles: true }));
      hidden.dispatchEvent(new Event("change", { bubbles: true }));
    }

    return (
      btn.className.includes("_active") ||
      btn.getAttribute("aria-pressed") === "true" ||
      !!yesno.querySelector("button[class*='_active']")
    );
  }
  return false;
}

export function isAshbyBooleanFilled(block: HTMLElement): boolean {
  const entry = findAshbyFieldEntryBlock(block);
  const yesno = entry.querySelector('[class*="_yesno_"]');
  if (!yesno) return false;
  return !!yesno.querySelector("button[class*='_active'], button[aria-pressed='true']");
}

export async function setAshbyLocationValue(block: HTMLElement, value: string): Promise<boolean> {
  const input =
    block.querySelector<HTMLInputElement>('input[role="combobox"]') ||
    block.querySelector<HTMLInputElement>('input[type="text"]') ||
    block.querySelector<HTMLInputElement>("input:not([type='hidden']):not([type='file'])");
  if (!input || !value.trim()) return false;

  input.focus();
  const nativeSetter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value"
  )?.set;
  if (nativeSetter) {
    nativeSetter.call(input, value);
  } else {
    input.value = value;
  }
  input.dispatchEvent(
    new InputEvent("input", { bubbles: true, cancelable: true, inputType: "insertText", data: value })
  );
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await sleep(700);

  const option =
    block.querySelector<HTMLElement>('[role="option"]') ||
    block.querySelector<HTMLElement>('[class*="dropdown"] [class*="option"]') ||
    document.querySelector<HTMLElement>('[role="listbox"] [role="option"]');

  if (option) {
    option.click();
    await sleep(200);
    return true;
  }

  input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  await sleep(200);
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  return !!input.value.trim();
}

export function isAshbyApplicationPage(): boolean {
  return /jobs\.ashbyhq\.com/i.test(location.href) && /\/application/i.test(location.pathname);
}

function ashbyOptionLabel(input: HTMLInputElement): string {
  const alt = input.closest("label")?.querySelector(".application-answer-alternative");
  if (alt?.textContent?.trim()) return cleanFieldLabel(alt.textContent);
  return input.labels?.[0]?.textContent?.trim() || input.value || "Option";
}

function isGroupRequired(
  inputs: HTMLInputElement[],
  block: HTMLElement | null,
  questionLabel: string
): boolean {
  if (inputs.some((i) => i.required || i.getAttribute("aria-required") === "true")) return true;
  if (/[\*✱]/.test(questionLabel)) return true;
  if (!block) return false;
  if (block.querySelector('[aria-required="true"], input[required], select[required], textarea[required]')) {
    return true;
  }
  const title = block.querySelector("[class*='question-title'], .application-label");
  if (title?.textContent && /[\*✱]/.test(title.textContent)) return true;
  return false;
}

function resolveChoiceGroupLabel(
  field: BidFormField,
  inputs: HTMLInputElement[],
  options: string[]
): string {
  const block = inputs[0]?.closest(".application-question, .field, [data-field-entry-id]") as HTMLElement | null;
  const fromBlock = cleanFieldLabel(
    block?.querySelector(".application-label, [class*='question-title'], legend")?.textContent?.trim() || ""
  );
  const candidates = [fromBlock, field.label].filter(Boolean);
  for (const candidate of candidates) {
    const cleaned = cleanFieldLabel(candidate);
    if (cleaned.length > 3 && !options.some((o) => normalizeText(o) === normalizeText(cleaned))) {
      return cleaned;
    }
  }
  return fromBlock || field.label || options[0] || "Question";
}

/** Merge Ashby radio/checkbox groups after field collection. */
export function consolidateAshbyFields(fields: BidFormField[]): BidFormField[] {
  const result: BidFormField[] = [];
  const radioByName = new Map<string, BidFormField & { groupInputs: HTMLInputElement[] }>();
  const checkboxByName = new Map<string, BidFormField & { groupInputs: HTMLInputElement[] }>();

  for (const field of fields) {
    if (field.type === "radio" && field.ashbyBoolean) {
      if (!field.options?.length || field.options.every((o) => /^option$/i.test(o.trim()))) {
        const fromDom = field.element ? ashbyBooleanOptionsFromElement(field.element) : [];
        field.options = fromDom.length >= 2 ? fromDom : ["Yes", "No"];
      }
      field.choiceMode = "single";
      result.push(field);
      continue;
    }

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
    const options = inputs.map((input) => ashbyOptionLabel(input));
    const block = inputs[0]?.closest(".application-question, .field, [data-field-entry-id]") as HTMLElement | null;
    field.label = resolveChoiceGroupLabel(field, inputs, options);
    field.options = options;
    field.groupInputs = inputs;
    field.input = inputs[0];
    field.element = block ?? field.element;
    field.type = "radio";
    field.choiceMode = "single";
    field.required =
      field.required || isGroupRequired(inputs, block, field.label) || inputs.some((i) => i.required);
    field.key = field.ashbyFieldPath ? `ashby-${field.ashbyFieldPath}` : `radio-${normalizeText(field.label)}-${name}`;
    result.push(field);
  }

  for (const [name, field] of checkboxByName) {
    const inputs = field.groupInputs;
    if (inputs.length <= 1) {
      result.push(field);
      continue;
    }
    const options = inputs.map((input) => ashbyOptionLabel(input));
    const block = inputs[0]?.closest(".application-question, .field, [data-field-entry-id]") as HTMLElement | null;
    field.label = resolveChoiceGroupLabel(field, inputs, options);
    field.options = options;
    field.groupInputs = inputs;
    field.input = inputs[0];
    field.element = block ?? field.element;
    field.choiceMode = "multi";
    field.required =
      field.required || isGroupRequired(inputs, block, field.label) || inputs.some((i) => i.required);
    field.key = `checkbox-${normalizeText(field.label)}-${name}`;
    result.push(field);
  }

  return result;
}

export function collectAshbyFormFields(): BidFormField[] {
  const fields = attachAshbyFieldPaths(consolidateAshbyFields(collectAshbyFields()));
  return fields;
}

function attachAshbyFieldPaths(fields: BidFormField[]): BidFormField[] {
  for (const field of fields) {
    if (field.ashbyFieldPath) continue;
    const path =
      field.element?.getAttribute("data-field-path") ||
      field.element
        ?.closest("[data-field-entry-id]")
        ?.getAttribute("data-field-path");
    if (path) field.ashbyFieldPath = path;
  }
  return fields;
}

export async function collectAshbyFormFieldsAsync(): Promise<BidFormField[]> {
  await sleep(2000);
  const fields = collectAshbyFormFields();
  for (const field of fields) {
    if (field.customSelect && field.element) {
      field.options = await readCustomSelectOptions(field.element);
    }
  }
  return fields;
}

function stripPromptDecorations(label: string): string {
  return label
    .replace(/\s*\[[^\]]*\]\s*/g, " ")
    .replace(/\s*\(preferred:\s*[^)]*\)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function ashbyAnswerForField(field: BidFormField, answers: Record<string, string>): string {
  const coreLabel = stripPromptDecorations(field.label);
  const labelKey = normalizeText(field.label);
  const normalizedKey = normalizeQuestionKey(coreLabel);
  const variants = [
    field.key,
    field.ashbyFieldPath ? `ashby-${field.ashbyFieldPath}` : "",
    normalizedKey,
    normalizeQuestionKey(field.label),
    labelKey,
    field.label.toLowerCase(),
    coreLabel.toLowerCase(),
  ];
  for (const key of variants) {
    if (key && answers[key]) return answers[key];
  }
  for (const [k, v] of Object.entries(answers)) {
    if (!v?.trim()) continue;
    const kn = normalizeQuestionKey(stripPromptDecorations(k));
    if (kn === normalizedKey || kn.includes(normalizedKey) || normalizedKey.includes(kn)) {
      return v;
    }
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

function findAshbyFieldBlock(field: BidFormField): HTMLElement | null {
  if (field.ashbyFieldPath) {
    const byPath = document.querySelector<HTMLElement>(
      `[data-field-path="${CSS.escape(field.ashbyFieldPath)}"]`
    );
    if (byPath) return byPath;
  }
  if (field.element?.isConnected) return field.element;
  return null;
}

/** Re-query live input from the field block (Ashby re-renders after resume upload). */
function resolveAshbyControl(
  field: BidFormField
): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null {
  const block = findAshbyFieldBlock(field);
  if (block) {
    if (field.type === "textarea") {
      const ta = block.querySelector<HTMLTextAreaElement>("textarea");
      if (ta) return ta;
    }
    if (field.type === "select" && !field.customSelect) {
      const sel = block.querySelector<HTMLSelectElement>("select");
      if (sel) return sel;
    }
    const text = findAshbyTextInput(block);
    if (text) return text;
    const ta = block.querySelector<HTMLTextAreaElement>("textarea");
    if (ta) return ta;
    const sel = block.querySelector<HTMLSelectElement>("select");
    if (sel) return sel;
  }
  const input = field.input;
  if (
    input instanceof HTMLInputElement ||
    input instanceof HTMLTextAreaElement ||
    input instanceof HTMLSelectElement
  ) {
    return input.isConnected ? input : null;
  }
  return null;
}

function resolveAshbyRadioInputs(field: BidFormField): HTMLInputElement[] {
  const block = findAshbyFieldBlock(field);
  if (block) {
    const radios = Array.from(block.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    if (radios.length > 0) return radios;
  }
  if (field.groupInputs?.length) {
    return field.groupInputs.filter((r) => r.isConnected);
  }
  return field.input instanceof HTMLInputElement ? [field.input] : [];
}

function truncateAshbyValue(value: string, maxLength?: number): string {
  if (!maxLength || maxLength <= 0 || value.length <= maxLength) return value;
  return value.slice(0, maxLength);
}

function setAshbyInputValue(
  input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
  maxLength?: number
): void {
  const text = truncateAshbyValue(
    value,
    maxLength ??
      (input instanceof HTMLSelectElement ? undefined : ashbyInputMaxLength(input))
  );
  input.focus();
  if (!(input instanceof HTMLSelectElement)) {
    input.click();
  }
  if (input instanceof HTMLSelectElement) {
    for (const opt of input.options) {
      const label = (opt.textContent || "").trim();
      if (opt.value === text || label === text || normalizeText(label) === normalizeText(text)) {
        input.value = opt.value;
        input.dispatchEvent(new Event("change", { bubbles: true }));
        input.blur();
        return;
      }
    }
    input.blur();
    return;
  }
  const prototype =
    input instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (nativeSetter) nativeSetter.call(input, text);
  else input.value = text;
  input.dispatchEvent(
    new InputEvent("input", { bubbles: true, cancelable: true, inputType: "insertText", data: text })
  );
  input.dispatchEvent(new Event("change", { bubbles: true }));
  input.blur();
}

async function uploadAshbyResume(input: HTMLInputElement, pdfBytes: ArrayBuffer): Promise<void> {
  const file = new File([pdfBytes], "resume.pdf", { type: "application/pdf" });
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function isDeclineIntent(answer: string): boolean {
  return /decline|do not wish|don't wish|prefer not|choose not|wish to answer|wish to self/i.test(answer);
}

function findDeclineRadioOption(groupInputs: HTMLInputElement[]): HTMLInputElement | null {
  for (const input of groupInputs) {
    const label = ashbyOptionLabel(input);
    if (/decline|do not wish|don't wish|prefer not|choose not|wish to answer|wish to self/i.test(label)) {
      return input;
    }
  }
  return null;
}

function findVeteranNoRadioOption(groupInputs: HTMLInputElement[]): HTMLInputElement | null {
  for (const input of groupInputs) {
    const label = ashbyOptionLabel(input);
    if (/not a (protected )?veteran/i.test(label) && !/identify as one/i.test(label)) return input;
    if (/^no$/i.test(label.trim())) return input;
  }
  return null;
}

function setAshbyRadioFromAnswer(
  groupInputs: HTMLInputElement[],
  answer: string,
  questionLabel?: string,
  element?: HTMLElement
): boolean {
  const target = normalizeText(answer);
  if (!target) return false;

  const trySelect = (input: HTMLInputElement): boolean => {
    input.scrollIntoView({ block: "nearest" });
    const labelEl =
      input.closest("label") ??
      input.closest('[class*="_option"]')?.querySelector("label");
    if (labelEl instanceof HTMLElement) labelEl.click();
    else input.click();
    return true;
  };

  for (const input of groupInputs) {
    const label = normalizeText(ashbyOptionLabel(input));
    const value = normalizeText(input.value);
    if (label === target || value === target) return trySelect(input);
  }
  for (const input of groupInputs) {
    const label = normalizeText(ashbyOptionLabel(input));
    if (label.includes(target) || target.includes(label)) return trySelect(input);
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
  if (element && setAshbyBooleanFromAnswer(element, answer)) return true;
  return false;
}

function setAshbyCheckboxGroupFromAnswer(groupInputs: HTMLInputElement[], answer: string): boolean {
  const parts = answer.split(/[,;|]/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  let clicked = 0;
  for (const part of parts) {
    for (const input of groupInputs) {
      const label = normalizeText(ashbyOptionLabel(input));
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

function setAshbyCheckboxFromAnswer(input: HTMLInputElement, answer: string, options?: string[]): boolean {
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

function profileValueForLabel(label: string, profile: BidJobProfileInfo): string | null {
  const key = normalizeText(label);
  if (key.includes("full name") || key === "name") return profile.name;
  if (key.includes("first name")) return profile.name.split(" ")[0] ?? profile.name;
  if (key.includes("last name")) return profile.name.split(" ").slice(1).join(" ") || profile.name;
  if (key.includes("email")) return profile.email;
  if (key.includes("phone")) return profile.phone;
  if (key.includes("linkedin")) return profile.linkedin;
  if (/location|city|where are you located/i.test(key) && !/relocation|relocate|hybrid|remote work/i.test(key)) {
    return profile.location;
  }
  if (key.includes("current title") || key.includes("job title")) return profile.title;
  return null;
}

function isAshbyFieldFilled(field: BidFormField): boolean {
  if (field.type === "radio" && field.ashbyBoolean && field.element) {
    return isAshbyBooleanFilled(field.element);
  }
  if (field.type === "radio") {
    const radios = resolveAshbyRadioInputs(field);
    if (radios.length) return radios.some((r) => r.checked);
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
  if (field.ashbyLocation) {
    const control = resolveAshbyControl(field);
    if (control instanceof HTMLInputElement) return !!control.value?.trim();
  }
  if (field.type === "select" && field.input instanceof HTMLSelectElement) {
    const sel = (resolveAshbyControl(field) as HTMLSelectElement | null) ?? field.input;
    const val = sel.value?.trim();
    if (!val) return false;
    const firstOpt = sel.options[0];
    if (firstOpt && (firstOpt.value === "" || /select|choose|pick/i.test(firstOpt.textContent || ""))) {
      return sel.selectedIndex > 0;
    }
    return true;
  }
  const control = resolveAshbyControl(field);
  if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) {
    return !!control.value?.trim();
  }
  return false;
}

function pushAshbyUnanswered(
  unanswered: BidFillResult["unanswered"],
  field: BidFormField,
  seen: Set<string>
): void {
  if (seen.has(field.key)) return;
  seen.add(field.key);
  unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
}

function isAshbyApplicationSubmitted(): boolean {
  const body = document.body.innerText || "";
  if (/application (has been )?submitted|thanks for applying|thank you for applying/i.test(body)) {
    return true;
  }
  return /thank|success|confirm/i.test(location.href);
}

async function submitAshbyApplication(): Promise<{ submitted: boolean; submitClicked?: boolean }> {
  if (isAshbyApplicationSubmitted()) return { submitted: true };

  const submitBtn =
    findAshbySubmitButton() ||
    document.querySelector<HTMLButtonElement>("button[type='submit']") ||
    document.querySelector<HTMLInputElement>("input[type='submit']");
  if (!submitBtn) return { submitted: false };

  submitBtn.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(200);
  submitBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  submitBtn.click();
  await sleep(500);
  return { submitted: isAshbyApplicationSubmitted() || true, submitClicked: true };
}

/** Ashby-only scan + fill — all Ashby auto-apply logic lives in this file. */
export async function fillAshbyBidForm(params: {
  profileInfo: BidJobProfileInfo;
  answers: Record<string, string>;
  pdfBytes?: ArrayBuffer | null;
  pdfFilename?: string | null;
  autoSubmit?: boolean;
  skipNavigate?: boolean;
  fillMode?: "all" | "profile" | "answers";
}): Promise<BidFillResult> {
  const { profileInfo, answers, pdfBytes, pdfFilename, autoSubmit, skipNavigate, fillMode = "all" } = params;

  if (!skipNavigate) {
    const prep = await prepareBidPage("ashby");
    if (!prep.ok) {
      return {
        ok: false,
        platform: "ashby",
        filledCount: 0,
        unanswered: [],
        submitted: false,
        error: prep.error || "Could not reach application form",
      };
    }
  } else {
    await sleep(1500);
  }

  const fields = await collectAshbyFormFieldsAsync();
  if (fields.length === 0) {
    return {
      ok: false,
      platform: "ashby",
      filledCount: 0,
      unanswered: [],
      submitted: false,
      error: "No application form fields found on this page.",
    };
  }

  let filledCount = 0;
  const unanswered: BidFillResult["unanswered"] = [];
  const unansweredKeys = new Set<string>();

  for (const field of fields) {
    const fromAnswers = ashbyAnswerForField(field, answers);

    if (fillMode === "profile") {
      if (field.type === "file" && pdfBytes && pdfFilename && field.input instanceof HTMLInputElement) {
        await uploadAshbyResume(field.input, pdfBytes);
        filledCount++;
        continue;
      }
      const profileVal = profileValueForLabel(field.label, profileInfo);
      if (field.ashbyLocation && profileVal && field.element) {
        if (await setAshbyLocationValue(field.element, profileVal)) filledCount++;
      }
      continue;
    }

    if (fillMode !== "answers") continue;
    if (field.type === "file") continue;
    if (!field.required && !fromAnswers) continue;

    if (field.type === "radio" && field.ashbyBoolean && field.element) {
      const blocks = getAshbyFieldBlocksForFill(field);
      let filled = false;
      if (fromAnswers && blocks.length > 0) {
        filled = blocks.every((block) => setAshbyBooleanFromAnswer(block, fromAnswers));
      }
      if (filled) filledCount++;
      else if (field.required || fromAnswers) pushAshbyUnanswered(unanswered, field, unansweredKeys);
      continue;
    }

    if (field.type === "radio" && field.groupInputs?.length) {
      const radios = resolveAshbyRadioInputs(field);
      let filled = false;
      if (fromAnswers && radios.length > 0) {
        filled = setAshbyRadioFromAnswer(radios, fromAnswers, field.label, field.element);
      }
      if (filled) filledCount++;
      else if (field.required || fromAnswers) pushAshbyUnanswered(unanswered, field, unansweredKeys);
      continue;
    }

    if (field.type === "checkbox" && field.input instanceof HTMLInputElement) {
      if (field.groupInputs && field.groupInputs.length > 1 && field.choiceMode === "multi") {
        if (fromAnswers && setAshbyCheckboxGroupFromAnswer(field.groupInputs, fromAnswers)) filledCount++;
        else if (field.required || fromAnswers) pushAshbyUnanswered(unanswered, field, unansweredKeys);
      } else if (fromAnswers && setAshbyCheckboxFromAnswer(field.input, fromAnswers, field.options)) {
        filledCount++;
      } else if (field.required || fromAnswers) {
        pushAshbyUnanswered(unanswered, field, unansweredKeys);
      }
      continue;
    }

    if (field.type === "select" && !field.customSelect) {
      const control = resolveAshbyControl(field);
      if (control instanceof HTMLSelectElement && fromAnswers) {
        setAshbyInputValue(control, fromAnswers);
        field.input = control;
      }
      if (isAshbyFieldFilled(field)) filledCount++;
      else if (field.required || fromAnswers) pushAshbyUnanswered(unanswered, field, unansweredKeys);
      continue;
    }

    if (field.customSelect && field.element) {
      const block = findAshbyFieldBlock(field) ?? field.element;
      if (fromAnswers && (await setCustomSelectValue(block, fromAnswers))) filledCount++;
      else if (field.required || fromAnswers) pushAshbyUnanswered(unanswered, field, unansweredKeys);
      continue;
    }

    if (field.ashbyLocation && fromAnswers) {
      const block = findAshbyFieldBlock(field) ?? field.element;
      if (block && (await setAshbyLocationValue(block, fromAnswers))) filledCount++;
      else if (field.required || fromAnswers) pushAshbyUnanswered(unanswered, field, unansweredKeys);
      continue;
    }

    const value = fromAnswers || profileValueForLabel(field.label, profileInfo);
    if (!value) {
      if (field.required) pushAshbyUnanswered(unanswered, field, unansweredKeys);
      continue;
    }

    const control = resolveAshbyControl(field);
    if (!control) {
      if (field.required) pushAshbyUnanswered(unanswered, field, unansweredKeys);
      continue;
    }
    setAshbyInputValue(control, value, field.maxLength);
    field.input = control;
    if (isAshbyFieldFilled(field)) filledCount++;
    else if (field.required || fromAnswers) pushAshbyUnanswered(unanswered, field, unansweredKeys);
  }

  if (fillMode === "answers") {
    await sleep(400);
    for (const field of fields) {
      if (field.type === "file" || !field.required) continue;
      const hasAnswer =
        !!ashbyAnswerForField(field, answers) || !!profileValueForLabel(field.label, profileInfo);
      if (!hasAnswer) continue;
      if (!isAshbyFieldFilled(field)) {
        pushAshbyUnanswered(unanswered, field, unansweredKeys);
      }
    }
  }

  let submitted = false;
  let submitClicked = false;
  if (autoSubmit && unanswered.length === 0 && fillMode !== "profile") {
    await sleep(3000);
    const result = await submitAshbyApplication();
    submitted = result.submitted;
    submitClicked = result.submitClicked === true;
  }

  return {
    ok: true,
    platform: "ashby",
    filledCount,
    unanswered,
    submitted,
    submitClicked,
  };
}
