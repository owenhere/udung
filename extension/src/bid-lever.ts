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

/** Lever bid policy — update here when changing Lever auto-apply behavior. */
export const LEVER_BID_STRATEGY = {
  fillScope: "required_only" as const,
  gptScope: "all_required" as const,
};

export function leverShouldSendToGpt(field: { type: string; required?: boolean }): boolean {
  return field.type !== "file" && field.required === true;
}

export function filterLeverScanFields(fields: BidFormField[]): BidFormField[] {
  return fields.filter((field) => field.required || field.type === "file");
}

function leverFieldKey(
  input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  label: string,
  index: number,
  groupName?: string
): string {
  if (groupName) return `lever-${groupName}`;
  const named = input as HTMLInputElement;
  if (named.name) return `lever-${named.name}`;
  if (named.id) return `lever-${named.id}`;
  return `lever-${index}-${normalizeText(label)}`;
}

export function finalizeLeverFields(fields: BidFormField[]): BidFormField[] {
  const byKey = new Map<string, BidFormField>();
  for (const field of fields) {
    const existing = byKey.get(field.key);
    if (!existing || (field.options?.length ?? 0) > (existing.options?.length ?? 0)) {
      byKey.set(field.key, field);
    }
  }
  return Array.from(byKey.values());
}

export function collectLeverFormFields(): BidFormField[] {
  return finalizeLeverFields(collectLeverFields());
}

