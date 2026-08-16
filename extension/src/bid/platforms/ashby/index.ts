import { AUTOCOMPLETE_OPTIONS_SETTLE_MS, type BidFillResult, type BidFormField } from "../../shared/types";
import type { BidJobProfileInfo } from "../../shared/api";
import {
  findCustomSelectControl,
  isCustomSelectFilled,
  readCustomSelectOptions,
  setCustomSelectValue,
} from "../../shared/custom-select";
import { coerceNumericFieldAnswer, inferCountryFromLocation, mapFreeformAnswerToChoiceOptions } from "../../../answer-bank-classify";
import {
  COVER_LETTER_DOCX_FILENAME,
  COVER_LETTER_DOCX_MIME,
  isCoverLetterFileFieldLabel,
} from "../../../cover-letter-docx";
import { prepareBidPage } from "../../shared/navigate";
import { findBidSubmitButton, maybeAutoSubmitBidApplication } from "../../shared/submit";

import { filterGptScanFields, GPT_ONLY_BID_STRATEGY, type BidPlatformStrategy } from "../../shared/gpt-policy";

/** Ashby — GPT + fill only required application fields (skip optional diversity / EEOC surveys). */
export const ASHBY_BID_STRATEGY: BidPlatformStrategy = {
  ...GPT_ONLY_BID_STRATEGY,
  fillScope: "required_only",
};

/** Resume file path — uploaded in profile pass, not sent to GPT. */
export const ASHBY_RESUME_FIELD_PATH = "_systemfield_resume";

export function ashbyFieldPathFromKey(keyOrPath: string): string {
  return keyOrPath.replace(/^ashby-/, "").trim();
}

export function isAshbyResumeFieldPath(keyOrPath: string): boolean {
  return ashbyFieldPathFromKey(keyOrPath) === ASHBY_RESUME_FIELD_PATH;
}

export function isAshbyCoverLetterField(field: {
  type: string;
  label: string;
  key?: string;
  ashbyFieldPath?: string;
}): boolean {
  if (field.type !== "file") return false;
  if (isAshbyResumeFieldPath(field.ashbyFieldPath || field.key || "")) return false;
  return isCoverLetterFileFieldLabel(field.label);
}

/** Optional diversity survey / EEOC self-ID — never send to GPT; if required, auto-decline. */
export function isAshbyDemographicSelfIdField(field: {
  label: string;
  key?: string;
  ashbyFieldPath?: string;
  element?: HTMLElement | null;
}): boolean {
  const path = ashbyFieldPathFromKey(field.ashbyFieldPath || field.key || "").toLowerCase();
  if (/_systemfield_eeoc_|eeoc_gender|eeoc_race|eeoc_veteran|eeoc_disability/.test(path)) {
    return true;
  }
  if (field.element?.closest(".ashby-survey-form-container, [class*='survey-form']")) {
    return true;
  }
  const key = normalizeText(field.label);
  if (!key) return false;
  if (/diversity survey|equal employment opportunity|self-identification of veteran/i.test(key)) {
    return true;
  }
  return (
    /^(gender|race|ethnicity|veteran status|disability status|disability)\b/.test(key) ||
    key.includes("gender identity") ||
    key.includes("sexual orientation") ||
    key.includes("identify as transgender") ||
    key.includes("current age") ||
    (key.includes("ethnicity") && key.includes("identify")) ||
    (key.includes("communities") && key.includes("belong")) ||
    (key.includes("veteran") && !key.includes("military experience for the role")) ||
    (key.includes("disability") && !key.includes("accommodate"))
  );
}

export function filterAshbyScanFields(fields: BidFormField[]): BidFormField[] {
  // Required application questions only — skip optional LinkedIn / portfolio / diversity / EEOC.
  return filterGptScanFields(fields)
    .filter((field) => field.required === true)
    .filter((field) => !isAshbyDemographicSelfIdField(field));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Delay between keystrokes when typing into Ashby text fields (mimics manual entry). */
const ASHBY_CHAR_TYPE_MS = 16;
/** Pause after each field so React state can settle before the next field. */
const ASHBY_FIELD_SETTLE_MS = 300;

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
    const byPath = document.querySelector<HTMLElement>(
      `[data-field-path="${CSS.escape(field.ashbyFieldPath)}"]`
    );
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

/** Ashby Yes/No uses visible Yes/No buttons inside a _yesno_ container (or plain buttons in the field entry). */
function findAshbyYesNoRoot(block: HTMLElement): HTMLElement | null {
  const entry = findAshbyFieldEntryBlock(block);
  const yesno = entry.querySelector('[class*="_yesno_"]') as HTMLElement | null;
  if (yesno) return yesno;
  const yesNoButtons = Array.from(entry.querySelectorAll<HTMLButtonElement>("button")).filter((btn) => {
    const t = normalizeText(btn.textContent || "");
    return t === "yes" || t === "no";
  });
  if (yesNoButtons.length >= 2) return entry;
  return null;
}

function ashbyYesNoButtons(root: HTMLElement): HTMLButtonElement[] {
  return Array.from(root.querySelectorAll<HTMLButtonElement>("button[class*='_option'], button")).filter(
    (btn) => {
      const t = normalizeText(btn.textContent || "");
      return t === "yes" || t === "no";
    }
  );
}

export function isAshbyYesNoField(block: HTMLElement, meta?: AshbyFieldMeta): boolean {
  if (findAshbyYesNoRoot(block)) return true;
  return meta?.type === "Boolean";
}

export function ashbyBooleanOptionsFromElement(block: HTMLElement): string[] {
  const root = findAshbyYesNoRoot(block);
  if (!root) return [];
  const texts = ashbyYesNoButtons(root).map((btn) => cleanFieldLabel((btn.textContent || "").trim()));
  return texts.length >= 2 ? texts : ["Yes", "No"];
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
  return ["String", "Email", "Phone", "Number", "Url", "SocialProfile", "Date"].includes(meta.type);
}

function findAshbyTextInput(block: HTMLElement): HTMLInputElement | null {
  for (const input of block.querySelectorAll<HTMLInputElement>("input")) {
    const type = (input.type || "text").toLowerCase();
    if (["hidden", "file", "radio", "checkbox", "submit", "button"].includes(type)) continue;
    if (isAshbyAsyncListCombobox(input)) continue;
    return input;
  }
  return null;
}

function ashbyNestedConsentContainer(block: HTMLElement): HTMLElement | null {
  return (
    block.querySelector(".ashby-application-form-texting-consent-description") ||
    block.querySelector('[class*="phoneNumberConsentLegalText"]') ||
    block.querySelector('[class*="_phoneNumberConsentLegalText_"]')
  );
}

/** Primary input tied to the field entry title (excludes nested consent radios). */
function findAshbyPrimaryLabeledInput(block: HTMLElement): HTMLInputElement | null {
  const consentContainer = ashbyNestedConsentContainer(block);
  const titleEl = block.querySelector(
    ".ashby-application-form-question-title, label[class*='question-title'], label[class*='_label_']"
  );
  const forId = titleEl?.getAttribute("for");
  if (forId) {
    const el = document.getElementById(forId);
    if (el instanceof HTMLInputElement) {
      const type = (el.type || "text").toLowerCase();
      if (
        !["hidden", "file", "radio", "checkbox", "submit", "button"].includes(type) &&
        !(consentContainer && consentContainer.contains(el))
      ) {
        return el;
      }
    }
  }
  for (const input of block.querySelectorAll<HTMLInputElement>("input")) {
    if (consentContainer?.contains(input)) continue;
    const type = (input.type || "text").toLowerCase();
    if (["hidden", "file", "radio", "checkbox", "submit", "button"].includes(type)) continue;
    if (isAshbyAsyncListCombobox(input)) continue;
    return input;
  }
  return null;
}

function ashbyConsentQuestionLabel(consentContainer: HTMLElement): string {
  const firstP = consentContainer.querySelector("p");
  const text = (firstP?.textContent || "").trim();
  if (/text message|sms/i.test(text)) {
    return "Do you consent to receiving text message updates regarding your job application?";
  }
  if (text) return cleanFieldLabel(text.slice(0, 160));
  return "Do you consent to receiving text messages?";
}

function collectAshbyNestedConsentField(
  block: HTMLElement,
  nestedRadios: HTMLInputElement[],
  index: number,
  required: boolean
): BidFormField {
  const consentContainer = ashbyNestedConsentContainer(block)!;
  const domOptions = nestedRadios
    .map((r) => optionLabelForInput(r))
    .filter((o) => o && !/^option$/i.test(o));
  const label = ashbyConsentQuestionLabel(consentContainer);
  const fieldPath = block.getAttribute("data-field-path");
  return {
    key: fieldPath
      ? `ashby-${fieldPath}-consent`
      : `ashby-consent-${index}-${normalizeText(label)}`,
    label,
    type: "radio",
    required,
    element: consentContainer,
    input: nestedRadios[0],
    options:
      domOptions.length >= 2 ? domOptions : nestedRadios.map((r) => optionLabelForInput(r)),
    groupInputs: nestedRadios,
    choiceMode: "single",
    ashbyFieldPath: fieldPath ? `${fieldPath}-consent` : undefined,
    ashbyNestedConsent: true,
  };
}

function isAshbyAsyncListCombobox(
  input: HTMLElement | null | undefined
): input is HTMLInputElement {
  return (
    input instanceof HTMLInputElement &&
    input.getAttribute("role") === "combobox" &&
    input.getAttribute("aria-autocomplete") === "list"
  );
}

/** Ashby location typeahead — answer with country only (not city/state). */
export function ashbyLocationAnswer(location: string): string {
  return inferCountryFromLocation(location);
}

function isAshbyNumberInput(
  input: HTMLInputElement | null | undefined,
  meta?: AshbyFieldMeta
): boolean {
  if (meta?.type === "Number") return true;
  return input instanceof HTMLInputElement && (input.type || "").toLowerCase() === "number";
}

function isAshbyDatePickerBlock(block: HTMLElement, meta?: AshbyFieldMeta): boolean {
  if (meta?.type === "Date") return true;
  if (block.querySelector(".react-datepicker-wrapper, .react-datepicker__input-container")) {
    return true;
  }
  const input = findAshbyTextInput(block);
  if (!input) return false;
  if ((input.type || "").toLowerCase() === "date") return true;
  const hint = `${input.placeholder || ""} ${input.getAttribute("aria-label") || ""}`;
  return /pick date|mm\/dd\/yyyy|select date|choose date/i.test(hint);
}

function findAshbyDatePickerInput(block: HTMLElement): HTMLInputElement | null {
  return (
    block.querySelector<HTMLInputElement>(
      ".react-datepicker-wrapper input, .react-datepicker__input-container input"
    ) ?? findAshbyTextInput(block)
  );
}

function findAshbyCombobox(block: HTMLElement): HTMLInputElement | null {
  return block.querySelector<HTMLInputElement>(
    'input[role="combobox"][aria-autocomplete="list"]'
  );
}

function shouldUseAshbyAsyncListFill(_field: BidFormField, block: HTMLElement | null): boolean {
  if (!block) return false;
  return !!findAshbyCombobox(block);
}

function ashbyFieldIsLocation(field: BidFormField, _block?: HTMLElement | null): boolean {
  return field.ashbyLocation === true;
}

function ashbyLocationSearchText(location: string): string {
  return ashbyLocationAnswer(location) || location.trim();
}

function setReactInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.focus({ preventScroll: true });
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
}

