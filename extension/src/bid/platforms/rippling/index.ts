import { AUTOCOMPLETE_OPTIONS_SETTLE_MS, type BidFillResult, type BidFormField } from "../../shared/types";
import type { BidJobProfileInfo } from "../../shared/api";
import {
  isCustomSelectFilled,
  readCustomSelectOptions,
  setCustomSelectValue,
} from "../../shared/custom-select";
import {
  normalizeQuestionKey,
  questionLabelForMatch,
} from "../../../chatgpt-parse";
import { normalizeEmail, normalizeLinkedInUrl } from "../../../linkedin-url";
import { filterGptScanFields, GPT_ONLY_BID_STRATEGY } from "../../shared/gpt-policy";
import { maybeAutoSubmitBidApplication } from "../../shared/submit";
import {
  COVER_LETTER_DOCX_FILENAME,
  COVER_LETTER_DOCX_MIME,
  isCoverLetterFileFieldLabel,
} from "../../../cover-letter-docx";

/** Rippling bid policy — GPT for all non-file fields. */
export const RIPPLING_BID_STRATEGY = GPT_ONLY_BID_STRATEGY;

/** Always decline SMS/text-message opt-in before submit. */
export const RIPPLING_SMS_CONSENT = "no" as const;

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
    'input:not([type="hidden"]), textarea, select, [role="combobox"], [role="radiogroup"], [role="group"], [role="checkbox"], input[type="file"]'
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

function ripplingIsNumberedQuestionLabel(text: string): boolean {
  return /^\d+[a-z]?\.\s+\S/i.test(text.trim());
}

function ripplingIsNoiseLabel(text: string): boolean {
  const key = normalizeText(text);
  if (ripplingIsNumberedQuestionLabel(text)) return false;
  return (
    key.length < 12 ||
    /^(clear selection|add comment|apply|submit)$/i.test(key) ||
    /^by clicking/i.test(key)
  );
}

function ripplingShortPromptLabel(label: string, _options?: string[]): string {
  const cleaned = cleanFieldLabel(label);
  const numbered = cleaned.match(/^(\d+[a-z]?)\.\s*/i);
  const prefix = numbered?.[1] || "";
  if (cleaned.length > 180) {
    if (/certify|agree|acknowledge|equal employment|eoe/i.test(cleaned)) {
      return prefix ? `${prefix}. Legal acknowledgment` : "Legal acknowledgment";
    }
    const snippet = cleaned.slice(0, 120).replace(/\s+\S*$/, "").trim();
    return prefix ? `${prefix}. ${snippet}…` : `${snippet}…`;
  }
  return cleaned;
}

function ripplingOptionMatches(target: string, option: string): boolean {
  const t = normalizeText(target);
  const o = normalizeText(option);
  if (!t || !o) return false;
  if (o === t || o.includes(t) || t.includes(o)) return true;
  if (/^yes$/i.test(target.trim()) && /^yes$/i.test(option.trim())) return true;
  if (/^no$/i.test(target.trim()) && /^no$/i.test(option.trim())) return true;
  return false;
}

function ripplingSelectCombobox(block: HTMLElement): HTMLElement | null {
  return (
    block.querySelector<HTMLElement>('[data-testid="select-controller"] [role="combobox"]') ??
    block.querySelector<HTMLElement>('[role="combobox"]')
  );
}

function ripplingSelectCurrentValue(block: HTMLElement): string {
  const combobox = ripplingSelectCombobox(block);
  if (!combobox) return "";
  const placeholder = combobox.querySelector("p");
  if (placeholder?.textContent?.trim()) return placeholder.textContent.trim();
  return (combobox.textContent || "").replace(/\s+/g, " ").trim();
}

function isRipplingCustomSelectFilled(block: HTMLElement): boolean {
  const current = ripplingSelectCurrentValue(block);
  if (!current) return false;
  return !/^(select|choose|pick|please select)/i.test(current);
}

async function readRipplingSelectOptions(block: HTMLElement): Promise<string[]> {
  const combobox = ripplingSelectCombobox(block);
  if (!combobox) return [];

  combobox.scrollIntoView({ block: "center", behavior: "instant" });
  combobox.click();
  await sleep(450);

  const options = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
    .map((el) => (el.textContent || "").replace(/\s+/g, " ").trim())
    .filter(Boolean);

  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await sleep(150);
  return options;
}

async function setRipplingCustomSelectValue(block: HTMLElement, value: string): Promise<boolean> {
  const trimmed = value.trim();
  if (!trimmed) return false;

  const combobox = ripplingSelectCombobox(block);
  if (!combobox) return false;

  const current = ripplingSelectCurrentValue(block);
  if (current && ripplingOptionMatches(trimmed, current)) return true;

  combobox.scrollIntoView({ block: "center", behavior: "instant" });
  combobox.focus();
  combobox.click();
  const controller = block.querySelector<HTMLElement>('[data-testid="select-controller"]');
  if (controller && controller !== combobox) controller.click();
  await sleep(500);

  let options = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).filter(
    (el) => !!(el.textContent || "").trim()
  );
  if (options.length === 0) {
    combobox.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true })
    );
    await sleep(250);
    options = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).filter(
      (el) => !!(el.textContent || "").trim()
    );
  }

  for (const opt of options) {
    const text = (opt.textContent || "").replace(/\s+/g, " ").trim();
    if (ripplingOptionMatches(trimmed, text)) {
      opt.scrollIntoView({ block: "nearest", behavior: "instant" });
      opt.click();
      await sleep(300);
      return isRipplingCustomSelectFilled(block);
    }
  }

  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await sleep(100);
  return false;
}

