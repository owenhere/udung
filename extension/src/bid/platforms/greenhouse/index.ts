import { AUTOCOMPLETE_OPTIONS_SETTLE_MS, type BidFillResult, type BidFormField } from "../../shared/types";
import type { BidJobProfileInfo } from "../../shared/api";
import { prepareBidPage } from "../../shared/navigate";
import {
  isDirectProfileFieldLabel,
  normalizeQuestionKey,
  questionLabelForMatch,
  isAnswerEchoOfFieldLabel,
  findAnswerForInputName,
  questionLabelsMatchForFuzzy,
  normalizeStableFieldId,
} from "../../../chatgpt-parse";
import { mapFreeformAnswerToChoiceOptions, isGreenhouseAsyncLocationLabel, profileFieldAnswerFromInfo } from "../../../answer-bank-classify";
import { isCoverLetterFileFieldLabel } from "../../../cover-letter-docx";
import { maybeAutoSubmitBidApplication } from "../../shared/submit";
import {
  greenhouseHispanicEthnicityAnswerFromMap,
  isGreenhouseHispanicEthnicityNoAnswer,
  isGreenhouseRaceFieldLabel,
} from "./eeoc";
import { filterGptScanFields, GPT_ONLY_BID_STRATEGY } from "../../shared/gpt-policy";
import { normalizeEmail, normalizeLinkedInUrl } from "../../../linkedin-url";

export {
  greenhouseHispanicEthnicityAnswerFromMap,
  isGreenhouseHispanicEthnicityNoAnswer,
  isGreenhouseRaceFieldLabel,
} from "./eeoc";

/** Greenhouse bid policy — GPT for all non-file fields including name/email. */
export const GREENHOUSE_BID_STRATEGY = GPT_ONLY_BID_STRATEGY;

export function greenhouseShouldSendToGpt(field: { type: string }): boolean {
  return field.type !== "file";
}

export function filterGreenhouseScanFields(fields: BidFormField[]): BidFormField[] {
  return filterGptScanFields(fields).map((field) => {
      const sanitized = sanitizeGreenhouseFieldOptions(field, field.options);
      if (sanitized === field.options) return field;
      return { ...field, options: sanitized };
    });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Greenhouse UI timing — tuned for fill speed while keeping React Select reliable. */
const GH = {
  micro: 35,
  short: 70,
  medium: 110,
  menuPoll: 45,
  menuPollMax: 14,
  openAttempts: 2,
  afterSelectClick: 180,
  afterTypeaheadPick: 180,
  typeaheadDebounce: 650,
  typeaheadCharDelay: 18,
  typeaheadWait: 5500,
  betweenFields: 35,
  scroll: 75,
  retryGap: 150,
  staticOpenAttempts: 3,
  staticMenuPollMax: 18,
} as const;

const GH_LOG = "[HereX Greenhouse]";

function ghLog(msg: string, data?: Record<string, unknown>): void {
  if (data) console.log(GH_LOG, msg, data);
  else console.log(GH_LOG, msg);
}

function ghFieldLabel(field: { label: string; key?: string; input?: { id?: string } }): string {
  const label = field.label.trim();
  const short = label.length > 55 ? `${label.slice(0, 52)}...` : label;
  const id = field.input?.id || field.key?.replace(/^gh-/, "") || "";
  return id ? `${short} (${id})` : short;
}

const GREENHOUSE_MONTH_OPTIONS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function cleanFieldLabel(rawLabel: string): string {
  return rawLabel
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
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

function readInputMaxLength(
  input: HTMLInputElement | HTMLTextAreaElement | null | undefined
): number | undefined {
  if (!input) return undefined;
  const raw = input.getAttribute("maxlength");
  if (!raw) return undefined;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function greenhouseFieldKey(
  input: HTMLElement,
  label: string,
  index: number,
  groupName?: string
): string {
  if (groupName) return `gh-${groupName}`;
  if (input.id && !input.id.startsWith("react-select-")) return `gh-${input.id}`;
  const named = input as HTMLInputElement;
  if (named.name) return `gh-${named.name}`;
  const ariaLabel =
    input instanceof HTMLInputElement ? input.getAttribute("aria-labelledby") : null;
  if (ariaLabel) {
    const token = ariaLabel.split(/\s+/).find(Boolean);
    if (token) return `gh-${token.replace(/-label$/i, "")}`;
  }
  return `gh-${index}-${normalizeText(label)}`;
}

function greenhouseApplicationForm(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    "#application-form, #application_form, form.application--form, .application--form"
  );
}

function isGreenhouseStubInput(input: HTMLInputElement): boolean {
  if (input.type === "hidden") return true;
  if (input.getAttribute("aria-hidden") === "true") return true;
  if (input.tabIndex === -1 && /requiredInput/i.test(input.className)) return true;
  if (input.classList.contains("iti__search-input")) return true;
  if (input.classList.contains("select__input") && input.closest(".phone-input__country")) return false;
  return false;
}

function greenhouseLabelEl(block: HTMLElement): Element | null {
  const combobox = block.querySelector<HTMLElement>('[role="combobox"]');
  if (combobox) {
    const labelledBy = combobox.getAttribute("aria-labelledby");
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        const token = id.trim();
        if (!token) continue;
        const el = document.getElementById(token);
        if (el) return el;
      }
    }
    if (combobox.id) {
      const byFor = document.querySelector(`label[for="${CSS.escape(combobox.id)}"]`);
      if (byFor) return byFor;
    }
  }

  const inBlock =
    block.querySelector("legend.label, legend.checkbox__description") ||
    block.querySelector("label.label, label.select__label, label.upload-label, .upload-label") ||
    block.querySelector("label");
  if (inBlock) return inBlock;

  const wrapper = block.closest(".field-wrapper, .field, .application-question");
  if (wrapper && wrapper !== block && combobox) {
    if (combobox.id) {
      const byFor = wrapper.querySelector(`label[for="${CSS.escape(combobox.id)}"]`);
      if (byFor) return byFor;
    }
    const labelledBy = combobox.getAttribute("aria-labelledby");
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        const token = id.trim();
        if (!token) continue;
        const inWrapper = wrapper.querySelector(`#${CSS.escape(token)}`);
        if (inWrapper) return inWrapper;
      }
    }
  }

  if (block.closest(".phone-input__country")) {
    const countryLabel =
      block.closest(".field-wrapper, fieldset.phone-input")?.querySelector<HTMLElement>(
        '.phone-input__country label, label[for*="country"], label.select__label'
      );
    if (countryLabel) return countryLabel;
  }

  if (block.getAttribute("aria-labelledby")) {
    const el = document.getElementById(block.getAttribute("aria-labelledby")!);
    if (el) return el;
  }

  return null;
}

function greenhouseRawLabelFromBlock(block: HTMLElement): string {
  return (greenhouseLabelEl(block)?.textContent || "").replace(/\s+/g, " ").trim();
}

function greenhouseQuestionDescriptionFromBlock(block: HTMLElement): string {
  const wrapper = block.closest(".field-wrapper") ?? block;
  const desc = wrapper.querySelector<HTMLElement>(
    ".question-description, [id$='-description'], .field-description"
  );
  if (!desc) return "";
  return (desc.textContent || "").replace(/\s+/g, " ").trim();
}

function greenhouseQuestionLabelFromBlock(block: HTMLElement): string {
  return cleanFieldLabel(greenhouseRawLabelFromBlock(block));
}

function greenhouseScanLabelFromBlock(block: HTMLElement): string {
  const label = greenhouseQuestionLabelFromBlock(block);
  const description = greenhouseQuestionDescriptionFromBlock(block);
  if (!description || description.length < 8) return label;
  if (label.includes(description.slice(0, 40))) return label;
  return `${label} (${description.slice(0, 400)})`;
}

function isGreenhouseBlockRequired(
  block: HTMLElement,
  input?: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null
): boolean {
  const rawLabel = greenhouseRawLabelFromBlock(block);
  if (/[\*✱]/.test(rawLabel) || /\(required\)/i.test(rawLabel)) return true;
  if (block.getAttribute("aria-required") === "true") return true;
  if (block.querySelector(".required, span.required, abbr.required, [aria-required='true']")) return true;
  if (input?.required || input?.getAttribute("aria-required") === "true") return true;
  if (
    block.querySelector(
      'input:not([class*="requiredInput"])[required], select[required], textarea[required]'
    )
  ) {
    return true;
  }
  return false;
}

function isGreenhouseOptionalProfileField(field: BidFormField): boolean {
  return !field.required && isDirectProfileFieldLabel(field.label);
}

export function tryFillGreenhouseProfileField(
  field: BidFormField,
  profileInfo: BidJobProfileInfo,
  resumeProfile?: Record<string, unknown> | null
): boolean {
  if (field.type === "file" || field.customSelect) return false;
  if (field.type === "checkbox" || field.type === "radio") return false;
  if (isGreenhousePhoneTelField(field)) {
    const phone =
      greenhouseProfileAnswerFromInfo(field.input?.id || field.key, profileInfo) ||
      profileInfo.phone?.trim() ||
      "";
    if (!phone) return false;
    fillGreenhousePhoneField(field, phone);
    return isFieldFilled(field);
  }
  const id = field.input?.id || field.key.replace(/^gh-/, "");
  const fromId = isGreenhouseProfileFieldKey(id)
    ? greenhouseProfileAnswerFromInfo(id, profileInfo)
    : "";
  const value =
    fromId ||
    greenhouseResumeValueForField(field, resumeProfile, profileInfo) ||
    profileValueForLabel(field.label, profileInfo);
  if (!value) return false;
  setInputValue(resolveGreenhouseInput(field), value, { maxLength: field.maxLength });
  return isFieldFilled(field);
}

function resolveGreenhouseBlock(field: BidFormField): HTMLElement {
  const input = field.input;
  if (input.id) {
    const live = document.getElementById(input.id);
    const selectContainer = live?.closest(".select__container") as HTMLElement | null;
    if (selectContainer) return selectContainer;
    const block = live?.closest(
      ".field-wrapper, .file-upload, .select, fieldset, .eeoc__question__wrapper, .field, .application-question, .input-wrapper"
    ) as HTMLElement | null;
    if (block) return block;
  }
  if (field.element?.isConnected) {
    const container = field.element.closest(".select__container") as HTMLElement | null;
    return container ?? field.element;
  }
  return field.element ?? (input as HTMLElement);
}

function isGreenhouseVoluntarySurveyBlock(block: HTMLElement): boolean {
  const container = block.closest(
    "#demographic-section, .demographic--container, .eeoc__section, .eeoc__questions, .eeoc__question__wrapper"
  );
  if (!container) return false;
  // Required demographic / EEO fields must be scanned and filled.
  return !isGreenhouseBlockRequired(block);
}

function collectGreenhouseQuestionBlocks(form: HTMLElement): HTMLElement[] {
  const blocks: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();

  const add = (el: HTMLElement | null | undefined) => {
    if (!el || seen.has(el) || isGreenhouseVoluntarySurveyBlock(el)) return;
    seen.add(el);
    blocks.push(el);
  };

  form.querySelectorAll<HTMLElement>(".field-wrapper").forEach((wrapper) => {
    const selectContainers = wrapper.querySelectorAll<HTMLElement>(".select__container");
    if (selectContainers.length > 0) {
      selectContainers.forEach((container) => add(container));
      return;
    }
    const fileUpload = wrapper.querySelector<HTMLElement>(".file-upload");
    if (fileUpload) {
      add(fileUpload);
      return;
    }
    add(wrapper);
  });

  form.querySelectorAll<HTMLElement>("fieldset.phone-input").forEach((fieldset) => {
    if (isGreenhouseVoluntarySurveyBlock(fieldset)) return;
    fieldset.querySelectorAll<HTMLElement>(".select__container").forEach((container) => add(container));
    add(fieldset.querySelector<HTMLElement>(".phone-input__phone .input-wrapper"));
    add(fieldset.querySelector<HTMLElement>(".phone-input__phone"));
  });

  form.querySelectorAll<HTMLElement>(".application-question, .field").forEach((legacy) => {
    if (legacy.closest(".field-wrapper")) return;
    if (isGreenhouseVoluntarySurveyBlock(legacy)) return;
    if (legacy.querySelector(".select__container")) {
      legacy.querySelectorAll<HTMLElement>(".select__container").forEach((container) => add(container));
      return;
    }
    add(legacy);
  });

  form
    .querySelectorAll<HTMLElement>(
      "#demographic-section .select__container, .demographic--container .select__container, .eeoc__section .select__container, .eeoc__question__wrapper .select__container"
    )
    .forEach((container) => add(container));

  form.querySelectorAll<HTMLElement>(".field-wrapper fieldset.checkbox").forEach((fieldset) => {
    const wrapper = fieldset.closest(".field-wrapper") as HTMLElement | null;
    add(wrapper ?? fieldset);
  });

  form
    .querySelectorAll<HTMLElement>(".checkbox--full-width.checkbox, .checkbox--full-width")
    .forEach((checkbox) => add(checkbox));

  // Employment / education repeaters (Coinbase embed) are outside .field-wrapper.
  form
    .querySelectorAll<HTMLElement>(
      ".employment-form, .employment--container, .education--form, .education--container"
    )
    .forEach((section) => {
      section.querySelectorAll<HTMLElement>(".select__container").forEach((container) => add(container));
      section.querySelectorAll<HTMLElement>(".input-wrapper").forEach((wrapper) => add(wrapper));
      section.querySelectorAll<HTMLElement>('input[type="checkbox"]').forEach((checkbox) => {
        const row = checkbox.closest(".checkbox-row, .field-wrapper, label, .input-wrapper") as HTMLElement | null;
        add(row ?? checkbox);
      });
    });

  return blocks;
}

function isGreenhouseCoverLetterField(field: BidFormField): boolean {
  return isCoverLetterFileFieldLabel(field.label);
}

export function isGreenhouseCoverLetterLabel(label: string): boolean {
  return isCoverLetterFileFieldLabel(label);
}

function isGreenhouseResumeField(field: BidFormField): boolean {
  if (field.type !== "file") return false;
  if (isGreenhouseCoverLetterField(field)) return false;
  const key = normalizeText(field.label);
  if (/resume|cv\b|curriculum vitae/i.test(key)) return true;
  const inputName = (field.input?.name || field.input?.id || "").toLowerCase();
  return /resume|cv/.test(inputName);
}

/**
 * Greenhouse React-Select fields that only load options after the user types
 * (city location, school). NOT the same as a static dropdown (timezone, Yes/No,
 * country lists) — those show a full option list on open without typing.
 *
 * Detection order (do not invert):
 * 1. Already have a fixed option list (remix JSON or prior menu probe) → dropdown
 * 2. Known async input ids → typeahead
 * 3. Strict label hints (school / city location) → typeahead
 *
 * Scan path also probes the open menu when remix has no values — see
 * `collectGreenhouseFormFieldsAsync`. Never skip that probe based only on a
 * loose label substring.
 */
function isKnownGreenhouseAsyncTypeaheadId(inputId: string): boolean {
  if (!inputId) return false;
  if (inputId === "candidate-location") return true;
  if (/^school(--\d+|-\d+)?$/i.test(inputId)) return true;
  return false;
}

function isGreenhouseAsyncTypeaheadSelect(field: BidFormField): boolean {
  if (!field.customSelect) return false;
  // Fixed option list ⇒ static dropdown (timezone, Yes/No, country, etc.)
  if (field.options?.length) return false;
  const remixOptions = greenhouseRemixOptionsForField(field);
  if (remixOptions?.length) return false;

  const inputId = field.input?.id || "";
  if (isKnownGreenhouseAsyncTypeaheadId(inputId)) return true;

  const key = normalizeText(field.label);
  if (key === "school") return true;
  return isGreenhouseAsyncLocationLabel(field.label);
}

function isGreenhouseMonthSelectField(field: BidFormField): boolean {
  return /date month/i.test(field.label);
}

function greenhouseMonthOptions(): string[] {
  return GREENHOUSE_MONTH_OPTIONS;
}

function isGreenhouseLocationField(field: BidFormField): boolean {
  return isGreenhouseAsyncTypeaheadSelect(field);
}

function isGreenhouseLocationTypeaheadBlock(block: HTMLElement): boolean {
  const combobox = greenhouseCombobox(block);
  if (combobox?.id === "candidate-location") return true;
  const label = greenhouseRawLabelFromBlock(block) || greenhouseScanLabelFromBlock(block);
  return isGreenhouseAsyncLocationLabel(label);
}

