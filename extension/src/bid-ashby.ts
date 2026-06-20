import type { BidFormField } from "./bid-form";
import { findCustomSelectControl } from "./bid-custom-select";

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
  if (meta?.isRequired) return true;
  const titleEl = block.querySelector(
    ".ashby-application-form-question-title, label[class*='question-title'], label[class*='_label_']"
  );
  if (titleEl?.className && /_required_|required/i.test(titleEl.className)) return true;
  if (titleEl?.textContent && /[\*✱]/.test(titleEl.textContent)) return true;
  if (block.querySelector('[class*="_required_"], [class*="required"]')) return true;
  if (block.querySelector('[aria-required="true"], input[required], select[required], textarea[required]')) {
    return true;
  }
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