async function typeIntoAshbyCombobox(input: HTMLInputElement, text: string): Promise<void> {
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

function ashbyListOptionElements(block: HTMLElement): HTMLElement[] {
  const listbox =
    block.querySelector<HTMLElement>('[role="listbox"]') ||
    document.querySelector<HTMLElement>('[role="listbox"]');
  if (!listbox) return [];
  return Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]')).filter(
    (el) => !!(el.textContent || "").trim()
  );
}

async function waitForAshbyListOptions(
  block: HTMLElement,
  timeoutMs = 5500
): Promise<HTMLElement[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const options = ashbyListOptionElements(block);
    if (options.length > 0) {
      await sleep(AUTOCOMPLETE_OPTIONS_SETTLE_MS);
      return options;
    }
    await sleep(80);
  }
  return ashbyListOptionElements(block);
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
  if (meta?.type === "Location" || meta?.type === "Date") return false;
  if (isAshbyDatePickerBlock(block, meta)) return false;
  if (meta?.type === "ValueSelect" || meta?.type === "MultiValueSelect") return true;
  return !!findCustomSelectControl(block);
}

/** One DOM block per Ashby `data-field-path` (canonical field id). */
function collectAshbyFieldPathBlocks(): HTMLElement[] {
  const byPath = new Map<string, HTMLElement>();
  for (const el of document.querySelectorAll<HTMLElement>("[data-field-path]")) {
    const path = el.getAttribute("data-field-path")?.trim();
    if (!path) continue;
    const existing = byPath.get(path);
    if (!existing) {
      byPath.set(path, el);
      continue;
    }
    if (el.hasAttribute("data-field-entry-id") && !existing.hasAttribute("data-field-entry-id")) {
      byPath.set(path, el);
    }
  }
  return Array.from(byPath.values());
}

export function collectAshbyFields(): BidFormField[] {
  const fields: BidFormField[] = [];
  const metaMap = getAshbyFieldMetaMap();
  const seenInputs = new Set<HTMLElement>();

  const pathBlocks = collectAshbyFieldPathBlocks();
  const blocks =
    pathBlocks.length > 0
      ? pathBlocks
      : Array.from(document.querySelectorAll<HTMLElement>("[data-field-entry-id]"));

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
        ashbyFieldPath: fieldPath,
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

    const combobox = findAshbyCombobox(block);
    if (combobox && !seenInputs.has(combobox)) {
      seenInputs.add(combobox);
      const isLocation = meta?.type === "Location";
      fields.push({
        key,
        label,
        type: "select",
        required,
        element: block,
        input: combobox,
        ashbyLocation: isLocation,
        ashbyAsyncListSelect: true,
        ashbyFieldPath: fieldPath,
        choiceMode: "dropdown",
      });
      return;
    }

    const radios = Array.from(block.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    if (radios.length > 0) {
      const consentContainer = ashbyNestedConsentContainer(block);
      const nestedConsentRadios = consentContainer
        ? radios.filter((r) => consentContainer.contains(r))
        : [];
      const primaryInput = findAshbyPrimaryLabeledInput(block);

      if (primaryInput && nestedConsentRadios.length >= 2 && !seenInputs.has(primaryInput)) {
        seenInputs.add(primaryInput);
        nestedConsentRadios.forEach((r) => seenInputs.add(r));
        fields.push({
          key,
          label,
          type: "text",
          required,
          element: block,
          input: primaryInput,
          ashbyFieldPath: fieldPath,
          maxLength: ashbyInputMaxLength(primaryInput),
        });
        fields.push(collectAshbyNestedConsentField(block, nestedConsentRadios, index, required));
        return;
      }

      const mainRadios = consentContainer
        ? radios.filter((r) => !consentContainer.contains(r))
        : radios;
      if (mainRadios.length === 0) return;

      mainRadios.forEach((r) => seenInputs.add(r));
      const domOptions = mainRadios
        .map((r) => optionLabelForInput(r))
        .filter((o) => o && !/^option$/i.test(o));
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
        input: mainRadios[0],
        options: options.length ? options : mainRadios.map((r) => optionLabelForInput(r)),
        groupInputs: mainRadios,
        choiceMode: "single",
        ashbyFieldPath: fieldPath,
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
        ashbyFieldPath: fieldPath,
      });
      return;
    }
    if (checkboxes.length === 1) {
      const cb = checkboxes[0];
      if (!seenInputs.has(cb)) {
        seenInputs.add(cb);
        const optionLabel = optionLabelForInput(cb);
        fields.push({
          key,
          label,
          type: "checkbox",
          required,
          element: block,
          input: cb,
          options: optionLabel ? [optionLabel] : ["Yes"],
          choiceMode: "single",
          ashbyFieldPath: fieldPath,
        });
      }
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
        ashbyFieldPath: fieldPath,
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
      const isLocation = meta?.type === "Location";
      const isDate = isAshbyDatePickerBlock(block, meta);
      const isNumber = !isDate && isAshbyNumberInput(textInput, meta);
      fields.push({
        key,
        label,
        type: isNumber ? "number" : "text",
        required,
        element: block,
        input: textInput,
        ashbyFieldPath: fieldPath,
        ashbyLocation: isLocation,
        datePicker: isDate || undefined,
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
        ashbyFieldPath: fieldPath,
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
        ashbyFieldPath: fieldPath,
        options,
        choiceMode: "dropdown",
      });
      return;
    }

    if (textInput && !seenInputs.has(textInput)) {
      seenInputs.add(textInput);
      const isDate = isAshbyDatePickerBlock(block, meta);
      const isNumber = !isDate && isAshbyNumberInput(textInput, meta);
      fields.push({
        key,
        label,
        type: isNumber ? "number" : "text",
        required,
        element: block,
        input: textInput,
        ashbyFieldPath: fieldPath,
        datePicker: isDate || undefined,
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
            : input instanceof HTMLInputElement && isAshbyNumberInput(input, meta)
              ? "number"
              : "text";

    fields.push({
      key: `ashby-fb-${index}-${normalizeText(label)}`,
      label,
      type,
      required,
      element: block as HTMLElement,
      input,
      ashbyLocation: meta?.type === "Location",
      maxLength:
        input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement
          ? ashbyInputMaxLength(input)
          : undefined,
    });
  });

  return fields;
}

export function findAshbySubmitButton(): HTMLButtonElement | null {
  const btn = findBidSubmitButton("ashby");
  return btn instanceof HTMLButtonElement ? btn : null;
}

