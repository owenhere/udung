import type { BidFormField, BidFillResult } from "../../shared/types";
import type { BidJobProfileInfo } from "../../shared/api";
import { mapFreeformAnswerToChoiceOptions } from "../../../answer-bank-classify";
import { normalizeQuestionKey } from "../../../chatgpt-parse";

import { filterGptScanFields, GPT_ONLY_BID_STRATEGY, type BidPlatformStrategy } from "../../shared/gpt-policy";

/** ApplyToJob — GPT + fill only required fields (skip optional address / EEOC). */
export const APPLYTOJOB_BID_STRATEGY: BidPlatformStrategy = {
  ...GPT_ONLY_BID_STRATEGY,
  fillScope: "required_only",
};

const SKIP_INPUT_IDS = new Set([
  "dv_deputy",
  "id_form_id",
  "resumator-subdomain-value",
  "resumator-tags-value",
  "uploaded-file",
  "resumator-sfdc-id",
  "resumator-application-id",
  "resumator-job-value",
  "resumator-source-value",
  "resumator-recruiter-value",
  "resumator-xml-value",
  "resumator-detect-mobile",
  "input-linkedin-profile",
  "g-recaptcha-response",
]);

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

function isVisible(el: Element): boolean {
  const node = el as HTMLElement;
  if (node.classList.contains("none")) return false;
  const rect = node.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;
  const style = window.getComputedStyle(node);
  return style.visibility !== "hidden" && style.display !== "none" && parseFloat(style.opacity) !== 0;
}

function parseFullAddress(answer: string): {
  street: string;
  city: string;
  state: string;
  postal: string;
} {
  const raw = answer.trim().replace(/\s+/g, " ");
  if (!raw) return { street: "", city: "", state: "", postal: "" };

  const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 3) {
    const last = parts[parts.length - 1]!;
    const stateZip = last.match(/^([A-Za-z]{2})\s*(\d{5}(?:-\d{4})?)?$/);
    if (stateZip) {
      return {
        street: parts.slice(0, -2).join(", "),
        city: parts[parts.length - 2]!,
        state: stateZip[1]!.toUpperCase(),
        postal: stateZip[2] || "",
      };
    }
  }

  if (parts.length === 2) {
    const loc = parseProfileLocation(raw);
    return {
      street: parts[0]!,
      city: loc.city || parts[1]!,
      state: loc.state,
      postal: loc.postal,
    };
  }

  const loc = parseProfileLocation(raw);
  if (loc.city && loc.state) {
    return { street: raw, city: loc.city, state: loc.state, postal: loc.postal };
  }

  return { street: raw, city: "", state: "", postal: "" };
}

async function fillApplytojobAddress(answer: string): Promise<boolean> {
  const parsed = parseFullAddress(answer);
  const street = document.querySelector<HTMLInputElement>("#resumator-address-value");
  const city = document.querySelector<HTMLInputElement>("#resumator-city-value");
  const state = document.querySelector<HTMLInputElement>("#resumator-state-value");
  const postal = document.querySelector<HTMLInputElement>("#resumator-postal-value");

  if (street && parsed.street) setInputValue(street, parsed.street);
  if (city && parsed.city) setInputValue(city, parsed.city);
  if (state && parsed.state) setInputValue(state, parsed.state);
  if (postal && parsed.postal) setInputValue(postal, parsed.postal);

  await sleep(100);
  return !!(street?.value?.trim() || city?.value?.trim());
}

function collectAddressField(group: HTMLElement): BidFormField | null {
  const addressInput = group.querySelector<HTMLInputElement>("#resumator-address-value");
  if (!addressInput) return null;
  const label =
    cleanFieldLabel(
      group.querySelector<HTMLElement>("#resumator-address-label, label.control-label")?.textContent ||
        "Address"
    ) || "Address";
  return {
    key: "applytojob-address",
    label,
    type: "text",
    required: isFieldRequired(group, label, addressInput),
    element: group,
    input: addressInput,
    inputName: "resumator-address-composite",
  };
}

function questionnaireCheckboxOptionLabel(group: HTMLElement, cb: HTMLInputElement): string {
  const lab = group.querySelector(`label[for="${CSS.escape(cb.id)}"]`);
  const fromLabel = cleanFieldLabel(lab?.textContent || "");
  const fromValue = (cb.value || "").trim();
  return fromLabel || fromValue;
}

/** Questionnaire checkboxes + hidden answer field (JazzHR / ApplyToJob), including single Yes acknowledgments. */
function collectQuestionnaireCheckboxField(group: HTMLElement): BidFormField | null {
  const checkboxes = Array.from(
    group.querySelectorAll<HTMLInputElement>(
      "input.resumator-questionnaire-checkbox[type='checkbox'], label.checkbox input[type='checkbox']"
    )
  ).filter((cb) => isVisible(cb) || isVisible(cb.closest("label") || cb));
  if (checkboxes.length === 0) return null;

  const hidden =
    group.querySelector<HTMLInputElement>(
      "input.resumator-questionnaire-checkbox-answer[type='hidden'], input[name^='resumator-questionnaire['][type='hidden']"
    ) || null;
  const controlLabel = group.querySelector<HTMLElement>(
    "label.control-label, .resumator-label, label[id*='questionnaire']"
  );
  const label = cleanFieldLabel(controlLabel?.textContent || "") || "Question";
  const key = fieldKeyFromInput(
    hidden ||
      ({
        id: controlLabel?.id || checkboxes[0]?.id || "",
        name: checkboxes[0]?.name?.replace(/-\d+$/, "") || "",
      } as HTMLInputElement)
  );
  // Prefer visible label text (e.g. "None") over raw value (e.g. "N/A") for GPT.
  const options = checkboxes
    .map((cb) => questionnaireCheckboxOptionLabel(group, cb))
    .filter(Boolean);

  return {
    key,
    label,
    type: "checkbox",
    required: isFieldRequired(group, label, hidden || checkboxes[0]),
    element: group,
    input: hidden || checkboxes[0]!,
    options: options.length ? options : checkboxes.length === 1 ? ["Yes"] : options,
    groupInputs: checkboxes,
    choiceMode: checkboxes.length > 1 ? "multi" : "single",
    inputName: hidden?.name || checkboxes[0]?.name,
  };
}

