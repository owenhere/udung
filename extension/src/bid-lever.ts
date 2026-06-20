import type { BidFormField } from "./bid-form";
import { findCustomSelectControl } from "./bid-custom-select";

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
    input.closest("label")?.click() || input.click();
    return true;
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
        key: `lever-${index}-${normalizeText(label)}`,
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
      key: `lever-${index}-${normalizeText(label)}`,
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
      key: `lever-radio-${normalizeText(label)}-${name}`,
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
      key: `lever-direct-${normalizeText(label)}`,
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