export function ripplingCurrentlyEmployedAnswer(
  label: string,
  options?: string[]
): string | null {
  const cleaned = cleanFieldLabel(label).toLowerCase();
  if (!/currently employed/.test(cleaned)) return null;
  const match = cleaned.match(/^(\d+[a-z]?)\./);
  const num = match?.[1] || "";
  const pick = (target: string) =>
    options?.find((opt) => normalizeText(opt) === normalizeText(target)) ?? target;
  if (num.startsWith("16")) return pick("NO");
  if (num.startsWith("15")) return pick("YES");
  return null;
}

function findRipplingFieldBlockForField(field: BidFormField): HTMLElement {
  if (field.key === "rippling-sms_opt_in") {
    const radioGroup = ripplingApplicationRoot().querySelector<HTMLElement>(
      '[data-testid="sms_opt_in"]'
    );
    const block = radioGroup?.closest<HTMLElement>('[data-testid="field"]');
    if (block) return block;
  }
  const oid = field.key.replace(/^rippling-/, "");
  if (oid.startsWith("customQuestions.")) {
    const control = document.querySelector<HTMLElement>(`[data-testid="${CSS.escape(oid)}"]`);
    const block = control?.closest<HTMLElement>('[data-testid="field"]');
    if (block) return block;
  }
  return findRipplingFieldBlock(field.label) ?? field.element;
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

function ripplingSectionRequired(fieldEl: HTMLElement): boolean {
  const section =
    fieldEl.closest(".marginY--36") ?? fieldEl.closest('[class*="marginY"]');
  if (!section) return false;
  const labelP = section.querySelector<HTMLElement>(".paddingX--16 p, p");
  if (!labelP) return false;
  if (labelP.querySelector("[class*='yxg8r']")) return true;
  return /[\*✱]/.test(labelP.textContent || "");
}

function ripplingCustomQuestionRequired(fieldEl: HTMLElement): boolean {
  if (ripplingFieldRequiredFromBlock(fieldEl)) return true;
  if (ripplingSectionRequired(fieldEl)) return true;
  if (ripplingSplitDateContainer(fieldEl)) {
    const { month } = ripplingSplitDateInputs(fieldEl);
    if (month?.getAttribute("aria-required") === "true") return true;
  }
  if (
    fieldEl.querySelector(
      'textarea[required], input[required], input[aria-required="true"], textarea[aria-required="true"]'
    )
  ) {
    return true;
  }
  return false;
}

function ripplingCustomControlTestId(fieldEl: HTMLElement, label: string): string {
  for (const el of fieldEl.querySelectorAll<HTMLElement>("[data-testid]")) {
    const id = el.getAttribute("data-testid") || "";
    if (id.startsWith("input-customQuestions.")) return id.slice("input-".length);
    if (id.startsWith("customQuestions.")) return id;
  }
  return normalizeText(label);
}

function ripplingCheckboxOptionsFromGroup(group: HTMLElement): {
  groupInputs: HTMLElement[];
  options: string[];
} {
  const divBoxes = Array.from(group.querySelectorAll<HTMLElement>('[role="checkbox"]'));
  const nativeBoxes = Array.from(
    group.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
  ).filter((box) => !box.disabled);
  const groupInputs = (divBoxes.length ? divBoxes : nativeBoxes) as HTMLElement[];
  const options = groupInputs.map((node) => ripplingCheckboxOptionLabel(node));
  return { groupInputs, options };
}

function ripplingCheckboxOptionLabel(node: HTMLElement): string {
  const dataValue = node.getAttribute("data-value")?.trim();
  if (dataValue) return dataValue;
  const aria = node.getAttribute("aria-label")?.trim();
  if (aria) return aria;
  if (node instanceof HTMLInputElement) return optionLabelForRipplingInput(node);
  const text = node.querySelector("p")?.textContent?.trim();
  if (text) return text;
  return (node.textContent || "").replace(/\s+/g, " ").trim() || "Option";
}

function ripplingClickCheckbox(node: HTMLElement): void {
  if (node.getAttribute("aria-checked") === "true") return;
  if (node.getAttribute("role") === "checkbox") {
    node.click();
    return;
  }
  const wrapper = node.closest<HTMLElement>('[role="checkbox"]');
  (wrapper ?? node).click();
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

  const checkboxGroup =
    fieldEl.querySelector<HTMLElement>('[role="group"]') ??
    (fieldEl.querySelector('[role="checkbox"], input[type="checkbox"]')?.closest<HTMLElement>(
      '[role="group"]'
    ) ??
      fieldEl);
  const { groupInputs: checkboxInputs, options: checkboxOptions } =
    ripplingCheckboxOptionsFromGroup(checkboxGroup);
  if (checkboxInputs.length >= 1 && checkboxOptions.length >= 1) {
    const testId =
      checkboxGroup.getAttribute("data-testid") || checkboxGroup.id || normalizeText(label);
    const promptLabel = ripplingShortPromptLabel(label, checkboxOptions);
    return {
      key: `rippling-${testId}`,
      label: promptLabel,
      type: "checkbox",
      required: ripplingCustomQuestionRequired(fieldEl),
      element: fieldEl,
      input: checkboxInputs[0] as unknown as HTMLInputElement,
      groupInputs: checkboxInputs as unknown as HTMLInputElement[],
      options: checkboxOptions,
      choiceMode: "single",
    };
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
    label: ripplingShortPromptLabel(label, mapped.options),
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
    ripplingSplitDate: mapped.ripplingSplitDate,
  };
}

function collectRipplingCheckboxGroupFields(seen: Set<string>): BidFormField[] {
  const fields: BidFormField[] = [];
  const root = ripplingApplicationRoot();

  root
    .querySelectorAll<HTMLElement>('[data-testid^="customQuestions."][role="group"]')
    .forEach((group) => {
      const fieldEl = group.closest<HTMLElement>('[data-testid="field"]');
      if (!fieldEl) return;

      const testId = group.getAttribute("data-testid") || group.id;
      if (!testId || seen.has(testId)) return;

      const { groupInputs, options } = ripplingCheckboxOptionsFromGroup(group);
      if (groupInputs.length < 1 || options.length < 1) return;

      const section =
        fieldEl.closest(".marginY--36") ?? fieldEl.closest('[class*="marginY"]');
      const rawLabel = section
        ? ripplingQuestionLabelFromSection(section as HTMLElement)
        : ripplingCustomQuestionLabel(fieldEl);

      seen.add(testId);
      fields.push({
        key: `rippling-${testId}`,
        label: ripplingShortPromptLabel(rawLabel || options[0], options),
        type: "checkbox",
        required: ripplingCustomQuestionRequired(fieldEl),
        element: fieldEl,
        input: groupInputs[0] as unknown as HTMLInputElement,
        groupInputs: groupInputs as unknown as HTMLInputElement[],
        options,
        choiceMode: "single",
      });
    });

  return fields;
}

function collectRipplingUnlabeledQuestionFields(seen: Set<string>): BidFormField[] {
  const fields: BidFormField[] = [];
  const root = ripplingApplicationRoot();

  const addField = (fieldEl: HTMLElement, label: string, stableKey?: string) => {
    const dedupeKey = stableKey || normalizeText(label);
    if (!dedupeKey || seen.has(dedupeKey)) return;
    if (ripplingHasStandardLabel(fieldEl)) return;
    if (ripplingSkipFieldBlock(fieldEl)) return;

    const field = buildRipplingQuestionField(fieldEl, label);
    if (!field) return;
    seen.add(dedupeKey);
    seen.add(field.key.replace(/^rippling-/, ""));
    fields.push(field);
  };

  for (const field of collectRipplingCheckboxGroupFields(seen)) {
    fields.push(field);
  }

  root.querySelectorAll<HTMLElement>('form [data-testid="field"]').forEach((fieldEl) => {
    const label = ripplingCustomQuestionLabel(fieldEl);
    if (label) {
      const testId = ripplingCustomControlTestId(fieldEl, label);
      addField(fieldEl, label, testId.startsWith("customQuestions.") ? testId : undefined);
    }
  });

  root.querySelectorAll<HTMLElement>('form [class*="marginY"]').forEach((section) => {
    const label = ripplingQuestionLabelFromSection(section);
    if (!label) return;
    const fieldEl = section.querySelector<HTMLElement>('[data-testid="field"]');
    if (fieldEl) {
      const testId = ripplingCustomControlTestId(fieldEl, label);
      addField(fieldEl, label, testId.startsWith("customQuestions.") ? testId : undefined);
    }
  });

  return fields;
}

function isRipplingSelectBlock(block: HTMLElement): boolean {
  return !!block.querySelector('[data-testid="select-controller"]');
}

async function fillRipplingSelectField(block: HTMLElement, value: string): Promise<boolean> {
  if (isRipplingSelectBlock(block)) return setRipplingCustomSelectValue(block, value);
  return setCustomSelectValue(block, value);
}

function isRipplingResumeField(field: BidFormField): boolean {
  const label = normalizeText(field.label);
  if (label.includes("resume") || label.includes("cv")) return true;
  return !!field.element?.querySelector('input[data-testid="input-resume"]');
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

function ripplingLocationSearchAttempts(location: string): string[] {
  const trimmed = location.trim();
  if (!trimmed) return [];
  const city = ripplingLocationSearchText(trimmed);
  const cityState = trimmed
    .split(",")
    .slice(0, 2)
    .map((p) => p.trim())
    .filter(Boolean)
    .join(", ");
  return Array.from(new Set([city, cityState, trimmed].filter(Boolean)));
}

function ripplingPlaceIdInput(block?: HTMLElement | null): HTMLInputElement | null {
  const root = block ?? document;
  return (
    root.querySelector<HTMLInputElement>(
      '[data-testid="input-externalPlaceId"], [data-testid="externalPlaceId"], input[name*="PlaceId" i], input[name*="place_id" i]'
    ) ||
    document.querySelector<HTMLInputElement>(
      '[data-testid="input-externalPlaceId"], [data-testid="externalPlaceId"], input[name*="PlaceId" i], input[name*="place_id" i]'
    )
  );
}

function ripplingLocationLooksSelected(input: HTMLInputElement, desired?: string): boolean {
  const value = (input.value || "").trim();
  if (!value) return false;
  if (value.length >= 3) {
    if (!desired) return true;
    const want = normalizeText(ripplingLocationSearchText(desired));
    const got = normalizeText(value);
    if (!want) return true;
    return got.includes(want) || want.includes(got.split(",")[0] || got);
  }
  return false;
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

async function selectRipplingListOption(
  _block: HTMLElement,
  input: HTMLInputElement,
  options: HTMLElement[]
): Promise<void> {
  if (options.length > 0) {
    options[0].scrollIntoView({ block: "nearest", behavior: "instant" });
    options[0].click();
    await sleep(250);
  }
  // Keyboard fallback — some Rippling location widgets ignore option clicks.
  input.focus({ preventScroll: true });
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true, cancelable: true })
  );
  await sleep(80);
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true })
  );
  await sleep(200);
}