function isGreenhouseConsentCheckbox(field: BidFormField): boolean {
  const input = field.input;
  if (!(input instanceof HTMLInputElement) || input.type !== "checkbox") return false;
  const name = input.name.toLowerCase();
  if (/gdpr|consent|data.?processing|privacy.?consent|privacy.?notice/.test(name)) return true;

  const optionTexts = (
    field.options?.length
      ? field.options
      : (field.groupInputs || [input]).map((el) => optionLabelForInput(el))
  ).map((opt) => normalizeText(opt));
  const label = normalizeText(field.label);
  const combined = [label, ...optionTexts].filter(Boolean).join(" ");
  if (!combined) return false;

  // Single required acknowledgment checkbox (e.g. "Online privacy notice" → "Acknowledged").
  if (
    optionTexts.length === 1 &&
    /^(acknowledged|acknowledge|agree|i agree|i acknowledge|accept|i accept|yes)$/i.test(
      optionTexts[0] || ""
    )
  ) {
    return true;
  }

  return (
    /consent to collect|process my data|gdpr|data for the purpose|considering me for employment/i.test(
      combined
    ) ||
    /accurate and truthful|fraud detection|i agree|i acknowledge|i have read|i accept/i.test(
      combined
    ) ||
    /privacy notice|privacy policy|online privacy|data privacy|terms of (use|service)|terms and conditions/i.test(
      combined
    ) ||
    /^(acknowledged|acknowledge|agree|accept)$/i.test(label)
  );
}

function ensureGreenhouseConsentChecked(field: BidFormField): boolean {
  const inputs = refreshGreenhouseCheckboxGroup(field);
  const input = inputs[0];
  if (!(input instanceof HTMLInputElement)) return false;
  if (input.checked) return true;
  return clickGreenhouseCheckbox(input);
}

function greenhouseTypeaheadSearchText(field: BidFormField, answer: string): string {
  if (isGreenhouseLocationField(field)) return greenhouseLocationSearchText(answer);
  const key = normalizeText(field.label);
  if (key === "school") {
    const trimmed = answer.trim();
    return trimmed.split(",")[0]?.trim() || trimmed;
  }
  return answer.trim();
}

async function typeIntoGreenhouseAsyncCombobox(combobox: HTMLInputElement, text: string): Promise<void> {
  combobox.focus({ preventScroll: true });
  combobox.click();
  await sleep(GH.short);

  setReactInputValue(combobox, "");
  combobox.dispatchEvent(
    new InputEvent("input", { bubbles: true, cancelable: true, inputType: "deleteContentBackward" })
  );
  await sleep(GH.micro);

  for (const char of text) {
    const next = `${combobox.value}${char}`;
    setReactInputValue(combobox, next);
    combobox.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: char,
      })
    );
    combobox.dispatchEvent(
      new KeyboardEvent("keydown", { key: char, bubbles: true, cancelable: true })
    );
    combobox.dispatchEvent(
      new KeyboardEvent("keyup", { key: char, bubbles: true, cancelable: true })
    );
    await sleep(GH.typeaheadCharDelay);
  }
}

async function waitForGreenhouseAsyncSelectOptions(
  block: HTMLElement,
  timeoutMs: number = GH.typeaheadWait
): Promise<HTMLElement[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const menu = getGreenhouseMenuForBlock(block);
    const options = greenhouseMenuOptions(menu);
    if (options.length > 0) {
      await sleep(AUTOCOMPLETE_OPTIONS_SETTLE_MS);
      return options;
    }
    await sleep(GH.menuPoll);
  }
  return greenhouseMenuOptions(getGreenhouseMenuForBlock(block));
}

async function fillGreenhouseTypeaheadSelect(
  block: HTMLElement,
  answer: string,
  options?: { otherFallback?: boolean; searchText?: string; preferFirstOption?: boolean }
): Promise<boolean> {
  const trimmed = answer.trim();
  if (!trimmed) return false;

  const blockLabel = greenhouseRawLabelFromBlock(block) || greenhouseScanLabelFromBlock(block);
  if (blockLabel && isAnswerEchoOfFieldLabel(trimmed, blockLabel)) return false;

  const isLocation = isGreenhouseLocationTypeaheadBlock(block);

  if (isGreenhouseSelectFilled(block)) {
    if (isLocation) {
      if (greenhouseLocationAccepts(block, trimmed)) return true;
      await clearGreenhouseSelectSelection(block);
    } else {
      const current = greenhouseSelectDisplayValue(block);
      if (current && greenhouseOptionMatches(trimmed, current)) return true;
    }
  }

  const combobox = greenhouseCombobox(block);
  if (!combobox) return false;

  const tryFill = async (searchValue: string): Promise<boolean> => {
    await dismissOpenGreenhouseMenus();
    await closeGreenhouseSelectMenu(block);
    await scrollGreenhouseSelectIntoView(block);
    await typeIntoGreenhouseAsyncCombobox(combobox, searchValue);
    await sleep(GH.typeaheadDebounce);

    let menuOptions = await waitForGreenhouseAsyncSelectOptions(block);
    if (menuOptions.length === 0) {
      combobox.focus({ preventScroll: true });
      combobox.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true })
      );
      await sleep(GH.medium);
      menuOptions = await waitForGreenhouseAsyncSelectOptions(block, 3500);
    }

    if (menuOptions.length === 0) {
      await finalizeGreenhouseSelectFill(block);
      return false;
    }

    const liveOptions = menuOptions
      .map((el) => ({ el, text: (el.textContent || "").trim() }))
      .filter((item) => item.text);
    const liveTexts = liveOptions.map((item) => item.text);
    const preferFirst =
      options?.preferFirstOption === true || isGreenhouseLocationTypeaheadBlock(block);
    let optionEl: HTMLElement | null | undefined;
    if (preferFirst && isLocation) {
      optionEl = greenhousePickLocationOption(liveOptions, searchValue, trimmed);
    } else if (preferFirst) {
      optionEl = liveOptions[0]?.el ?? null;
    } else {
      const { targets } = greenhouseMatchSelectAnswer(trimmed, liveTexts);
      optionEl =
        greenhouseFindLiveSelectOption(liveOptions, targets.length ? targets : [searchValue]) ??
        liveOptions[0]?.el;
    }
    if (!optionEl) {
      await finalizeGreenhouseSelectFill(block);
      return false;
    }

    clickGreenhouseSelectOption(optionEl);
    await sleep(GH.afterTypeaheadPick);
    await finalizeGreenhouseSelectFill(block);
    return isGreenhouseSelectFilled(block);
  };

  const searchText = options?.searchText ?? trimmed;
  if (blockLabel && isAnswerEchoOfFieldLabel(searchText, blockLabel)) return false;
  if (await tryFill(searchText)) return true;

  if (options?.otherFallback) {
    return tryFill("Other");
  }
  return false;
}

function greenhouseLocationSearchText(location: string): string {
  const trimmed = location.trim();
  const cityPart = trimmed.split(",")[0]?.trim();
  return cityPart || trimmed;
}

function greenhouseLocationStateHint(location: string): string | null {
  const match = location.trim().match(/,\s*([A-Z]{2})\b/);
  return match?.[1]?.toLowerCase() ?? null;
}

export function greenhouseLocationAccepts(block: HTMLElement, desiredAnswer: string): boolean {
  const current = greenhouseSelectDisplayValue(block);
  if (!current) return false;
  const city = greenhouseLocationSearchText(desiredAnswer).toLowerCase();
  if (!city || isAnswerEchoOfFieldLabel(desiredAnswer, current)) return false;
  return current.toLowerCase().includes(city);
}

function greenhousePickLocationOption(
  liveOptions: Array<{ el: HTMLElement; text: string }>,
  searchText: string,
  fullAnswer: string
): HTMLElement | null {
  const city = greenhouseLocationSearchText(searchText).toLowerCase();
  const state = greenhouseLocationStateHint(fullAnswer);
  if (!city) return liveOptions[0]?.el ?? null;

  let best: { el: HTMLElement; score: number } | null = null;
  for (const item of liveOptions) {
    const text = item.text.toLowerCase();
    if (!text.includes(city)) continue;
    let score = city.length;
    if (state && text.includes(state)) score += 20;
    if (text.includes("united states") || /\busa\b/.test(text)) score += 5;
    if (!best || score > best.score) best = { el: item.el, score };
  }
  return best?.el ?? liveOptions[0]?.el ?? null;
}

async function clearGreenhouseSelectSelection(block: HTMLElement): Promise<boolean> {
  const clearBtn = block.querySelector<HTMLButtonElement>(
    'button[data-testid="clear-selection"], button[aria-label="Clear selections"]'
  );
  if (!clearBtn) return false;
  clearBtn.click();
  await sleep(GH.short);
  return !greenhouseSelectDisplayValue(block);
}

function greenhouseStrictLocationAnswer(
  field: BidFormField,
  answers: Record<string, string>
): string {
  const label = field.label;
  const matchLabel = questionLabelForMatch(label);
  const keys = [
    field.key,
    field.key.replace(/^gh-/, ""),
    field.input?.id,
    field.input?.id ? `gh-${field.input.id}` : "",
    label,
    matchLabel,
    normalizeQuestionKey(label),
    normalizeQuestionKey(matchLabel),
    label.toLowerCase(),
    matchLabel.toLowerCase(),
  ];
  for (const key of keys) {
    const value = key ? answers[key]?.trim() : "";
    if (value && !isAnswerEchoOfFieldLabel(value, label)) return value;
  }
  const fromInputName = findAnswerForInputName(answers, label) ?? findAnswerForInputName(answers, matchLabel);
  if (fromInputName?.trim() && !isAnswerEchoOfFieldLabel(fromInputName, label)) {
    return fromInputName.trim();
  }
  return "";
}

export async function tryFillGreenhouseAsyncLocationField(
  field: BidFormField,
  answers: Record<string, string>,
  profileInfo?: BidJobProfileInfo
): Promise<boolean> {
  if (!isGreenhouseAsyncTypeaheadSelect(field)) return false;
  const block = resolveGreenhouseBlock(field);

  const fromAnswers = greenhouseStrictLocationAnswer(field, answers);
  const fromProfile = profileInfo
    ? profileValueForLabel(field.label, profileInfo)?.trim() ||
      profileFieldAnswerFromInfo(field.label, profileInfo)?.trim()
    : "";
  const answer = fromAnswers || fromProfile;
  if (!answer || isAnswerEchoOfFieldLabel(answer, field.label)) return false;

  if (greenhouseLocationAccepts(block, answer)) return true;

  const searchText = greenhouseTypeaheadSearchText(field, answer);
  return fillGreenhouseTypeaheadSelect(block, answer, {
    searchText,
    preferFirstOption: isGreenhouseLocationField(field),
  });
}

function isGreenhouseEducationSelectField(field: BidFormField): boolean {
  const key = normalizeText(field.label);
  return (
    /^school$/.test(key) ||
    /^university$/.test(key) ||
    /^college$/.test(key) ||
    /^degree$/.test(key) ||
    /discipline/.test(key) ||
    /field of study/.test(key) ||
    /\bmajor\b/.test(key)
  );
}

function greenhouseFindOtherOptionText(options: string[]): string | null {
  for (const opt of options) {
    const trimmed = opt.trim();
    if (!trimmed) continue;
    const n = normalizeText(trimmed);
    if (n === "other" || n.startsWith("other ") || n.startsWith("other-") || n.startsWith("other,")) {
      return trimmed;
    }
  }
  return null;
}

function isGreenhousePhoneTelInput(input: HTMLElement | null | undefined): input is HTMLInputElement {
  if (!(input instanceof HTMLInputElement)) return false;
  if (input.id === "phone" || input.type === "tel") return true;
  return input.classList.contains("iti__tel-input");
}

function isGreenhousePhoneTelBlock(block: HTMLElement): boolean {
  return !!block.querySelector('#phone[type="tel"], input.iti__tel-input[type="tel"]');
}

function isGreenhousePhoneTelField(field: BidFormField): boolean {
  const input = field.input;
  if (isGreenhousePhoneTelInput(input)) return true;
  return isGreenhousePhoneTelBlock(resolveGreenhouseBlock(field));
}

function greenhousePhoneNationalNumber(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) return digits.slice(1);
  return digits;
}

function fillGreenhousePhoneField(field: BidFormField, phone: string): void {
  const input = resolveGreenhouseInput(field);
  if (!(input instanceof HTMLInputElement)) return;
  const national = greenhousePhoneNationalNumber(phone);
  if (!national) return;
  setReactInputValue(input, national);
  input.blur();
}

function greenhouseFieldRepeaterIndex(field: BidFormField): number {
  const id = `${field.input?.id || ""} ${field.input?.name || ""} ${field.key}`;
  let match = id.match(/(?:employments|educations)(?:_attributes)?(?:\[(\d+)\]|_(\d+))/i);
  if (match) return parseInt(match[1] || match[2], 10);
  match = id.match(/--(\d+)\b/);
  if (match) return parseInt(match[1], 10);
  match = id.match(/-(\d+)\s*$/);
  if (match) return parseInt(match[1], 10);
  return 0;
}

function greenhouseFieldSection(field: BidFormField): "employment" | "education" | null {
  const id = `${field.input?.id || ""} ${field.input?.name || ""}`.toLowerCase();
  if (/employment|employer|company[-_]?name|employments|start-date|end-date|current[-_]?role/.test(id)) {
    return "employment";
  }
  if (/education|school|degree|discipline|educations/.test(id)) return "education";

  const block = resolveGreenhouseBlock(field);
  let el: HTMLElement | null = block;
  for (let depth = 0; depth < 12 && el; depth++) {
    const heading = el.querySelector("h2, h3, legend, .body--medium, .header-row p");
    const text = (heading?.textContent || "").toLowerCase();
    if (/\bemployment\b/.test(text)) return "employment";
    if (/\beducation\b/.test(text)) return "education";
    el = el.parentElement;
  }

  const key = normalizeText(field.label);
  if (/company name|^title$|start date|end date|current role/.test(key)) return "employment";
  if (/^school$|^degree$|discipline/.test(key)) return "education";
  return null;
}

function experienceAt(
  profile: Record<string, unknown> | null | undefined,
  index: number
): { company?: string; title?: string; startDate?: string; endDate?: string } | null {
  const exp = profile?.experience;
  if (!Array.isArray(exp) || !exp[index] || typeof exp[index] !== "object") return null;
  return exp[index] as { company?: string; title?: string; startDate?: string; endDate?: string };
}

function educationAt(
  profile: Record<string, unknown> | null | undefined,
  index: number
): { school?: string; degree?: string; major?: string; startDate?: string; endDate?: string } | null {
  const edu = profile?.education;
  if (!Array.isArray(edu) || !edu[index] || typeof edu[index] !== "object") return null;
  return edu[index] as {
    school?: string;
    degree?: string;
    major?: string;
    startDate?: string;
    endDate?: string;
  };
}

function greenhouseResumeValueForField(
  field: BidFormField,
  resumeProfile: Record<string, unknown> | null | undefined,
  profileInfo: BidJobProfileInfo,
  opts?: { includeProfile?: boolean }
): string | null {
  if (opts?.includeProfile !== false) {
    const profileVal = profileValueForLabel(field.label, profileInfo);
    if (profileVal) return profileVal;
  }

  if (!resumeProfile) return null;

  const key = normalizeText(field.label);
  const index = greenhouseFieldRepeaterIndex(field);
  const section = greenhouseFieldSection(field);

  if (section === "employment") {
    const exp = experienceAt(resumeProfile, index);
    if (!exp) return null;
    if (/company name|^company$/.test(key) && exp.company?.trim()) return exp.company.trim();
    if (key === "title" && exp.title?.trim()) return exp.title.trim();
    const start = exp.startDate ? parseResumeMonthYear(exp.startDate) : null;
    const end = exp.endDate ? parseResumeMonthYear(exp.endDate) : null;
    if (/start date month/.test(key) && start) return start.month;
    if (/start date year/.test(key) && start) return start.year;
    if (/end date month/.test(key) && end) return end.month;
    if (/end date year/.test(key) && end) return end.year;
  }

  if (section === "education") {
    const edu = educationAt(resumeProfile, index);
    if (!edu) return null;
    if (key === "school" && edu.school?.trim()) return edu.school.trim();
    if (key === "degree" && edu.degree?.trim()) return edu.degree.trim();
    if (/discipline/.test(key)) {
      const value = edu.major?.trim() || edu.degree?.trim();
      if (value) return value;
    }
  }

  if (key === "country") {
    return "United States";
  }

  return null;
}

function parseResumeMonthYear(date: string): { month: string; year: string } | null {
  const trimmed = date.trim();
  const match = trimmed.match(/(\d{1,2})[.\/-](\d{4})/);
  if (!match) return null;
  const monthNum = parseInt(match[1], 10);
  if (monthNum < 1 || monthNum > 12) return null;
  const monthLabels = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  return { month: monthLabels[monthNum - 1], year: match[2] };
}