/** Single-select questionnaire radios in a form-group. */
function collectQuestionnaireRadioField(group: HTMLElement): BidFormField | null {
  const radios = Array.from(
    group.querySelectorAll<HTMLInputElement>("input[type='radio']")
  ).filter((r) => r.name && (isVisible(r) || isVisible(r.closest("label") || r)));
  if (radios.length < 2) return null;
  const name = radios[0]!.name;
  const sameName = radios.filter((r) => r.name === name);
  if (sameName.length < 2) return null;

  const controlLabel = group.querySelector<HTMLElement>(
    "label.control-label, .resumator-label, label[id*='questionnaire']"
  );
  const label = cleanFieldLabel(controlLabel?.textContent || "") || "Question";
  const key =
    name.match(/questionnaire[^\d]*(\d+)/i)?.[1]
      ? `applytojob-questionnaire-${name.match(/(\d+)/)?.[1]}`
      : fieldKeyFromInput(sameName[0]!);
  const options = sameName
    .map((r) => {
      const fromValue = (r.value || "").trim();
      if (fromValue) return fromValue;
      const lab = group.querySelector(`label[for="${CSS.escape(r.id)}"]`);
      return cleanFieldLabel(lab?.textContent || "");
    })
    .filter(Boolean);

  return {
    key,
    label,
    type: "radio",
    required: isFieldRequired(group, label, sameName[0]),
    element: group,
    input: sameName[0]!,
    options,
    groupInputs: sameName,
    choiceMode: "single",
    inputName: name,
  };
}

function checkboxOptionMatches(optionValue: string, optionLabel: string, target: string): boolean {
  const want = normalizeText(target);
  if (!want) return false;
  const value = normalizeText(optionValue);
  const label = normalizeText(optionLabel);
  if (value === want || label === want) return true;
  if (value.includes(want) || want.includes(value)) return true;
  if (label.includes(want) || want.includes(label)) return true;
  // "None" option often has value "N/A"
  if (/^(none|n\/?a|not applicable)$/i.test(want) && /^(none|n\/?a)$/i.test(value || label)) {
    return true;
  }
  return false;
}