async function waitForRipplingLocationAccepted(
  block: HTMLElement,
  input: HTMLInputElement,
  desired: string,
  timeoutMs = 2500
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const placeId = ripplingPlaceIdInput(block);
    if (placeId?.value?.trim() && ripplingLocationLooksSelected(input, desired)) return true;
    if (ripplingLocationLooksSelected(input, desired) && input.getAttribute("aria-expanded") === "false") {
      // Visible value stuck after selection even when placeId is slow/missing.
      await sleep(200);
      if (ripplingPlaceIdInput(block)?.value?.trim()) return true;
      if (ripplingLocationLooksSelected(input, desired)) return true;
    }
    await sleep(100);
  }
  const placeId = ripplingPlaceIdInput(block);
  if (placeId?.value?.trim() && ripplingLocationLooksSelected(input, desired)) return true;
  // Accept city/state text selection when Rippling no longer writes externalPlaceId.
  return ripplingLocationLooksSelected(input, desired);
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
    const placeId = ripplingPlaceIdInput(block);
    if (placeId?.value?.trim() && ripplingLocationLooksSelected(input, trimmed)) return true;
    if (ripplingLocationLooksSelected(input, trimmed) && input.getAttribute("aria-expanded") === "false") {
      return true;
    }
  } else if (input.value?.trim() && normalizeText(input.value) === normalizeText(trimmed)) {
    return true;
  }

  const attempts = isLocation ? ripplingLocationSearchAttempts(trimmed) : [trimmed];
  input.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(100);

  for (const searchText of attempts) {
    await typeIntoRipplingListInput(input, searchText);
    await sleep(isLocation ? 850 : 650);

    let options = await waitForRipplingListOptions(block, isLocation ? 7000 : 5500);
    if (options.length === 0) {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true })
      );
      await sleep(150);
      options = await waitForRipplingListOptions(block, 3500);
    }

    if (options.length === 0) continue;

    await selectRipplingListOption(block, input, options);
    input.blur();

    if (isLocation) {
      if (await waitForRipplingLocationAccepted(block, input, trimmed)) return true;
      continue;
    }
    if (input.value?.trim()) return true;
  }

  // Last resort for location: commit typed city text (some boards are plain short-answer).
  if (isLocation && input.value?.trim()) {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true })
    );
    await sleep(200);
    input.blur();
    if (await waitForRipplingLocationAccepted(block, input, trimmed, 1200)) return true;
  }

  input.blur();
  return false;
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
  if (block.querySelector('[data-testid="location"]')) return true;
  if (ripplingPlaceIdInput(block)) return true;
  if (ripplingIsNumberedQuestionLabel(label)) return false;
  const key = normalizeText(label);
  if (/time\s*zone|timezone|utc\s*offset|\butc[+\-−]?\s*\d/i.test(key)) return false;
  return (
    key === "location" ||
    key.startsWith("location ") ||
    key.includes("location city") ||
    key.includes("city only") ||
    key === "your location" ||
    key.startsWith("your location ") ||
    key.includes("where are you located") ||
    key.includes("current location")
  );
}