function isGreenhouseMenuVisible(el: HTMLElement): boolean {
  const style = getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function isGreenhouseElementMostlyVisible(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect();
  const vh = window.innerHeight;
  const visibleHeight = Math.min(rect.bottom, vh) - Math.max(rect.top, 0);
  return visibleHeight >= Math.min(rect.height * 0.6, 40);
}

type GreenhouseRemixField = {
  name: string;
  type: string;
  values?: Array<{ label: string; value?: string | number }>;
};

type GreenhouseRemixQuestion = {
  required?: boolean;
  label: string;
  fields?: GreenhouseRemixField[];
};

type GreenhouseRemixDemographicQuestion = {
  id?: number | string;
  answer_options?: Array<{ name: string }>;
};

export const GREENHOUSE_PROFILE_FIELD_NAMES = new Set([
  "first_name",
  "last_name",
  "preferred_name",
  "email",
  "phone",
  "country",
  "resume",
  "resume_text",
  "candidate-location",
  "address",
  "address_1",
  "address1",
  "street",
  "street_address",
  "city",
  "state",
  "zip",
  "zip_code",
  "postal_code",
]);

export function isGreenhouseProfileFieldKey(keyOrId: string): boolean {
  const id = keyOrId.replace(/^gh-/, "").trim();
  return id.length > 0 && GREENHOUSE_PROFILE_FIELD_NAMES.has(id);
}

/** Phone/address fields that must be filled even when optional — resolved via GPT (stable gh-{id} keys). */
export function isGreenhouseRemixGptContactFieldKey(
  keyOrId: string,
  label?: string
): boolean {
  const id = keyOrId.replace(/^gh-/, "").trim();
  if (id === "phone") return true;
  if (
    id === "candidate-location" ||
    /^(address|address_1|address1|street|street_address|city|state|zip|zip_code|postal_code)$/i.test(
      id
    )
  ) {
    return true;
  }
  if (!label?.trim()) return false;
  if (isGreenhouseAsyncLocationLabel(label)) return true;
  const key = label.trim().toLowerCase().replace(/\s+/g, " ");
  if (/\bphone\b/.test(key) && !/\bsms\b/.test(key) && !/\bconsent\b/.test(key)) return true;
  if (
    /^address\b/.test(key) ||
    /\bstreet address\b/.test(key) ||
    /\bmailing address\b/.test(key) ||
    /^city\b/.test(key) ||
    /^state\b/.test(key) ||
    /\bzip\b/.test(key) ||
    /\bpostal\b/.test(key) ||
    /^location\b/.test(key) ||
    /\bwhere are you located\b/.test(key)
  ) {
    return true;
  }
  return false;
}

/** Resolve profile/contact values by stable Greenhouse input id (gh-{id} keys). */
export function greenhouseProfileAnswerFromInfo(
  keyOrId: string,
  profileInfo: BidJobProfileInfo
): string {
  const id = keyOrId.replace(/^gh-/, "").trim();
  const name = profileInfo.name?.trim() ?? "";
  const parts = name ? name.split(/\s+/) : [];

  if (id === "first_name" && name) return parts[0] ?? name;
  if (id === "last_name" && name) return parts.length > 1 ? parts.slice(1).join(" ") : name;
  if (id === "preferred_name" && name) return parts[0] ?? name;
  if (id === "email") return normalizeEmail(profileInfo.email);
  if (id === "phone") return profileInfo.phone?.trim() ?? "";
  if (id === "country") return "United States";
  if (
    id === "candidate-location" ||
    /^(address|address_1|address1|street|street_address|city|state|zip|zip_code|postal_code)$/i.test(id)
  ) {
    return profileInfo.location?.trim() ?? "";
  }
  return "";
}

export function greenhouseProfileFieldTreatAsRequired(field: BidFormField): boolean {
  if (field.required) return true;
  const id = (field.input?.id || field.key.replace(/^gh-/, "")).trim();
  if (id === "phone" || isGreenhousePhoneTelField(field)) return true;
  if (id === "country" && !!field.input?.closest?.(".phone-input__country")) return true;
  return isGreenhouseProfileFieldKey(id);
}

export function isGreenhouseCustomQuestionKey(keyOrId: string): boolean {
  return /^question_/i.test(keyOrId.replace(/^gh-/, ""));
}

function getGreenhouseRemixLoaderData(): Record<string, unknown> | undefined {
  // Read loader JSON from inline <script> text only — never inject scripts (Greenhouse CSP blocks that).
  return parseGreenhouseRemixContextFromDom()?.state?.loaderData;
}

type GreenhouseRemixJobPost = {
  questions?: GreenhouseRemixQuestion[];
  eeoc_sections?: Array<{ questions?: GreenhouseRemixQuestion[] }>;
  demographic_questions?: { questions?: GreenhouseRemixDemographicQuestion[] };
};

function getGreenhouseRemixJobPosts(): GreenhouseRemixJobPost[] {
  const loaderData = getGreenhouseRemixLoaderData();
  if (!loaderData) return [];

  const posts: GreenhouseRemixJobPost[] = [];

  for (const data of Object.values(loaderData)) {
    if (!data || typeof data !== "object" || !("jobPost" in data)) continue;
    const jobPost = (data as { jobPost?: unknown }).jobPost;
    if (!jobPost || typeof jobPost !== "object") continue;
    posts.push(jobPost as GreenhouseRemixJobPost);
  }
  return posts;
}

function countGreenhouseRemixRequiredApplicationQuestions(): number {
  return greenhouseRemixRequiredCustomFieldNames().length;
}

/** Custom application question field names from Remix loader (excludes name/email/phone/resume). */
export function greenhouseRemixRequiredCustomFieldNames(): string[] {
  const names: string[] = [];
  for (const post of getGreenhouseRemixJobPosts()) {
    for (const question of post.questions ?? []) {
      if (!question.required) continue;
      const primaryField = question.fields?.[0];
      if (!primaryField || GREENHOUSE_PROFILE_FIELD_NAMES.has(primaryField.name)) continue;
      names.push(primaryField.name);
    }
  }
  return names;
}

export async function waitForGreenhouseApplicationReady(timeoutMs = 20000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const form = greenhouseApplicationForm();
    if (form) {
      const wrapperCount = form.querySelectorAll(".field-wrapper").length;
      const hasCoreField = !!form.querySelector(
        '#first_name, #email, input[name="first_name"], input[name="job_application[first_name]"]'
      );
      const remixRequired = countGreenhouseRemixRequiredApplicationQuestions();
      const hasRemix = !!getGreenhouseRemixLoaderData();
      const customFieldNames = greenhouseRemixRequiredCustomFieldNames();
      const allCustomFieldsMounted =
        customFieldNames.length === 0 ||
        customFieldNames.every((name) => !!document.getElementById(name));

      if (wrapperCount >= 5 || (hasCoreField && wrapperCount >= 3)) {
        if (!customFieldNames.length || allCustomFieldsMounted) return true;
      }
      if (hasCoreField && remixRequired > 0 && wrapperCount >= 2 && allCustomFieldsMounted) {
        return true;
      }
      if (hasRemix && remixRequired > 0 && allCustomFieldsMounted && hasCoreField) {
        return true;
      }
      if (hasRemix && remixRequired > 0 && wrapperCount >= Math.min(remixRequired, 4)) {
        /* keep polling until custom question inputs mount */
      } else if (hasRemix && remixRequired > 0 && wrapperCount >= 1 && form.querySelector('input[type="file"]')) {
        /* keep polling */
      }
    }
    await sleep(400);
  }

  const form = greenhouseApplicationForm();
  if (!form) return false;

  const wrapperCount = form.querySelectorAll(".field-wrapper").length;
  const remixRequired = countGreenhouseRemixRequiredApplicationQuestions();
  const customFieldNames = greenhouseRemixRequiredCustomFieldNames();
  const allCustomFieldsMounted =
    customFieldNames.length === 0 ||
    customFieldNames.every((name) => !!document.getElementById(name));
  if (getGreenhouseRemixLoaderData() && remixRequired > 0 && allCustomFieldsMounted) return true;
  if (wrapperCount >= 3 && allCustomFieldsMounted) return true;
  return !!form.querySelector(
    '#first_name, #email, input[name="first_name"], input[name="job_application[first_name]"]'
  );
}

function mapGreenhouseRemixFieldType(field: GreenhouseRemixField): {
  type: BidFormField["type"];
  customSelect?: boolean;
  choiceMode?: BidFormField["choiceMode"];
} {
  switch (field.type) {
    case "multi_value_single_select":
      return { type: "select", customSelect: true, choiceMode: "dropdown" };
    case "input_file":
      return { type: "file" };
    case "textarea":
      return { type: "textarea" };
    default:
      return { type: "text" };
  }
}

function greenhouseRemixOptionsForQuestion(
  remixOptions: Map<string, string[]>,
  primaryField: GreenhouseRemixField,
  key: string
): string[] | undefined {
  return (
    remixOptions.get(primaryField.name) ??
    remixOptions.get(key) ??
    (primaryField.type === "multi_value_single_select"
      ? primaryField.values?.map((value) => value.label).filter(Boolean)
      : undefined)
  );
}

function findGreenhouseFieldForRemixQuestion(
  fields: BidFormField[],
  labelKey: string,
  fieldName: string
): BidFormField | undefined {
  const byKey = fields.find((field) => field.key === `gh-${fieldName}` || field.key === fieldName);
  if (byKey) return byKey;

  const byInput = fields.find(
    (field) => field.input?.id === fieldName || field.input?.name === fieldName
  );
  if (byInput) return byInput;

  return fields.find((field) => normalizeQuestionKey(field.label) === labelKey);
}

function applyGreenhouseRemixQuestionToField(
  field: BidFormField,
  question: GreenhouseRemixQuestion,
  primaryField: GreenhouseRemixField,
  remixOptions: Map<string, string[]>
): void {
  const key = `gh-${primaryField.name}`;
  const mapped = mapGreenhouseRemixFieldType(primaryField);
  const options = greenhouseRemixOptionsForQuestion(remixOptions, primaryField, key);

  if (question.required) field.required = true;
  if (mapped.type === "select") field.type = "select";
  else if (mapped.type === "textarea") field.type = "textarea";
  if (mapped.customSelect) field.customSelect = true;
  if (mapped.choiceMode) field.choiceMode = mapped.choiceMode;
  if (options?.length) field.options = options;
}

/** EEOC selects that mount only after another answer (e.g. race after Hispanic/Latino = No). */
const GREENHOUSE_CONDITIONAL_EEOC_FIELDS = [
  { id: "race", defaultLabel: "Please identify your race" },
] as const;

function hasGreenhouseEeocSection(form: HTMLElement | null): boolean {
  return !!form?.querySelector(
    ".eeoc__container, .eeoc__section, #demographic-section, .eeoc__question__wrapper"
  );
}

export function isGreenhouseConditionalEeocFieldId(id: string): boolean {
  return GREENHOUSE_CONDITIONAL_EEOC_FIELDS.some((field) => field.id === id);
}

const GREENHOUSE_EEOC_DECLINE_OPTION_HINTS = [
  "Decline To Self Identify",
  "Decline to Self Identify",
  "I do not wish to answer",
  "I don't wish to answer",
] as const;

export function greenhouseHispanicEthnicityDisplayValue(): string | null {
  const input = document.getElementById("hispanic_ethnicity");
  const block = input?.closest(".select__container") as HTMLElement | null;
  if (!block) return null;
  return greenhouseSelectDisplayValue(block) || null;
}

/** Answers map first; read live form value when filling in the page (content script only). */
function greenhouseHispanicEthnicityAnswerForField(answers?: Record<string, string>): string {
  const fromMap = answers ? greenhouseHispanicEthnicityAnswerFromMap(answers) : "";
  if (fromMap) return fromMap;
  return greenhouseHispanicEthnicityDisplayValue() ?? "";
}

export function isGreenhouseRaceFieldVisibleInDom(): boolean {
  const input = document.getElementById("race");
  if (!input) return false;
  const container = input.closest(".select__container, .select") as HTMLElement | null;
  if (!container) return false;
  const style = getComputedStyle(container);
  if (style.display === "none" || style.visibility === "hidden") return false;
  return container.offsetParent !== null || style.position === "fixed";
}

export function isGreenhouseRaceFieldApplicable(answers?: Record<string, string>): boolean {
  const hispanic = greenhouseHispanicEthnicityAnswerForField(answers);
  if (hispanic) {
    return isGreenhouseHispanicEthnicityNoAnswer(hispanic);
  }
  return isGreenhouseRaceFieldVisibleInDom();
}

const GREENHOUSE_STANDARD_RACE_OPTIONS = [
  "American Indian or Alaska Native (Not Hispanic or Latino)",
  "Asian (Not Hispanic or Latino)",
  "Black or African American (Not Hispanic or Latino)",
  "Hispanic or Latino",
  "Native Hawaiian or Other Pacific Islander (Not Hispanic or Latino)",
  "White (Not Hispanic or Latino)",
  "Two or More Races (Not Hispanic or Latino)",
  "Decline To Self Identify",
] as const;

function isGreenhouseCountryDialCodeOption(option: string): boolean {
  const text = option.trim();
  return /\s\+\d{1,4}$/.test(text) || /^\+\d{1,4}(\s|$)/.test(text);
}

function isGreenhouseCountryDialCodeOptionList(options: string[]): boolean {
  if (options.length < 8) return false;
  const dialMatches = options.filter(isGreenhouseCountryDialCodeOption).length;
  return dialMatches / options.length >= 0.4;
}

function isGreenhouseEeocDemographicField(field: Pick<BidFormField, "key" | "label" | "input">): boolean {
  const id = field.input?.id || field.key.replace(/^gh-/, "");
  const labelKey = normalizeQuestionKey(field.label);
  return (
    isGreenhouseConditionalEeocFieldId(id) ||
    id === "gender" ||
    id === "hispanic_ethnicity" ||
    id === "veteran_status" ||
    id === "disability_status" ||
    labelKey.includes("identify your race") ||
    labelKey.includes("hispanic") ||
    labelKey.includes("veteran") ||
    labelKey.includes("disability") ||
    labelKey === "gender"
  );
}

function greenhouseStandardEeocOptionsForField(
  field: Pick<BidFormField, "key" | "label" | "input">
): string[] | undefined {
  const id = field.input?.id || field.key.replace(/^gh-/, "");
  if (id === "race" || normalizeQuestionKey(field.label).includes("identify your race")) {
    return [...GREENHOUSE_STANDARD_RACE_OPTIONS];
  }
  return undefined;
}

function sanitizeGreenhouseFieldOptions(
  field: Pick<BidFormField, "key" | "label" | "input">,
  options?: string[]
): string[] | undefined {
  if (!options?.length) return options;
  if (isGreenhouseEeocDemographicField(field) && isGreenhouseCountryDialCodeOptionList(options)) {
    return greenhouseStandardEeocOptionsForField(field);
  }
  return options;
}

function greenhouseFieldSelectContainer(field: BidFormField): HTMLElement | null {
  const inputId = field.input?.id;
  if (inputId) {
    const live = document.getElementById(inputId);
    const fromLive = live?.closest(".select__container") as HTMLElement | null;
    if (fromLive?.querySelector(`#${CSS.escape(inputId)}`)) return fromLive;
  }

  const block = resolveGreenhouseBlock(field);
  if (!block?.isConnected) return null;
  const container = block.classList.contains("select__container")
    ? block
    : (block.closest(".select__container") as HTMLElement | null);
  if (!container) return null;
  if (!inputId) return container;
  return container.querySelector(`#${CSS.escape(inputId)}`) ? container : null;
}

function supplementGreenhouseRemixQuestions(
  result: BidFormField[],
  knownKeys: Set<string>,
  remixOptions: Map<string, string[]>,
  questions: GreenhouseRemixQuestion[] | undefined,
  requiredOnly = true
): void {
  for (const question of questions ?? []) {
    if (requiredOnly && !question.required) continue;

    const label = cleanFieldLabel(question.label);
    if (!label) continue;
    const labelKey = normalizeQuestionKey(label);

    const primaryField = question.fields?.[0];
    if (!primaryField || GREENHOUSE_PROFILE_FIELD_NAMES.has(primaryField.name)) continue;

    const domBlock = document
      .getElementById(primaryField.name)
      ?.closest(".select__container, .field-wrapper") as HTMLElement | null;
    const scanLabel = domBlock ? greenhouseScanLabelFromBlock(domBlock) : label;

    const key = `gh-${primaryField.name}`;
    const existing = findGreenhouseFieldForRemixQuestion(result, labelKey, primaryField.name);
    if (existing) {
      if (scanLabel.length > existing.label.length) existing.label = scanLabel;
      applyGreenhouseRemixQuestionToField(existing, question, primaryField, remixOptions);
      knownKeys.add(existing.key);
      continue;
    }

    if (knownKeys.has(key)) continue;

    const mapped = mapGreenhouseRemixFieldType(primaryField);
    const options = greenhouseRemixOptionsForQuestion(remixOptions, primaryField, key);

    const liveInput = document.getElementById(primaryField.name);
    const stubInput =
      liveInput instanceof HTMLInputElement ||
      liveInput instanceof HTMLTextAreaElement ||
      liveInput instanceof HTMLSelectElement
        ? liveInput
        : document.createElement("input");
    if (!(liveInput instanceof HTMLElement)) {
      (stubInput as HTMLInputElement).id = primaryField.name;
    }

    result.push({
      key,
      label: scanLabel,
      type: mapped.type,
      required: question.required !== false,
      element: liveInput?.closest(".field-wrapper, .select__container") ?? stubInput,
      input: stubInput as HTMLInputElement,
      options,
      customSelect: mapped.customSelect,
      choiceMode: mapped.choiceMode,
    });

    knownKeys.add(key);
  }
}