export async function collectLeverFormFieldsAsync(): Promise<BidFormField[]> {
  const fields = collectLeverFormFields();
  for (const field of fields) {
    if (field.customSelect && field.element) {
      field.options = await readCustomSelectOptions(field.element);
    }
  }
  return fields;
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

function leverInputMaxLength(
  input: HTMLInputElement | HTMLTextAreaElement | null | undefined
): number | undefined {
  if (!input) return undefined;
  const raw = input.getAttribute("maxlength");
  if (!raw) return undefined;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function getSelectOptions(input: HTMLSelectElement): string[] {
  return Array.from(input.options)
    .map((o) => (o.textContent?.trim() || o.value).trim())
    .filter((text) => text && !/^(select|choose|--)/i.test(text));
}

function isGroupRequired(
  inputs: HTMLInputElement[],
  block: HTMLElement | null,
  questionLabel: string
): boolean {
  if (inputs.some((i) => i.required || i.getAttribute("aria-required") === "true")) return true;
  if (/[\*✱]/.test(questionLabel)) return true;
  if (!block) return false;

  if (
    block.querySelector(
      'span.required, abbr.required, [data-qa*="required-asterisk"], [data-qa*="question-required"]'
    )
  ) {
    return true;
  }
  if (block.querySelector(".application-field.required-field")) return true;
  if (block.querySelector('input[required], select[required], textarea[required]')) return true;
  const appLabel = block.querySelector(".application-label");
  if (appLabel?.textContent && /[\*✱]/.test(appLabel.textContent)) return true;
  return false;
}

function leverQuestionLabelEl(block: HTMLElement): Element | null {
  return (
    block.querySelector(".application-label .text") ||
    block.querySelector(".application-label:not(:has(input))") ||
    block.querySelector(".application-label") ||
    block.querySelector("legend")
  );
}

/** Raw label text including ✱ — use for required detection only. */
function leverRawLabelFromBlock(block: HTMLElement): string {
  const labelEl = leverQuestionLabelEl(block);
  return (labelEl?.textContent || "").replace(/\s+/g, " ").trim();
}

export function leverQuestionLabelFromBlock(block: HTMLElement): string {
  const textEl =
    block.querySelector(".application-label .text") ||
    block.querySelector(".application-label.multiple-choice .text") ||
    block.querySelector(".application-label.full-width .text") ||
    block.querySelector(".application-label.textarea .text") ||
    block.querySelector(".custom-question .application-label .text");
  if (textEl) return cleanFieldLabel(textEl.textContent || "");
  const appLabel = block.querySelector(".application-label:not(:has(input))");
  if (appLabel && !appLabel.querySelector('input[type="radio"], input[type="checkbox"]')) {
    return cleanFieldLabel(appLabel.textContent || "");
  }
  return "";
}

/**
 * Lever marks required fields with <span class="required">✱</span>
 * (e.g. data-qa="SCL-question-required-asterisk") and .required-field on the input area.
 */
export function isLeverQuestionRequired(
  block: HTMLElement,
  input?: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null
): boolean {
  if (
    block.querySelector(
      'span.required, span[class*="required"], [data-qa*="required-asterisk"], [data-qa*="question-required"]'
    )
  ) {
    return true;
  }
  if (block.querySelector(".application-field.required-field")) return true;
  if (input?.required || input?.getAttribute("aria-required") === "true") return true;
  if (block.querySelector('input[required], select[required], textarea[required]')) return true;
  const raw = leverRawLabelFromBlock(block);
  if (/[\*✱]/.test(raw)) return true;
  return false;
}

/** Option label text for Lever radio/checkbox inputs. */
export function leverOptionLabelForInput(input: HTMLInputElement): string {
  const alt = input.closest("label")?.querySelector(".application-answer-alternative");
  if (alt?.textContent?.trim()) return cleanFieldLabel(alt.textContent);
  const fromLabel = input.labels?.[0]?.querySelector(".application-answer-alternative")?.textContent?.trim();
  if (fromLabel) return cleanFieldLabel(fromLabel);
  const labelText = input.labels?.[0]?.textContent?.trim();
  if (labelText) return cleanFieldLabel(labelText);
  const sibling = input.closest("label")?.textContent?.trim();
  if (sibling) return cleanFieldLabel(sibling);
  return cleanFieldLabel(input.value || "Option");
}

/** True when a Lever radio/checkbox option matches a GPT answer (handles typos like "N0" for No). */
export function leverOptionMatchesAnswer(input: HTMLInputElement, answer: string): boolean {
  const target = normalizeText(answer);
  if (!target) return false;
  const label = normalizeText(leverOptionLabelForInput(input));
  const value = normalizeText(input.value);
  if (label === target || value === target) return true;
  if (target.includes(label) || label.includes(target)) return true;
  const isNoOption = label === "no" || label === "n0" || value === "no" || value === "n0";
  const isYesOption = label === "yes" || value === "yes";
  if ((target === "no" || /\bno\b/.test(target)) && isNoOption) return true;
  if ((target === "yes" || /\byes\b/.test(target)) && isYesOption) return true;
  return false;
}

export function setLeverRadioFromAnswer(
  groupInputs: HTMLInputElement[],
  answer: string
): boolean {
  for (const input of groupInputs) {
    if (!leverOptionMatchesAnswer(input, answer)) continue;
    input.scrollIntoView({ block: "nearest" });
    const labelEl = input.closest("label");
    if (labelEl instanceof HTMLElement) {
      labelEl.click();
    } else {
      input.click();
    }
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return input.checked;
  }
  return false;
}

export function collectLeverFields(): BidFormField[] {
  const fields: BidFormField[] = [];
  const handledRadios = new Set<HTMLInputElement>();

  document.querySelectorAll<HTMLElement>(".application-question").forEach((block, index) => {
    if (block.classList.contains("awli-application-row")) return;

    const rawLabel = leverRawLabelFromBlock(block) || `Question ${index + 1}`;
    const label = cleanFieldLabel(rawLabel);

    const radios = Array.from(block.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    if (radios.length > 0) {
      radios.forEach((r) => handledRadios.add(r));
      fields.push({
        key: leverFieldKey(radios[0], label, index, radios[0].name),
        label,
        type: "radio",
        required: isLeverQuestionRequired(block, radios[0]),
        element: block,
        input: radios[0],
        options: radios.map((input) => leverOptionLabelForInput(input)),
        groupInputs: radios,
        choiceMode: "single",
      });
      return;
    }

    const checkboxes = Array.from(
      block.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    ).filter((cb) => cb.name);
    if (checkboxes.length > 1) {
      fields.push({
        key: `lever-${index}-${normalizeText(label)}`,
        label,
        type: "checkbox",
        required: isLeverQuestionRequired(block, checkboxes[0]),
        element: block,
        input: checkboxes[0],
        options: checkboxes.map((input) => leverOptionLabelForInput(input)),
        groupInputs: checkboxes,
        choiceMode: "multi",
      });
      return;
    }

    const nativeSelect = block.querySelector<HTMLSelectElement>("select");
    if (nativeSelect) {
      fields.push({
        key: `lever-${index}-${normalizeText(label)}`,
        label,
        type: "select",
        required: isLeverQuestionRequired(block, nativeSelect),
        element: block,
        input: nativeSelect,
        options: getSelectOptions(nativeSelect),
        choiceMode: "dropdown",
      });
      return;
    }

    const customControl = findCustomSelectControl(block);
    if (customControl) {
      const hiddenInput = block.querySelector<HTMLInputElement>('input[type="hidden"]');
      const stubInput = hiddenInput ?? document.createElement("input");
      fields.push({
        key: `lever-${index}-${normalizeText(label)}`,
        label,
        type: "select",
        required: isLeverQuestionRequired(block, hiddenInput),
        element: block,
        input: hiddenInput ?? (stubInput as HTMLInputElement),
        customSelect: true,
        selectControl: customControl,
        choiceMode: "dropdown",
      });
      return;
    }

    const input =
      block.querySelector<HTMLInputElement>('input:not([type="hidden"]):not([type="submit"])') ||
      block.querySelector<HTMLTextAreaElement>("textarea") ||
      block.querySelector<HTMLSelectElement>("select");
    if (!input) return;
    const type =
      input instanceof HTMLSelectElement
        ? "select"
        : input instanceof HTMLTextAreaElement
          ? "textarea"
          : input.type === "file"
            ? "file"
            : input.type === "checkbox"
              ? "checkbox"
              : "text";
    fields.push({
      key: leverFieldKey(input, label, index),
      label,
      type,
      required: isLeverQuestionRequired(block, input),
      element: block,
      input,
      options: input instanceof HTMLSelectElement ? getSelectOptions(input) : undefined,
      choiceMode: input instanceof HTMLSelectElement ? "dropdown" : undefined,
      maxLength:
        input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement
          ? leverInputMaxLength(input)
          : undefined,
    });
  });

  const looseByName = new Map<string, HTMLInputElement[]>();
  document.querySelectorAll<HTMLInputElement>('input[type="radio"]').forEach((radio) => {
    if (handledRadios.has(radio) || !radio.name) return;
    handledRadios.add(radio);
    const group = looseByName.get(radio.name) || [];
    group.push(radio);
    looseByName.set(radio.name, group);
  });
  for (const [name, radios] of looseByName) {
    const block = radios[0]?.closest(".application-question") as HTMLElement | null;
    const label =
      (block ? leverQuestionLabelFromBlock(block) : "") ||
      cleanFieldLabel(leverOptionLabelForInput(radios[0]));
    fields.push({
      key: leverFieldKey(radios[0], label, 0, name),
      label,
      type: "radio",
      required: block ? isLeverQuestionRequired(block, radios[0]) : isGroupRequired(radios, block, label),
      element: block ?? radios[0],
      input: radios[0],
      options: radios.map((input) => leverOptionLabelForInput(input)),
      groupInputs: radios,
      choiceMode: "single",
    });
  }

  const directSelectors: Array<[string, string]> = [
    ["Full name", 'input[name="name"]'],
    ["Email", 'input[name="email"]'],
    ["Phone", 'input[name="phone"]'],
    ["Current location", 'input.location-input, input#location-input, input[data-qa="location-input"]'],
    ["Resume", 'input[type="file"]'],
    ["LinkedIn", 'input[name="urls[LinkedIn]"], input[name="urls[LinkedIn]"], input[name*="linkedin" i]'],
    ["Website", 'input[name="urls[Portfolio]"], input[name="urls[Website]"]'],
  ];
  for (const [label, selector] of directSelectors) {
    const el = document.querySelector<HTMLInputElement>(selector);
    if (!el) continue;
    if (fields.some((f) => f.input === el)) continue;
    const block = el.closest(".application-question") as HTMLElement | null;
    fields.push({
      key: leverFieldKey(el, cleanFieldLabel(label), 0),
      label: cleanFieldLabel(label),
      type: el.type === "file" ? "file" : "text",
      required: block ? isLeverQuestionRequired(block, el) : el.required,
      element: block || el,
      input: el,
    });
  }
  return fields;
}

export function findLeverSubmitButton(): HTMLButtonElement | HTMLInputElement | null {
  return (
    document.querySelector<HTMLButtonElement>("#btn-submit") ||
    document.querySelector<HTMLButtonElement>('[data-qa="btn-submit"]') ||
    document.querySelector<HTMLButtonElement>(".postings-btn.template-btn-submit") ||
    document.querySelector<HTMLButtonElement>('button[type="submit"]') ||
    document.querySelector<HTMLInputElement>('input[type="submit"]')
  );
}

export function isHcaptchaBlockingSubmit(): boolean {
  const resp = document.querySelector<HTMLInputElement>(
    '#hcaptchaResponseInput, input[name="h-captcha-response"]'
  );
  const token = resp?.value?.trim();
  if (token && token.length > 20) return false;
  return !!document.querySelector("#h-captcha, .h-captcha");
}

export function isLeverApplicationPage(): boolean {
  return /jobs\.lever\.co/i.test(location.href) && /\/apply/i.test(location.pathname);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripPromptDecorations(label: string): string {
  return label
    .replace(/\s*\[[^\]]*\]\s*/g, " ")
    .replace(/\s*\(preferred:\s*[^)]*\)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function leverAnswerForField(field: BidFormField, answers: Record<string, string>): string {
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
  for (const [k, v] of Object.entries(answers)) {
    if (!v?.trim()) continue;
    const kn = normalizeQuestionKey(stripPromptDecorations(k));
    if (kn === normalizedKey || kn.includes(normalizedKey) || normalizedKey.includes(kn)) {
      return v;
    }
  }
  const fuzzy = Object.entries(answers).find(
    ([k]) =>
      normalizeQuestionKey(stripPromptDecorations(k)) === normalizedKey ||
      labelKey.includes(k) ||
      k.includes(labelKey)
  );
  return fuzzy?.[1] || "";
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
  if (isLeverCurrentLocationLabel(label)) return profile.location;
  if (key.includes("where will you reside") && key.includes("city")) return profile.location;
  return null;
}

function isLeverLocationUrlLabel(label: string): boolean {
  const key = normalizeText(label);
  return key.includes("location") && key.includes("url");
}

export function isLeverCurrentLocationLabel(label: string): boolean {
  const key = normalizeText(label);
  if (isLeverLocationUrlLabel(label)) return false;
  if (/relocation|relocate|willing to relocate/i.test(key)) return false;
  return (
    key === "current location" ||
    key.startsWith("current location") ||
    key.includes("where are you located") ||
    (key.includes("location") && !key.includes("website") && !key.includes("portfolio"))
  );
}

function leverLocationBlock(field: BidFormField): HTMLElement | null {
  if (field.element instanceof HTMLElement) return field.element;
  if (field.input instanceof HTMLElement) {
    return field.input.closest(".application-question") as HTMLElement | null;
  }
  return null;
}

export function isLeverAsyncLocationField(field: BidFormField): boolean {
  if (!(field.input instanceof HTMLInputElement)) return false;
  const input = field.input;
  if (isLeverLocationInputElement(input)) return true;
  const block = leverLocationBlock(field);
  if (block?.matches('[data-qa="structured-contact-location-question"]')) return true;
  if (block?.querySelector(".dropdown-results")) return true;
  return isLeverCurrentLocationLabel(field.label);
}

function leverLocationSearchText(location: string): string {
  const trimmed = location.trim();
  return trimmed.split(",")[0]?.trim() || trimmed;
}

function isLeverLocationInputElement(input: HTMLInputElement): boolean {
  if (input.classList.contains("location-input")) return true;
  if (input.id === "location-input" || input.dataset.qa === "location-input") return true;
  return !!input.closest('[data-qa="structured-contact-location-question"]');
}

function isElementVisible(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return false;
  }
  return true;
}

function isLeverOptionVisible(el: HTMLElement): boolean {
  if (!isElementVisible(el)) return false;
  let node: HTMLElement | null = el;
  while (node) {
    if (node.classList.contains("dropdown-container")) break;
    node = node.parentElement;
  }
  return isLeverLocationOptionText(leverLocationOptionText(el));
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
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

async function typeIntoLeverLocationInput(input: HTMLInputElement, text: string): Promise<void> {
  input.focus({ preventScroll: true });
  input.click();
  await sleep(100);

  setReactInputValue(input, "");
  input.dispatchEvent(
    new InputEvent("input", { bubbles: true, cancelable: true, inputType: "deleteContentBackward" })
  );
  await sleep(50);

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
    await sleep(20);
  }

  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function leverLocationResultsForInput(
  block: HTMLElement,
  input: HTMLInputElement
): HTMLElement | null {
  const field = input.closest(".application-field");
  const local = field?.querySelector<HTMLElement>(".dropdown-results");
  if (local) return local;

  const inBlock = block.querySelector<HTMLElement>(".dropdown-results");
  if (inBlock) return inBlock;

  for (const container of document.querySelectorAll<HTMLElement>(".dropdown-container")) {
    if (!isElementVisible(container)) continue;
    const results = container.querySelector<HTMLElement>(".dropdown-results");
    if (results) return results;
  }
  return null;
}

function leverLocationOptionText(el: HTMLElement): string {
  return (el.textContent || "").replace(/\s+/g, " ").trim();
}

function isLeverLocationOptionText(text: string): boolean {
  return !!text && !/^loading$/i.test(text) && !/no location found/i.test(text);
}

function leverLocationOptions(block: HTMLElement, input: HTMLInputElement): HTMLElement[] {
  const container = leverLocationResultsForInput(block, input);
  if (!container) return [];

  const directChildren = Array.from(container.children).filter(
    (el): el is HTMLElement => el instanceof HTMLElement
  );
  const fromDirect = directChildren.filter((el) => isLeverOptionVisible(el));
  if (fromDirect.length > 0) return fromDirect;

  const candidates = Array.from(
    container.querySelectorAll<HTMLElement>("[role='option'], li, button, div")
  ).filter((el) => isLeverOptionVisible(el));

  const leafOptions = candidates.filter(
    (el) => !candidates.some((other) => other !== el && el.contains(other))
  );
  return leafOptions.length > 0 ? leafOptions : candidates;
}

async function waitForLeverLocationOptions(
  block: HTMLElement,
  input: HTMLInputElement,
  timeoutMs = 10000
): Promise<HTMLElement[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const options = leverLocationOptions(block, input);
    if (options.length > 0) return options;
    await sleep(120);
  }
  return leverLocationOptions(block, input);
}

function isLeverLocationFilled(block: HTMLElement): boolean {
  const selected = block.querySelector<HTMLInputElement>(
    "#selected-location, input[name='selectedLocation']"
  );
  return !!selected?.value?.trim();
}

function clickLeverLocationOption(option: HTMLElement): void {
  const targets = [option];
  if (option.firstElementChild instanceof HTMLElement) {
    targets.push(option.firstElementChild);
  }
  for (const target of targets) {
    target.scrollIntoView({ block: "nearest", behavior: "instant" });
    const rect = target.getBoundingClientRect();
    const eventInit: MouseEventInit = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: rect.left + Math.max(1, rect.width / 2),
      clientY: rect.top + Math.max(1, rect.height / 2),
    };
    target.dispatchEvent(new MouseEvent("pointerdown", eventInit));
    target.dispatchEvent(new MouseEvent("mousedown", eventInit));
    target.dispatchEvent(new MouseEvent("pointerup", eventInit));
    target.dispatchEvent(new MouseEvent("mouseup", eventInit));
    target.click();
  }
}

async function selectLeverLocationWithKeyboard(input: HTMLInputElement): Promise<void> {
  input.focus({ preventScroll: true });
  for (const key of ["ArrowDown", "Enter"] as const) {
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        code: key,
        keyCode: key === "ArrowDown" ? 40 : 13,
        bubbles: true,
        cancelable: true,
      })
    );
    input.dispatchEvent(
      new KeyboardEvent("keyup", {
        key,
        code: key,
        keyCode: key === "ArrowDown" ? 40 : 13,
        bubbles: true,
      })
    );
    await sleep(key === "ArrowDown" ? 200 : 250);
  }
}