function ripplingSplitDateContainer(block: HTMLElement): HTMLElement | null {
  return block.querySelector<HTMLElement>('[data-title="Date"]');
}

function padRipplingDatePart(value: string, width: number): string {
  const digits = value.replace(/\D/g, "");
  if (!digits) return "";
  return digits.padStart(width, "0").slice(-width);
}

const RIPPLING_MONTH_NAMES = [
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

function parseRipplingDateAnswer(answer: string): { month: string; day: string; year: string } | null {
  const trimmed = answer.trim();
  if (!trimmed) return null;

  const slashFull = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slashFull) {
    return {
      month: padRipplingDatePart(slashFull[1], 2),
      day: padRipplingDatePart(slashFull[2], 2),
      year: slashFull[3],
    };
  }

  const slashMonthYear = trimmed.match(/^(\d{1,2})[./-](\d{4})$/);
  if (slashMonthYear) {
    return {
      month: padRipplingDatePart(slashMonthYear[1], 2),
      day: "01",
      year: slashMonthYear[2],
    };
  }

  const iso = trimmed.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/);
  if (iso) {
    return {
      month: padRipplingDatePart(iso[2], 2),
      day: padRipplingDatePart(iso[3] || "1", 2),
      year: iso[1],
    };
  }

  const monthYear = trimmed.match(/^([A-Za-z]+)\s+(\d{4})$/);
  if (monthYear) {
    const monthIndex = RIPPLING_MONTH_NAMES.findIndex(
      (name) => name === normalizeText(monthYear[1]) || name.startsWith(normalizeText(monthYear[1]))
    );
    if (monthIndex >= 0) {
      return {
        month: padRipplingDatePart(String(monthIndex + 1), 2),
        day: "01",
        year: monthYear[2],
      };
    }
  }

  const monthYearDot = trimmed.match(/^(\d{1,2})\.(\d{4})$/);
  if (monthYearDot) {
    return {
      month: padRipplingDatePart(monthYearDot[1], 2),
      day: "01",
      year: monthYearDot[2],
    };
  }

  const embeddedMonthYear = trimmed.match(/([A-Za-z]{3,9})\s+(\d{4})/);
  if (embeddedMonthYear) {
    const monthIndex = RIPPLING_MONTH_NAMES.findIndex(
      (name) =>
        name === normalizeText(embeddedMonthYear[1]) ||
        name.startsWith(normalizeText(embeddedMonthYear[1]))
    );
    if (monthIndex >= 0) {
      return {
        month: padRipplingDatePart(String(monthIndex + 1), 2),
        day: "01",
        year: embeddedMonthYear[2],
      };
    }
  }

  const embeddedNumeric = trimmed.match(/(\d{1,2})[./-](\d{4})/);
  if (embeddedNumeric) {
    const monthNum = parseInt(embeddedNumeric[1], 10);
    if (monthNum >= 1 && monthNum <= 12) {
      return {
        month: padRipplingDatePart(embeddedNumeric[1], 2),
        day: "01",
        year: embeddedNumeric[2],
      };
    }
  }

  return null;
}

function ripplingTodayDateParts(): { month: string; day: string; year: string } {
  const now = new Date();
  return {
    month: padRipplingDatePart(String(now.getMonth() + 1), 2),
    day: padRipplingDatePart(String(now.getDate()), 2),
    year: String(now.getFullYear()),
  };
}