function appendGreenhouseConditionalEeocFields(
  fields: BidFormField[],
  handledInputs: Set<HTMLElement>,
  form: HTMLElement | null
): void {
  if (!hasGreenhouseEeocSection(form)) return;

  const remixOptions = extractGreenhouseRemixSelectOptions();

  for (const def of GREENHOUSE_CONDITIONAL_EEOC_FIELDS) {
    if (fields.some((field) => field.key === `gh-${def.id}` || field.input?.id === def.id)) {
      continue;
    }
    if (
      def.id === "race" &&
      !form?.querySelector("#hispanic_ethnicity, label[for='hispanic_ethnicity']")
    ) {
      continue;
    }

    const liveInput = document.getElementById(def.id);
    const block = liveInput?.closest(".select__container") as HTMLElement | null;
    const label = block ? greenhouseScanLabelFromBlock(block) : def.defaultLabel;
    const combobox = block?.querySelector<HTMLInputElement>(
      'input.select__input[role="combobox"], input[role="combobox"]'
    );
    const stubInput = combobox ?? document.createElement("input");
    if (!(liveInput instanceof HTMLElement) && !(combobox instanceof HTMLElement)) {
      (stubInput as HTMLInputElement).id = def.id;
    }
    if (combobox) handledInputs.add(combobox);

    const options =
      sanitizeGreenhouseFieldOptions(
        { key: `gh-${def.id}`, label, input: stubInput as HTMLInputElement },
        remixOptions.get(def.id) ?? remixOptions.get(`gh-${def.id}`)
      ) ?? greenhouseStandardEeocOptionsForField({ key: `gh-${def.id}`, label, input: stubInput as HTMLInputElement });

    fields.push({
      key: `gh-${def.id}`,
      label: cleanFieldLabel(label),
      type: "select",
      required: true,
      element: block ?? (stubInput as HTMLElement),
      input: combobox ?? (stubInput as HTMLInputElement),
      customSelect: true,
      choiceMode: "dropdown",
      options,
    });
  }
}

function supplementGreenhouseFieldsFromRemix(fields: BidFormField[]): BidFormField[] {
  const result = [...fields];
  const knownKeys = new Set(fields.map((field) => field.key));
  const remixOptions = extractGreenhouseRemixSelectOptions();

  for (const jobPost of getGreenhouseRemixJobPosts()) {
    supplementGreenhouseRemixQuestions(result, knownKeys, remixOptions, jobPost.questions);
    for (const section of jobPost.eeoc_sections ?? []) {
      supplementGreenhouseRemixQuestions(result, knownKeys, remixOptions, section.questions);
    }
  }

  const expectedIds = greenhouseRemixRequiredCustomFieldNames();
  const foundIds = result
    .map((field) => field.key.replace(/^gh-/, ""))
    .filter((key) => isGreenhouseCustomQuestionKey(key));
  if (expectedIds.length > 0) {
    ghLog("remix custom questions", {
      loaderCount: expectedIds.length,
      scanCount: foundIds.length,
      missing: expectedIds.filter((id) => !foundIds.includes(id)),
    });
  }

  return result;
}

function scrollGreenhouseApplicationFormForScan(): void {
  const form = greenhouseApplicationForm();
  if (!form) return;
  try {
    form.querySelector(".field-wrapper:last-of-type")?.scrollIntoView({ block: "center" });
    form.scrollIntoView({ block: "end" });
    window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" });
  } catch {
    /* ignore */
  }
}

let cachedRemixSelectOptions: Map<string, string[]> | null = null;
let cachedRemixSelectOptionsHref = "";

function storeGreenhouseRemixOptions(map: Map<string, string[]>, name: string, labels: string[]): void {
  if (!name || labels.length === 0) return;
  map.set(name, labels);
  map.set(`gh-${name}`, labels);
}

function extractGreenhouseRemixFieldOptions(fields: GreenhouseRemixField[] | undefined): Array<{
  name: string;
  labels: string[];
}> {
  const out: Array<{ name: string; labels: string[] }> = [];
  for (const field of fields ?? []) {
    if (field.type !== "multi_value_single_select" || !field.values?.length) continue;
    const labels = field.values.map((v) => v.label).filter(Boolean);
    if (labels.length) out.push({ name: field.name, labels });
  }
  return out;
}

function parseGreenhouseRemixContextFromDom(): {
  state?: { loaderData?: Record<string, unknown> };
} | null {
  for (const script of document.querySelectorAll("script")) {
    const text = script.textContent;
    if (!text?.includes("__remixContext")) continue;

    const marker = "window.__remixContext = ";
    const start = text.indexOf(marker);
    if (start < 0) continue;

    const jsonStart = start + marker.length;
    if (text[jsonStart] !== "{") continue;

    let depth = 0;
    for (let i = jsonStart; i < text.length; i++) {
      const ch = text[i];
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(text.slice(jsonStart, i + 1)) as {
              state?: { loaderData?: Record<string, unknown> };
            };
          } catch {
            break;
          }
        }
      }
    }
  }
  return null;
}

function extractGreenhouseRemixSelectOptions(): Map<string, string[]> {
  const href = location.href;
  if (cachedRemixSelectOptions && cachedRemixSelectOptionsHref === href) {
    return cachedRemixSelectOptions;
  }

  const map = new Map<string, string[]>();
  try {
    const loaderData = getGreenhouseRemixLoaderData();
    if (!loaderData) {
      cachedRemixSelectOptions = map;
      cachedRemixSelectOptionsHref = href;
      return map;
    }

    for (const jobPost of getGreenhouseRemixJobPosts()) {
      for (const question of jobPost.questions ?? []) {
        for (const { name, labels } of extractGreenhouseRemixFieldOptions(question.fields)) {
          storeGreenhouseRemixOptions(map, name, labels);
        }
      }

      for (const section of jobPost.eeoc_sections ?? []) {
        for (const question of section.questions ?? []) {
          for (const { name, labels } of extractGreenhouseRemixFieldOptions(question.fields)) {
            storeGreenhouseRemixOptions(map, name, labels);
          }
        }
      }

      for (const question of jobPost.demographic_questions?.questions ?? []) {
        if (question.id == null) continue;
        const labels = (question.answer_options ?? []).map((o) => o.name).filter(Boolean);
        storeGreenhouseRemixOptions(map, String(question.id), labels);
      }
    }
  } catch {
    /* page context unavailable */
  }

  cachedRemixSelectOptions = map;
  cachedRemixSelectOptionsHref = href;
  return map;
}

function greenhouseRemixOptionsForField(field: BidFormField): string[] | undefined {
  const remix = extractGreenhouseRemixSelectOptions();
  if (!remix.size) return undefined;
  const inputId = field.input?.id || "";
  const name = field.input?.name || "";
  return (
    remix.get(field.key) ||
    remix.get(inputId) ||
    remix.get(`gh-${inputId}`) ||
    remix.get(name) ||
    remix.get(`gh-${name}`)
  );
}

function greenhouseCombobox(block: HTMLElement): HTMLInputElement | null {
  return block.querySelector<HTMLInputElement>(
    'input.select__input[role="combobox"], input[role="combobox"]'
  );
}

function greenhouseSelectInstanceIds(block: HTMLElement, combobox: HTMLInputElement): string[] {
  const ids: string[] = [];
  if (combobox.id) ids.push(combobox.id);
  if (combobox.name) ids.push(combobox.name);

  const labelledBy = combobox.getAttribute("aria-labelledby") || "";
  for (const token of labelledBy.split(/\s+/)) {
    const labelEl = document.getElementById(token);
    const forId = labelEl?.getAttribute("for");
    if (forId) ids.push(forId.replace(/-label$/, ""));
  }

  const live = block.querySelector<HTMLElement>('[id*="react-select-"][id*="-live-region"]');
  const match = live?.id.match(/^react-select-(.+)-live-region$/);
  if (match?.[1]) ids.push(match[1]);

  return [...new Set(ids.filter(Boolean))];
}

function greenhouseListboxCandidates(block: HTMLElement, combobox: HTMLInputElement): string[] {
  const candidates: string[] = [];
  const controls = combobox.getAttribute("aria-controls");
  if (controls) candidates.push(controls);
  for (const id of greenhouseSelectInstanceIds(block, combobox)) {
    candidates.push(`react-select-${id}-listbox`);
    candidates.push(`${id}-listbox`);
  }
  return [...new Set(candidates.filter(Boolean))];
}

function greenhouseSelectClickTarget(block: HTMLElement): HTMLElement | null {
  return (
    block.querySelector<HTMLElement>(
      'button[aria-label="Toggle flyout"], button[aria-label*="Toggle"], button[aria-label*="toggle"]'
    ) ??
    findGreenhouseSelectControl(block) ??
    greenhouseCombobox(block)
  );
}

function dispatchGreenhouseClick(el: HTMLElement): void {
  el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  el.focus({ preventScroll: true });
  const rect = el.getBoundingClientRect();
  const x = rect.left + Math.max(rect.width / 2, 4);
  const y = rect.top + Math.max(rect.height / 2, 4);
  const opts: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    view: window,
  };
  el.dispatchEvent(new MouseEvent("pointerdown", opts));
  el.dispatchEvent(new MouseEvent("mousedown", opts));
  el.dispatchEvent(new MouseEvent("pointerup", opts));
  el.dispatchEvent(new MouseEvent("mouseup", opts));
  el.dispatchEvent(new MouseEvent("click", opts));
}

async function scrollGreenhouseSelectIntoView(block: HTMLElement): Promise<HTMLElement | null> {
  const clickTarget = greenhouseSelectClickTarget(block);
  if (!clickTarget) return null;

  clickTarget.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  await sleep(GH.scroll);

  if (!isGreenhouseElementMostlyVisible(clickTarget)) {
    const rect = clickTarget.getBoundingClientRect();
    const top = window.scrollY + rect.top - window.innerHeight / 2 + rect.height / 2;
    window.scrollTo({ top: Math.max(0, top), behavior: "instant" });
    await sleep(GH.scroll);
  }

  return clickTarget;
}

function isGreenhouseSelectExpanded(block: HTMLElement): boolean {
  const combobox = block.querySelector<HTMLInputElement>('[role="combobox"]');
  return combobox?.getAttribute("aria-expanded") === "true";
}

async function clickGreenhouseSelectOpen(block: HTMLElement): Promise<void> {
  await scrollGreenhouseSelectIntoView(block);
  const toggle = block.querySelector<HTMLButtonElement>('button[aria-label="Toggle flyout"]');
  const combobox = greenhouseCombobox(block);
  const control = findGreenhouseSelectControl(block);
  const clickTarget = greenhouseSelectClickTarget(block);

  const tryOpen = async (el: HTMLElement | null | undefined, useNativeClick = false) => {
    if (!el) return false;
    if (useNativeClick && "click" in el) el.click();
    else dispatchGreenhouseClick(el);
    await sleep(GH.medium);
    if (isGreenhouseSelectExpanded(block)) return true;
    const menu = getGreenhouseVisibleMenu(block);
    return !!(menu && greenhouseMenuOptions(menu).length > 0);
  };

  if (toggle && (await tryOpen(toggle, true))) return;
  if (await tryOpen(clickTarget)) return;
  if (clickTarget !== control && (await tryOpen(control))) return;
  if (combobox && clickTarget !== combobox && (await tryOpen(combobox))) return;

  if (combobox) {
    combobox.focus({ preventScroll: true });
    combobox.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true })
    );
    await sleep(GH.medium);
    if (isGreenhouseSelectExpanded(block)) return;
  }

  toggle?.click();
}

function findGreenhouseSelectControl(container: HTMLElement): HTMLElement | null {
  if (
    isGreenhousePhoneTelBlock(container) &&
    !container.closest(".phone-input__country") &&
    !container.querySelector(".select__container")
  ) {
    return null;
  }
  const reactSelect = container.querySelector<HTMLElement>('[class*="select__control"]');
  if (reactSelect) return reactSelect;
  const combobox = container.querySelector<HTMLElement>('[role="combobox"]');
  if (combobox) return combobox.closest('[class*="select__control"]') ?? combobox;
  return null;
}

async function closeGreenhouseSelectMenu(block: HTMLElement): Promise<void> {
  if (!isGreenhouseSelectExpanded(block)) return;

  const toggle = block.querySelector<HTMLButtonElement>('button[aria-label="Toggle flyout"]');
  if (toggle) {
    toggle.click();
    await sleep(GH.micro);
    if (!isGreenhouseSelectExpanded(block)) return;
  }

  greenhouseCombobox(block)?.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true })
  );
  await sleep(GH.micro);
}

async function dismissOpenGreenhouseMenus(): Promise<void> {
  const open = document.querySelectorAll<HTMLElement>('[role="combobox"][aria-expanded="true"]');
  if (open.length === 0) return;
  for (const combobox of open) {
    combobox.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true })
    );
  }
  await sleep(GH.micro);
}

function closeGreenhouseSelectMenus(): void {
  void dismissOpenGreenhouseMenus();
}

function getGreenhouseMenuForBlock(block: HTMLElement): HTMLElement | null {
  const combobox = greenhouseCombobox(block);
  if (!combobox) return null;

  for (const id of greenhouseListboxCandidates(block, combobox)) {
    const el = document.getElementById(id);
    if (el instanceof HTMLElement && isGreenhouseMenuVisible(el)) {
      if (greenhouseMenuOptions(el).length > 0) return el;
    }
  }

  const localMenu = block.querySelector<HTMLElement>(
    '.select__menu, [class*="select__menu"], [role="listbox"]'
  );
  if (
    localMenu &&
    isGreenhouseMenuVisible(localMenu) &&
    greenhouseMenuOptions(localMenu).length > 0
  ) {
    return localMenu;
  }

  if (combobox.getAttribute("aria-expanded") !== "true") return null;

  const instanceIds = greenhouseSelectInstanceIds(block, combobox);
  for (const menu of document.querySelectorAll<HTMLElement>(
    '[class*="select__menu"], [role="listbox"]'
  )) {
    if (!isGreenhouseMenuVisible(menu)) continue;
    const menuId = menu.id || "";
    if (instanceIds.some((id) => menuId.includes(id))) return menu;
  }

  const blockRect = block.getBoundingClientRect();
  let best: HTMLElement | null = null;
  let bestDist = Infinity;
  for (const menu of document.querySelectorAll<HTMLElement>('[class*="select__menu"], [role="listbox"]')) {
    if (!isGreenhouseMenuVisible(menu)) continue;
    if (menu.id && instanceIds.length && !instanceIds.some((id) => menu.id.includes(id))) continue;
    const rect = menu.getBoundingClientRect();
    const dist = Math.abs(rect.top - blockRect.bottom) + Math.abs(rect.left - blockRect.left);
    if (dist < bestDist) {
      bestDist = dist;
      best = menu;
    }
  }
  return best && greenhouseMenuOptions(best).length > 0 ? best : null;
}

async function finalizeGreenhouseSelectFill(block: HTMLElement): Promise<void> {
  await closeGreenhouseSelectMenu(block);
  greenhouseCombobox(block)?.blur();
  await sleep(GH.micro);
}

function greenhouseMenuOptions(menu: HTMLElement | null): HTMLElement[] {
  if (!menu) return [];
  return Array.from(
    menu.querySelectorAll<HTMLElement>('[class*="select__option"], [role="option"]')
  ).filter((el) => !!(el.textContent || "").trim());
}

function getGreenhouseVisibleMenu(block: HTMLElement): HTMLElement | null {
  return getGreenhouseMenuForBlock(block);
}

async function openGreenhouseSelectMenu(block: HTMLElement): Promise<HTMLElement | null> {
  if (!findGreenhouseSelectControl(block)) return null;

  await closeGreenhouseSelectMenu(block);

  for (let attempt = 0; attempt < GH.staticOpenAttempts; attempt++) {
    await clickGreenhouseSelectOpen(block);

    for (let i = 0; i < GH.staticMenuPollMax; i++) {
      const menu = getGreenhouseMenuForBlock(block);
      if (menu && greenhouseMenuOptions(menu).length > 0) return menu;
      await sleep(GH.menuPoll);
    }

    await closeGreenhouseSelectMenu(block);
  }

  return getGreenhouseMenuForBlock(block);
}

function greenhouseSelectDisplayValue(block: HTMLElement): string {
  const valueEl =
    block.querySelector('[class*="select__single-value"]') ||
    block.querySelector('[class*="single-value"]');
  const fromValue = (valueEl?.textContent || "").trim();
  if (fromValue) return fromValue;

  const multi = block.querySelector('[class*="multi-value__label"]');
  const fromMulti = (multi?.textContent || "").trim();
  if (fromMulti) return fromMulti;

  return "";
}

async function waitForGreenhouseSelectAccepts(
  block: HTMLElement,
  answer: string,
  knownOptions?: string[],
  timeoutMs = 1200
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (greenhouseSelectAcceptsSelection(block, answer, knownOptions)) return true;
    await sleep(GH.menuPoll);
  }
  return greenhouseSelectAcceptsSelection(block, answer, knownOptions);
}