function parseMultiSelectTargets(answer: string): string[] {
  const cleaned = answer.trim();
  if (!cleaned) return [];
  const parts = cleaned
    .split(/\s*(?:,|;|\||\band\b)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.length ? parts : [cleaned];
}

function isApplytojobAcknowledgmentCheckbox(field: BidFormField): boolean {
  if (field.type !== "checkbox") return false;
  if ((field.groupInputs?.length ?? 0) > 1) return false;
  if ((field.options?.length ?? 0) > 1) return false;
  const blob = `${field.label} ${(field.options || []).join(" ")}`;
  return /hereby|acknowledge|consent|confirm|agree|privacy|terms|i have read|certify/i.test(blob);
}

function isApplytojobDeclineCheckboxAnswer(answer: string): boolean {
  return /^(no|false|decline|disagree|do not agree|don't agree)\b/i.test(answer.trim());
}

function isApplytojobAffirmativeCheckboxAnswer(answer: string): boolean {
  return /yes|true|agree|accept|acknowledge|consent|confirm|certify|checked/i.test(answer);
}

async function setApplytojobCheckboxState(
  cb: HTMLInputElement,
  shouldCheck: boolean
): Promise<boolean> {
  if (cb.checked === shouldCheck) return shouldCheck;
  const label = cb.closest("label") || document.querySelector(`label[for="${CSS.escape(cb.id)}"]`);
  clickElement((label instanceof HTMLElement ? label : cb) as HTMLElement);
  await sleep(40);
  if (cb.checked !== shouldCheck) {
    cb.checked = shouldCheck;
    cb.dispatchEvent(new Event("input", { bubbles: true }));
    cb.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return cb.checked === shouldCheck;
}

function syncApplytojobCheckboxHidden(
  field: BidFormField,
  checkboxes: HTMLInputElement[]
): void {
  const hidden =
    field.input instanceof HTMLInputElement && field.input.type === "hidden"
      ? field.input
      : field.element?.querySelector<HTMLInputElement>(
          "input.resumator-questionnaire-checkbox-answer[type='hidden']"
        );
  if (!hidden) return;
  const selected = checkboxes
    .filter((cb) => cb.checked)
    .map((cb) => (cb.value || "").trim())
    .filter(Boolean);
  setInputValue(hidden, selected.join(","));
}

async function fillQuestionnaireCheckboxes(
  field: BidFormField,
  answer: string
): Promise<boolean> {
  const checkboxes =
    field.groupInputs?.filter((c) => c.isConnected) ||
    Array.from(
      field.element?.querySelectorAll<HTMLInputElement>(
        "input.resumator-questionnaire-checkbox[type='checkbox'], label.checkbox input[type='checkbox']"
      ) || []
    );
  if (checkboxes.length === 0) return false;

  if (checkboxes.length === 1) {
    const cb = checkboxes[0]!;
    if (isApplytojobDeclineCheckboxAnswer(answer)) {
      await setApplytojobCheckboxState(cb, false);
      syncApplytojobCheckboxHidden(field, checkboxes);
      return !cb.checked;
    }
    const shouldCheck =
      isApplytojobAcknowledgmentCheckbox(field) ||
      isApplytojobAffirmativeCheckboxAnswer(answer) ||
      checkboxOptionMatches(
        (cb.value || "").trim(),
        questionnaireCheckboxOptionLabel(field.element, cb),
        answer
      ) ||
      (!answer.trim() && field.required === true);
    if (!shouldCheck) return false;
    const ok = await setApplytojobCheckboxState(cb, true);
    syncApplytojobCheckboxHidden(field, checkboxes);
    return ok;
  }

  const targets = parseMultiSelectTargets(answer);
  if (targets.length === 0) return false;

  // Prefer real tools over "None"/"N/A" when both appear in the answer.
  const concrete = targets.filter((t) => !/^(none|n\/?a|not applicable)$/i.test(t.trim()));
  const useTargets = concrete.length ? concrete : targets;

  let checked = 0;
  for (const cb of checkboxes) {
    const optionValue = (cb.value || "").trim();
    const lab = field.element?.querySelector(`label[for="${CSS.escape(cb.id)}"]`);
    const optionLabel = cleanFieldLabel(lab?.textContent || optionValue);
    const shouldCheck = useTargets.some((t) =>
      checkboxOptionMatches(optionValue, optionLabel, t)
    );
    if (shouldCheck === cb.checked) {
      if (shouldCheck) checked++;
      continue;
    }
    clickElement(cb);
    await sleep(40);
    if (cb.checked !== shouldCheck) {
      cb.checked = shouldCheck;
      cb.dispatchEvent(new Event("input", { bubbles: true }));
      cb.dispatchEvent(new Event("change", { bubbles: true }));
    }
    if (cb.checked) checked++;
  }

  syncApplytojobCheckboxHidden(field, checkboxes);
  return checked > 0;
}

async function fillQuestionnaireRadios(field: BidFormField, answer: string): Promise<boolean> {
  const radios =
    field.groupInputs?.filter((r) => r.isConnected) ||
    Array.from(field.element?.querySelectorAll<HTMLInputElement>("input[type='radio']") || []);
  if (radios.length === 0) return false;

  const mapped =
    field.options?.length
      ? mapFreeformAnswerToChoiceOptions(field.label, answer, field.options) || answer
      : answer;
  const target = normalizeText(mapped);

  for (const radio of radios) {
    const optionValue = (radio.value || "").trim();
    const lab = field.element?.querySelector(`label[for="${CSS.escape(radio.id)}"]`);
    const optionLabel = cleanFieldLabel(lab?.textContent || optionValue);
    if (!checkboxOptionMatches(optionValue, optionLabel, mapped) && normalizeText(optionValue) !== target) {
      continue;
    }
    if (!radio.checked) {
      clickElement(radio);
      await sleep(40);
      if (!radio.checked) {
        radio.checked = true;
        radio.dispatchEvent(new Event("input", { bubbles: true }));
        radio.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
    return radio.checked;
  }
  return false;
}

function parseProfileLocation(location: string): { city: string; state: string; postal: string } {
  const raw = (location || "").trim();
  if (!raw) return { city: "", state: "", postal: "" };

  const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const last = parts[parts.length - 1]!;
    const city = parts[parts.length - 2]!;
    const stateZip = last.match(/^([A-Za-z]{2})\s*(\d{5}(?:-\d{4})?)?/);
    if (stateZip) {
      return {
        city,
        state: stateZip[1]!.toUpperCase(),
        postal: stateZip[2] || "",
      };
    }
    return { city, state: last.replace(/\d{5}(-\d{4})?/g, "").trim(), postal: "" };
  }
  return { city: raw, state: "", postal: "" };
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.focus();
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

function clickElement(el: HTMLElement): void {
  el.scrollIntoView({ block: "center", behavior: "instant" });
  el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
  el.click();
}

export function applytojobFormRoot(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>("#resumator-application-form") ||
    document.querySelector<HTMLElement>("#job-application-form-container")
  );
}

export function isApplytojobFormReady(): boolean {
  const root = applytojobFormRoot();
  if (!root || !isVisible(root)) return false;
  return !!root.querySelector("#resumator-firstname-value, #resumator-email-value");
}

function fieldKeyFromInput(input: HTMLElement): string {
  const id = input.id || "";
  if (id === "resumator-firstname-value") return "applytojob-firstname";
  if (id === "resumator-lastname-value") return "applytojob-lastname";
  if (id === "resumator-email-value") return "applytojob-email";
  if (id === "resumator-phone-value") return "applytojob-phone";
  if (id === "resumator-address-value") return "applytojob-address";
  if (id === "resumator-city-value") return "applytojob-city";
  if (id === "resumator-state-value") return "applytojob-state";
  if (id === "resumator-postal-value") return "applytojob-postal";
  if (id === "resumator-resume-value") return "applytojob-resume";
  if (id === "resumator-citizen-value") return "applytojob-citizen";
  if (id === "resumator-salary-value") return "applytojob-salary";
  if (id.startsWith("resumator-questionnaire-q")) {
    return `applytojob-${id.replace("resumator-questionnaire-", "questionnaire-")}`;
  }
  if (id) return `applytojob-${normalizeQuestionKey(id)}`;
  const name = (input as HTMLInputElement).name || "";
  if (name.startsWith("resumator-questionnaire[")) {
    const match = name.match(/\[(\d+)\]/);
    return match ? `applytojob-questionnaire-${match[1]}` : `applytojob-${normalizeQuestionKey(name)}`;
  }
  return `applytojob-${normalizeQuestionKey(name || id || "field")}`;
}

function labelForInput(input: HTMLElement, group: HTMLElement): string {
  const labelledBy = input.getAttribute("aria-labelledby");
  if (labelledBy) {
    const labelEl = document.getElementById(labelledBy);
    if (labelEl?.textContent) return cleanFieldLabel(labelEl.textContent);
  }
  const id = input.id;
  if (id) {
    const label = group.querySelector<HTMLElement>(`label[for="${id}"]`);
    if (label?.textContent) return cleanFieldLabel(label.textContent);
  }
  const groupLabel = group.querySelector<HTMLElement>("label.control-label, .resumator-label");
  if (groupLabel?.textContent) return cleanFieldLabel(groupLabel.textContent);

  const placeholder = (input as HTMLInputElement).placeholder?.trim();
  if (placeholder) return placeholder;
  return cleanFieldLabel(input.getAttribute("name") || input.id || "Field");
}

function isFieldRequired(
  group: HTMLElement,
  label: string,
  input?: HTMLElement | null
): boolean {
  // Prefer the field's own label asterisk — never treat "Required*" help text or
  // sibling fields as making this input required.
  if (input?.id) {
    const forLabel = group.querySelector<HTMLElement>(`label[for="${CSS.escape(input.id)}"]`);
    if (forLabel?.querySelector(".asterisk, .required")) return true;
    if (/[\*✱]/.test(forLabel?.textContent || "")) return true;
  }
  const controlLabel = group.querySelector<HTMLElement>(
    ":scope > label.control-label, :scope > .resumator-label, label.control-label"
  );
  if (controlLabel?.querySelector(".asterisk, .required")) return true;
  if (/[\*✱]/.test(controlLabel?.textContent || "")) return true;
  if (/[\*✱]/.test(label)) return true;
  if (
    input instanceof HTMLInputElement ||
    input instanceof HTMLTextAreaElement ||
    input instanceof HTMLSelectElement
  ) {
    if (input.required || input.getAttribute("aria-required") === "true") return true;
  }
  return false;
}

/** Optional EEOC / diversity self-ID blocks — never send to GPT or fill. */
function isApplytojobOptionalEeocField(field: BidFormField): boolean {
  const key = (field.key || "").toLowerCase();
  const id = (field.input?.id || field.input?.name || "").toLowerCase();
  if (/eeo|eeoc|veteran|disability|race|ethnicity|gender/.test(key)) return true;
  if (/eeo|eeoc|veteran|disability/.test(id)) return true;
  if (
    field.element?.closest(
      "#eeoc-fields, #resumator-eeo_gender, #resumator-eeo_race, #resumator-eeo-new-veteran, #resumator-new-disability-message, #resumator-new-veteran-message"
    )
  ) {
    return true;
  }
  const label = normalizeText(field.label);
  return (
    /^(gender|race|race\/ethnicity|veteran status|disability)\b/.test(label) ||
    label.includes("decline to answer") ||
    label.includes("protected veteran") ||
    label.includes("i have a disability")
  );
}

function readSelectOptions(select: HTMLSelectElement): string[] {
  return [...select.options]
    .map((opt) => opt.textContent?.trim() || "")
    .filter((text) => text && !/^no answer|^--\s*no answer/i.test(text));
}

function inputToBidField(
  input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  group: HTMLElement
): BidFormField | null {
  if (input.type === "hidden" || SKIP_INPUT_IDS.has(input.id)) return null;
  if (input.id === "resumator-resumetext-value") return null;

  const label = labelForInput(input, group);
  const key = fieldKeyFromInput(input);
  const required = isFieldRequired(group, label, input);

  // Skip optional EEOC / demographic widgets even if required detection mis-fires.
  if (
    /eeo|eeoc|veteran|disability/i.test(input.id || "") ||
    /eeo|eeoc|veteran|disability/i.test((input as HTMLInputElement).name || "") ||
    input.closest(
      "#eeoc-fields, #resumator-eeo_gender, #resumator-eeo_race, #resumator-eeo-new-veteran, #resumator-new-disability-message"
    )
  ) {
    return null;
  }

  if (input instanceof HTMLSelectElement) {
    return {
      key,
      label,
      type: "select",
      required,
      element: group,
      input,
      options: readSelectOptions(input),
      choiceMode: "dropdown",
    };
  }

  if (input.type === "file") {
    return {
      key: "applytojob-resume",
      label: label || "Resume",
      type: "file",
      required: true,
      element: group,
      input,
    };
  }

  if (input instanceof HTMLTextAreaElement) {
    return {
      key,
      label,
      type: "textarea",
      required,
      element: group,
      input,
      maxLength: input.maxLength > 0 ? input.maxLength : undefined,
    };
  }

  return {
    key,
    label,
    type: "text",
    required,
    element: group,
    input,
    maxLength: input.maxLength > 0 ? input.maxLength : undefined,
  };
}

export function collectApplytojobFormFields(): BidFormField[] {
  const root = applytojobFormRoot();
  if (!root) return [];

  const fields: BidFormField[] = [];
  const seen = new Set<string>();

  for (const group of root.querySelectorAll<HTMLElement>(".form-group")) {
    if (group.id === "resumator-recaptcha" || group.id === "resumator-submit") continue;
    if (!isVisible(group)) continue;

    if (group.id === "resumator-address") {
      const addressField = collectAddressField(group);
      if (addressField && !seen.has(addressField.key)) {
        seen.add(addressField.key);
        fields.push(addressField);
      }
      continue;
    }

    // Multi-select / radio / single Yes questionnaire groups (must run before per-input fields).
    const checkboxField = collectQuestionnaireCheckboxField(group);
    if (checkboxField && !seen.has(checkboxField.key)) {
      seen.add(checkboxField.key);
      fields.push(checkboxField);
      continue;
    }
    const radioField = collectQuestionnaireRadioField(group);
    if (radioField && !seen.has(radioField.key)) {
      seen.add(radioField.key);
      fields.push(radioField);
      continue;
    }

    const inputs = [
      ...group.querySelectorAll<HTMLInputElement>("input:not([type='hidden']):not([type='checkbox']):not([type='radio'])"),
      ...group.querySelectorAll<HTMLTextAreaElement>("textarea"),
      ...group.querySelectorAll<HTMLSelectElement>("select"),
    ].filter((input) => !SKIP_INPUT_IDS.has(input.id));

    for (const input of inputs) {
      const field = inputToBidField(input, group);
      if (!field || seen.has(field.key)) continue;
      seen.add(field.key);
      fields.push(field);
    }
  }

  const resumeField = collectResumeFileField(root);
  if (resumeField && !seen.has(resumeField.key)) {
    fields.push(resumeField);
  }

  return fields;
}

function collectResumeFileField(root: HTMLElement): BidFormField | null {
  const input = root.querySelector<HTMLInputElement>("#resumator-resume-value, input[name='resumator-resume-value'][type='file']");
  if (!input) return null;
  const group =
    (input.closest("#resumator-resume") as HTMLElement | null) ||
    (input.closest(".form-group") as HTMLElement | null) ||
    root;
  const label =
    cleanFieldLabel(
      group.querySelector<HTMLElement>("#resumator-resume-label, label.control-label")?.textContent ||
        "Resume"
    ) || "Resume";
  return {
    key: "applytojob-resume",
    label,
    type: "file",
    required: true,
    element: group,
    input,
    inputName: input.name || "resumator-resume-value",
  };
}

export async function collectApplytojobFormFieldsAsync(): Promise<BidFormField[]> {
  return collectApplytojobFormFields();
}

export function filterApplytojobScanFields(fields: BidFormField[]): BidFormField[] {
  // Required application questions only — skip Address / EEOC / recaptcha.
  return filterGptScanFields(fields)
    .filter((field) => field.required === true)
    .filter((field) => !isApplytojobOptionalEeocField(field))
    .filter((field) => !/recaptcha|human check/i.test(field.label));
}

export function applytojobShouldSendToGpt(field: { type: string }): boolean {
  return field.type !== "file";
}

function isApplytojobResumeFilled(): boolean {
  const input = document.querySelector<HTMLInputElement>(
    "#resumator-resume-value, input[name='resumator-resume-value'][type='file']"
  );
  if (input?.files && input.files.length > 0) return true;
  const uploaded = document.querySelector<HTMLInputElement>("#uploaded-file");
  if (uploaded?.value?.trim()) return true;
  const received = document.getElementById("resumator-two-stage-resume-toggle");
  if (received && !received.classList.contains("none") && isVisible(received)) return true;
  const paste = document.querySelector<HTMLTextAreaElement>("#resumator-resumetext-value");
  const pasteWrap = document.getElementById("resumator-resume-paste-wrapper");
  if (paste?.value?.trim() && pasteWrap && !pasteWrap.classList.contains("none")) return true;
  return false;
}

function isApplytojobResumeRequired(): boolean {
  const w = window as Window & { resumeRequired?: boolean };
  if (w.resumeRequired === true) return true;
  const label = document.querySelector("#resumator-resume-label, #resumator-resume .asterisk");
  if (label?.closest("#resumator-resume")?.querySelector(".asterisk")) return true;
  return !!document.getElementById("resumator-resume-value");
}

async function ensureResumeUploadVisible(): Promise<void> {
  const switchUpload = document.getElementById("resumator-resume-switch-upload");
  const pasteWrap = document.getElementById("resumator-resume-paste-wrapper");
  if (switchUpload && pasteWrap && !pasteWrap.classList.contains("none")) {
    clickElement(switchUpload);
    await sleep(400);
  }

  const options = document.getElementById("resumator-resume-options");
  const chooseUpload = document.getElementById("resumator-choose-upload");
  if (chooseUpload && options && !options.classList.contains("none")) {
    clickElement(chooseUpload);
    await sleep(500);
  } else if (chooseUpload && !document.getElementById("resumator-resume-value")) {
    clickElement(chooseUpload);
    await sleep(500);
  }

  const wrapper = document.getElementById("resumator-resume-upload-wrapper");
  if (wrapper?.classList.contains("none")) {
    wrapper.classList.remove("none");
  }
}

function assignFileToInput(input: HTMLInputElement, file: File): boolean {
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(
    new InputEvent("input", { bubbles: true, cancelable: true, composed: true })
  );
  input.dispatchEvent(new Event("change", { bubbles: true, cancelable: true }));
  input.dispatchEvent(new Event("blur", { bubbles: true }));
  return (input.files?.length ?? 0) > 0;
}

async function uploadResume(pdfBytes: ArrayBuffer): Promise<boolean> {
  await ensureResumeUploadVisible();
  const input = document.querySelector<HTMLInputElement>(
    "#resumator-resume-value, input[name='resumator-resume-value'][type='file']"
  );
  if (!input) return false;
  if (input.files && input.files.length > 0) return true;

  input.scrollIntoView({ block: "center", behavior: "instant" });
  input.focus({ preventScroll: true });
  const file = new File([pdfBytes], "resume.pdf", { type: "application/pdf" });
  if (!assignFileToInput(input, file)) return false;
  await sleep(400);
  const live = document.querySelector<HTMLInputElement>(
    "#resumator-resume-value, input[name='resumator-resume-value'][type='file']"
  );
  return !!(live?.files && live.files.length > 0);
}

async function ensureApplytojobResumeUploaded(pdfBytes?: ArrayBuffer | null): Promise<boolean> {
  if (isApplytojobResumeFilled()) return true;
  if (!pdfBytes || pdfBytes.byteLength === 0) return false;
  return uploadResume(pdfBytes);
}

/** Scroll to the Resumator form on the job page. */
export async function prepareApplytojobApplyPage(): Promise<{
  ok: boolean;
  steps: number;
  error?: string;
}> {
  await sleep(1200);

  if (isApplytojobFormReady()) {
    applytojobFormRoot()?.scrollIntoView({ block: "start", behavior: "instant" });
    await ensureResumeUploadVisible();
    return { ok: true, steps: 0 };
  }

  const applyLink = [...document.querySelectorAll<HTMLElement>("a, button")].find((el) =>
    /\bapply\b/i.test((el.textContent || "").trim())
  );
  if (applyLink && isVisible(applyLink)) {
    clickElement(applyLink);
    await sleep(2000);
  }

  if (isApplytojobFormReady()) {
    applytojobFormRoot()?.scrollIntoView({ block: "start", behavior: "instant" });
    await ensureResumeUploadVisible();
    return { ok: true, steps: applyLink ? 1 : 0 };
  }

  return {
    ok: false,
    steps: applyLink ? 1 : 0,
    error: "Could not find ApplyToJob application form on this page.",
  };
}

function answerForField(field: BidFormField, answers: Record<string, string>): string {
  const variants = [
    field.key,
    normalizeQuestionKey(field.label),
    field.label.toLowerCase(),
  ];
  for (const key of variants) {
    if (key && answers[key]) return answers[key];
  }
  return (
    Object.entries(answers).find(
      ([k]) => normalizeQuestionKey(k) === normalizeQuestionKey(field.label)
    )?.[1] || ""
  );
}

async function fillSelect(
  select: HTMLSelectElement,
  value: string,
  label: string,
  options?: string[]
): Promise<void> {
  const target = value.trim();
  if (!target) return;

  const mapped = options?.length
    ? mapFreeformAnswerToChoiceOptions(label, target, options) || target
    : target;

  const norm = normalizeText(mapped);
  const match =
    [...select.options].find((opt) => normalizeText(opt.textContent || "") === norm) ||
    [...select.options].find((opt) => opt.value === mapped) ||
    [...select.options].find((opt) => normalizeText(opt.value) === norm);

  if (!match || /^no answer|^0$|^resumator_no_selection$/i.test(match.value)) return;
  select.value = match.value;
  select.dispatchEvent(new Event("input", { bubbles: true }));
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await sleep(100);
}

async function fillField(
  field: BidFormField,
  value: string,
  pdfBytes?: ArrayBuffer | null
): Promise<boolean> {
  if (field.type === "file") {
    if (!pdfBytes) return false;
    return uploadResume(pdfBytes);
  }

  if (!value.trim()) {
    if (!(field.type === "checkbox" && isApplytojobAcknowledgmentCheckbox(field))) {
      return false;
    }
  }

  if (field.type === "checkbox" && (field.groupInputs?.length || field.choiceMode === "multi" || field.choiceMode === "single")) {
    return fillQuestionnaireCheckboxes(field, value);
  }

  if (field.type === "radio" && (field.groupInputs?.length || field.choiceMode === "single")) {
    return fillQuestionnaireRadios(field, value);
  }

  if (field.type === "select" && field.input instanceof HTMLSelectElement) {
    await fillSelect(field.input, value, field.label, field.options);
    return true;
  }

  if (field.input instanceof HTMLInputElement || field.input instanceof HTMLTextAreaElement) {
    if (field.input.type === "checkbox" || field.input.type === "radio" || field.input.type === "hidden") {
      return false;
    }
    setInputValue(field.input, value);
    return true;
  }

  return false;
}

export function getApplytojobRecaptchaToken(): string {
  const el = document.querySelector<HTMLTextAreaElement>(
    '#resumator-recaptcha #g-recaptcha-response, #g-recaptcha-response, textarea[name="g-recaptcha-response"]'
  );
  return el?.value?.trim() || "";
}

export function isApplytojobRecaptchaSolved(): boolean {
  return getApplytojobRecaptchaToken().length > 20;
}

export function isApplytojobRecaptchaVisible(): boolean {
  const widget = document.querySelector<HTMLElement>("#resumator-recaptcha, .g-recaptcha");
  if (!widget || widget.classList.contains("none")) return false;
  return isVisible(widget);
}

function findApplytojobRecaptchaIframe(): HTMLIFrameElement | null {
  return (
    document.querySelector<HTMLIFrameElement>(
      '#resumator-recaptcha iframe[title="reCAPTCHA"]'
    ) ||
    document.querySelector<HTMLIFrameElement>(
      '#resumator-recaptcha iframe[src*="recaptcha/api2/anchor"]'
    ) ||
    document.querySelector<HTMLIFrameElement>('.g-recaptcha iframe[title="reCAPTCHA"]') ||
    document.querySelector<HTMLIFrameElement>('iframe[src*="recaptcha/api2/anchor"]')
  );
}

function findApplytojobRecaptchaChallengeIframe(): HTMLIFrameElement | null {
  for (const iframe of document.querySelectorAll<HTMLIFrameElement>(
    'iframe[src*="recaptcha/api2/bframe"]'
  )) {
    const style = window.getComputedStyle(iframe);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const rect = iframe.getBoundingClientRect();
    if (rect.width > 100 && rect.height > 100) return iframe;
  }
  return null;
}

/** Image challenge open (#rc-imageselect inside bframe) — click on checkbox worked. */
export function isApplytojobRecaptchaChallengeVisible(): boolean {
  return !!findApplytojobRecaptchaChallengeIframe();
}

async function waitForApplytojobRecaptchaIframe(timeoutMs = 15_000): Promise<HTMLIFrameElement | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const iframe = findApplytojobRecaptchaIframe();
    if (iframe) {
      const rect = iframe.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return iframe;
    }
    await sleep(300);
  }
  return findApplytojobRecaptchaIframe();
}

function dispatchMouseClickAt(clientX: number, clientY: number): void {
  const target = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
  if (!target) return;
  const eventInit: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    view: window,
    clientX,
    clientY,
    button: 0,
    buttons: 1,
  };
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"] as const) {
    target.dispatchEvent(new MouseEvent(type, eventInit));
  }
  target.click();
}