async function tryFillLeverLocationOnce(
  block: HTMLElement,
  input: HTMLInputElement,
  searchText: string
): Promise<boolean> {
  input.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(150);
  await typeIntoLeverLocationInput(input, searchText);

  // Lever loads options from the server after typing — wait before selecting.
  await sleep(1500);

  let options = await waitForLeverLocationOptions(block, input);
  if (options.length === 0) {
    input.focus({ preventScroll: true });
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true, cancelable: true })
    );
    await sleep(300);
    options = await waitForLeverLocationOptions(block, input, 5000);
  }

  if (options.length > 0) {
    clickLeverLocationOption(options[0]);
    await sleep(500);
    if (isLeverLocationFilled(block)) {
      input.blur();
      return true;
    }
  }

  await selectLeverLocationWithKeyboard(input);
  await sleep(400);
  if (isLeverLocationFilled(block)) {
    input.blur();
    return true;
  }
  return false;
}

async function fillLeverLocationField(
  block: HTMLElement,
  input: HTMLInputElement,
  answer: string
): Promise<boolean> {
  const trimmed = answer.trim();
  if (!trimmed) return false;
  if (isLeverLocationFilled(block)) return true;

  const cityState = trimmed.split(",").slice(0, 2).join(", ").trim();
  const attempts = [leverLocationSearchText(trimmed), cityState, trimmed].filter(
    (value, index, all) => !!value && all.indexOf(value) === index
  );

  for (const searchText of attempts) {
    if (await tryFillLeverLocationOnce(block, input, searchText)) return true;
  }
  return false;
}