function isGreenhouseSelectFilled(block: HTMLElement): boolean {
  const current = greenhouseSelectDisplayValue(block);
  if (!current) return false;
  return !/^(select|choose|pick|please select)/i.test(current);
}

function clickGreenhouseSelectOption(option: HTMLElement): void {
  option.scrollIntoView({ block: "nearest", behavior: "instant" });
  dispatchGreenhouseClick(option);
  option.click();
}

function greenhouseSelectAcceptsSelection(
  block: HTMLElement,
  answer: string,
  knownOptions?: string[]
): boolean {
  if (!isGreenhouseSelectFilled(block)) return false;
  const current = greenhouseSelectDisplayValue(block);
  if (!current) return false;
  const resolved =
    (knownOptions?.length ? resolveSelectOptionText(answer, knownOptions) : null) ?? answer.trim();
  return (
    greenhouseOptionMatches(resolved, current) ||
    greenhouseOptionMatches(answer, current)
  );
}

function greenhouseOptionMatches(target: string, optionText: string): boolean {
  const t = normalizeText(target);
  const o = normalizeText(optionText);
  if (!t || !o) return false;
  if (o === t) return true;

  if (/^(yes|no)$/i.test(target.trim())) {
    return new RegExp(`^${target.trim()}$`, "i").test(optionText.trim());
  }

  if (o.includes(t) || t.includes(o)) {
    if (/^(yes|no|male|female)$/i.test(optionText.trim())) {
      return o === t;
    }
    return true;
  }
  if (/decline|do not wish|prefer not|wish to answer|choose not/i.test(target) && /decline/i.test(optionText)) {
    return true;
  }
  if (/^yes$/i.test(target.trim()) && /^yes$/i.test(optionText.trim())) return true;
  if (/^no$/i.test(target.trim()) && /^no$/i.test(optionText.trim())) return true;
  if (/^male$/i.test(target.trim()) && /^male$/i.test(optionText.trim())) return true;
  if (/^female$/i.test(target.trim()) && /^female$/i.test(optionText.trim())) return true;
  if (/no.*disability/i.test(target) && /no.*disability/i.test(optionText)) return true;
  const tWords = t.split(" ").filter((w) => w.length > 3);
  const matchedWords = tWords.filter((w) => o.includes(w));
  return matchedWords.length >= Math.min(3, tWords.length);
}

async function greenhouseSelectMenuWithOptions(block: HTMLElement): Promise<{
  menu: HTMLElement | null;
  options: Array<{ el: HTMLElement; text: string }>;
}> {
  await closeGreenhouseSelectMenu(block);
  await scrollGreenhouseSelectIntoView(block);
  const menu = await openGreenhouseSelectMenu(block);
  const options = greenhouseMenuOptions(menu)
    .map((el) => ({ el, text: (el.textContent || "").trim() }))
    .filter((item) => item.text);
  return { menu, options };
}

async function readGreenhouseSelectOptions(block: HTMLElement): Promise<string[]> {
  const { options } = await greenhouseSelectMenuWithOptions(block);
  closeGreenhouseSelectMenus();
  await sleep(GH.micro);
  return [...new Set(options.map((item) => item.text))];
}

function greenhouseMatchSelectAnswer(
  answer: string,
  knownOptions: string[]
): { resolved: string; targets: string[] } {
  const trimmed = answer.trim();
  const resolved =
    (knownOptions.length ? resolveSelectOptionText(trimmed, knownOptions) : null) ?? trimmed;
  return {
    resolved,
    targets: [...new Set([resolved, trimmed].filter(Boolean))],
  };
}

function greenhouseFindLiveSelectOption(
  liveOptions: Array<{ el: HTMLElement; text: string }>,
  targets: string[]
): HTMLElement | null {
  for (const target of targets) {
    for (const { el, text } of liveOptions) {
      if (text === target) return el;
    }
  }
  for (const target of targets) {
    const lower = target.toLowerCase();
    for (const { el, text } of liveOptions) {
      if (text.toLowerCase() === lower) return el;
    }
  }
  for (const target of targets) {
    for (const { el, text } of liveOptions) {
      if (greenhouseOptionMatches(target, text)) return el;
    }
  }
  return null;
}

/** Pick an option using the same open-menu path as scan (`readGreenhouseSelectOptions`). */
async function pickGreenhouseSelectOption(
  block: HTMLElement,
  answer: string,
  knownOptions?: string[],
  otherFallback = false
): Promise<boolean> {
  const trimmed = answer.trim();
  if (!trimmed) {
    ghLog("select pick skip: empty answer");
    return false;
  }

  const { options: liveOptions } = await greenhouseSelectMenuWithOptions(block);
  if (liveOptions.length === 0) {
    ghLog("select pick FAIL: menu has no options", { answer: trimmed });
    closeGreenhouseSelectMenus();
    return false;
  }

  const liveTexts = liveOptions.map((item) => item.text);
  const matchPool = [...new Set([...(knownOptions ?? []), ...liveTexts])];
  const { targets } = greenhouseMatchSelectAnswer(trimmed, matchPool);
  let optionEl = greenhouseFindLiveSelectOption(liveOptions, targets);

  if (!optionEl && otherFallback) {
    const otherText =
      greenhouseFindOtherOptionText(matchPool) ??
      liveTexts.find((text) => /^other\b/i.test(text.trim())) ??
      null;
    if (otherText) {
      optionEl = greenhouseFindLiveSelectOption(liveOptions, [otherText]);
    }
  }

  if (!optionEl) {
    ghLog("select pick FAIL: no matching option", {
      answer: trimmed,
      targets,
      liveOptions: liveTexts.slice(0, 8),
    });
    closeGreenhouseSelectMenus();
    await sleep(GH.micro);
    return false;
  }

  clickGreenhouseSelectOption(optionEl);
  await sleep(GH.afterSelectClick);
  closeGreenhouseSelectMenus();
  await sleep(GH.micro);

  if (await waitForGreenhouseSelectAccepts(block, trimmed, matchPool, 1200)) {
    ghLog("select pick OK", { answer: trimmed, picked: optionEl.textContent?.trim() });
    return true;
  }
  const ok = isGreenhouseSelectFilled(block);
  ghLog(ok ? "select pick OK (filled check)" : "select pick FAIL (not accepted)", {
    answer: trimmed,
    display: greenhouseSelectDisplayValue(block),
  });
  return ok;
}

/** Open the React-Select menu and pick an option — same path as scan (`readGreenhouseSelectOptions`). */
async function fillGreenhouseSelectLikeScan(
  block: HTMLElement,
  answer: string,
  knownOptions?: string[]
): Promise<boolean> {
  const trimmed = answer.trim();
  if (!trimmed) return false;

  if (isGreenhouseSelectFilled(block)) {
    const current = greenhouseSelectDisplayValue(block);
    if (current && greenhouseOptionMatches(trimmed, current)) return true;
  }

  await dismissOpenGreenhouseMenus();
  await scrollGreenhouseSelectIntoView(block);
  await sleep(GH.micro);
  ghLog("select fillLikeScan", { answer: trimmed, knownCount: knownOptions?.length ?? 0 });
  return pickGreenhouseSelectOption(block, trimmed, knownOptions, false);
}

async function setGreenhouseSelectValue(
  block: HTMLElement,
  value: string,
  knownOptions?: string[],
  otherFallback = false
): Promise<boolean> {
  const trimmed = value.trim();
  if (!trimmed) return false;

  const matchPool = knownOptions ?? [];
  const { targets } = greenhouseMatchSelectAnswer(trimmed, matchPool);

  if (isGreenhouseSelectFilled(block)) {
    const current = greenhouseSelectDisplayValue(block);
    if (current && targets.some((candidate) => greenhouseOptionMatches(candidate, current))) {
      return true;
    }
  }

  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (await pickGreenhouseSelectOption(block, trimmed, knownOptions, otherFallback)) return true;
      await sleep(GH.medium);
    }
    if (otherFallback) {
      const other =
        greenhouseFindOtherOptionText(knownOptions ?? []) ?? "Other";
      if (normalizeText(other) !== normalizeText(trimmed)) {
        for (let attempt = 0; attempt < 2; attempt++) {
          if (await pickGreenhouseSelectOption(block, other, knownOptions, false)) return true;
          await sleep(GH.medium);
        }
      }
    }
    if (await fillGreenhouseStaticSelectByTyping(block, trimmed, knownOptions)) return true;
    return false;
  } finally {
    await finalizeGreenhouseSelectFill(block);
  }
}

/** Type into a static React-Select combobox when click-to-pick fails (Remix embed, phone country). */
async function fillGreenhouseStaticSelectByTyping(
  block: HTMLElement,
  answer: string,
  knownOptions?: string[]
): Promise<boolean> {
  const combobox = greenhouseCombobox(block);
  if (!combobox) return false;

  const trimmed = answer.trim();
  if (!trimmed) return false;

  const { targets } = greenhouseMatchSelectAnswer(trimmed, knownOptions ?? []);
  const searchTexts = [
    ...new Set(
      [trimmed, ...targets, /^no\b/i.test(trimmed) ? "No" : "", /^yes\b/i.test(trimmed) ? "Yes" : ""]
        .map((value) => value.trim())
        .filter(Boolean)
    ),
  ];
  if (/united states|^us$/i.test(trimmed)) {
    searchTexts.push("United States", "US");
  }

  for (const searchText of searchTexts) {
    await dismissOpenGreenhouseMenus();
    await closeGreenhouseSelectMenu(block);
    await scrollGreenhouseSelectIntoView(block);
    await typeIntoGreenhouseAsyncCombobox(combobox, searchText);
    await sleep(GH.typeaheadDebounce);

    const menu = getGreenhouseMenuForBlock(block);
    const liveOptions = greenhouseMenuOptions(menu)
      .map((el) => ({ el, text: (el.textContent || "").trim() }))
      .filter((item) => item.text);

    const optionEl = greenhouseFindLiveSelectOption(
      liveOptions,
      targets.length ? targets : [searchText]
    );
    if (optionEl) {
      clickGreenhouseSelectOption(optionEl);
      await sleep(GH.afterSelectClick);
      await finalizeGreenhouseSelectFill(block);
      if (isGreenhouseSelectFilled(block)) return true;
    }

    if (clickGlobalGreenhouseSelectOption(searchText)) {
      await sleep(GH.afterSelectClick);
      await finalizeGreenhouseSelectFill(block);
      if (isGreenhouseSelectFilled(block)) return true;
    }

    combobox.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true })
    );
    await sleep(GH.afterSelectClick);
    await finalizeGreenhouseSelectFill(block);
    if (isGreenhouseSelectFilled(block)) return true;
  }

  return false;
}

function clickGlobalGreenhouseSelectOption(text: string): boolean {
  const targets = [text.trim(), text.trim().toLowerCase()].filter(Boolean);
  for (const menu of document.querySelectorAll<HTMLElement>(
    '[class*="select__menu"], [role="listbox"]'
  )) {
    if (!isGreenhouseMenuVisible(menu)) continue;
    for (const opt of greenhouseMenuOptions(menu)) {
      const optionText = (opt.textContent || "").trim();
      if (!optionText) continue;
      if (targets.some((target) => greenhouseOptionMatches(target, optionText))) {
        clickGreenhouseSelectOption(opt);
        return true;
      }
    }
  }
  return false;
}

/** Remix embed static React-Select (Yes/No, short option lists) — open menu and pick by label. */
async function fillGreenhouseRemixStaticSelect(
  block: HTMLElement,
  answer: string,
  knownOptions?: string[]
): Promise<boolean> {
  const trimmed = answer.trim();
  if (!trimmed) return false;

  const combobox = greenhouseCombobox(block);
  const fieldId = combobox?.id ?? "";
  const fieldLabel = block.querySelector("label")?.textContent?.trim() ?? "";
  const labelKey = normalizeQuestionKey(fieldLabel);
  const isEeocField =
    isGreenhouseConditionalEeocFieldId(fieldId) ||
    fieldId === "gender" ||
    fieldId === "hispanic_ethnicity" ||
    fieldId === "veteran_status" ||
    fieldId === "disability_status" ||
    labelKey.includes("identify your race") ||
    labelKey.includes("hispanic") ||
    labelKey.includes("veteran") ||
    labelKey.includes("disability") ||
    labelKey === "gender";
  const matchPool: string[] =
    knownOptions && knownOptions.length > 0
      ? knownOptions
      : isEeocField
        ? ["Yes", "No", ...GREENHOUSE_EEOC_DECLINE_OPTION_HINTS]
        : ["Yes", "No"];
  const { targets } = greenhouseMatchSelectAnswer(trimmed, matchPool);
  const pick = targets[0] ?? trimmed;

  if (isGreenhouseSelectFilled(block)) {
    const current = greenhouseSelectDisplayValue(block);
    if (current && targets.some((candidate) => greenhouseOptionMatches(candidate, current))) {
      return true;
    }
  }

  await dismissOpenGreenhouseMenus();
  await scrollGreenhouseSelectIntoView(block);
  await sleep(GH.micro);

  // Typing works reliably on Remix embed (same path as phone country); click-only often fails.
  if (await fillGreenhouseStaticSelectByTyping(block, pick, matchPool)) return true;

  for (let attempt = 0; attempt < 4; attempt++) {
    await dismissOpenGreenhouseMenus();
    await scrollGreenhouseSelectIntoView(block);

    if (combobox) {
      combobox.focus({ preventScroll: true });
      combobox.click();
      await sleep(GH.short);
      combobox.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          code: "ArrowDown",
          keyCode: 40,
          bubbles: true,
        })
      );
      await sleep(GH.medium);
      await typeIntoGreenhouseAsyncCombobox(combobox, pick);
      await sleep(GH.typeaheadDebounce);
      if (clickGlobalGreenhouseSelectOption(pick)) {
        await sleep(GH.afterSelectClick);
        if (isGreenhouseSelectFilled(block)) {
          await finalizeGreenhouseSelectFill(block);
          return true;
        }
      }
      combobox.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          bubbles: true,
        })
      );
      await sleep(GH.afterSelectClick);
      if (isGreenhouseSelectFilled(block)) {
        await finalizeGreenhouseSelectFill(block);
        return true;
      }
    }

    const toggle = block.querySelector<HTMLButtonElement>('button[aria-label="Toggle flyout"]');
    if (toggle) {
      toggle.click();
    } else {
      block.querySelector<HTMLElement>(".select__control")?.click();
    }
    await sleep(GH.medium);

    if (clickGlobalGreenhouseSelectOption(pick)) {
      await sleep(GH.afterSelectClick);
      if (isGreenhouseSelectFilled(block)) {
        await finalizeGreenhouseSelectFill(block);
        return true;
      }
    }

    let menu = getGreenhouseMenuForBlock(block);
    if (!menu || greenhouseMenuOptions(menu).length === 0) {
      menu = await openGreenhouseSelectMenu(block);
    }

    if (menu) {
      const liveOptions = greenhouseMenuOptions(menu)
        .map((el) => ({ el, text: (el.textContent || "").trim() }))
        .filter((item) => item.text);
      const optionEl = greenhouseFindLiveSelectOption(
        liveOptions,
        targets.length ? targets : [pick]
      );
      if (optionEl) {
        clickGreenhouseSelectOption(optionEl);
        await sleep(GH.afterSelectClick);
        if (isGreenhouseSelectFilled(block)) {
          await finalizeGreenhouseSelectFill(block);
          return true;
        }
      }
    }

    if (combobox) {
      await closeGreenhouseSelectMenu(block);
      combobox.focus({ preventScroll: true });
      combobox.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          code: "ArrowDown",
          keyCode: 40,
          bubbles: true,
        })
      );
      await sleep(GH.medium);
      if (/^no\b/i.test(pick)) {
        combobox.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "ArrowDown",
            code: "ArrowDown",
            keyCode: 40,
            bubbles: true,
          })
        );
        await sleep(GH.micro);
      }
      combobox.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          bubbles: true,
        })
      );
      await sleep(GH.afterSelectClick);
      if (isGreenhouseSelectFilled(block)) {
        await finalizeGreenhouseSelectFill(block);
        return true;
      }
    }

    await dismissOpenGreenhouseMenus();
    await sleep(GH.medium);
  }

  return isGreenhouseSelectFilled(block);
}