async function clickRecaptchaAnchorViaBackground(): Promise<boolean> {
  try {
    const resp = (await chrome.runtime.sendMessage({ action: "clickRecaptchaAnchor" })) as {
      ok?: boolean;
    };
    return resp?.ok === true;
  } catch {
    return false;
  }
}

/** Click #recaptcha-anchor inside the anchor iframe ("I'm not a robot"). */
export async function clickApplytojobRecaptchaCheckbox(): Promise<void> {
  const container = document.querySelector<HTMLElement>("#resumator-recaptcha");
  container?.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(200);

  if (await clickRecaptchaAnchorViaBackground()) return;

  const iframe = findApplytojobRecaptchaIframe();
  if (iframe) {
    const rect = iframe.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      dispatchMouseClickAt(rect.left + 28, rect.top + rect.height / 2);
    }
  }
}

async function waitForRecaptchaClickToRegister(timeoutMs: number): Promise<"solved" | "challenge" | "pending"> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isApplytojobRecaptchaSolved()) return "solved";
    if (isApplytojobRecaptchaChallengeVisible()) return "challenge";
    await sleep(250);
  }
  if (isApplytojobRecaptchaSolved()) return "solved";
  if (isApplytojobRecaptchaChallengeVisible()) return "challenge";
  return "pending";
}