export function setAshbyBooleanFromAnswer(block: HTMLElement, answer: string): boolean {
  const entry = findAshbyFieldEntryBlock(block);
  const yesno = findAshbyYesNoRoot(block);
  if (!yesno) return false;

  const label = ashbyLabelFromBlock(entry);
  const derived = ashbyYesNoFromAnswer(label, answer);
  const target = normalizeText(answer);
  const wantYes = derived === "yes" || /\byes\b|true/.test(target);
  const wantNo = derived === "no" || /\bno\b|false/.test(target);
  if (!wantYes && !wantNo) {
    const exact = ashbyBooleanOptionsFromElement(entry).map((o) => normalizeText(o));
    if (!exact.includes(target)) return false;
  }

  const buttons = ashbyYesNoButtons(yesno);

  for (const btn of buttons) {
    const t = normalizeText(btn.textContent || "");
    const matches =
      target === t ||
      (wantYes && t === "yes") ||
      (wantNo && t === "no");
    if (!matches) continue;

    if (isAshbyYesNoButtonActive(btn)) {
      if (matches) return true;
      continue;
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
      isAshbyYesNoButtonActive(btn) ||
      !!yesno.querySelector("button[class*='_active'], button[aria-pressed='true']")
    );
  }
  return false;
}

export function isAshbyBooleanFilled(block: HTMLElement): boolean {
  const yesno = findAshbyYesNoRoot(block);
  if (!yesno) return false;
  return ashbyYesNoButtons(yesno).some((btn) => isAshbyYesNoButtonActive(btn));
}

export async function fillAshbyAsyncListSelect(
  block: HTMLElement,
  answer: string,
  isLocation: boolean
): Promise<boolean> {
  const trimmed = answer.trim();
  if (!trimmed) return false;

  const input = findAshbyCombobox(block);
  if (!input) return false;

  const existing = input.value?.trim() || "";
  if (existing) {
    const looksComplete = isLocation
      ? existing.length >= 2
      : existing.length > 0;
    if (looksComplete) return true;
    setReactInputValue(input, "");
    input.dispatchEvent(
      new InputEvent("input", { bubbles: true, cancelable: true, inputType: "deleteContentBackward" })
    );
    await sleep(80);
  }

  const searchText = isLocation ? ashbyLocationSearchText(trimmed) : trimmed;
  input.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(100);
  await typeIntoAshbyCombobox(input, searchText);
  await sleep(650);

  let options = await waitForAshbyListOptions(block);
  if (options.length === 0) {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true })
    );
    await sleep(150);
    options = await waitForAshbyListOptions(block, 3500);
  }

  if (options.length === 0) {
    input.blur();
    return false;
  }

  options[0].scrollIntoView({ block: "nearest", behavior: "instant" });
  options[0].click();
  await sleep(250);
  input.blur();
  return !!input.value?.trim();
}

/** @deprecated Use fillAshbyAsyncListSelect */
export async function setAshbyLocationValue(block: HTMLElement, value: string): Promise<boolean> {
  return fillAshbyAsyncListSelect(block, value, true);
}

export function isAshbyApplicationPage(): boolean {
  return /jobs\.ashbyhq\.com/i.test(location.href) && /\/application/i.test(location.pathname);
}

function ashbyOptionLabel(input: HTMLInputElement): string {
  const fromOption = optionLabelForInput(input);
  if (fromOption && !/^option$/i.test(fromOption)) return fromOption;
  const alt = input.closest("label")?.querySelector(".application-answer-alternative");
  if (alt?.textContent?.trim()) return cleanFieldLabel(alt.textContent);
  return input.labels?.[0]?.textContent?.trim() || input.name || input.value || "Option";
}

function ashbyOptionRow(input: HTMLInputElement): HTMLElement | null {
  return input.closest('[class*="_option"]') as HTMLElement | null;
}

function ashbyOptionLabelElement(input: HTMLInputElement): HTMLLabelElement | null {
  if (!input.id) return null;
  return document.querySelector<HTMLLabelElement>(`label[for="${CSS.escape(input.id)}"]`);
}

function isAshbyCheckboxSelected(input: HTMLInputElement): boolean {
  if (input.checked) return true;
  const row = ashbyOptionRow(input);
  if (row?.getAttribute("aria-checked") === "true") return true;
  if (input.getAttribute("aria-checked") === "true") return true;
  const box = input.closest('[class*="_container"]');
  return box?.getAttribute("data-checked") === "true";
}

function isAshbyRadioSelected(input: HTMLInputElement): boolean {
  if (input.checked) return true;
  const row = ashbyOptionRow(input);
  if (!row) return false;
  if (row.getAttribute("aria-checked") === "true") return true;
  if (input.getAttribute("aria-checked") === "true") return true;
  const classes = row.className.split(/\s+/);
  if (classes.includes("false")) return false;
  if (row.className.includes("_active") || row.className.includes("_selected")) return true;
  return false;
}

function isAshbyOptionSelected(input: HTMLInputElement): boolean {
  return input.type === "checkbox"
    ? isAshbyCheckboxSelected(input)
    : isAshbyRadioSelected(input);
}

async function clickAshbyOption(
  input: HTMLInputElement,
  options?: { force?: boolean }
): Promise<boolean> {
  const force = options?.force === true;
  const isSelected =
    input.type === "checkbox"
      ? isAshbyCheckboxSelected(input)
      : isAshbyRadioSelected(input);
  if (!force && isSelected) return true;

  input.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(60);

  const label = ashbyOptionLabelElement(input);
  const optionRow = ashbyOptionRow(input);
  const customBox = input.closest('[class*="_container"]') as HTMLElement | null;
  const targets = [label, optionRow, customBox, input].filter(
    (el): el is HTMLElement => el instanceof HTMLElement
  );

  for (const target of targets) {
    target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    target.click();
    target.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
    target.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true }));
    await sleep(100);
    if (
      input.type === "checkbox"
        ? isAshbyCheckboxSelected(input)
        : isAshbyRadioSelected(input)
    ) {
      return true;
    }
  }

  return input.type === "checkbox"
    ? isAshbyCheckboxSelected(input)
    : isAshbyRadioSelected(input);
}

async function clickAshbyCheckbox(
  input: HTMLInputElement,
  options?: { force?: boolean }
): Promise<boolean> {
  return clickAshbyOption(input, options);
}

async function clickAshbyRadio(
  input: HTMLInputElement,
  options?: { force?: boolean }
): Promise<boolean> {
  return clickAshbyOption(input, options);
}