function detectFieldRequired(
  labelEl: Element | null,
  input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  rawLabel: string
): boolean {
  if (/[\*✱]/.test(rawLabel) || /\(required\)/i.test(rawLabel)) return true;
  if (input.required || input.getAttribute("aria-required") === "true") return true;

  const container =
    labelEl?.closest(
      ".application-question, .field-wrapper, .field, .form-group, .question, .file-upload, [class*='field']"
    ) ||
    input.closest(
      ".application-question, .field-wrapper, .field, .form-group, .question, .file-upload, [class*='field']"
    );
  if (container) {
    if (container.querySelector(".application-field.required-field, .required-field")) return true;
    if (container.querySelector(".required, .asterisk, abbr.required, [aria-required='true']")) {
      return true;
    }
    const cls = container.className?.toString() || "";
    if (/\brequired\b/i.test(cls)) return true;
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

function getSelectOptions(input: HTMLSelectElement): string[] {
  return Array.from(input.options)
    .map((o) => (o.textContent?.trim() || o.value).trim())
    .filter((text) => text && !/^(select|choose|--)/i.test(text));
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

function optionLabelForInput(input: HTMLInputElement): string {
  const legacy = input.closest("label")?.querySelector(".application-answer-alternative");
  if (legacy?.textContent?.trim()) return legacy.textContent.trim();
  if (input.id) {
    const byFor = document.querySelector<HTMLLabelElement>(`label[for="${CSS.escape(input.id)}"]`);
    if (byFor?.textContent?.trim()) return byFor.textContent.trim();
  }
  return input.labels?.[0]?.textContent?.trim() || input.value || "Option";
}

function clickGreenhouseCheckbox(input: HTMLInputElement): boolean {
  if (input.checked) return true;
  input.scrollIntoView({ block: "center", inline: "nearest" });

  const clickTarget =
    (input.closest(".checkbox__wrapper") as HTMLElement | null) ??
    (input.closest(".checkbox__input") as HTMLElement | null) ??
    (input.id
      ? document.querySelector<HTMLLabelElement>(`label[for="${CSS.escape(input.id)}"]`)
      : null) ??
    input;

  for (const eventName of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"] as const) {
    clickTarget.dispatchEvent(
      new MouseEvent(eventName, { bubbles: true, cancelable: true, view: window })
    );
  }
  if (input.checked) return true;

  input.focus();
  input.click();
  if (input.checked) return true;

  input.checked = true;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  return input.checked;
}

function refreshGreenhouseCheckboxGroup(field: BidFormField): HTMLInputElement[] {
  const seed =
    field.groupInputs?.[0] ??
    (field.input instanceof HTMLInputElement ? field.input : null);
  const name = seed?.name?.trim();
  if (!name) return field.groupInputs ?? [];

  return Array.from(document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).filter(
    (input) => input.name === name && !isGreenhouseStubInput(input)
  );
}

function matchGreenhouseCheckboxOptions(
  answer: string,
  options: string[],
  questionLabel: string
): string[] {
  const matched = new Set<string>();
  const parts = answer
    .split(/[,;|]|\band\b/i)
    .map((part) => part.trim())
    .filter(Boolean);
  const candidates = parts.length > 1 ? parts : [answer, ...parts];

  for (const option of options) {
    const normalizedOption = normalizeText(option);
    for (const part of candidates) {
      const normalizedPart = normalizeText(part);
      if (!normalizedPart) continue;
      if (
        normalizedOption === normalizedPart ||
        normalizedOption.includes(normalizedPart) ||
        normalizedPart.includes(normalizedOption)
      ) {
        matched.add(option);
        break;
      }
      if (
        /\b(us|usa|u\.s\.|united states)\b/i.test(part) &&
        /united states|\(usa\)/i.test(option)
      ) {
        matched.add(option);
        break;
      }
      if (/\b(canada|ca)\b/i.test(part) && /canada|\(ca\)/i.test(option)) {
        matched.add(option);
        break;
      }
      if (/\b(uk|united kingdom)\b/i.test(part) && /united kingdom|\(uk\)/i.test(option)) {
        matched.add(option);
        break;
      }
    }
  }

  if (matched.size === 0) {
    const normalizedAnswer = normalizeText(answer);
    for (const option of options) {
      const normalizedOption = normalizeText(option);
      if (
        normalizedAnswer.includes(normalizedOption) ||
        normalizedOption.includes(normalizedAnswer)
      ) {
        matched.add(option);
      }
    }
  }

  if (matched.size === 0) {
    const mapped = mapFreeformAnswerToChoiceOptions(questionLabel, answer, options);
    if (mapped) matched.add(mapped);
  }

  const labelKey = normalizeQuestionKey(questionLabel);
  if (
    matched.size === 0 &&
    labelKey.includes("country") &&
    labelKey.includes("authorization") &&
    /us citizen|united states|u\.s\. citizen|authorized.*united states/i.test(answer)
  ) {
    const us = options.find((option) => /united states|\(usa\)/i.test(option));
    if (us) matched.add(us);
  }

  return Array.from(matched);
}

function consolidateGreenhouseFields(fields: BidFormField[]): BidFormField[] {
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

  for (const [, field] of radioByName) {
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
    field.key = `radio-${normalizeText(label)}-${inputs[0]?.name || field.key}`;
    result.push(field);
  }

  for (const [, field] of checkboxByName) {
    const inputs = field.groupInputs;
    if (inputs.length <= 1) {
      const block = inputs[0]?.closest(
        ".field-wrapper, fieldset, .application-question, .field"
      ) as HTMLElement | null;
      const legend = block?.querySelector("legend.label, legend.checkbox__description");
      const legendLabel = legend?.textContent?.trim()
        ? cleanFieldLabel(legend.textContent.trim())
        : "";
      const optionLabel = optionLabelForInput(inputs[0]!);
      if (
        legendLabel &&
        normalizeText(legendLabel) !== normalizeText(optionLabel) &&
        normalizeText(field.label) === normalizeText(optionLabel)
      ) {
        // Restore question legend when collection used option text as the label.
        field.label = legendLabel;
        field.element = block ?? field.element;
        field.options = [optionLabel];
      }
      result.push(field);
      continue;
    }
    const options = inputs.map((input) => optionLabelForInput(input));
    const block = inputs[0]?.closest(".field-wrapper, fieldset, .application-question, .field") as HTMLElement | null;
    const legend = block?.querySelector("legend.label, legend.checkbox__description");
    const label = legend?.textContent?.trim()
      ? cleanFieldLabel(legend.textContent.trim())
      : resolveChoiceGroupLabel(field, inputs, options);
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
    field.key = `checkbox-${normalizeText(label)}-${inputs[0]?.name || field.key}`;
    result.push(field);
  }

  return result;
}

function dedupeGreenhouseFields(fields: BidFormField[]): BidFormField[] {
  const byKey = new Map<string, BidFormField>();
  for (const field of fields) {
    const existing = byKey.get(field.key);
    if (!existing || (field.options?.length ?? 0) > (existing.options?.length ?? 0)) {
      byKey.set(field.key, field);
    }
  }
  return Array.from(byKey.values());
}

function collectGreenhouseFields(): BidFormField[] {
  const fields: BidFormField[] = [];
  const handledInputs = new Set<HTMLElement>();
  const form =
    greenhouseApplicationForm() ??
    document.querySelector<HTMLElement>("form.application--form, form#application-form");
  const blocks = form ? collectGreenhouseQuestionBlocks(form) : [];

  blocks.forEach((block, index) => {
    const rawLabel = greenhouseRawLabelFromBlock(block) || `Field ${index + 1}`;
    const label = greenhouseScanLabelFromBlock(block) || cleanFieldLabel(rawLabel);

    const fileInput = block.querySelector<HTMLInputElement>('input[type="file"]');
    if (fileInput || block.classList.contains("file-upload")) {
      const input = fileInput ?? document.createElement("input");
      if (fileInput) handledInputs.add(fileInput);
      fields.push({
        key: greenhouseFieldKey(input, label || "Resume/CV", index),
        label: label || "Resume/CV",
        type: "file",
        required: isGreenhouseBlockRequired(block, fileInput),
        element: block,
        input: fileInput ?? (input as HTMLInputElement),
      });
      return;
    }

    const radios = Array.from(block.querySelectorAll<HTMLInputElement>('input[type="radio"]')).filter(
      (r) => !isGreenhouseStubInput(r)
    );
    if (radios.length > 0) {
      radios.forEach((r) => handledInputs.add(r));
      fields.push({
        key: greenhouseFieldKey(radios[0], label, index, radios[0].name),
        label,
        type: "radio",
        required: isGreenhouseBlockRequired(block, radios[0]),
        element: block,
        input: radios[0],
        options: radios.map((input) => optionLabelForInput(input)),
        groupInputs: radios,
        choiceMode: "single",
      });
      return;
    }

    const checkboxes = Array.from(
      block.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    ).filter((cb) => !isGreenhouseStubInput(cb));
    if (checkboxes.length > 0) {
      checkboxes.forEach((cb) => handledInputs.add(cb));
      const options = checkboxes.map((input) => optionLabelForInput(input));
      // Prefer fieldset legend ("Online privacy notice") over option text ("Acknowledged").
      const optionOnly =
        checkboxes.length === 1 ? cleanFieldLabel(options[0] || "") : "";
      const legendOnly = cleanFieldLabel(
        greenhouseQuestionLabelFromBlock(block) || greenhouseRawLabelFromBlock(block) || ""
      );
      const checkboxLabel =
        checkboxes.length === 1
          ? legendOnly &&
            optionOnly &&
            normalizeText(legendOnly) !== normalizeText(optionOnly)
            ? label || legendOnly
            : legendOnly || optionOnly || label
          : label;
      fields.push({
        key: greenhouseFieldKey(checkboxes[0], checkboxLabel, index, checkboxes[0].name),
        label: checkboxLabel,
        type: "checkbox",
        required: isGreenhouseBlockRequired(block, checkboxes[0]) || checkboxes.some((cb) => cb.required),
        element: block,
        input: checkboxes[0],
        options,
        groupInputs: checkboxes,
        choiceMode: checkboxes.length > 1 ? "multi" : "single",
      });
      return;
    }

    const nativeSelect = block.querySelector<HTMLSelectElement>("select");
    if (nativeSelect) {
      handledInputs.add(nativeSelect);
      fields.push({
        key: greenhouseFieldKey(nativeSelect, label, index),
        label,
        type: "select",
        required: isGreenhouseBlockRequired(block, nativeSelect),
        element: block,
        input: nativeSelect,
        options: getSelectOptions(nativeSelect),
        choiceMode: "dropdown",
      });
      return;
    }

    const phoneTel = block.querySelector<HTMLInputElement>(
      '#phone[type="tel"], input.iti__tel-input[type="tel"]'
    );
    if (phoneTel) {
      if (!handledInputs.has(phoneTel)) {
        handledInputs.add(phoneTel);
        const phoneLabel = cleanFieldLabel(
          block.querySelector('label[for="phone"]')?.textContent ||
            document.querySelector('label[for="phone"]')?.textContent ||
            label ||
            "Phone"
        );
        fields.push({
          key: greenhouseFieldKey(phoneTel, phoneLabel, index),
          label: phoneLabel,
          type: "text",
          required:
            isGreenhouseBlockRequired(block, phoneTel) ||
            phoneTel.id === "phone" ||
            !!document.getElementById("phone-error"),
          element: block,
          input: phoneTel,
        });
      }
      return;
    }

    const customControl = findGreenhouseSelectControl(block);
    if (customControl) {
      const combobox = block.querySelector<HTMLInputElement>(
        'input.select__input[role="combobox"], input[role="combobox"]'
      );
      const stubInput = combobox ?? document.createElement("input");
      if (combobox) handledInputs.add(combobox);
      const isMulti = !!block.querySelector('[class*="value-container--is-multi"]');
      const inPhoneCountry = !!block.closest(".phone-input__country");
      const selectLabel = inPhoneCountry
        ? cleanFieldLabel(
            block.querySelector(".select__label, label")?.textContent || "Country"
          )
        : label;
      fields.push({
        key: greenhouseFieldKey(stubInput, selectLabel, index),
        label: selectLabel,
        type: "select",
        required: isGreenhouseBlockRequired(block, combobox) || inPhoneCountry,
        element: block,
        input: combobox ?? (stubInput as HTMLInputElement),
        customSelect: true,
        selectControl: customControl,
        choiceMode: isMulti ? "multi" : "dropdown",
      });
      return;
    }

    const input =
      block.querySelector<HTMLInputElement>(
        'input:not([type="hidden"]):not([type="submit"]):not([type="button"])'
      ) ||
      block.querySelector<HTMLTextAreaElement>("textarea") ||
      block.querySelector<HTMLSelectElement>("select");
    if (!input || (input instanceof HTMLInputElement && isGreenhouseStubInput(input))) return;
    if (handledInputs.has(input)) return;
    handledInputs.add(input);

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
      key: greenhouseFieldKey(input, label, index),
      label,
      type,
      required: isGreenhouseBlockRequired(block, input),
      element: block,
      input,
      options: input instanceof HTMLSelectElement ? getSelectOptions(input) : undefined,
      choiceMode: input instanceof HTMLSelectElement ? "dropdown" : undefined,
      maxLength:
        input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement
          ? readInputMaxLength(input)
          : undefined,
    });
  });

  appendGreenhouseConditionalEeocFields(fields, handledInputs, form);
  appendGreenhouseFallbackFields(fields, handledInputs, form);

  return fields;
}

function appendGreenhouseFallbackFields(
  fields: BidFormField[],
  handledInputs: Set<HTMLElement>,
  form: HTMLElement | null
): void {
  const scope = form ?? greenhouseApplicationForm() ?? document;
  scope
    .querySelectorAll<HTMLElement>(
      'input:not([type="hidden"]), textarea, select, #first_name, #email, input[name="job_application[first_name]"]'
    )
    .forEach((input, index) => {
      if (
        !(
          input instanceof HTMLInputElement ||
          input instanceof HTMLTextAreaElement ||
          input instanceof HTMLSelectElement
        )
      ) {
        return;
      }
      if (input instanceof HTMLInputElement && isGreenhouseStubInput(input)) return;
      if (input instanceof HTMLInputElement && input.classList.contains("select__input")) return;
      if (handledInputs.has(input)) return;

      const block =
        (input.closest(
          ".field-wrapper, .file-upload, .field, .application-question, fieldset, .select__container, .employment-form, .education--form, .input-wrapper"
        ) as HTMLElement | null) || input;
      if (isGreenhouseVoluntarySurveyBlock(block)) return;

      const labelEl = input.labels?.[0] || greenhouseLabelEl(block);
      const rawLabel = (
        labelEl?.textContent ||
        input.name ||
        input.id ||
        `Field ${fields.length + index + 1}`
      ).trim();
      const fieldLabel = cleanFieldLabel(rawLabel);
      handledInputs.add(input);
      fields.push({
        key: greenhouseFieldKey(input, fieldLabel, fields.length + index),
        label: fieldLabel,
        type:
          input.type === "file"
            ? "file"
            : input instanceof HTMLTextAreaElement
              ? "textarea"
              : input instanceof HTMLSelectElement
                ? "select"
                : input.type === "checkbox"
                  ? "checkbox"
                  : input.type === "radio"
                    ? "radio"
                    : "text",
        required: detectFieldRequired(labelEl ?? null, input, rawLabel),
        element: block,
        input,
        options: input instanceof HTMLSelectElement ? getSelectOptions(input) : undefined,
        maxLength:
          input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement
            ? readInputMaxLength(input)
            : undefined,
      });
    });
  scope
    .querySelectorAll<HTMLInputElement>(
      '#linkedin, input[name*="linkedin" i], input[id*="linkedin" i], input[aria-label*="linkedin" i]'
    )
    .forEach((input, index) => {
      if (isGreenhouseStubInput(input) || handledInputs.has(input)) return;
      const block =
        (input.closest(
          ".field-wrapper, .file-upload, .field, .application-question, fieldset, .input-wrapper"
        ) as HTMLElement | null) || input;
      if (isGreenhouseVoluntarySurveyBlock(block)) return;
      const labelEl = input.labels?.[0] || greenhouseLabelEl(block);
      const rawLabel = (labelEl?.textContent || input.name || input.id || "LinkedIn Profile").trim();
      const fieldLabel = cleanFieldLabel(rawLabel);
      handledInputs.add(input);
      fields.push({
        key: greenhouseFieldKey(input, fieldLabel, fields.length + index + 1000),
        label: fieldLabel,
        type: "text",
        required: detectFieldRequired(labelEl ?? null, input, rawLabel),
        element: block,
        input,
        maxLength: readInputMaxLength(input),
      });
    });
}

export function collectGreenhouseFormFields(): BidFormField[] {
  return dedupeGreenhouseFields(
    supplementGreenhouseFieldsFromRemix(consolidateGreenhouseFields(collectGreenhouseFields()))
  );
}

function greenhouseFieldDocumentTop(field: BidFormField): number {
  try {
    const block = resolveGreenhouseBlock(field);
    return block.getBoundingClientRect().top + window.scrollY;
  } catch {
    return 0;
  }
}

function sortGreenhouseFieldsDocumentOrder(fields: BidFormField[]): BidFormField[] {
  return [...fields].sort((a, b) => greenhouseFieldDocumentTop(a) - greenhouseFieldDocumentTop(b));
}

export async function collectGreenhouseFormFieldsAsync(options?: {
  loadSelectOptions?: boolean;
}): Promise<BidFormField[]> {
  await waitForGreenhouseApplicationReady();
  if (getGreenhouseRemixLoaderData()) scrollGreenhouseApplicationFormForScan();
  const fields = sortGreenhouseFieldsDocumentOrder(collectGreenhouseFormFields());
  if (options?.loadSelectOptions === false) return fields;

  for (const field of fields) {
    if (!field.customSelect || !field.required) continue;
    const selectContainer = greenhouseFieldSelectContainer(field);
    if (!selectContainer) {
      const remixOptions = sanitizeGreenhouseFieldOptions(field, greenhouseRemixOptionsForField(field));
      const standard = greenhouseStandardEeocOptionsForField(field);
      field.options = remixOptions?.length ? remixOptions : standard;
      continue;
    }
    field.element = selectContainer;

    // 1) Remix / loader JSON already lists choices → static dropdown
    const remixOptions = sanitizeGreenhouseFieldOptions(field, greenhouseRemixOptionsForField(field));
    if (remixOptions?.length) {
      field.options = remixOptions;
      continue;
    }

    // 2) Known autofill ids (city location, school) — options only after typing
    const inputId = field.input?.id || "";
    if (isKnownGreenhouseAsyncTypeaheadId(inputId)) {
      field.options = undefined;
      continue;
    }

    if (isGreenhouseMonthSelectField(field)) {
      field.options = field.options?.length ? field.options : greenhouseMonthOptions();
      continue;
    }

    // 3) Probe: open menu without typing.
    //    Options appear → static dropdown (timezone, Yes/No, custom lists).
    //    Empty menu + location/school label → async typeahead.
    //    Do NOT skip this probe based only on a loose label match.
    await scrollGreenhouseSelectIntoView(selectContainer);
    const clickedOptions = sanitizeGreenhouseFieldOptions(
      field,
      await readGreenhouseSelectOptions(selectContainer)
    );
    if (clickedOptions?.length) {
      field.options = clickedOptions;
    } else if (isGreenhouseAsyncLocationLabel(field.label) || normalizeText(field.label) === "school") {
      field.options = undefined;
    } else {
      const standard = greenhouseStandardEeocOptionsForField(field);
      if (standard?.length) field.options = standard;
    }
    await sleep(GH.betweenFields);
  }
  return fields;
}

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

function setCheckboxGroupFromAnswer(
  groupInputs: HTMLInputElement[],
  answer: string,
  questionLabel = ""
): boolean {
  if (!answer.trim() || groupInputs.length === 0) return false;
  const options = groupInputs.map((input) => optionLabelForInput(input));
  const targets = matchGreenhouseCheckboxOptions(answer, options, questionLabel);
  const parts = targets.length > 0 ? targets : answer.split(/[,;|]/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return false;

  let clicked = 0;
  for (const part of parts) {
    for (const input of groupInputs) {
      const label = normalizeText(optionLabelForInput(input));
      const target = normalizeText(part);
      if (label === target || label.includes(target) || target.includes(label)) {
        if (clickGreenhouseCheckbox(input)) clicked++;
        break;
      }
    }
  }
  return clicked > 0 && groupInputs.some((input) => input.checked);
}

function setCheckboxFromAnswer(input: HTMLInputElement, answer: string, options?: string[]): boolean {
  const target = normalizeText(answer);
  if (!target) return false;

  if (options && options.length > 1) {
    const match = options.find(
      (opt) => normalizeText(opt) === target || normalizeText(opt).includes(target) || target.includes(normalizeText(opt))
    );
    if (match) {
      const wantYes =
        /yes|true|agree|accept|acknowledge|authorized|eligible|male|female|select/i.test(match);
      if (wantYes && !input.checked) return clickGreenhouseCheckbox(input);
      if (!wantYes && input.checked) {
        input.click();
      }
      return wantYes ? input.checked : !input.checked;
    }
  }

  // Single-option acknowledgment answers (e.g. "Acknowledged").
  if (options?.length === 1) {
    const option = normalizeText(options[0] || "");
    if (
      option &&
      (option === target || option.includes(target) || target.includes(option)) &&
      /yes|true|agree|accept|acknowledge|authorized|eligible|checked|select/i.test(option)
    ) {
      if (!input.checked) return clickGreenhouseCheckbox(input);
      return true;
    }
  }

  const wantChecked =
    /yes|true|agree|accept|acknowledge|authorized|eligible|checked|select/i.test(target);
  const wantUnchecked = /no|false|decline|uncheck|deselect|not/i.test(target);
  if (wantChecked && !input.checked) {
    return clickGreenhouseCheckbox(input);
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
  if (/time\s*zone|timezone|utc\s*offset|\butc[+\-−]?\s*\d/i.test(key)) {
    return false;
  }
  return (
    key === "location" ||
    key === "current location" ||
    key.startsWith("current location") ||
    key.includes("where are you located") ||
    key === "your location" ||
    key.startsWith("your location ") ||
    (key.includes("city") && !key.includes("capacity"))
  );
}

function profileValueForLabel(label: string, profile: BidJobProfileInfo): string | null {
  if (isCurrentLocationLabel(label)) return profile.location;
  if (!isDirectProfileFieldLabel(label)) return null;
  const key = normalizeText(label);
  if (key.includes("full name") || key === "name") return profile.name;
  if (/legal name/i.test(key)) return profile.name;
  if (/preferred name/i.test(key)) {
    const parts = profile.name.trim().split(/\s+/);
    return parts[0] ?? profile.name;
  }
  if (key.includes("first name")) return profile.name.split(" ")[0] ?? profile.name;
  if (key.includes("last name")) return profile.name.split(" ").slice(1).join(" ") || profile.name;
  if (key.includes("email")) return normalizeEmail(profile.email);
  if (key.includes("phone")) return profile.phone;
  if (key.includes("linkedin")) return normalizeLinkedInUrl(profile.linkedin);
  if (key.includes("current title") || key.includes("job title")) return profile.title;
  return null;
}

function truncateToMaxLength(value: string, maxLength?: number): string {
  if (!maxLength || maxLength <= 0 || value.length <= maxLength) return value;
  return value.slice(0, maxLength);
}

function setReactInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.focus();
  input.click();
  const tracker = (input as unknown as { _valueTracker?: { setValue: (v: string) => void } })
    ._valueTracker;
  if (tracker) {
    tracker.setValue(input.value);
  }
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

function extractYesNoFromAnswer(desired: string, options: string[]): string | null {
  const yesOpts = options.filter((o) => /^yes\b/i.test(o.trim()));
  const noOpts = options.filter((o) => /^no\b/i.test(o.trim()));
  if (yesOpts.length === 0 && noOpts.length === 0) return null;

  const d = desired.trim().toLowerCase();
  if (
    /\bdecline\b/i.test(d) &&
    (/\bself[\s-]?identify\b/i.test(d) || /\bwish to answer\b/i.test(d) || /\bdo not wish\b/i.test(d))
  ) {
    return null;
  }
  if (/^(no|n)$/i.test(d)) {
    return noOpts.sort((a, b) => a.length - b.length)[0] ?? null;
  }
  if (/^(yes|y)$/i.test(d)) {
    return yesOpts.sort((a, b) => a.length - b.length)[0] ?? null;
  }
  if (
    /^no[,.\s-]/i.test(d) ||
    /\b(do not|don't|opt.?out|without consent)\b/i.test(d)
  ) {
    return noOpts.sort((a, b) => a.length - b.length)[0] ?? null;
  }
  if (/\b(yes|consent|agree|opt.?in)\b/i.test(d)) {
    return yesOpts.sort((a, b) => a.length - b.length)[0] ?? null;
  }
  return null;
}

function resolveSelectOptionText(desired: string, options: string[]): string | null {
  const target = normalizeText(desired);
  if (!target || options.length === 0) return null;

  const yesNo = extractYesNoFromAnswer(desired, options);
  if (yesNo) return yesNo;

  const monthLabels = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  const monthIndex = monthLabels.findIndex((m) => normalizeText(m) === target);
  if (monthIndex >= 0) {
    const num = String(monthIndex + 1);
    const padded = num.padStart(2, "0");
    for (const opt of options) {
      const n = normalizeText(opt);
      if (n === normalizeText(monthLabels[monthIndex]) || n === num || n === padded) return opt;
    }
  }
  const numericMonth = target.match(/^0?(\d{1,2})$/);
  if (numericMonth) {
    const num = parseInt(numericMonth[1], 10);
    if (num >= 1 && num <= 12) {
      const padded = String(num).padStart(2, "0");
      for (const opt of options) {
        const n = normalizeText(opt);
        if (n === padded || n === String(num) || n === normalizeText(monthLabels[num - 1])) return opt;
      }
    }
  }

  for (const opt of options) {
    if (normalizeText(opt) === target || opt.trim() === desired.trim()) return opt;
  }

  const numMatch = target.match(/^(\d+)\+?$/);
  if (numMatch) {
    const num = parseInt(numMatch[1], 10);
    const exactNum = options.find((o) => normalizeText(o) === String(num) || o.trim() === String(num));
    if (exactNum) return exactNum;
    for (const opt of options) {
      const range = opt.trim().match(/^(\d+)\s*-\s*(\d+)$/);
      if (range) {
        const lo = parseInt(range[1], 10);
        const hi = parseInt(range[2], 10);
        if (num >= lo && num <= hi) return opt;
      }
    }
    const plusOpt = options.find((o) => /^\d+\+$/.test(o.trim()));
    if (plusOpt && num >= parseInt(plusOpt, 10)) return plusOpt;
  }

  for (const opt of options) {
    const range = opt.trim().match(/^(\d+)\s*-\s*(\d+)$/);
    if (!range) continue;
    const lo = parseInt(range[1], 10);
    const hi = parseInt(range[2], 10);
    const desiredRange = target.match(/^(\d+)\s*-\s*(\d+)$/);
    if (desiredRange && lo === parseInt(desiredRange[1], 10) && hi === parseInt(desiredRange[2], 10)) {
      return opt;
    }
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
  if (/^yes$/i.test(desired.trim())) {
    const match = options.find((o) => /^yes$/i.test(o.trim()));
    if (match) return match;
  }
  if (/^no$/i.test(desired.trim())) {
    const match = options.find((o) => /^no$/i.test(o.trim()));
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
    if (opt.value === trimmed || text === trimmed || normalizeText(text) === target) {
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

function fillNativeSelectField(
  input: HTMLSelectElement,
  value: string,
  _label: string,
  options?: string[]
): boolean {
  return setNativeSelectValue(input, value, options);
}

export async function uploadFileToInput(
  input: HTMLInputElement,
  bytes: ArrayBuffer,
  filename: string,
  mimeType: string
): Promise<void> {
  const file = new File([bytes], filename, { type: mimeType });
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

async function uploadPdfToInput(input: HTMLInputElement, pdfBytes: ArrayBuffer): Promise<void> {
  await uploadFileToInput(input, pdfBytes, "resume.pdf", "application/pdf");
}

const COVER_LETTER_DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export async function uploadGreenhouseCoverLetterDocx(docxBytes: ArrayBuffer): Promise<boolean> {
  const fields = collectGreenhouseFormFields();
  for (const field of fields) {
    if (field.type !== "file" || !field.required || !isGreenhouseCoverLetterField(field)) continue;
    const block = resolveGreenhouseBlock(field);
    if (isGreenhouseFileFilled(block)) return true;
    const fileInput = block.querySelector<HTMLInputElement>('input[type="file"]');
    if (!fileInput) continue;
    await uploadFileToInput(fileInput, docxBytes, "cover-letter.docx", COVER_LETTER_DOCX_MIME);
    return isGreenhouseFileFilled(block);
  }
  return false;
}

function resolveGreenhouseInput(
  field: BidFormField
): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement {
  const input = field.input;
  if (input.id) {
    const live = document.getElementById(input.id);
    if (
      live instanceof HTMLInputElement ||
      live instanceof HTMLTextAreaElement ||
      live instanceof HTMLSelectElement
    ) {
      return live;
    }
  }
  return input;
}

function isGreenhouseFileFilled(block: HTMLElement): boolean {
  const input = block.querySelector<HTMLInputElement>('input[type="file"]');
  if (input?.files?.length) return true;
  const nameEl = block.querySelector(".file-upload__filename p, .file-upload__filename");
  const name = nameEl?.textContent?.trim() || "";
  return !!name && !/attach|upload|choose|select/i.test(name);
}

function isFieldFilled(field: BidFormField): boolean {
  const block = resolveGreenhouseBlock(field);
  if (field.type === "file") {
    return isGreenhouseFileFilled(block);
  }
  if (field.type === "radio" && field.groupInputs?.length) {
    return field.groupInputs.some((r) => r.checked);
  }
  if (field.type === "checkbox" && field.groupInputs && field.groupInputs.length > 1) {
    return field.groupInputs.some((c) => c.checked);
  }
  if (field.type === "checkbox" && field.input instanceof HTMLInputElement) {
    return field.input.checked;
  }
  if (field.customSelect && block) {
    return isGreenhouseSelectFilled(block);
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

function greenhouseAnswerForField(field: BidFormField, answers: Record<string, string>): string {
  if (isGreenhouseAsyncLocationLabel(field.label) || field.input?.id === "candidate-location") {
    const strict = greenhouseStrictLocationAnswer(field, answers);
    if (strict) return strict;
  }

  const matchLabel = questionLabelForMatch(field.label);
  const coreLabel = stripPromptDecorations(matchLabel);
  const labelKey = normalizeText(matchLabel);
  const normalizedKey = normalizeQuestionKey(coreLabel);
  const inputId = normalizeStableFieldId(field.input?.id || "");
  const bareKey = normalizeStableFieldId(field.key.replace(/^gh-/, ""));
  const isCustomQuestion = /^question_/i.test(inputId) || /^question_/i.test(bareKey);

  // Phone-country dial answers look like "United States +1" — never use them for
  // application text "Country" custom questions.
  const isPhoneCountryDialAnswer = (value: string): boolean =>
    isCustomQuestion &&
    /\bcountry\b/i.test(coreLabel) &&
    /\+\d+\s*$/.test(value.trim());

  const fromId =
    findAnswerForInputName(answers, inputId) ||
    findAnswerForInputName(answers, bareKey) ||
    findAnswerForInputName(answers, field.key);
  if (fromId && !isAnswerEchoOfFieldLabel(fromId, field.label) && !isPhoneCountryDialAnswer(fromId)) {
    return fromId;
  }

  const variants = [
    field.key,
    inputId,
    inputId ? `gh-${inputId}` : "",
    bareKey,
    normalizedKey,
    normalizeQuestionKey(field.label),
    normalizeQuestionKey(matchLabel),
    labelKey,
    matchLabel.toLowerCase(),
    field.label.toLowerCase(),
    coreLabel.toLowerCase(),
  ];
  for (const key of variants) {
    const value = key ? answers[key]?.trim() : "";
    if (!value || isAnswerEchoOfFieldLabel(value, field.label)) continue;
    if (isPhoneCountryDialAnswer(value)) continue;
    // Prefer id-scoped custom answers over colliding short labels like "country".
    if (isCustomQuestion && /^(country|phone)$/i.test(key || "")) continue;
    return value;
  }
  const entries = Object.entries(answers);
  const exact = entries.find(
    ([k]) => normalizeQuestionKey(questionLabelForMatch(stripPromptDecorations(k))) === normalizedKey
  );
  if (
    exact?.[1]?.trim() &&
    !isAnswerEchoOfFieldLabel(exact[1], field.label) &&
    !isPhoneCountryDialAnswer(exact[1])
  ) {
    return exact[1];
  }
  let best: { score: number; value: string } | null = null;
  for (const [rawKey, value] of entries) {
    const v = value.trim();
    if (!v || isAnswerEchoOfFieldLabel(v, field.label) || isPhoneCountryDialAnswer(v)) continue;
    if (isCustomQuestion && /^(country|phone|gh-country)$/i.test(rawKey.trim())) continue;
    const nk = normalizeQuestionKey(questionLabelForMatch(stripPromptDecorations(rawKey)));
    if (!nk || !questionLabelsMatchForFuzzy(nk, normalizedKey)) continue;
    const score = Math.min(nk.length, normalizedKey.length);
    if (!best || score > best.score) best = { score, value: v };
  }
  return best?.value ?? "";
}

async function fillGreenhouseCustomSelect(
  field: BidFormField,
  answer: string,
  knownOptions?: string[],
  otherFallback = false
): Promise<boolean> {
  const block = resolveGreenhouseBlock(field);
  return setGreenhouseSelectValue(block, answer, knownOptions ?? field.options, otherFallback);
}

type GreenhouseScanField = {
  key: string;
  label: string;
  options?: string[];
};

function greenhouseScanOptionsForField(
  field: BidFormField,
  scanFields?: GreenhouseScanField[]
): string[] | undefined {
  if (isGreenhouseMonthSelectField(field)) {
    const fromScan = scanFields?.find(
      (sf) =>
        sf.key === field.key ||
        normalizeQuestionKey(sf.label) === normalizeQuestionKey(field.label)
    )?.options;
    if (fromScan?.length) return fromScan;
    if (field.options?.length) return field.options;
    return greenhouseMonthOptions();
  }
  const remix = sanitizeGreenhouseFieldOptions(field, greenhouseRemixOptionsForField(field));
  if (remix?.length) return remix;
  if (!scanFields?.length) {
    return sanitizeGreenhouseFieldOptions(field, field.options);
  }
  const labelKey = normalizeQuestionKey(questionLabelForMatch(field.label));
  const match = scanFields.find(
    (sf) =>
      sf.key === field.key ||
      sf.key === `gh-${field.input?.id}` ||
      normalizeQuestionKey(questionLabelForMatch(sf.label)) === labelKey ||
      normalizeQuestionKey(sf.label) === labelKey ||
      sf.label === field.label
  );
  const fromScan = match?.options?.length ? match.options : field.options;
  return sanitizeGreenhouseFieldOptions(field, fromScan);
}

function matchLiveGreenhouseField(template: BidFormField, pool: BidFormField[]): BidFormField {
  const byKey = pool.find((f) => f.key === template.key);
  if (byKey) return byKey;

  const inputId = template.input?.id;
  if (inputId && !inputId.startsWith("react-select-")) {
    const byId = pool.find((f) => f.input?.id === inputId);
    if (byId) return byId;
  }

  const labelKey = normalizeQuestionKey(template.label);
  const byLabel = pool.filter((f) => normalizeQuestionKey(f.label) === labelKey);
  if (byLabel.length === 1) return byLabel[0];

  if (byLabel.length > 1 && template.element) {
    const templateTop = template.element.getBoundingClientRect().top;
    let best: BidFormField | null = null;
    let bestDist = Infinity;
    for (const candidate of byLabel) {
      const block = resolveGreenhouseBlock(candidate);
      const dist = Math.abs(block.getBoundingClientRect().top - templateTop);
      if (dist < bestDist) {
        bestDist = dist;
        best = candidate;
      }
    }
    if (best) return best;
  }

  return template;
}

async function fillGreenhouseRequiredSelectFields(params: {
  answers: Record<string, string>;
  profileInfo: BidJobProfileInfo;
  resumeProfile?: Record<string, unknown> | null;
  scanFields?: GreenhouseScanField[];
  unanswered: BidFillResult["unanswered"];
  unansweredKeys: Set<string>;
  onlyUnfilled?: boolean;
}): Promise<number> {
  let filled = 0;
  let liveFields = collectGreenhouseFormFields();
  const templates = sortGreenhouseFieldsDocumentOrder(
    liveFields.filter((f) => {
      if (!f.customSelect || !f.required || isGreenhousePhoneTelField(f)) return false;
      if (!params.onlyUnfilled) return true;

      const answer =
        greenhouseAnswerForField(f, params.answers) ||
        greenhouseResumeValueForField(f, params.resumeProfile, params.profileInfo, {
          includeProfile: true,
        }) ||
        "";
      if (!answer) return false;

      const block = resolveGreenhouseBlock(f);
      if (isGreenhouseLocationField(f)) {
        return !greenhouseLocationAccepts(block, answer);
      }
      if (!isGreenhouseSelectFilled(block)) return true;
      const current = greenhouseSelectDisplayValue(block);
      return !(current && greenhouseOptionMatches(answer, current));
    })
  );

  ghLog("required select pass", {
    onlyUnfilled: params.onlyUnfilled === true,
    count: templates.length,
    labels: templates.map((f) => ghFieldLabel(f)),
  });

  for (const template of templates) {
    const field = matchLiveGreenhouseField(template, liveFields);
    if (isGreenhousePhoneTelField(field)) continue;
    const fieldId = field.input?.id || field.key.replace(/^gh-/, "");
    if (
      (fieldId === "race" || isGreenhouseRaceFieldLabel(field.label)) &&
      !isGreenhouseRaceFieldApplicable(params.answers)
    ) {
      continue;
    }

    const answer =
      greenhouseAnswerForField(field, params.answers) ||
      greenhouseResumeValueForField(field, params.resumeProfile, params.profileInfo, {
        includeProfile: true,
      }) ||
      "";
    if (!answer) {
      ghLog("select skip: no answer", { label: ghFieldLabel(field) });
      continue;
    }

    if (isGreenhouseLocationField(field)) {
      if (await tryFillGreenhouseAsyncLocationField(field, params.answers, params.profileInfo)) {
        filled++;
        liveFields = collectGreenhouseFormFields();
        ghLog("select OK: location typeahead", { label: ghFieldLabel(field) });
      } else {
        ghLog("select FAIL: location typeahead", { label: ghFieldLabel(field) });
        pushUnanswered(params.unanswered, field, params.unansweredKeys);
      }
      await sleep(GH.betweenFields);
      continue;
    }

    ghLog("select fill attempt", {
      label: ghFieldLabel(field),
      answer: answer.slice(0, 80),
      asyncTypeahead: isGreenhouseAsyncTypeaheadSelect(field),
    });

    const block = resolveGreenhouseBlock(field);
    block.scrollIntoView({ block: "center", behavior: "instant" });
    await sleep(GH.micro);
    const otherFallback = isGreenhouseEducationSelectField(field);
    if (isGreenhouseSelectFilled(block)) {
      const current = greenhouseSelectDisplayValue(block);
      if (current && greenhouseOptionMatches(answer, current)) {
        ghLog("select skip: already filled", {
          label: ghFieldLabel(field),
          current,
        });
        continue;
      }
    }

    if (isGreenhouseAsyncTypeaheadSelect(field)) {
      const searchText = greenhouseTypeaheadSearchText(field, answer);
      if (
        await fillGreenhouseTypeaheadSelect(block, answer, {
          otherFallback,
          searchText,
          preferFirstOption: isGreenhouseLocationField(field),
        })
      ) {
        filled++;
        liveFields = collectGreenhouseFormFields();
        ghLog("select OK: typeahead", { label: ghFieldLabel(field) });
      } else {
        ghLog("select FAIL: typeahead", { label: ghFieldLabel(field) });
        pushUnanswered(params.unanswered, field, params.unansweredKeys);
      }
      await sleep(GH.betweenFields);
      continue;
    }

    let options = greenhouseScanOptionsForField(field, params.scanFields);
    if (!options?.length) {
      options = await readGreenhouseSelectOptions(block);
    }

    let resolvedAnswer = answer;
    if (options?.length) {
      const mapped = mapFreeformAnswerToChoiceOptions(field.label, answer, options);
      if (mapped) resolvedAnswer = mapped;
    }

    const labelKey = normalizeQuestionKey(questionLabelForMatch(field.label));
    let filledSelect = await fillGreenhouseCustomSelect(field, resolvedAnswer, options, otherFallback);
    if (!filledSelect && labelKey.includes("sponsor")) {
      if (/^no\b/i.test(answer.trim())) {
        filledSelect = await fillGreenhouseCustomSelect(field, "No", options, false);
      } else if (/^yes\b/i.test(answer.trim())) {
        filledSelect = await fillGreenhouseCustomSelect(field, "Yes", options, false);
      }
    }
    if (!filledSelect) {
      const searchText =
        labelKey.includes("sponsor") && /^no\b/i.test(resolvedAnswer.trim())
          ? "No"
          : labelKey.includes("sponsor") && /^yes\b/i.test(resolvedAnswer.trim())
            ? "Yes"
            : resolvedAnswer;
      filledSelect = await fillGreenhouseTypeaheadSelect(block, resolvedAnswer, {
        otherFallback,
        searchText,
        preferFirstOption: isGreenhouseLocationField(field),
      });
    }
    if (filledSelect) {
      filled++;
      ghLog("select OK", { label: ghFieldLabel(field), resolved: resolvedAnswer });
    } else {
      ghLog("select FAIL", { label: ghFieldLabel(field), resolved: resolvedAnswer });
      pushUnanswered(params.unanswered, field, params.unansweredKeys);
    }

    await sleep(GH.betweenFields);
  }

  ghLog("required select pass done", { filled });
  return filled;
}

async function fillGreenhouseRequiredCheckboxFields(params: {
  answers: Record<string, string>;
  unanswered: BidFillResult["unanswered"];
  unansweredKeys: Set<string>;
  onlyUnfilled?: boolean;
}): Promise<number> {
  let filled = 0;
  const fields = sortGreenhouseFieldsDocumentOrder(collectGreenhouseFormFields()).filter((field) => {
    if (field.type !== "checkbox") return false;
    if (!field.required) return false;
    const groupInputs = refreshGreenhouseCheckboxGroup(field);
    if (groupInputs.length <= 1) return isGreenhouseConsentCheckbox(field);
    if (!params.onlyUnfilled) return true;
    return !groupInputs.some((input) => input.checked);
  });

  for (const field of fields) {
    const groupInputs = refreshGreenhouseCheckboxGroup(field);
    if (groupInputs.length <= 1 && isGreenhouseConsentCheckbox(field)) {
      if (ensureGreenhouseConsentChecked(field)) filled++;
      await sleep(GH.betweenFields);
      continue;
    }

    const answer = greenhouseAnswerForField(field, params.answers);
    if (!answer) continue;
    if (setCheckboxGroupFromAnswer(groupInputs, answer, field.label)) {
      filled++;
    } else if (!params.onlyUnfilled) {
      pushUnanswered(params.unanswered, field, params.unansweredKeys);
    }
    await sleep(GH.betweenFields);
  }

  return filled;
}

/** Greenhouse-only scan + fill — all Greenhouse auto-apply logic lives in this file. */
export async function fillGreenhouseBidForm(params: {
  profileInfo: BidJobProfileInfo;
  resumeProfile?: Record<string, unknown> | null;
  answers: Record<string, string>;
  pdfBytes?: ArrayBuffer | null;
  pdfFilename?: string | null;
  coverLetterDocxBytes?: ArrayBuffer | null;
  autoSubmit?: boolean;
  skipNavigate?: boolean;
  fillMode?: "all" | "profile" | "answers";
  scanFields?: GreenhouseScanField[];
  profileId?: string;
  companyName?: string;
}): Promise<BidFillResult> {
  const {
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

  ghLog("fillGreenhouseBidForm start", {
    fillMode,
    url: typeof location !== "undefined" ? location.href : "",
    answerKeyCount: Object.keys(answers).length,
  });

  const fields = sortGreenhouseFieldsDocumentOrder(
    await collectGreenhouseFormFieldsAsync({ loadSelectOptions: false })
  );
  if (fields.length === 0) {
    ghLog("fillGreenhouseBidForm FAIL: no fields");
    return {
      ok: false,
      platform: "greenhouse",
      filledCount: 0,
      unanswered: [],
      submitted: false,
      error: "No application form fields found on this page.",
    };
  }

  ghLog("fields collected", {
    count: fields.length,
    required: fields.filter((f) => f.required).length,
    customSelect: fields.filter((f) => f.customSelect).length,
  });

  let filledCount = 0;
  const unanswered: BidFillResult["unanswered"] = [];
  const unansweredKeys = new Set<string>();

  for (const field of fields) {
    const fromAnswers = greenhouseAnswerForField(field, answers);

    if (fillMode === "profile") {
      if (field.type !== "file") continue;
    } else if (fillMode === "answers") {
      if (field.type === "file") {
        if (
          coverLetterDocxBytes &&
          field.required &&
          isGreenhouseCoverLetterField(field) &&
          !isGreenhouseFileFilled(resolveGreenhouseBlock(field))
        ) {
          const fileInput = resolveGreenhouseBlock(field).querySelector<HTMLInputElement>(
            'input[type="file"]'
          );
          if (fileInput) {
            await uploadFileToInput(
              fileInput,
              coverLetterDocxBytes,
              "cover-letter.docx",
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            );
            if (isGreenhouseFileFilled(resolveGreenhouseBlock(field))) filledCount++;
          }
        }
        continue;
      }
      if (!field.required) {
        if (isGreenhouseOptionalProfileField(field)) {
          if (tryFillGreenhouseProfileField(field, profileInfo, resumeProfile)) {
            filledCount++;
          }
        }
        continue;
      }
    }

    if (field.type === "file") {
      const block = resolveGreenhouseBlock(field);
      if (fillMode === "profile" && pdfBytes && pdfFilename && isGreenhouseResumeField(field)) {
        if (!isGreenhouseFileFilled(block)) {
          const fileInput = block.querySelector<HTMLInputElement>('input[type="file"]');
          if (fileInput) {
            await uploadPdfToInput(fileInput, pdfBytes);
          }
        }
        if (isGreenhouseFileFilled(block)) filledCount++;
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
        if (isGreenhouseConsentCheckbox(field) && field.required) {
          if (ensureGreenhouseConsentChecked(field)) filledCount++;
          continue;
        }
        const groupInputs = refreshGreenhouseCheckboxGroup(field);
        if (groupInputs.length > 1) {
          if (fromAnswers && setCheckboxGroupFromAnswer(groupInputs, fromAnswers, field.label)) {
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
      const selectEl = resolveGreenhouseInput(field);
      if (
        selectEl instanceof HTMLSelectElement &&
        fromAnswers &&
        fillNativeSelectField(selectEl, fromAnswers, field.label, field.options)
      ) {
        filledCount++;
      } else if (field.required || fromAnswers) {
        pushUnanswered(unanswered, field, unansweredKeys);
      }
      continue;
    }

    if (field.customSelect) {
      if (fillMode === "answers" && field.required) {
        ghLog("loop skip: customSelect (handled in select pass)", {
          label: ghFieldLabel(field),
        });
      }
      continue;
    }

    if (isGreenhousePhoneTelField(field)) {
      if (fillMode !== "answers") continue;
      const value = fromAnswers;
      if (value) {
        fillGreenhousePhoneField(field, value);
        if (isFieldFilled(field)) filledCount++;
        else if (field.required) pushUnanswered(unanswered, field, unansweredKeys);
      } else if (field.required) {
        pushUnanswered(unanswered, field, unansweredKeys);
      }
      continue;
    }

    if (fillMode !== "answers") continue;

    const value =
      fromAnswers ||
      greenhouseResumeValueForField(field, resumeProfile, profileInfo, { includeProfile: false });
    if (!value) {
      if (field.required) {
        ghLog("loop unanswered: no value", { label: ghFieldLabel(field) });
        pushUnanswered(unanswered, field, unansweredKeys);
      }
      continue;
    }

    ghLog("text fill attempt", { label: ghFieldLabel(field), value: value.slice(0, 80) });
    setInputValue(resolveGreenhouseInput(field), value, { maxLength: field.maxLength });
    if (isFieldFilled(field)) {
      filledCount++;
      ghLog("text fill OK", { label: ghFieldLabel(field) });
    } else if (field.required || fromAnswers) {
      ghLog("text fill FAIL", { label: ghFieldLabel(field) });
      pushUnanswered(unanswered, field, unansweredKeys);
    }
  }

  if (fillMode === "answers") {
    ghLog("starting select + checkbox passes");
    const selectParams = {
      answers,
      profileInfo,
      resumeProfile,
      scanFields,
      unanswered,
      unansweredKeys,
    };
    filledCount += await fillGreenhouseRequiredSelectFields(selectParams);
    await sleep(GH.retryGap);
    filledCount += await fillGreenhouseRequiredSelectFields({ ...selectParams, onlyUnfilled: true });
    filledCount += await fillGreenhouseRequiredCheckboxFields({
      answers,
      unanswered,
      unansweredKeys,
    });
    await sleep(GH.retryGap);
    filledCount += await fillGreenhouseRequiredCheckboxFields({
      answers,
      unanswered,
      unansweredKeys,
      onlyUnfilled: true,
    });

    await sleep(GH.medium);
    for (const field of sortGreenhouseFieldsDocumentOrder(collectGreenhouseFormFields())) {
      if (field.type === "file") continue;
      if (!field.required) continue;
      if (!isFieldFilled(field)) {
        ghLog("final unanswered: still empty", { label: ghFieldLabel(field) });
        pushUnanswered(unanswered, field, unansweredKeys);
      }
    }
  }

  ghLog("fillGreenhouseBidForm done", {
    fillMode,
    filledCount,
    unanswered: unanswered.map((u) => u.label.slice(0, 50)),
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

export {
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
  greenhouseScanOptionsForField,
  readGreenhouseSelectOptions,
  matchLiveGreenhouseField,
  dismissOpenGreenhouseMenus,
  fillGreenhouseRequiredCheckboxFields,
  ensureGreenhouseConsentChecked,
  isGreenhouseConsentCheckbox,
  fillGreenhouseRequiredSelectFields,
  sortGreenhouseFieldsDocumentOrder,
  fillNativeSelectField,
  setRadioFromAnswer,
  setCheckboxFromAnswer,
  setCheckboxGroupFromAnswer,
  refreshGreenhouseCheckboxGroup,
  isGreenhouseFileFilled,
  isGreenhouseResumeField,
  isGreenhouseCoverLetterField,
  uploadPdfToInput,
  isGreenhouseSelectFilled,
  greenhouseSelectDisplayValue,
  greenhouseOptionMatches,
  isGreenhouseEducationSelectField,
  greenhouseTypeaheadSearchText,
};