/**
 * 1. Click "I'm not a robot" checkbox
 * 2. If image challenge opens (bframe), wait for solver — do not click again
 * 3. When #g-recaptcha-response has a token (green checkmark state), return true
 */
export async function waitForApplytojobRecaptcha(timeoutMs = 180_000): Promise<boolean> {
  if (isApplytojobRecaptchaSolved()) return true;

  if (!(await waitForApplytojobRecaptchaIframe())) return false;

  await clickApplytojobRecaptchaCheckbox();
  let status = await waitForRecaptchaClickToRegister(8_000);

  if (status === "pending") {
    await clickApplytojobRecaptchaCheckbox();
    status = await waitForRecaptchaClickToRegister(6_000);
  }

  if (status === "solved" || isApplytojobRecaptchaSolved()) return true;

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isApplytojobRecaptchaSolved()) return true;
    // Challenge visible or solver running — poll only, never re-click the checkbox.
    await sleep(500);
  }

  return isApplytojobRecaptchaSolved();
}

export function isApplytojobApplicationSubmitted(): boolean {
  const href = (typeof location !== "undefined" ? location.href : "").toLowerCase();
  if (/thank|success|confirm|submitted|\/applied\b|application-received/i.test(href)) {
    return true;
  }

  const body = (document.body.innerText || "").replace(/\s+/g, " ");
  if (/\b(thank you|thanks)\b[^.!?]{0,80}\b(apply|applying|application)\b/i.test(body)) {
    return true;
  }
  if (/\byour application has been (submitted|received|sent)\b/i.test(body)) return true;
  if (/\b(we have|we've) (received|got) your application\b/i.test(body)) return true;
  if (/\bapplication (complete|successful|confirmed|received)\b/i.test(body)) return true;
  if (/\bthanks for (your )?interest\b/i.test(body) && /\bapplication\b/i.test(body)) return true;

  const root = applytojobFormRoot();
  const firstNameGone = !document.querySelector("#resumator-firstname-value");
  if (firstNameGone && /thank|submitted|received your application/i.test(body)) {
    return true;
  }
  if (root && !root.querySelector("#resumator-firstname-value") && /thank/i.test(body)) {
    return true;
  }
  // Form replaced by success panel (JazzHR often removes #resumator-submit-resume).
  if (
    firstNameGone &&
    !document.querySelector("#resumator-submit-resume") &&
    /success|complete|submitted|received/i.test(body)
  ) {
    return true;
  }
  return false;
}

export async function waitForApplytojobSubmitConfirmation(timeoutMs = 20_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isApplytojobApplicationSubmitted()) return true;
    await sleep(350);
  }
  return isApplytojobApplicationSubmitted();
}