function isGroupRequired(
  inputs: HTMLInputElement[],
  block: HTMLElement | null,
  questionLabel: string
): boolean {
  if (inputs.some((i) => i.required || i.getAttribute("aria-required") === "true")) return true;
  if (/[\*✱]/.test(questionLabel)) return true;
  if (!block) return false;
  const titleEl = block.querySelector(
    ".ashby-application-form-question-title, label[class*='question-title'], label[class*='_label_'], [class*='question-title']"
  );
  if (titleEl?.className && /_required_/i.test(titleEl.className)) return true;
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
  const block = inputs[0]?.closest(
    ".application-question, .field, [data-field-entry-id], [data-field-path]"
  ) as HTMLElement | null;
  const fromBlock = cleanFieldLabel(
    block?.querySelector(
      ".application-label, .ashby-application-form-question-title, [class*='question-title'], legend"
    )?.textContent?.trim() || ""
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
      if (field.ashbyNestedConsent) {
        result.push(field);
        continue;
      }
      const inputs = field.groupInputs?.length
        ? field.groupInputs
        : [field.input as HTMLInputElement];
      const groupKey = field.ashbyFieldPath || inputs[0]?.name || field.key;
      const existing = radioByName.get(groupKey);
      if (existing) {
        for (const inp of inputs) {
          if (!existing.groupInputs.includes(inp)) existing.groupInputs.push(inp);
        }
        existing.required = existing.required || field.required;
        if (!existing.ashbyFieldPath && field.ashbyFieldPath) {
          existing.ashbyFieldPath = field.ashbyFieldPath;
        }
      } else {
        radioByName.set(groupKey, { ...field, groupInputs: [...inputs] });
      }
      continue;
    }

    if (field.type === "checkbox") {
      if (field.groupInputs && field.groupInputs.length > 1 && field.choiceMode === "multi") {
        const block =
          field.element ??
          (field.groupInputs[0]?.closest("[data-field-entry-id]") as HTMLElement | null);
        if (block) field.element = block;
        field.key = field.ashbyFieldPath
          ? `ashby-${field.ashbyFieldPath}`
          : field.key || `checkbox-${normalizeText(field.label)}`;
        if (!field.ashbyFieldPath && block) {
          field.ashbyFieldPath = block.getAttribute("data-field-path") ?? undefined;
        }
        field.options = field.groupInputs.map((input) => ashbyOptionLabel(input));
        result.push(field);
        continue;
      }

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

  for (const [groupKey, field] of radioByName) {
    const inputs = field.groupInputs;
    const options = inputs.map((input) => ashbyOptionLabel(input));
    const block = inputs[0]?.closest(
      ".application-question, .field, [data-field-entry-id], [data-field-path]"
    ) as HTMLElement | null;
    field.label = resolveChoiceGroupLabel(field, inputs, options);
    field.options = options;
    field.groupInputs = inputs;
    field.input = inputs[0];
    field.element = block ?? field.element;
    field.type = "radio";
    field.choiceMode = "single";
    field.required =
      field.required || isGroupRequired(inputs, block, field.label) || inputs.some((i) => i.required);
    field.key = field.ashbyFieldPath ? `ashby-${field.ashbyFieldPath}` : `radio-${normalizeText(field.label)}-${groupKey}`;
    if (!field.ashbyFieldPath && block) {
      field.ashbyFieldPath = block.getAttribute("data-field-path") ?? undefined;
    }
    result.push(field);
  }

  for (const [name, field] of checkboxByName) {
    const inputs = field.groupInputs;
    if (inputs.length <= 1) {
      if (field.ashbyFieldPath) {
        field.key = `ashby-${field.ashbyFieldPath}`;
      }
      result.push(field);
      continue;
    }
    const options = inputs.map((input) => ashbyOptionLabel(input));
    const block = inputs[0]?.closest(
      ".application-question, .field, [data-field-entry-id], [data-field-path]"
    ) as HTMLElement | null;
    field.label = resolveChoiceGroupLabel(field, inputs, options);
    field.options = options;
    field.groupInputs = inputs;
    field.input = inputs[0];
    field.element = block ?? field.element;
    field.choiceMode = "multi";
    field.required =
      field.required || isGroupRequired(inputs, block, field.label) || inputs.some((i) => i.required);
    field.key = field.ashbyFieldPath
      ? `ashby-${field.ashbyFieldPath}`
      : `checkbox-${normalizeText(field.label)}-${name}`;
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
    const path =
      field.ashbyFieldPath ||
      field.element?.getAttribute("data-field-path") ||
      field.element?.closest("[data-field-path]")?.getAttribute("data-field-path") ||
      field.element?.closest("[data-field-entry-id]")?.getAttribute("data-field-path");
    if (path) {
      field.ashbyFieldPath = path;
      if (!field.key.startsWith("ashby-")) {
        field.key = `ashby-${path}`;
      }
    }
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

function ashbyNormalizeChoiceAnswer(field: BidFormField, answer: string): string {
  const trimmed = answer.trim();
  if (!trimmed) return "";
  if (field.type === "number") {
    return coerceNumericFieldAnswer(trimmed);
  }
  if (field.ashbyLocation) {
    return ashbyLocationAnswer(trimmed) || trimmed;
  }
  if (field.type !== "radio" && field.type !== "select" && field.type !== "checkbox") {
    return trimmed;
  }
  const options = field.options?.length ? field.options : field.ashbyBoolean ? ["Yes", "No"] : undefined;
  if (!options?.length) return trimmed;
  return mapFreeformAnswerToChoiceOptions(field.label, trimmed, options) || trimmed;
}

function ashbyAnswerForField(field: BidFormField, answers: Record<string, string>): string {
  const path = field.ashbyFieldPath || ashbyFieldPathFromKey(field.key);
  const pathKeys = [
    field.key,
    path ? `ashby-${path}` : "",
    path,
  ].filter(Boolean);
  for (const key of pathKeys) {
    const value = answers[key];
    if (value?.trim()) return ashbyNormalizeChoiceAnswer(field, value);
  }
  return "";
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
    const text = findAshbyPrimaryLabeledInput(block) ?? findAshbyTextInput(block);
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

function resolveAshbyChoiceBlock(field: BidFormField): HTMLElement | null {
  const blocks = getAshbyFieldBlocksForFill(field);
  if (blocks.length > 0) return blocks[0];
  return findAshbyFieldBlock(field);
}

function resolveAshbyCheckboxGroupInputs(field: BidFormField): HTMLInputElement[] {
  const block = resolveAshbyChoiceBlock(field);
  if (block) {
    const checkboxes = Array.from(
      block.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    ).filter((cb) => cb.name);
    if (checkboxes.length > 1) return checkboxes;
  }
  if (field.groupInputs && field.groupInputs.length > 1) {
    return field.groupInputs.filter((c) => c.isConnected);
  }
  return field.input instanceof HTMLInputElement ? [field.input] : [];
}

function resolveAshbyRadioInputs(field: BidFormField): HTMLInputElement[] {
  const block = resolveAshbyChoiceBlock(field);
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

/** Type into Ashby text/textarea one character at a time so React records the value. */
async function typeAshbyInputValue(
  input: HTMLInputElement | HTMLTextAreaElement,
  value: string,
  maxLength?: number
): Promise<void> {
  const text = truncateAshbyValue(value, maxLength ?? ashbyInputMaxLength(input));
  input.scrollIntoView({ block: "nearest", behavior: "instant" });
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
      new KeyboardEvent("keydown", { key: char, bubbles: true, cancelable: true })
    );
    input.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: char,
      })
    );
    input.dispatchEvent(
      new KeyboardEvent("keyup", { key: char, bubbles: true, cancelable: true })
    );
    await sleep(ASHBY_CHAR_TYPE_MS);
  }

  input.dispatchEvent(new Event("change", { bubbles: true }));
  input.blur();
  await sleep(60);
}

const ASHBY_MONTH_NAMES = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

function padAshbyDatePart(value: number | string): string {
  return String(value).padStart(2, "0");
}

function ashbyTodayDateParts(): { month: number; day: number; year: number } {
  const now = new Date();
  return { month: now.getMonth() + 1, day: now.getDate(), year: now.getFullYear() };
}

function formatAshbyDateMmDdYyyy(parts = ashbyTodayDateParts()): string {
  return `${padAshbyDatePart(parts.month)}/${padAshbyDatePart(parts.day)}/${parts.year}`;
}

function formatAshbyDateIso(parts = ashbyTodayDateParts()): string {
  return `${parts.year}-${padAshbyDatePart(parts.month)}-${padAshbyDatePart(parts.day)}`;
}

function looksLikeAshbyDateValue(value: string): boolean {
  const v = (value || "").trim();
  return /^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/.test(v) || /^\d{4}-\d{1,2}-\d{1,2}$/.test(v);
}

function parseAshbyDateParts(value: string): { month: number; day: number; year: number } | null {
  const raw = value.trim();
  if (!raw) return ashbyTodayDateParts();
  if (
    /^(immediately|asap|now|today|earliest|available now|as soon as possible)\b/i.test(raw) ||
    /^n\/?a$/i.test(raw)
  ) {
    return ashbyTodayDateParts();
  }

  const iso = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) return { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };

  const mdy = raw.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (mdy) {
    let year = Number(mdy[3]);
    if (year < 100) year += 2000;
    return { month: Number(mdy[1]), day: Number(mdy[2]), year };
  }

  const named = raw.match(
    /\b([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?(?:,)?\s+(\d{4})\b/
  );
  if (named) {
    const monthIndex = ASHBY_MONTH_NAMES.findIndex(
      (name) =>
        name === normalizeText(named[1]) || name.startsWith(normalizeText(named[1]))
    );
    if (monthIndex >= 0) {
      return { month: monthIndex + 1, day: Number(named[2]), year: Number(named[3]) };
    }
  }

  if (!/\d/.test(raw)) return ashbyTodayDateParts();
  return null;
}

function resolveAshbyDatePickerInput(field: BidFormField): HTMLInputElement | null {
  const block = findAshbyFieldBlock(field) ?? field.element;
  if (block) {
    const live = findAshbyDatePickerInput(block);
    if (live) return live;
  }
  return field.input instanceof HTMLInputElement ? field.input : null;
}

function ashbyDateDayOrdinal(day: number): string {
  const v = day % 100;
  if (v >= 11 && v <= 13) return `${day}th`;
  if (v % 10 === 1) return `${day}st`;
  if (v % 10 === 2) return `${day}nd`;
  if (v % 10 === 3) return `${day}rd`;
  return `${day}th`;
}

function clickAshbyDatepickerDay(parts: { month: number; day: number; year: number }): boolean {
  const picker = document.querySelector(".react-datepicker");
  if (!(picker instanceof HTMLElement)) return false;
  const monthName = new Date(parts.year, parts.month - 1, 1).toLocaleString("en-US", {
    month: "long",
  });
  const ordinal = ashbyDateDayOrdinal(parts.day);
  const days = Array.from(
    picker.querySelectorAll<HTMLElement>(
      ".react-datepicker__day:not(.react-datepicker__day--outside-month)"
    )
  );
  for (const el of days) {
    const label = el.getAttribute("aria-label") || "";
    const text = (el.textContent || "").trim();
    if (text !== String(parts.day)) continue;
    if (
      new RegExp(monthName, "i").test(label) &&
      label.includes(String(parts.year)) &&
      (label.includes(ordinal) || new RegExp(`\\b${parts.day}\\b`).test(label))
    ) {
      el.click();
      return true;
    }
  }
  const today = picker.querySelector<HTMLElement>(".react-datepicker__day--today");
  const now = ashbyTodayDateParts();
  if (today && parts.day === now.day && parts.month === now.month && parts.year === now.year) {
    today.click();
    return true;
  }
  return false;
}

async function fillAshbyDatePicker(field: BidFormField, answer: string): Promise<boolean> {
  const input = resolveAshbyDatePickerInput(field);
  if (!input) return false;
  const parts = parseAshbyDateParts(answer) ?? ashbyTodayDateParts();
  const nativeType = (input.type || "text").toLowerCase();
  if (nativeType === "date") {
    setReactInputValue(input, formatAshbyDateIso(parts));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.blur();
    await sleep(80);
    return looksLikeAshbyDateValue(input.value);
  }

  input.scrollIntoView({ block: "center", behavior: "instant" });
  input.click();
  await sleep(220);
  if (clickAshbyDatepickerDay(parts)) {
    await sleep(140);
    if (looksLikeAshbyDateValue(input.value)) return true;
  }

  await typeAshbyInputValue(input, formatAshbyDateMmDdYyyy(parts));
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
  );
  input.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
  input.blur();
  await sleep(100);
  if (looksLikeAshbyDateValue(input.value)) return true;

  input.click();
  await sleep(220);
  clickAshbyDatepickerDay(parts);
  await sleep(140);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  return looksLikeAshbyDateValue(input.value);
}