function ripplingDatePartsForField(
  field: BidFormField,
  answer: string
): { month: string; day: string; year: string } | null {
  const parsed = parseRipplingDateAnswer(answer);
  if (parsed) return parsed;
  const labelKey = normalizeText(cleanFieldLabel(field.label));
  if (labelKey.includes("date") && !labelKey.includes("start") && !labelKey.includes("end")) {
    return ripplingTodayDateParts();
  }
  return null;
}

function ripplingSplitDateInputs(block: HTMLElement): {
  month: HTMLInputElement | null;
  day: HTMLInputElement | null;
  year: HTMLInputElement | null;
} {
  const container = ripplingSplitDateContainer(block);
  if (!container) return { month: null, day: null, year: null };
  return {
    month: container.querySelector<HTMLInputElement>('input[data-testid="input-month"], input[data-input="month"]'),
    day: container.querySelector<HTMLInputElement>('input[data-testid="input-day"], input[data-input="day"]'),
    year: container.querySelector<HTMLInputElement>('input[data-testid="input-year"], input[data-input="year"]'),
  };
}

function isRipplingSplitDateFilled(block: HTMLElement): boolean {
  const { month, day, year } = ripplingSplitDateInputs(block);
  const monthVal = (month?.value || "").trim();
  const dayVal = (day?.value || "").trim();
  const yearVal = (year?.value || "").trim();
  if (monthVal && yearVal) {
    if (dayVal) return true;
    if (day?.getAttribute("aria-required") !== "true") return true;
  }
  return false;
}

async function typeRipplingDateSpinInput(input: HTMLInputElement, value: string): Promise<void> {
  input.focus({ preventScroll: true });
  input.click();
  await sleep(40);
  setReactInputValue(input, "");
  input.dispatchEvent(
    new InputEvent("input", { bubbles: true, cancelable: true, inputType: "deleteContentBackward" })
  );
  await sleep(30);
  for (const char of value) {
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
    await sleep(20);
  }
  input.dispatchEvent(new Event("change", { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }));
  input.blur();
  await sleep(60);
}

async function fillRipplingSplitDate(block: HTMLElement, answer: string): Promise<boolean> {
  const parts = parseRipplingDateAnswer(answer);
  if (!parts) return false;

  const { month, day, year } = ripplingSplitDateInputs(block);
  if (!month || !year) return false;

  block.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(80);
  await typeRipplingDateSpinInput(month, parts.month);
  if (day) await typeRipplingDateSpinInput(day, parts.day || "01");
  await typeRipplingDateSpinInput(year, parts.year);
  await sleep(120);
  return isRipplingSplitDateFilled(block);
}

export function ripplingEmploymentDateAnswer(
  label: string,
  profile: Record<string, unknown> | null | undefined
): string | null {
  const cleaned = cleanFieldLabel(label).toLowerCase();
  if (!/start date|end date/.test(cleaned)) return null;

  const sectionNum = cleaned.match(/^(\d+[a-z]?)\./)?.[1] || "";
  let expIndex = -1;
  if (sectionNum.startsWith("15")) expIndex = 0;
  else if (sectionNum.startsWith("16")) expIndex = 1;
  else return null;

  const exp = profile?.experience;
  if (!Array.isArray(exp) || !exp[expIndex] || typeof exp[expIndex] !== "object") return null;
  const job = exp[expIndex] as { startDate?: string; endDate?: string };

  const raw = /start date/.test(cleaned) ? job.startDate : job.endDate;
  if (!raw?.trim()) return null;
  if (/present|current/i.test(raw)) return null;

  const parts = parseRipplingDateAnswer(raw) ?? parseRipplingDateAnswer(raw.replace(/\./g, "/"));
  if (!parts) return null;
  return `${parts.month}/${parts.day}/${parts.year}`;
}

function shouldUseRipplingAsyncListFill(field: BidFormField, block: HTMLElement): boolean {
  return !!(field.ripplingAsyncListSelect || ripplingBlockAsyncListInput(block));
}

function ripplingPrimaryInput(block: HTMLElement): HTMLElement | null {
  if (ripplingSplitDateContainer(block)) {
    const { month } = ripplingSplitDateInputs(block);
    if (month) return month;
  }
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
  ripplingSplitDate?: boolean;
} {
  if (block.querySelector('input[data-testid="input-resume"], input[data-testid="input-cover_letter"]')) {
    return { type: "file" };
  }
  if (ripplingSplitDateContainer(block)) {
    return { type: "text", ripplingSplitDate: true };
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
      ripplingSplitDate: mapped.ripplingSplitDate,
    });
  });

  for (const field of collectRipplingUnlabeledQuestionFields(seen)) {
    fields.push(field);
  }

  return fields;
}