function setNativeSelectValue(input: HTMLSelectElement, value: string, options?: string[]): boolean {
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
  if (options?.length) {
    for (const optText of options) {
      if (normalizeText(optText) === target || optText.trim() === trimmed) {
        for (const opt of input.options) {
          const text = (opt.textContent || "").trim();
          if (text === optText || normalizeText(text) === normalizeText(optText)) {
            input.value = opt.value;
            input.dispatchEvent(new Event("change", { bubbles: true }));
            return true;
          }
        }
      }
    }
  }
  return false;
}

function setLeverCheckboxFromAnswer(
  input: HTMLInputElement,
  answer: string,
  options?: string[]
): boolean {
  const target = normalizeText(answer);
  if (!target) return false;
  if (options && options.length > 1) {
    const match = options.find(
      (opt) =>
        normalizeText(opt) === target ||
        normalizeText(opt).includes(target) ||
        target.includes(normalizeText(opt))
    );
    if (match) {
      const wantYes = /yes|true|agree|accept|select/i.test(match);
      if (wantYes && !input.checked) input.click();
      else if (!wantYes && input.checked) input.click();
      return true;
    }
  }
  const wantChecked = /yes|true|agree|accept|checked|select/i.test(target);
  const wantUnchecked = /no|false|decline|not/i.test(target);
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

function setLeverCheckboxGroupFromAnswer(groupInputs: HTMLInputElement[], answer: string): boolean {
  const parts = answer.split(/[,;|]/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  let clicked = 0;
  for (const part of parts) {
    for (const input of groupInputs) {
      const label = normalizeText(leverOptionLabelForInput(input));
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

function truncateLeverValue(value: string, maxLength?: number): string {
  if (!maxLength || maxLength <= 0 || value.length <= maxLength) return value;
  return value.slice(0, maxLength);
}

function setLeverInputValue(
  input: HTMLInputElement | HTMLTextAreaElement,
  value: string,
  maxLength?: number
): void {
  const text = truncateLeverValue(value, maxLength ?? leverInputMaxLength(input));
  input.focus();
  input.click();
  const prototype =
    input instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (nativeSetter) {
    nativeSetter.call(input, text);
  } else {
    input.value = text;
  }
  input.dispatchEvent(
    new InputEvent("input", { bubbles: true, cancelable: true, inputType: "insertText", data: text })
  );
  input.dispatchEvent(new Event("change", { bubbles: true }));
  input.blur();
}

async function uploadLeverResume(input: HTMLInputElement, pdfBytes: ArrayBuffer): Promise<void> {
  const file = new File([pdfBytes], "resume.pdf", { type: "application/pdf" });
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function isLeverFieldFilled(field: BidFormField): boolean {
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
    const block = leverLocationBlock(field);
    if (block && isLeverAsyncLocationField(field)) {
      return isLeverLocationFilled(block);
    }
    return !!field.input.value?.trim();
  }
  return false;
}

function removeLeverUnanswered(
  unanswered: BidFillResult["unanswered"],
  field: BidFormField,
  seen: Set<string>
): void {
  if (!seen.has(field.key)) return;
  seen.delete(field.key);
  const idx = unanswered.findIndex((u) => u.key === field.key);
  if (idx >= 0) unanswered.splice(idx, 1);
}

function pushLeverUnanswered(
  unanswered: BidFillResult["unanswered"],
  field: BidFormField,
  seen: Set<string>
): void {
  if (seen.has(field.key)) return;
  seen.add(field.key);
  unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
}

function isLeverApplicationSubmitted(): boolean {
  const body = document.body.innerText || "";
  if (/application (has been )?submitted|thanks for applying|thank you for applying/i.test(body)) {
    return true;
  }
  return /thank|success|confirm/i.test(location.href);
}

async function submitLeverApplication(): Promise<{
  submitted: boolean;
  captchaRequired?: boolean;
  submitClicked?: boolean;
}> {
  if (isLeverApplicationSubmitted()) return { submitted: true };

  const submitBtn = findLeverSubmitButton();
  if (!submitBtn) return { submitted: false };

  submitBtn.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(200);
  submitBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  submitBtn.click();

  await sleep(500);
  if (isLeverApplicationSubmitted()) return { submitted: true, submitClicked: true };
  if (isHcaptchaBlockingSubmit()) {
    return { submitted: false, captchaRequired: true, submitClicked: true };
  }
  return { submitted: true, submitClicked: true };
}

/** Lever-only scan + fill — all Lever auto-apply logic lives in this file. */
export async function fillLeverBidForm(params: {
  profileInfo: BidJobProfileInfo;
  answers: Record<string, string>;
  pdfBytes?: ArrayBuffer | null;
  pdfFilename?: string | null;
  autoSubmit?: boolean;
  skipNavigate?: boolean;
  fillMode?: "all" | "profile" | "answers";
}): Promise<BidFillResult> {
  const {
    profileInfo,
    answers,
    pdfBytes,
    pdfFilename,
    autoSubmit,
    skipNavigate,
    fillMode = "all",
  } = params;

  if (!skipNavigate) {
    const prep = await prepareBidPage("lever");
    if (!prep.ok) {
      return {
        ok: false,
        platform: "lever",
        filledCount: 0,
        unanswered: [],
        submitted: false,
        error: prep.error || "Could not reach application form",
      };
    }
  } else {
    await sleep(1500);
  }

  const fields = await collectLeverFormFieldsAsync();
  if (fields.length === 0) {
    return {
      ok: false,
      platform: "lever",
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
    const fromAnswers = leverAnswerForField(field, answers);
    const profileVal = profileValueForLabel(field.label, profileInfo);
    const value = fromAnswers || profileVal || "";

    if (fillMode === "profile") {
      if (field.type === "file" && pdfBytes && pdfFilename && field.input instanceof HTMLInputElement) {
        await uploadLeverResume(field.input, pdfBytes);
        filledCount++;
      }
      continue;
    }

    if (fillMode === "answers" || fillMode === "all") {
      if (field.type === "file") continue;
      if (!field.required) continue;
    } else {
      continue;
    }

    if (field.type === "radio" && field.groupInputs?.length) {
      if (value && setLeverRadioFromAnswer(field.groupInputs, value)) {
        filledCount++;
      } else if (field.required || value) {
        pushLeverUnanswered(unanswered, field, unansweredKeys);
      }
      continue;
    }

    if (field.type === "checkbox" && field.input instanceof HTMLInputElement) {
      if (field.groupInputs && field.groupInputs.length > 1 && field.choiceMode === "multi") {
        if (value && setLeverCheckboxGroupFromAnswer(field.groupInputs, value)) {
          filledCount++;
        } else if (field.required || value) {
          pushLeverUnanswered(unanswered, field, unansweredKeys);
        }
      } else if (value && setLeverCheckboxFromAnswer(field.input, value, field.options)) {
        filledCount++;
      } else if (field.required || value) {
        pushLeverUnanswered(unanswered, field, unansweredKeys);
      }
      continue;
    }

    if (field.type === "select" && field.input instanceof HTMLSelectElement && !field.customSelect) {
      if (value && setNativeSelectValue(field.input, value, field.options)) {
        filledCount++;
      } else if (field.required || value) {
        pushLeverUnanswered(unanswered, field, unansweredKeys);
      }
      continue;
    }

    if (field.customSelect && field.element) {
      if (value && (await setCustomSelectValue(field.element, value))) {
        filledCount++;
      } else if (field.required || value) {
        pushLeverUnanswered(unanswered, field, unansweredKeys);
      }
      continue;
    }

    if (field.type === "text" || field.type === "textarea") {
      if (!value) {
        if (field.required) pushLeverUnanswered(unanswered, field, unansweredKeys);
        continue;
      }
      if (field.input instanceof HTMLInputElement && isLeverAsyncLocationField(field)) {
        const block = leverLocationBlock(field);
        if (block && (await fillLeverLocationField(block, field.input, value))) {
          filledCount++;
        } else if (field.required || value) {
          pushLeverUnanswered(unanswered, field, unansweredKeys);
        }
        continue;
      }
      if (field.input instanceof HTMLInputElement || field.input instanceof HTMLTextAreaElement) {
        if (
          field.input instanceof HTMLInputElement &&
          isLeverLocationInputElement(field.input)
        ) {
          const block =
            leverLocationBlock(field) ||
            (field.input.closest(".application-question") as HTMLElement | null);
          if (block && (await fillLeverLocationField(block, field.input, value))) {
            filledCount++;
          } else if (field.required || value) {
            pushLeverUnanswered(unanswered, field, unansweredKeys);
          }
          continue;
        }
        setLeverInputValue(field.input, value, field.maxLength);
        if (isLeverFieldFilled(field)) {
          filledCount++;
        } else if (field.required || value) {
          pushLeverUnanswered(unanswered, field, unansweredKeys);
        }
      }
    }
  }

  if (fillMode === "answers" || fillMode === "all") {
    await sleep(400);
    for (const field of fields) {
      if (field.type === "file" || !field.required) continue;
      if (isLeverFieldFilled(field)) continue;
      const fromAnswers = leverAnswerForField(field, answers);
      const profileVal = profileValueForLabel(field.label, profileInfo);
      const value = fromAnswers || profileVal || "";
      if (!value) {
        pushLeverUnanswered(unanswered, field, unansweredKeys);
        continue;
      }
      if (field.input instanceof HTMLInputElement && isLeverAsyncLocationField(field)) {
        const block = leverLocationBlock(field);
        if (block && (await fillLeverLocationField(block, field.input, value))) {
          filledCount++;
          removeLeverUnanswered(unanswered, field, unansweredKeys);
        } else {
          pushLeverUnanswered(unanswered, field, unansweredKeys);
        }
      }
    }
  }

  let submitted = false;
  let captchaRequired = false;
  let submitClicked = false;
  if (autoSubmit && unanswered.length === 0 && fillMode !== "profile") {
    await sleep(3000);
    const result = await submitLeverApplication();
    submitted = result.submitted;
    captchaRequired = result.captchaRequired === true;
    submitClicked = result.submitClicked === true;
  }

  return {
    ok: true,
    platform: "lever",
    filledCount,
    unanswered,
    submitted,
    captchaRequired,
    submitClicked,
  };
}