async function submitApplytojobApplication(autoSubmit?: boolean): Promise<{
  submitted: boolean;
  captchaRequired?: boolean;
  submitClicked?: boolean;
}> {
  if (!autoSubmit) return { submitted: false };

  const hasCaptcha = isApplytojobRecaptchaVisible();
  if (hasCaptcha) {
    const solved = await waitForApplytojobRecaptcha();
    if (!solved) {
      return { submitted: false, captchaRequired: true, submitClicked: false };
    }
    await sleep(600);
  }

  const submit = document.querySelector<HTMLElement>("#resumator-submit-resume");
  if (!submit) return { submitted: false };

  if (hasCaptcha && !isApplytojobRecaptchaSolved()) {
    return { submitted: false, captchaRequired: true, submitClicked: false };
  }

  clickElement(submit);
  await sleep(1500);

  const confirmed = await waitForApplytojobSubmitConfirmation(20_000);
  if (confirmed) return { submitted: true, submitClicked: true };

  if (hasCaptcha && !isApplytojobRecaptchaSolved()) {
    return { submitted: false, captchaRequired: true, submitClicked: true };
  }

  return { submitted: isApplytojobApplicationSubmitted(), submitClicked: true };
}

export async function fillApplytojobBidForm(params: {
  profileInfo: BidJobProfileInfo;
  answers: Record<string, string>;
  pdfBytes?: ArrayBuffer | null;
  autoSubmit?: boolean;
  skipNavigate?: boolean;
  fillMode?: "all" | "profile" | "answers";
  scanFields?: Array<{
    key: string;
    label: string;
    type?: string;
    required?: boolean;
    options?: string[];
    choiceMode?: "single" | "multi" | "dropdown";
    resolvedAnswer?: string;
  }>;
}): Promise<BidFillResult> {
  const { answers, pdfBytes, autoSubmit, skipNavigate, fillMode = "all", scanFields } =
    params;
  void params.profileInfo;

  if (!skipNavigate) {
    const prep = await prepareApplytojobApplyPage();
    if (!prep.ok) {
      return {
        ok: false,
        platform: "applytojob",
        filledCount: 0,
        unanswered: [],
        submitted: false,
        error: prep.error || "Could not reach ApplyToJob application form",
      };
    }
  } else {
    await sleep(800);
    await ensureResumeUploadVisible();
  }

  if (!isApplytojobFormReady()) {
    return {
      ok: false,
      platform: "applytojob",
      filledCount: 0,
      unanswered: [],
      submitted: false,
      error: "ApplyToJob application form not found",
    };
  }

  const fields = collectApplytojobFormFields();
  if (scanFields?.length && fillMode === "answers") {
    const byKey = new Map(scanFields.map((f) => [f.key, f]));
    for (const field of fields) {
      const snap = byKey.get(field.key);
      if (snap?.options?.length) field.options = snap.options;
      if (snap?.choiceMode) field.choiceMode = snap.choiceMode;
      if (snap?.type === "checkbox" || snap?.type === "radio") field.type = snap.type;
    }
  }

  let filledCount = 0;
  const unanswered: BidFillResult["unanswered"] = [];
  const unansweredSeen = new Set<string>();
  const shouldFillProfile = fillMode === "all" || fillMode === "profile";
  const shouldFillAnswers = fillMode === "all" || fillMode === "answers";

  if (pdfBytes && (shouldFillProfile || shouldFillAnswers)) {
    if (await ensureApplytojobResumeUploaded(pdfBytes)) filledCount++;
  }

  for (const field of fields) {
    if (field.type === "file") {
      if (pdfBytes && (await ensureApplytojobResumeUploaded(pdfBytes))) filledCount++;
      continue;
    }

    // Required-only answers pass — never fill optional Address / EEOC.
    if (shouldFillAnswers && field.required !== true) continue;
    if (isApplytojobOptionalEeocField(field)) continue;

    if (field.key === "applytojob-address") {
      if (!shouldFillAnswers) continue;
      const value = answerForField(field, answers);
      if (!value.trim()) {
        if (field.required && !unansweredSeen.has(field.key)) {
          unansweredSeen.add(field.key);
          unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
        }
        continue;
      }
      if (await fillApplytojobAddress(value)) filledCount++;
      continue;
    }

    if (!shouldFillAnswers) continue;

    const value = answerForField(field, answers);
    if (!value.trim() && !(isApplytojobAcknowledgmentCheckbox(field) && field.required)) {
      if (field.required && !unansweredSeen.has(field.key)) {
        unansweredSeen.add(field.key);
        unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
      }
      continue;
    }

    if (await fillField(field, value || field.options?.[0] || "Yes")) filledCount++;
  }

  if (pdfBytes && (await ensureApplytojobResumeUploaded(pdfBytes))) filledCount++;

  if (isApplytojobResumeRequired() && !isApplytojobResumeFilled()) {
    if (!unansweredSeen.has("applytojob-resume")) {
      unansweredSeen.add("applytojob-resume");
      unanswered.push({
        label: "Resume",
        key: "applytojob-resume",
        suggestedCategory: "other",
      });
    }
  }

  if (fillMode === "profile") {
    return {
      ok: true,
      platform: "applytojob",
      filledCount,
      unanswered: [],
      submitted: false,
    };
  }

  const submitResult = await submitApplytojobApplication(
    autoSubmit === true && !unanswered.some((u) => u.key === "applytojob-resume")
  );

  return {
    ok: true,
    platform: "applytojob",
    filledCount,
    unanswered,
    submitted: submitResult.submitted,
    submitClicked: submitResult.submitClicked === true,
    captchaRequired: submitResult.captchaRequired === true,
  };
}