async function settleAfterAshbyField(block?: HTMLElement | null): Promise<void> {
  block?.scrollIntoView({ block: "nearest", behavior: "instant" });
  await sleep(ASHBY_FIELD_SETTLE_MS);
}

async function uploadAshbyResume(input: HTMLInputElement, pdfBytes: ArrayBuffer): Promise<void> {
  const file = new File([pdfBytes], "resume.pdf", { type: "application/pdf" });
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

async function uploadAshbyFileBytes(
  input: HTMLInputElement,
  bytes: ArrayBuffer,
  filename: string,
  mime: string
): Promise<void> {
  const file = new File([bytes], filename, { type: mime });
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function isAshbyFileFilled(field: BidFormField): boolean {
  const block = findAshbyFieldBlock(field) ?? field.element;
  if (!block) return false;
  if (block.querySelector('[class*="_file_"], [class*="_name_"] span')) {
    const name = block.querySelector('[class*="_name_"] span, [class*="_file_"] span');
    if (name?.textContent?.trim()) return true;
  }
  const input =
    (field.input instanceof HTMLInputElement && field.input.type === "file"
      ? field.input
      : null) || block.querySelector<HTMLInputElement>('input[type="file"]');
  return Boolean(input?.files && input.files.length > 0);
}

async function uploadAshbyCoverLetterDocx(docxBytes: ArrayBuffer): Promise<boolean> {
  for (const field of collectAshbyFormFields()) {
    if (!isAshbyCoverLetterField(field) || field.required !== true) continue;
    if (isAshbyFileFilled(field)) return true;
    const block = findAshbyFieldBlock(field) ?? field.element;
    const input =
      (field.input instanceof HTMLInputElement ? field.input : null) ||
      block?.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) continue;
    await uploadAshbyFileBytes(input, docxBytes, COVER_LETTER_DOCX_FILENAME, COVER_LETTER_DOCX_MIME);
    await sleep(800);
    return isAshbyFileFilled(field);
  }
  return false;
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

function findDeclineCheckboxOption(groupInputs: HTMLInputElement[]): HTMLInputElement | null {
  for (const input of groupInputs) {
    const label = ashbyOptionLabel(input);
    if (/decline|do not wish|don't wish|prefer not|choose not|wish to answer|wish to self/i.test(label)) {
      return input;
    }
  }
  return null;
}

/** Prefer "Decline to self-identify" / "I prefer not to answer" on EEOC / diversity radios & checkboxes. */
async function fillAshbyDemographicDecline(field: BidFormField): Promise<boolean> {
  const clickOpts = { force: true };
  if (field.type === "radio") {
    const radios = resolveAshbyRadioInputs(field);
    const decline = findDeclineRadioOption(radios);
    if (decline) return clickAshbyRadio(decline, clickOpts);
    if (/veteran/i.test(field.label)) {
      const notVeteran = findVeteranNoRadioOption(radios);
      // Prefer explicit decline over "not a veteran" when both exist
      const declineLabel = radios.find((input) =>
        /decline/i.test(ashbyOptionLabel(input))
      );
      if (declineLabel) return clickAshbyRadio(declineLabel, clickOpts);
      if (notVeteran) return clickAshbyRadio(notVeteran, clickOpts);
    }
    return false;
  }
  if (field.type === "checkbox") {
    const boxes = resolveAshbyCheckboxGroupInputs(field);
    if (boxes.length <= 1) return false;
    const decline = findDeclineCheckboxOption(boxes);
    if (!decline) return false;
    let ok = true;
    for (const box of boxes) {
      if (box === decline) continue;
      if (isAshbyCheckboxSelected(box)) {
        if (!(await clickAshbyCheckbox(box, clickOpts))) ok = false;
      }
    }
    if (!isAshbyCheckboxSelected(decline)) {
      if (!(await clickAshbyCheckbox(decline, clickOpts))) ok = false;
    }
    return ok && isAshbyCheckboxSelected(decline);
  }
  return false;
}

function findVeteranNoRadioOption(groupInputs: HTMLInputElement[]): HTMLInputElement | null {
  for (const input of groupInputs) {
    const label = ashbyOptionLabel(input);
    if (/not a (protected )?veteran/i.test(label) && !/identify as one/i.test(label)) return input;
    if (/^no$/i.test(label.trim())) return input;
  }
  return null;
}

function cleanAshbyAnswer(answer: string): string {
  return answer
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/^\*\*|\*\*$/g, "")
    .trim();
}

function ashbyYesNoFromAnswer(label: string, answer: string, options?: string[]): "yes" | "no" | null {
  const cleaned = cleanAshbyAnswer(answer);
  const mapped = mapFreeformAnswerToChoiceOptions(
    label,
    cleaned,
    options?.length ? options : ["Yes", "No"]
  );
  if (mapped) {
    const m = normalizeText(mapped);
    if (m === "yes") return "yes";
    if (m === "no") return "no";
  }
  const target = normalizeText(cleaned);
  if (/\byes\b|true/.test(target)) return "yes";
  if (/\bno\b|false/.test(target)) return "no";
  return null;
}

function isAshbyYesNoButtonActive(btn: HTMLButtonElement): boolean {
  if (btn.className.includes("_active")) return true;
  if (btn.getAttribute("aria-pressed") === "true") return true;
  if (btn.getAttribute("aria-selected") === "true") return true;
  if (btn.getAttribute("data-state") === "checked") return true;
  return false;
}

function ashbyOptionMatchesTarget(optionLabel: string, optionName: string, target: string, fullAnswer: string): boolean {
  const label = normalizeText(optionLabel);
  const name = normalizeText(optionName);
  if (!target) return false;
  if (label === target || name === target) return true;
  if (label.includes(target) || target.includes(label)) return true;
  if (name.includes(target) || target.includes(name)) return true;
  if (fullAnswer.includes(label) || fullAnswer.includes(name)) return true;
  return false;
}
function ashbyRadioMatchesAnswer(optionLabel: string, answer: string): boolean {
  const cleaned = cleanAshbyAnswer(answer);
  const label = normalizeText(optionLabel);
  const target = normalizeText(cleaned);
  if (!label || !target) return false;
  if (label === target || label.includes(target) || target.includes(label)) return true;
  if (
    /\b(no sponsorship|without sponsorship|not require sponsorship|authorized without)\b/i.test(
      cleaned
    ) &&
    /without sponsorship/i.test(optionLabel)
  ) {
    return true;
  }
  if (/\b(h-?1b|transfer|visa transfer)\b/i.test(cleaned) && /h-1b|transfer/i.test(optionLabel)) {
    return true;
  }
  if (
    /\b(sponsorship|need sponsorship|require sponsorship|need visa)\b/i.test(cleaned) &&
    /require company sponsorship/i.test(optionLabel)
  ) {
    return true;
  }
  if (
    /\b(yes|authorized|eligible)\b/i.test(cleaned) &&
    /without sponsorship/i.test(optionLabel)
  ) {
    return true;
  }
  return false;
}

async function setAshbyRadioFromAnswer(
  groupInputs: HTMLInputElement[],
  answer: string,
  questionLabel?: string,
  element?: HTMLElement,
  options?: { force?: boolean }
): Promise<boolean> {
  const cleaned = cleanAshbyAnswer(answer);
  const target = normalizeText(cleaned);
  if (!target) return false;

  for (const input of groupInputs) {
    const label = ashbyOptionLabel(input);
    const value = normalizeText(input.value);
    if (ashbyRadioMatchesAnswer(label, cleaned) || value === target) {
      return clickAshbyRadio(input, options);
    }
  }
  if (isDeclineIntent(cleaned)) {
    const decline = findDeclineRadioOption(groupInputs);
    if (decline) return clickAshbyRadio(decline, options);
  }
  const qKey = normalizeText(questionLabel || "");
  if (qKey.includes("veteran")) {
    const notVeteran = findVeteranNoRadioOption(groupInputs);
    if (notVeteran) return clickAshbyRadio(notVeteran, options);
  }
  if (element && setAshbyBooleanFromAnswer(element, cleaned)) return true;
  return false;
}

async function setAshbyCheckboxGroupFromAnswer(
  groupInputs: HTMLInputElement[],
  answer: string,
  options?: { force?: boolean }
): Promise<boolean> {
  const cleaned = cleanAshbyAnswer(answer);
  const full = normalizeText(cleaned);
  const parts = cleaned.split(/[,;|]/).map((p) => p.trim()).filter(Boolean);
  const targets = (parts.length ? parts : [cleaned]).map((p) => normalizeText(p)).filter(Boolean);
  if (targets.length === 0) return false;

  let clicked = 0;
  for (const target of targets) {
    for (const input of groupInputs) {
      const label = ashbyOptionLabel(input);
      const name = input.name || "";
      if (ashbyOptionMatchesTarget(label, name, target, full)) {
        if (await clickAshbyCheckbox(input, options)) clicked++;
        break;
      }
    }
  }
  return clicked > 0;
}

function isAshbyBooleanFilledForAnswer(block: HTMLElement, answer: string): boolean {
  if (isAshbyBooleanFilled(block)) {
    const label = ashbyLabelFromBlock(findAshbyFieldEntryBlock(block));
    const derived = ashbyYesNoFromAnswer(label, cleanAshbyAnswer(answer));
    if (!derived) return true;
    const yesno = findAshbyYesNoRoot(block);
    if (!yesno) return true;
    for (const btn of ashbyYesNoButtons(yesno)) {
      if (!isAshbyYesNoButtonActive(btn)) continue;
      const t = normalizeText(btn.textContent || "");
      if (t === derived) return true;
    }
    return true;
  }
  const entry = findAshbyFieldEntryBlock(block);
  const yesno = findAshbyYesNoRoot(block);
  if (!yesno) return false;
  const label = ashbyLabelFromBlock(entry);
  const cleaned = cleanAshbyAnswer(answer);
  const target = normalizeText(cleaned);
  const derived = ashbyYesNoFromAnswer(label, cleaned);
  const wantYes = derived === "yes" || /\byes\b|true/.test(target);
  const wantNo = derived === "no" || /\bno\b|false/.test(target);
  for (const btn of ashbyYesNoButtons(yesno)) {
    const t = normalizeText(btn.textContent || "");
    if (!isAshbyYesNoButtonActive(btn)) continue;
    if (wantYes && t === "yes") return true;
    if (wantNo && t === "no") return true;
    if (target === t) return true;
    if (!wantYes && !wantNo) return true;
  }
  return false;
}

function isAshbyRadioFilledForAnswer(
  groupInputs: HTMLInputElement[],
  answer: string,
  questionLabel?: string,
  element?: HTMLElement
): boolean {
  const cleaned = cleanAshbyAnswer(answer);
  const selected = groupInputs.filter((input) => isAshbyRadioSelected(input));
  for (const input of selected) {
    const label = ashbyOptionLabel(input);
    if (ashbyRadioMatchesAnswer(label, cleaned)) return true;
    if (normalizeText(input.value) === normalizeText(cleaned)) return true;
  }
  if (selected.length > 0 && groupInputs.length > 0) {
    const optionLabels = groupInputs.map((input) => ashbyOptionLabel(input));
    const yesNoOnly = optionLabels.every((opt) => /^(yes|no)$/i.test(opt.trim()));
    if (yesNoOnly) {
      const derived = ashbyYesNoFromAnswer(questionLabel || "", cleaned, optionLabels);
      if (!derived) return true;
      const active = normalizeText(ashbyOptionLabel(selected[0]));
      if (derived === active) return true;
    }
  }
  if (element && isAshbyBooleanFilledForAnswer(element, cleaned)) return true;
  if (element && isAshbyBooleanFilled(element)) return true;
  if (isDeclineIntent(cleaned)) {
    const decline = findDeclineRadioOption(groupInputs);
    if (decline && isAshbyRadioSelected(decline)) return true;
  }
  return false;
}

function isAshbyCheckboxGroupFilledForAnswer(
  groupInputs: HTMLInputElement[],
  answer: string
): boolean {
  const cleaned = cleanAshbyAnswer(answer);
  const full = normalizeText(cleaned);
  const parts = cleaned.split(/[,;|]/).map((p) => p.trim()).filter(Boolean);
  const targets = (parts.length ? parts : [cleaned]).map((p) => normalizeText(p)).filter(Boolean);
  if (targets.length === 0) return false;

  for (const target of targets) {
    let matched = false;
    for (const input of groupInputs) {
      const label = ashbyOptionLabel(input);
      const name = input.name || "";
      if (!ashbyOptionMatchesTarget(label, name, target, full)) continue;
      if (!isAshbyCheckboxSelected(input)) return false;
      matched = true;
      break;
    }
    if (!matched) return false;
  }
  return true;
}

function ashbyChoiceNeedsFill(field: BidFormField, answer: string): boolean {
  if (isAshbyFieldFilledLive(field)) return false;
  if (!answer) return false;
  if (field.type === "radio" && field.ashbyBoolean) {
    const block = resolveAshbyChoiceBlock(field) ?? field.element;
    if (!block) return true;
    if (isAshbyBooleanFilled(block)) return false;
    return !isAshbyBooleanFilledForAnswer(block, answer);
  }
  if (field.type === "radio" && !field.ashbyBoolean) {
    const radios = resolveAshbyRadioInputs(field);
    if (radios.some((input) => isAshbyRadioSelected(input))) {
      const optionLabels = radios.map((input) => ashbyOptionLabel(input));
      if (optionLabels.every((opt) => /^(yes|no)$/i.test(opt.trim()))) return false;
    }
    return !isAshbyRadioFilledForAnswer(radios, answer, field.label, field.element);
  }
  if (field.type === "checkbox") {
    const checkboxes = resolveAshbyCheckboxGroupInputs(field);
    if (checkboxes.length > 1) {
      return !isAshbyCheckboxGroupFilledForAnswer(checkboxes, answer);
    }
    if (field.input instanceof HTMLInputElement) {
      return !isAshbyCheckboxSelected(field.input);
    }
  }
  return !isAshbyFieldFilled(field);
}

function isAshbyAcknowledgmentField(field: BidFormField): boolean {
  if (field.type !== "checkbox") return false;
  if ((field.groupInputs?.length ?? 0) > 1) return false;
  if ((field.options?.length ?? 0) > 1) return false;
  const blob = `${field.label} ${(field.options || []).join(" ")}`;
  return /hereby certify|confirm i have read|i have read the above|i confirm|i agree|i acknowledge|certify that|terms and conditions|privacy policy|to the best of my knowledge/i.test(
    blob
  );
}

function isAshbyDeclineCheckboxAnswer(answer: string): boolean {
  return /^(no|false|decline|disagree|do not agree|don't agree)\b/i.test(answer.trim());
}

async function setAshbyCheckboxFromAnswer(
  input: HTMLInputElement,
  answer: string,
  options?: string[]
): Promise<boolean> {
  const target = normalizeText(answer);
  if (!target) return false;
  if (options?.length) {
    const match = options.find(
      (opt) =>
        normalizeText(opt) === target ||
        normalizeText(opt).includes(target) ||
        target.includes(normalizeText(opt))
    );
    if (match) {
      // Matching a listed option means check that box (e.g. "I confirm I have read the above.").
      return clickAshbyCheckbox(input);
    }
  }
  const wantChecked =
    /yes|true|agree|accept|acknowledge|authorized|eligible|checked|select|confirm|certify|read the above/i.test(
      target
    );
  const wantUnchecked = /^(no|false|decline|uncheck|deselect)\b/i.test(target);
  if (wantChecked) return clickAshbyCheckbox(input);
  if (wantUnchecked && isAshbyCheckboxSelected(input)) {
    await clickAshbyCheckbox(input, { force: true });
    return !isAshbyCheckboxSelected(input);
  }
  return false;
}

async function fillAshbySingleCheckbox(field: BidFormField, answer: string): Promise<boolean> {
  const checkboxes = resolveAshbyCheckboxGroupInputs(field);
  const input = checkboxes[0] ?? (field.input instanceof HTMLInputElement ? field.input : null);
  if (!input) return false;
  if (isAshbyCheckboxSelected(input)) return true;
  if (isAshbyAcknowledgmentField(field) && !isAshbyDeclineCheckboxAnswer(answer)) {
    return clickAshbyCheckbox(input);
  }
  if (!answer) return false;
  return setAshbyCheckboxFromAnswer(input, answer, field.options);
}

function isAshbyYesNoChoiceField(field: BidFormField): boolean {
  // Only true Ashby Yes/No *button* widgets. Native radio Yes/No (ValueSelect)
  // must use the radio click path — button fill finds no `_yesno_` / buttons and no-ops.
  return field.ashbyBoolean === true;
}

function ashbyResolvedFieldValue(
  field: BidFormField,
  answers: Record<string, string>,
  _profileInfo: BidJobProfileInfo
): string {
  return ashbyAnswerForField(field, answers);
}

function isAshbyValueSelectFilled(block: HTMLElement): boolean {
  if (isCustomSelectFilled(block)) return true;
  if (isAshbyBooleanFilled(block)) return true;
  const combo = findAshbyCombobox(block);
  if (combo?.value?.trim()) return true;
  const radios = Array.from(block.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
  if (radios.some((r) => isAshbyRadioSelected(r))) return true;
  const hidden = block.querySelector<HTMLInputElement>('input[type="hidden"]');
  if (hidden?.value?.trim()) return true;
  return false;
}

/** Re-query the live DOM — stale snapshots miss Ashby re-renders after other fields are filled. */
function isAshbyFieldFilledLive(field: BidFormField): boolean {
  const block = resolveAshbyChoiceBlock(field) ?? findAshbyFieldBlock(field) ?? field.element;
  if (block) {
    if (field.type === "radio" && field.ashbyBoolean && isAshbyBooleanFilled(block)) return true;
    if (field.type === "radio") {
      const radios = resolveAshbyRadioInputs(field);
      if (radios.some((r) => isAshbyRadioSelected(r))) return true;
    }
    if (field.type === "checkbox") {
      const checkboxes = Array.from(
        block.querySelectorAll<HTMLInputElement>('input[type="checkbox"][name]')
      );
      if (checkboxes.length > 1 && checkboxes.some((c) => isAshbyCheckboxSelected(c))) return true;
    }
    if (field.customSelect || field.type === "select") {
      if (isAshbyValueSelectFilled(block)) return true;
    }
    if (field.datePicker) {
      const dateInput = findAshbyDatePickerInput(block);
      if (dateInput && looksLikeAshbyDateValue(dateInput.value)) return true;
    }
  }
  return isAshbyFieldFilled(field);
}

function isAshbyFieldFilled(field: BidFormField): boolean {
  if (field.type === "radio" && field.ashbyBoolean) {
    const block = resolveAshbyChoiceBlock(field) ?? field.element;
    if (block) return isAshbyBooleanFilled(block);
  }
  if (field.type === "radio") {
    const radios = resolveAshbyRadioInputs(field);
    if (radios.length) return radios.some((r) => isAshbyOptionSelected(r));
  }
  if (field.type === "checkbox") {
    const checkboxes = resolveAshbyCheckboxGroupInputs(field);
    if (checkboxes.length > 1) return checkboxes.some((c) => isAshbyOptionSelected(c));
  }
  if (field.type === "checkbox" && field.input instanceof HTMLInputElement) {
    return isAshbyOptionSelected(field.input);
  }
  if (field.customSelect && field.element) {
    const block = findAshbyFieldBlock(field) ?? field.element;
    return isAshbyValueSelectFilled(block);
  }
  if (field.ashbyAsyncListSelect || field.ashbyLocation) {
    const block = findAshbyFieldBlock(field);
    const control = block ? findAshbyCombobox(block) : null;
    if (control instanceof HTMLInputElement) return !!control.value?.trim();
  }
  if (field.datePicker) {
    const input = resolveAshbyDatePickerInput(field);
    return looksLikeAshbyDateValue(input?.value || "");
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
    const raw = control.value?.trim() || "";
    if (!raw || /^nan$/i.test(raw)) return false;
    if (
      field.type === "number" ||
      (control instanceof HTMLInputElement && control.type === "number")
    ) {
      return !Number.isNaN(Number(raw));
    }
    return true;
  }
  return false;
}

function shouldFillAshbyAnswerField(field: BidFormField, _value: string): boolean {
  if (field.type === "file") return false;
  // Required-only: never fill optional LinkedIn / portfolio / diversity / EEOC from leftover answers.
  return field.required === true;
}

function reconcileAshbyUnanswered(
  answers: Record<string, string>,
  profileInfo: BidJobProfileInfo
): BidFillResult["unanswered"] {
  const result: BidFillResult["unanswered"] = [];
  const seen = new Set<string>();
  for (const field of collectAshbyFormFields()) {
    if (field.type === "file") continue;
    if (!shouldFillAshbyAnswerField(field, ashbyResolvedFieldValue(field, answers, profileInfo))) {
      continue;
    }
    if (isAshbyFieldFilledLive(field)) continue;
    if (isAshbyDemographicSelfIdField(field)) {
      pushAshbyUnanswered(result, field, seen);
      continue;
    }
    const answer =
      ashbyResolvedFieldValue(field, answers, profileInfo);
    if (field.type === "radio" || field.type === "checkbox" || field.customSelect) {
      if (!answer || ashbyChoiceNeedsFill(field, answer)) {
        pushAshbyUnanswered(result, field, seen);
      }
      continue;
    }
    if (!answer || !isAshbyFieldFilled(field)) {
      pushAshbyUnanswered(result, field, seen);
    }
  }
  return result;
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

async function retryAshbyAnswerFields(
  fields: BidFormField[],
  answers: Record<string, string>,
  profileInfo: BidJobProfileInfo
): Promise<number> {
  const clickOpts = { force: true };
  let filledCount = 0;
  for (const field of fields) {
    if (field.type === "file") continue;
    const value = ashbyResolvedFieldValue(field, answers, profileInfo);
    if (!shouldFillAshbyAnswerField(field, value)) continue;

    const block = resolveAshbyChoiceBlock(field) ?? findAshbyFieldBlock(field) ?? field.element;

    if (isAshbyDemographicSelfIdField(field)) {
      if (!isAshbyFieldFilledLive(field) && (await fillAshbyDemographicDecline(field))) {
        filledCount++;
      }
      await settleAfterAshbyField(block);
      continue;
    }

    if (
      !value &&
      !(field.type === "checkbox" && isAshbyAcknowledgmentField(field)) &&
      !field.datePicker
    ) {
      continue;
    }
    if (!ashbyChoiceNeedsFill(field, value || "yes")) continue;

    if (field.type === "radio" && isAshbyYesNoChoiceField(field) && block) {
      if (setAshbyBooleanFromAnswer(block, value)) filledCount++;
      else {
        const radios = resolveAshbyRadioInputs(field);
        if (await setAshbyRadioFromAnswer(radios, value, field.label, field.element, clickOpts)) {
          filledCount++;
        }
      }
      await settleAfterAshbyField(block);
      continue;
    }
    if (field.type === "radio" && !isAshbyYesNoChoiceField(field)) {
      const radios = resolveAshbyRadioInputs(field);
      if (await setAshbyRadioFromAnswer(radios, value, field.label, field.element, clickOpts)) {
        filledCount++;
      }
      await settleAfterAshbyField(block);
      continue;
    }
    if (field.type === "checkbox" && field.input instanceof HTMLInputElement) {
      const checkboxes = resolveAshbyCheckboxGroupInputs(field);
      if (checkboxes.length > 1) {
        if (await setAshbyCheckboxGroupFromAnswer(checkboxes, value, clickOpts)) filledCount++;
      } else if (await fillAshbySingleCheckbox(field, value)) {
        filledCount++;
      }
      await settleAfterAshbyField(block);
      continue;
    }
    if (field.datePicker) {
      if (await fillAshbyDatePicker(field, value || "today")) filledCount++;
      await settleAfterAshbyField(block);
      continue;
    }
    if (shouldUseAshbyAsyncListFill(field, block)) {
      const fillValue = ashbyFieldIsLocation(field, block)
        ? ashbyLocationAnswer(value) || value
        : value;
      if (await fillAshbyAsyncListSelect(block, fillValue, ashbyFieldIsLocation(field, block))) {
        filledCount++;
      }
      await settleAfterAshbyField(block);
      continue;
    }
    if (field.customSelect && block) {
      if (value && (await setCustomSelectValue(block, value))) filledCount++;
      await settleAfterAshbyField(block);
      continue;
    }
    if (field.type === "select" && !field.customSelect) {
      const control = resolveAshbyControl(field);
      if (control instanceof HTMLSelectElement && value) {
        setAshbyInputValue(control, value);
        if (isAshbyFieldFilled(field)) filledCount++;
      }
      await settleAfterAshbyField(block);
      continue;
    }
    const control = resolveAshbyControl(field);
    if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) {
      const fillText =
        field.type === "number" ||
        (control instanceof HTMLInputElement && control.type === "number")
          ? coerceNumericFieldAnswer(value) || value
          : value;
      await typeAshbyInputValue(control, fillText, field.maxLength);
      if (isAshbyFieldFilled(field)) filledCount++;
      await settleAfterAshbyField(block);
    }
  }
  return filledCount;
}

/** Resume upload only — all text/select answers come from GPT. */
async function fillAshbyProfilePass(params: {
  pdfBytes?: ArrayBuffer | null;
  pdfFilename?: string | null;
}): Promise<number> {
  let filledCount = 0;
  for (const field of collectAshbyFormFields()) {
    if (field.type !== "file") continue;
    if (isAshbyCoverLetterField(field)) continue;
    if (!isAshbyResumeFieldPath(field.key) && !/resume|cv\b/i.test(field.label)) continue;
    if (!params.pdfBytes || !params.pdfFilename || !(field.input instanceof HTMLInputElement)) {
      continue;
    }
    await uploadAshbyResume(field.input, params.pdfBytes);
    filledCount++;
    await sleep(2000);
  }
  return filledCount;
}

/** Ashby-only scan + fill — all Ashby auto-apply logic lives in this file. */
export async function fillAshbyBidForm(params: {
  profileInfo: BidJobProfileInfo;
  answers: Record<string, string>;
  pdfBytes?: ArrayBuffer | null;
  pdfFilename?: string | null;
  coverLetterDocxBytes?: ArrayBuffer | null;
  autoSubmit?: boolean;
  skipNavigate?: boolean;
  fillMode?: "all" | "profile" | "answers";
  scanFields?: Array<{ key: string; label: string; type?: string; options?: string[] }>;
}): Promise<BidFillResult> {
  const {
    profileInfo,
    answers,
    pdfBytes,
    pdfFilename,
    coverLetterDocxBytes,
    autoSubmit,
    skipNavigate,
    fillMode = "all",
  } = params;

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

  if (fillMode === "profile" || fillMode === "all") {
    filledCount += await fillAshbyProfilePass({ pdfBytes, pdfFilename });
  }

  if (fillMode === "profile") {
    const autoResult = await maybeAutoSubmitBidApplication({
      platform: "ashby",
      autoSubmit,
      unanswered,
      fillMode,
    });
    return {
      ok: true,
      platform: "ashby",
      filledCount,
      unanswered,
      submitted: autoResult.submitted,
      submitClicked: autoResult.submitClicked === true,
    };
  }

  if (fillMode === "answers" && coverLetterDocxBytes) {
    if (await uploadAshbyCoverLetterDocx(coverLetterDocxBytes)) {
      filledCount++;
    } else {
      const clField = fields.find((f) => isAshbyCoverLetterField(f) && f.required);
      if (clField) pushAshbyUnanswered(unanswered, clField, unansweredKeys);
    }
  }

  for (const field of fields) {
    const fromAnswers = ashbyAnswerForField(field, answers);
    const value = ashbyResolvedFieldValue(field, answers, profileInfo);

    if (fillMode !== "answers") continue;
    if (field.type === "file") continue;
    if (!shouldFillAshbyAnswerField(field, value)) continue;

    const fieldBlock =
      resolveAshbyChoiceBlock(field) ?? findAshbyFieldBlock(field) ?? field.element;

    // Required EEOC / demographic self-ID → always pick decline / prefer-not-to-answer.
    if (isAshbyDemographicSelfIdField(field)) {
      if (await fillAshbyDemographicDecline(field) || isAshbyFieldFilledLive(field)) {
        filledCount++;
      } else {
        pushAshbyUnanswered(unanswered, field, unansweredKeys);
      }
      await settleAfterAshbyField(fieldBlock);
      continue;
    }

    if (field.type === "radio" && isAshbyYesNoChoiceField(field)) {
      const blocks = getAshbyFieldBlocksForFill(field);
      let filled = false;
      if (value && blocks.length > 0) {
        filled = blocks.every((block) => setAshbyBooleanFromAnswer(block, value));
        if (!filled) {
          filled = blocks.every((block) => isAshbyBooleanFilledForAnswer(block, value));
        }
      }
      // Fallback: some Ashby Yes/No UIs are native radios with Yes/No labels.
      if (!filled && value) {
        const radios = resolveAshbyRadioInputs(field);
        if (radios.length > 0) {
          filled = await setAshbyRadioFromAnswer(radios, value, field.label, field.element);
          if (!filled) {
            filled = isAshbyRadioFilledForAnswer(radios, value, field.label, field.element);
          }
        }
      }
      if (filled || isAshbyFieldFilledLive(field)) filledCount++;
      else if (field.required || value) pushAshbyUnanswered(unanswered, field, unansweredKeys);
      await settleAfterAshbyField(fieldBlock);
      continue;
    }

    if (field.type === "radio" && !isAshbyYesNoChoiceField(field)) {
      const radios = resolveAshbyRadioInputs(field);
      let filled = false;
      if (value && radios.length > 0) {
        filled = await setAshbyRadioFromAnswer(radios, value, field.label, field.element);
        if (!filled) {
          filled = isAshbyRadioFilledForAnswer(radios, value, field.label, field.element);
        }
      }
      if (filled || isAshbyFieldFilledLive(field)) filledCount++;
      else if (field.required || value) pushAshbyUnanswered(unanswered, field, unansweredKeys);
      await settleAfterAshbyField(fieldBlock);
      continue;
    }

    if (field.type === "checkbox" && field.input instanceof HTMLInputElement) {
      const checkboxes = resolveAshbyCheckboxGroupInputs(field);
      if (checkboxes.length > 1) {
        let filled = false;
        if (fromAnswers) {
          filled = await setAshbyCheckboxGroupFromAnswer(checkboxes, fromAnswers);
          if (!filled) filled = isAshbyCheckboxGroupFilledForAnswer(checkboxes, fromAnswers);
        }
        if (filled) filledCount++;
        else if (field.required || fromAnswers) {
          pushAshbyUnanswered(unanswered, field, unansweredKeys);
        }
      } else if (await fillAshbySingleCheckbox(field, fromAnswers)) {
        filledCount++;
      } else if (field.required || fromAnswers) {
        pushAshbyUnanswered(unanswered, field, unansweredKeys);
      }
      await settleAfterAshbyField(fieldBlock);
      continue;
    }

    if (shouldUseAshbyAsyncListFill(field, resolveAshbyChoiceBlock(field) ?? field.element)) {
      const block = resolveAshbyChoiceBlock(field) ?? field.element;
      const fillValue =
        block && ashbyFieldIsLocation(field, block)
          ? ashbyLocationAnswer(value) || value
          : value;
      if (
        block &&
        fillValue &&
        (await fillAshbyAsyncListSelect(block, fillValue, ashbyFieldIsLocation(field, block)))
      ) {
        filledCount++;
      } else if (field.required || fromAnswers) {
        pushAshbyUnanswered(unanswered, field, unansweredKeys);
      }
      await settleAfterAshbyField(block);
      continue;
    }

    if (field.customSelect && field.element) {
      const block = findAshbyFieldBlock(field) ?? field.element;
      if (fromAnswers && (await setCustomSelectValue(block, fromAnswers))) filledCount++;
      else if (isAshbyFieldFilledLive(field)) filledCount++;
      else if (field.required || fromAnswers) pushAshbyUnanswered(unanswered, field, unansweredKeys);
      await settleAfterAshbyField(block);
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
      await settleAfterAshbyField(fieldBlock);
      continue;
    }

    if (field.datePicker) {
      if (await fillAshbyDatePicker(field, value || "today")) filledCount++;
      else if (field.required || fromAnswers) pushAshbyUnanswered(unanswered, field, unansweredKeys);
      await settleAfterAshbyField(fieldBlock);
      continue;
    }

    const textValue = value;
    if (!textValue) {
      if (field.required) pushAshbyUnanswered(unanswered, field, unansweredKeys);
      continue;
    }

    const control = resolveAshbyControl(field);
    if (!control) {
      if (field.required) pushAshbyUnanswered(unanswered, field, unansweredKeys);
      continue;
    }
    if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) {
      const fillText =
        field.type === "number" ||
        (control instanceof HTMLInputElement && control.type === "number")
          ? coerceNumericFieldAnswer(textValue) || textValue
          : textValue;
      await typeAshbyInputValue(control, fillText, field.maxLength);
    } else if (control instanceof HTMLSelectElement) {
      setAshbyInputValue(control, textValue, field.maxLength);
    }
    field.input = control;
    if (isAshbyFieldFilled(field)) filledCount++;
    else if (field.required || fromAnswers) pushAshbyUnanswered(unanswered, field, unansweredKeys);
    await settleAfterAshbyField(fieldBlock);
  }

  if (fillMode === "answers") {
    await sleep(400);
    filledCount += await retryAshbyAnswerFields(fields, answers, profileInfo);
    unanswered.length = 0;
    unansweredKeys.clear();
    unanswered.push(...reconcileAshbyUnanswered(answers, profileInfo));
  }

  let submitted = false;
  let submitClicked = false;
  const autoResult = await maybeAutoSubmitBidApplication({
    platform: "ashby",
    autoSubmit,
    unanswered,
    fillMode,
  });
  submitted = autoResult.submitted;
  submitClicked = autoResult.submitClicked === true;

  return {
    ok: true,
    platform: "ashby",
    filledCount,
    unanswered,
    submitted,
    submitClicked,
  };
}