export function filterRipplingScanFields(fields: BidFormField[]): BidFormField[] {
  // Rippling EEO / pronouns / LinkedIn / cover letter are usually optional — GPT only for required.
  return filterGptScanFields(fields).filter((field) => field.required === true);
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
          'input:not([type="hidden"]), textarea, select, [role="combobox"], [role="radiogroup"], [role="group"], [role="checkbox"], input[type="file"]'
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

function isRipplingSmsField(field: BidFormField): boolean {
  return (
    field.key === "rippling-sms_opt_in" ||
    !!field.element?.querySelector('[data-testid="sms_opt_in"]')
  );
}

function ripplingSmsNoAnswer(field: BidFormField): string {
  for (const opt of field.options ?? []) {
    if (/do not consent/i.test(opt)) return opt;
    if (/^no\b/i.test(opt.trim())) return opt;
  }
  return "No - I do not consent to receiving text messages";
}

function setRipplingSmsOptInNo(): boolean {
  const radioGroup = ripplingApplicationRoot().querySelector<HTMLElement>(
    '[data-testid="sms_opt_in"][role="radiogroup"]'
  );
  if (!radioGroup) return false;

  const checked = radioGroup.querySelector('[data-value="false"][aria-checked="true"]');
  if (checked) return true;

  const noRadio =
    radioGroup.querySelector<HTMLElement>('[data-value="false"][role="radio"]') ??
    Array.from(radioGroup.querySelectorAll<HTMLElement>('[role="radio"]')).find((node) =>
      /do not consent|^no\b/i.test(ripplingRadioOptionLabel(node))
    );
  if (!noRadio) return false;

  ripplingClickRadio(noRadio);
  return !!radioGroup.querySelector('[data-value="false"][aria-checked="true"]');
}

async function fillRipplingSmsConsentNo(answers: Record<string, string>): Promise<boolean> {
  const sms = collectRipplingSmsField();
  if (!sms) return false;

  window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" });
  await sleep(350);

  const answer = ripplingAnswerForField(sms, answers) || ripplingSmsNoAnswer(sms);
  if (setRipplingRadioFromAnswer(ripplingLiveRadioInputs(sms), answer)) return true;
  return setRipplingSmsOptInNo();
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
    // Not GPT-scanned unless the form marks it required; fill still forces No via fillRipplingSmsConsentNo.
    required: ripplingFieldRequiredFromBlock(fieldEl) || ripplingCustomQuestionRequired(fieldEl),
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
    ripplingSplitDate: !!domMapped?.ripplingSplitDate,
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
    } else if (snap.type === "checkbox") {
      field.type = "checkbox";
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

/** Answer fill: reuse scan snapshot options — do not scroll or re-open every select. */
async function bindRipplingLiveFieldsFromScan(
  scanFields: RipplingScanSnapshot[]
): Promise<BidFormField[]> {
  await waitForRipplingApplicationReady();
  const fields = mergeRipplingScanSnapshot(collectRipplingFormFields(), scanFields);
  for (const field of fields) {
    const block = findRipplingFieldBlockForField(field);
    if (block) field.element = block;

    if (field.type === "radio") {
      const radioGroup = block?.querySelector<HTMLElement>('[role="radiogroup"]');
      if (radioGroup) {
        const { groupInputs, options } = ripplingRadioOptionsFromGroup(radioGroup);
        if (options.length && !field.options?.length) field.options = options;
        if (groupInputs.length) field.groupInputs = groupInputs as unknown as HTMLInputElement[];
      }
      continue;
    }

    if (field.type === "checkbox") {
      const group =
        block?.querySelector<HTMLElement>('[role="group"]') ??
        (block?.querySelector('[role="checkbox"], input[type="checkbox"]')?.closest<HTMLElement>(
          '[role="group"]'
        ) ??
          block);
      if (group) {
        const { groupInputs, options } = ripplingCheckboxOptionsFromGroup(group);
        if (options.length && !field.options?.length) field.options = options;
        if (groupInputs.length) field.groupInputs = groupInputs as unknown as HTMLInputElement[];
      }
      continue;
    }

    if (field.ripplingSplitDate || (block && ripplingSplitDateContainer(block))) {
      field.ripplingSplitDate = true;
    }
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
    const block = findRipplingFieldBlockForField(field);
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

    if (field.type === "checkbox") {
      const group =
        block?.querySelector<HTMLElement>('[role="group"]') ??
        (block?.querySelector('[role="checkbox"], input[type="checkbox"]')?.closest<HTMLElement>(
          '[role="group"]'
        ) ??
          block);
      if (group) {
        const { groupInputs, options } = ripplingCheckboxOptionsFromGroup(group);
        if (options.length) field.options = options;
        if (groupInputs.length) field.groupInputs = groupInputs as unknown as HTMLInputElement[];
      }
      continue;
    }

    if (field.ripplingSplitDate || (block && ripplingSplitDateContainer(block))) {
      field.ripplingSplitDate = true;
      continue;
    }

    if (field.ripplingAsyncListSelect) {
      field.options = undefined;
      continue;
    }

    if (!field.customSelect || !field.element) continue;
    if (options?.skipOptionDiscovery && field.options?.length) continue;
    const clicked = isRipplingSelectBlock(block)
      ? await readRipplingSelectOptions(block)
      : await readCustomSelectOptions(block);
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
  const cleaned = cleanFieldLabel(label);
  const key = normalizeText(cleaned);
  const numbered = cleaned.match(/^\d+[a-z]?\.\s*(.+)$/i);
  const component = normalizeText(numbered?.[1] || cleaned);
  const locationParts = parseRipplingProfileLocationParts(profile.location);

  if (component === "city" || component === "city state" || component === "city and state") {
    if (component.includes("state") && locationParts.city && locationParts.state) {
      return `${locationParts.city}, ${locationParts.state}`;
    }
    return locationParts.city;
  }
  if (component === "state") return locationParts.state;
  if (component === "postal code" || component === "zip code" || component === "zip") {
    return locationParts.zip;
  }

  if (key.includes("first name")) return profile.name.split(" ")[0] ?? profile.name;
  if (key.includes("last name")) return profile.name.split(" ").slice(1).join(" ") || profile.name;
  if (key.includes("email")) return normalizeEmail(profile.email);
  if (key.includes("phone")) return stripPhoneCountryCode(profile.phone);
  if (key.includes("linkedin")) return normalizeLinkedInUrl(profile.linkedin);
  if (key.includes("signature") && key.includes("full name")) return profile.name;
  if (key.includes("location")) return profile.location;
  return null;
}

function parseRipplingProfileLocationParts(location: string): {
  city: string;
  state: string;
  zip: string;
} {
  const trimmed = location.trim();
  if (!trimmed) return { city: "", state: "", zip: "" };
  const parts = trimmed.split(",").map((p) => p.trim()).filter(Boolean);
  const zipMatch = trimmed.match(/\b(\d{5}(?:-\d{4})?)\b/);
  return {
    city: parts[0] || "",
    state: (parts[1] || "").replace(/\d+/g, "").trim(),
    zip: zipMatch?.[1] || "",
  };
}

export function ripplingStreetFromProfileRecord(
  profile: Record<string, unknown> | null | undefined
): string {
  if (!profile) return "";
  const direct =
    (typeof profile.street === "string" && profile.street.trim()) ||
    (typeof profile.address === "string" && profile.address.trim()) ||
    "";
  if (direct) return direct;
  const addr = profile.address;
  if (addr && typeof addr === "object") {
    const street = (addr as Record<string, unknown>).street;
    if (typeof street === "string" && street.trim()) return street.trim();
  }
  return "";
}

export function ripplingAddressComponentAnswer(
  label: string,
  profileInfo: BidJobProfileInfo,
  profileRecord?: Record<string, unknown> | null
): string | null {
  const cleaned = cleanFieldLabel(label);
  const numbered = cleaned.match(/^\d+[a-z]?\.\s*(.+)$/i);
  const component = normalizeText(numbered?.[1] || cleaned);
  const locationParts = parseRipplingProfileLocationParts(profileInfo.location);

  if (component === "address" || (component.includes("address") && !component.includes("email"))) {
    const street = ripplingStreetFromProfileRecord(profileRecord);
    return street || null;
  }
  if (component === "city") return locationParts.city || null;
  if (component === "state") return locationParts.state || null;
  if (component === "postal code" || component === "zip code" || component === "zip") {
    return locationParts.zip || null;
  }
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
  if (field.ripplingSplitDate) {
    const today = ripplingTodayDateParts();
    return `${today.month}/${today.day}/${today.year}`;
  }
  if (field.type === "checkbox" && field.options?.length) {
    return field.options[0];
  }
  if (isRipplingSmsField(field)) return ripplingSmsNoAnswer(field);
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

async function uploadRipplingBytes(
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

function isRipplingCoverLetterField(field: BidFormField): boolean {
  if (field.type !== "file") return false;
  const block = findRipplingFieldBlockForField(field);
  if (block.querySelector('input[data-testid="input-cover_letter"]')) return true;
  return isCoverLetterFileFieldLabel(field.label);
}

async function uploadRipplingCoverLetterDocx(docxBytes: ArrayBuffer): Promise<boolean> {
  const coverInput =
    document.querySelector<HTMLInputElement>('input[data-testid="input-cover_letter"]') ||
    null;
  if (coverInput) {
    if (coverInput.files?.length) return true;
    await uploadRipplingBytes(coverInput, docxBytes, COVER_LETTER_DOCX_FILENAME, COVER_LETTER_DOCX_MIME);
    await sleep(600);
    return Boolean(coverInput.files?.length);
  }
  for (const field of collectRipplingFormFields()) {
    if (!isRipplingCoverLetterField(field) || field.required !== true) continue;
    const block = findRipplingFieldBlockForField(field);
    const input = block.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) continue;
    if (input.files?.length) return true;
    await uploadRipplingBytes(input, docxBytes, COVER_LETTER_DOCX_FILENAME, COVER_LETTER_DOCX_MIME);
    await sleep(600);
    return Boolean(input.files?.length);
  }
  return false;
}

function ripplingLiveRadioInputs(field: BidFormField): HTMLElement[] {
  const block = findRipplingFieldBlockForField(field);
  const radioGroup = block.querySelector<HTMLElement>('[role="radiogroup"]');
  if (!radioGroup) return (field.groupInputs ?? []) as HTMLElement[];
  return ripplingRadioOptionsFromGroup(radioGroup).groupInputs;
}

function ripplingLiveCheckboxInputs(field: BidFormField): HTMLElement[] {
  const block = findRipplingFieldBlockForField(field);
  const group =
    block.querySelector<HTMLElement>('[role="group"]') ??
    (block.querySelector('[role="checkbox"], input[type="checkbox"]')?.closest<HTMLElement>(
      '[role="group"]'
    ) ??
      block);
  return ripplingCheckboxOptionsFromGroup(group).groupInputs;
}

function setRipplingCheckboxFromAnswer(
  groupInputs: HTMLInputElement[] | HTMLElement[],
  answer: string
): boolean {
  const target = normalizeText(answer);
  const nodes = groupInputs as HTMLElement[];

  for (const input of nodes) {
    const label = normalizeText(ripplingCheckboxOptionLabel(input));
    if (label === target) {
      ripplingClickCheckbox(input);
      return true;
    }
  }

  for (const input of nodes) {
    const label = normalizeText(ripplingCheckboxOptionLabel(input));
    if (label === target || label.includes(target) || target.includes(label)) {
      ripplingClickCheckbox(input);
      return true;
    }
  }

  if (/^(yes|true|checked|agree|i have read)/i.test(answer)) {
    if (nodes[0]) {
      ripplingClickCheckbox(nodes[0]);
      return true;
    }
  }
  return false;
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
  if (/^no\b|do not consent/i.test(answer)) {
    for (const input of nodes) {
      const dataValue = input.getAttribute("data-value");
      const label = ripplingRadioOptionLabel(input);
      if (dataValue === "false" || /do not consent|^no\b/i.test(label)) {
        ripplingClickRadio(input);
        return true;
      }
    }
  }
  return false;
}

function resolveRipplingInput(field: BidFormField): HTMLElement {
  const block = findRipplingFieldBlockForField(field);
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

  const block = findRipplingFieldBlockForField(field);
  if (field.type === "radio" && field.groupInputs?.length) {
    if (field.groupInputs.some((input) => input instanceof HTMLInputElement && input.checked)) {
      return true;
    }
    const radioGroup = block.querySelector('[role="radiogroup"]');
    if (radioGroup?.querySelector('[role="radio"][aria-checked="true"]')) return true;
    return false;
  }
  if (field.type === "checkbox" && field.groupInputs?.length) {
    if (field.groupInputs.some((input) => input instanceof HTMLInputElement && input.checked)) {
      return true;
    }
    const group = block.querySelector('[role="group"]');
    if (group?.querySelector('[role="checkbox"][aria-checked="true"]')) return true;
    return false;
  }
  if (field.ripplingSplitDate || ripplingSplitDateContainer(block)) {
    return isRipplingSplitDateFilled(block);
  }
  if (field.ripplingAsyncListSelect || ripplingBlockAsyncListInput(block)) {
    const input = ripplingListSelectInput(block);
    if (!input?.value?.trim()) return false;
    const isLocation = !!field.ripplingLocation || ripplingFieldIsLocation(block, field.label);
    if (isLocation) {
      const placeId = ripplingPlaceIdInput(block);
      if (placeId?.value?.trim()) return true;
      return ripplingLocationLooksSelected(input);
    }
    return true;
  }
  if (field.ripplingLocation) {
    const input = ripplingListSelectInput(block);
    if (!input) return false;
    const placeId = ripplingPlaceIdInput(block);
    if (placeId?.value?.trim() && input.value?.trim()) return true;
    return ripplingLocationLooksSelected(input);
  }
  if (isRipplingPhoneBlock(block)) {
    return !!ripplingPhoneNumberInput(block)?.value?.trim();
  }
  if (field.customSelect) {
    if (isRipplingSelectBlock(block)) return isRipplingCustomSelectFilled(block);
    return isCustomSelectFilled(block);
  }
  const input = resolveRipplingInput(field);
  if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
    return !!input.value?.trim();
  }
  return false;
}

function reconcileRipplingUnanswered(
  fields: BidFormField[],
  pending: BidFillResult["unanswered"]
): BidFillResult["unanswered"] {
  const seen = new Set<string>();
  const stillOpen: BidFillResult["unanswered"] = [];
  for (const entry of pending) {
    const field = fields.find((candidate) => candidate.key === entry.key);
    if (!field) {
      if (!seen.has(entry.key)) {
        seen.add(entry.key);
        stillOpen.push(entry);
      }
      continue;
    }
    if (isRipplingFieldFilled(field)) continue;
    if (!seen.has(entry.key)) {
      seen.add(entry.key);
      stillOpen.push(entry);
    }
  }
  return stillOpen;
}

async function retryRipplingAnswerFields(
  fields: BidFormField[],
  answers: Record<string, string>,
  profileInfo: BidJobProfileInfo
): Promise<number> {
  let filledCount = 0;
  for (const field of fields) {
    if (field.type === "file" || !field.required) continue;
    const block = findRipplingFieldBlockForField(field);
    const value = ripplingAnswerValue(field, answers, profileInfo);
    if (!value || isRipplingFieldFilled(field)) continue;

    if (field.type === "radio" && field.groupInputs?.length) {
      if (setRipplingRadioFromAnswer(ripplingLiveRadioInputs(field), value)) filledCount++;
      continue;
    }
    if (field.type === "checkbox" && field.groupInputs?.length) {
      if (setRipplingCheckboxFromAnswer(ripplingLiveCheckboxInputs(field), value)) filledCount++;
      continue;
    }
    if (field.ripplingSplitDate || ripplingSplitDateContainer(block)) {
      const dateValue = ripplingDatePartsForField(field, value);
      if (dateValue && (await fillRipplingSplitDate(block, `${dateValue.month}/${dateValue.day}/${dateValue.year}`))) {
        filledCount++;
      }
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
      if (await fillRipplingSelectField(block, value)) filledCount++;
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
  coverLetterDocxBytes?: ArrayBuffer | null;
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
    coverLetterDocxBytes,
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
  const fields = useScanSnapshot
    ? await bindRipplingLiveFieldsFromScan(scanFields)
    : await collectRipplingFormFieldsAsync();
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

  if (fillMode === "answers" && coverLetterDocxBytes) {
    if (await uploadRipplingCoverLetterDocx(coverLetterDocxBytes)) {
      filledCount++;
    }
  }

  for (const field of fields) {
    const block = findRipplingFieldBlockForField(field);

    if (field.type === "file") continue;
    if (isRipplingSmsField(field)) continue;
    if (!field.required) continue;

    if (isRipplingFieldFilled(field)) {
      filledCount++;
      continue;
    }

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

    if (field.type === "checkbox" && field.groupInputs?.length) {
      if (setRipplingCheckboxFromAnswer(ripplingLiveCheckboxInputs(field), value)) filledCount++;
      else unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
      continue;
    }

    if (field.ripplingSplitDate || ripplingSplitDateContainer(block)) {
      const dateValue = ripplingDatePartsForField(field, value);
      if (
        dateValue &&
        (await fillRipplingSplitDate(
          block,
          `${dateValue.month}/${dateValue.day}/${dateValue.year}`
        ))
      ) {
        filledCount++;
      } else {
        unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
      }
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
      if (await fillRipplingSelectField(block, value)) filledCount++;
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

  if (await fillRipplingSmsConsentNo(answers)) filledCount++;

  const reconciledUnanswered = reconcileRipplingUnanswered(fields, unanswered);

  let submitted = false;
  let submitClicked = false;
  const autoResult = await maybeAutoSubmitBidApplication({
    platform: "rippling",
    autoSubmit,
    unanswered: reconciledUnanswered,
    fillMode,
  });
  submitted = autoResult.submitted;
  submitClicked = autoResult.submitClicked === true;

  return {
    ok: true,
    platform: "rippling",
    filledCount,
    unanswered: reconciledUnanswered,
    submitted,
    submitClicked,
  };
}
