import { AUTOCOMPLETE_OPTIONS_SETTLE_MS, type BidFillResult, type BidFormField } from "../../shared/types";
import type { BidJobProfileInfo } from "../../shared/api";
import { mapFreeformAnswerToChoiceOptions } from "../../../answer-bank-classify";
import {
  findCustomSelectControl,
  isCustomSelectFilled,
  readCustomSelectOptions,
  setCustomSelectValue,
} from "../../shared/custom-select";
import { prepareBidPage } from "../../shared/navigate";
import { findBidSubmitButton, maybeAutoSubmitBidApplication } from "../../shared/submit";
import {
  findAnswerByLabelVariants,
  findAnswerForInputName,
  findAnswerInParsedObject,
  findAnswerInParsedObjectById,
  isExactMatchOnlyLabel,
  findVisaSponsorshipAnswer,
  isVisaSponsorshipQuestionLabel,
  isWorkAuthorizationWithoutSponsorshipLabel,
  normalizeLabelForLookup,
  normalizeQuestionKey,
  questionLabelForMatch,
  questionLabelsMatchForFuzzy,
  isStableFieldId,
} from "../../../chatgpt-parse";

import { filterGptScanFields, GPT_ONLY_BID_STRATEGY } from "../../shared/gpt-policy";
import { normalizeEmail, normalizeLinkedInUrl } from "../../../linkedin-url";
import {
  COVER_LETTER_DOCX_FILENAME,
  COVER_LETTER_DOCX_MIME,
  isCoverLetterFileFieldLabel,
} from "../../../cover-letter-docx";

export type LeverQuestionGroup = {
  question: string;
  inputName: string;
  type: "text" | "textarea" | "radio" | "checkbox" | "select" | "file";
  uniqids: Array<{ id: string; option?: string }>;
};

/** Lever bid policy — GPT for all non-file fields. */
export const LEVER_BID_STRATEGY = GPT_ONLY_BID_STRATEGY;

export function leverShouldSendToGpt(field: { type: string }): boolean {
  return field.type !== "file";
}

export function filterLeverScanFields(fields: BidFormField[]): BidFormField[] {
  return filterGptScanFields(fields);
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

function leverInputNameFromElement(
  input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null | undefined
): string | undefined {
  if (!input) return undefined;
  const name = input.name?.trim();
  return name || undefined;
}

/** Stable input `name` from scan metadata or field key (`lever-cards[...][field0]`). */
export function leverInputNameFromField(field: {
  key: string;
  inputName?: string;
  input?: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
}): string | null {
  if (field.inputName?.trim()) return field.inputName.trim();
  const fromInput = leverInputNameFromElement(field.input);
  if (fromInput) return fromInput;
  if (field.key.startsWith("lever-")) {
    const rest = field.key.slice(5);
    if (rest && !/^\d+-/.test(rest)) return rest;
  }
  return null;
}

export function leverAnswerStorageKeys(field: {
  key: string;
  inputName?: string;
  input?: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
}): string[] {
  const keys = new Set<string>([field.key]);
  const bare = field.key.replace(/^lever-/, "");
  if (bare) keys.add(bare);
  const name = leverInputNameFromField(field);
  if (name) {
    keys.add(name);
    keys.add(`lever-${name}`);
  }
  return [...keys];
}

export function leverFieldHasStableInputName(field: {
  key: string;
  inputName?: string;
  input?: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
}): boolean {
  return Boolean(leverInputNameFromField(field));
}

function leverNamedElements(name: string): HTMLElement[] {
  return Array.from(document.getElementsByName(name));
}

function resolveLeverFieldInput(
  field: BidFormField
): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null {
  const name = leverInputNameFromField(field);
  if (name) {
    for (const el of leverNamedElements(name)) {
      if (el instanceof HTMLInputElement && el.type !== "hidden") return el;
      if (el instanceof HTMLTextAreaElement) return el;
      if (el instanceof HTMLSelectElement) return el;
    }
  }
  if (field.input?.isConnected) return field.input;
  return null;
}

function resolveLeverRadioGroup(field: BidFormField): HTMLInputElement[] {
  const name = leverInputNameFromField(field);
  if (name) {
    const radios = leverNamedElements(name).filter(
      (el): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === "radio"
    );
    if (radios.length > 0) return radios;
  }
  return field.groupInputs?.filter((input) => input.isConnected) ?? [];
}

function resolveLeverCheckboxGroup(field: BidFormField): HTMLInputElement[] {
  const name = leverInputNameFromField(field);
  if (name) {
    const checkboxes = leverNamedElements(name).filter(
      (el): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === "checkbox"
    );
    if (checkboxes.length > 0) return checkboxes;
  }
  if (field.groupInputs?.length) {
    const live = field.groupInputs.filter((input) => input.isConnected);
    if (live.length > 0) return live;
  }
  return field.input instanceof HTMLInputElement && field.input.isConnected ? [field.input] : [];
}

/** Store answers under stable `cards[...][fieldN]` keys and label aliases. */
export function storeLeverFieldAnswer(
  answers: Record<string, string>,
  field: { key: string; label?: string; inputName?: string; maxLength?: number },
  value: string
): void {
  const trimmed = field.maxLength && field.maxLength > 0 ? value.trim().slice(0, field.maxLength) : value.trim();
  for (const key of leverAnswerStorageKeys(field)) {
    answers[key] = trimmed;
  }
  if (field.label?.trim()) {
    const matchLabel = questionLabelForMatch(field.label);
    answers[field.label.trim()] = trimmed;
    answers[field.label.toLowerCase()] = trimmed;
    answers[normalizeQuestionKey(field.label)] = trimmed;
    answers[normalizeQuestionKey(matchLabel)] = trimmed;
    answers[matchLabel.toLowerCase()] = trimmed;
  }
}

function leverFieldHasStoredAnswer(
  field: { key: string; inputName?: string },
  answers: Record<string, string>
): boolean {
  return leverAnswerStorageKeys(field).some((key) => answers[key]?.trim());
}

/** Copy GPT label-keyed answers onto every Lever card field by `inputName`. */
export function hydrateLeverCardAnswers(
  fields: Array<{ key: string; label: string; inputName?: string; maxLength?: number; type?: string }>,
  answers: Record<string, string>,
  options?: {
    gptQuestionLabels?: string[];
    cardTemplates?: Record<string, LeverCardTemplateField[]>;
    scanFields?: Array<{
      key: string;
      label: string;
      inputName?: string;
      resolvedAnswer?: string;
    }>;
  }
): void {
  const { gptQuestionLabels, scanFields, cardTemplates } = options ?? {};

  const templateMap = resolveLeverCardAnswersFromTemplates(answers, cardTemplates);
  for (const [inputName, value] of Object.entries(templateMap)) {
    if (!value.trim()) continue;
    storeLeverFieldAnswer(
      answers,
      { key: `lever-${inputName}`, inputName },
      value
    );
  }

  for (const sf of scanFields ?? []) {
    const resolved = sf.resolvedAnswer?.trim();
    if (!resolved) continue;
    storeLeverFieldAnswer(
      answers,
      { key: sf.key, label: sf.label, inputName: sf.inputName },
      resolved
    );
  }

  for (const field of fields) {
    if (!isLeverCardInputName(field.inputName)) continue;
    if (leverFieldHasStoredAnswer(field, answers)) continue;

    const fromInputName = findAnswerForInputName(answers, field.inputName);
    if (fromInputName) {
      storeLeverFieldAnswer(answers, field, fromInputName);
      continue;
    }

    const fromLabel = findAnswerByLabelVariants(answers, field.label);
    if (fromLabel) {
      storeLeverFieldAnswer(answers, field, fromLabel);
      continue;
    }

    if (isVisaSponsorshipQuestionLabel(field.label)) {
      const sponsorship = findVisaSponsorshipAnswer(answers);
      if (sponsorship) storeLeverFieldAnswer(answers, field, sponsorship);
    }
  }

  if (!gptQuestionLabels?.length) return;

  for (const field of fields) {
    if (!isLeverCardInputName(field.inputName)) continue;
    if (leverFieldHasStoredAnswer(field, answers)) continue;

    let idx =
      field.inputName != null
        ? gptQuestionLabels.findIndex((key) => key === field.inputName)
        : -1;
    if (idx < 0) {
      idx = gptQuestionLabels.findIndex(
        (label) =>
          normalizeQuestionKey(questionLabelForMatch(label)) ===
          normalizeQuestionKey(questionLabelForMatch(field.label))
      );
    }
    if (idx < 0 && isVisaSponsorshipQuestionLabel(field.label)) {
      idx = gptQuestionLabels.findIndex((label) => isVisaSponsorshipQuestionLabel(label));
    }
    if (idx < 0 && isWorkAuthorizationWithoutSponsorshipLabel(field.label)) {
      idx = gptQuestionLabels.findIndex((label) =>
        isWorkAuthorizationWithoutSponsorshipLabel(label)
      );
    }
    if (idx < 0) continue;

    const promptLabel = gptQuestionLabels[idx]!;
    const ans =
      findAnswerForInputName(answers, field.inputName) ||
      findAnswerForInputName(answers, promptLabel);
    if (ans) storeLeverFieldAnswer(answers, field, ans);
  }
}

/** Force map batch answers onto card fields by GPT pending order (index is authoritative). */
export function forceLeverAnswersFromPendingIndex(
  pending: Array<{ key: string; label: string; inputName?: string; maxLength?: number }>,
  batchAnswers: Record<string, string>,
  questionLabels: string[],
  answers: Record<string, string>
): void {
  for (let i = 0; i < pending.length; i++) {
    const field = pending[i];
    if (!isLeverCardInputName(field.inputName)) continue;
    if (leverFieldHasStoredAnswer(field, answers)) continue;

    const promptLabel = questionLabels[i] ?? field.inputName ?? field.label;
    const ans =
      findAnswerForInputName(batchAnswers, field.inputName) ||
      findAnswerForInputName(batchAnswers, promptLabel);
    if (ans) storeLeverFieldAnswer(answers, field, ans);
  }
}

function mapChoiceAnswer(
  label: string,
  value: string,
  options?: { fieldType?: string; choiceOptions?: string[] }
): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (
    (options?.fieldType === "radio" || options?.fieldType === "checkbox") &&
    options.choiceOptions?.length
  ) {
    return mapFreeformAnswerToChoiceOptions(label, trimmed, options.choiceOptions) || trimmed;
  }
  return trimmed;
}

export type LeverCardTemplateField = {
  label: string;
  type: string;
  options?: string[];
};

function isDomAvailable(): boolean {
  return typeof document !== "undefined";
}

/** Parse Lever `cards[uuid][baseTemplate]` hidden JSON — authoritative field order + labels. */
export function parseLeverCardBaseTemplates(): Map<string, LeverCardTemplateField[]> {
  const byCardId = new Map<string, LeverCardTemplateField[]>();
  if (!isDomAvailable()) return byCardId;
  document
    .querySelectorAll<HTMLInputElement>('input[type="hidden"][name$="[baseTemplate]"]')
    .forEach((input) => {
      const cardId = input.name.match(/^cards\[([^\]]+)\]/)?.[1];
      if (!cardId) return;
      try {
        const data = JSON.parse(input.value) as {
          fields?: Array<{
            text?: string;
            type?: string;
            options?: Array<{ text?: string }>;
          }>;
        };
        const fields =
          data.fields?.map((field) => ({
            label: (field.text || "").trim(),
            type: (field.type || "text").trim(),
            options: field.options
              ?.map((option) => option.text?.trim() || "")
              .filter(Boolean),
          })) ?? [];
        if (fields.length) byCardId.set(cardId, fields);
      } catch {
        // ignore malformed template JSON
      }
    });
  return byCardId;
}

export function exportLeverCardTemplatesFromDom(): Record<string, LeverCardTemplateField[]> {
  const out: Record<string, LeverCardTemplateField[]> = {};
  for (const [cardId, fields] of parseLeverCardBaseTemplates()) {
    out[cardId] = fields;
  }
  return out;
}

/** Prefer scan/BG templates; fall back to live DOM when on the apply page. */
export function resolveLeverCardTemplates(
  cardTemplates?: Record<string, LeverCardTemplateField[]>
): Record<string, LeverCardTemplateField[]> {
  const fromScan = cardTemplates ?? {};
  const scanCardCount = Object.keys(fromScan).length;
  if (scanCardCount > 0) return fromScan;
  if (!isDomAvailable()) return {};
  const fromDom = exportLeverCardTemplatesFromDom();
  return Object.keys(fromDom).length > 0 ? fromDom : fromScan;
}

export function pickRicherCardTemplates(
  primary?: Record<string, LeverCardTemplateField[]>,
  secondary?: Record<string, LeverCardTemplateField[]>
): Record<string, LeverCardTemplateField[]> {
  const a = primary ?? {};
  const b = secondary ?? {};
  const merged = { ...a, ...b };
  return Object.keys(merged).length > 0 ? merged : a;
}

export function leverCardInputName(cardId: string, fieldIndex: number): string {
  return `cards[${cardId}][field${fieldIndex}]`;
}

function templateFieldTypeToDom(
  type: string
): "text" | "textarea" | "radio" | "checkbox" | "file" {
  if (type === "multiple-choice") return "radio";
  if (type === "multiple-select") return "checkbox";
  if (type === "textarea") return "textarea";
  if (type === "file-upload") return "file";
  return "text";
}

/** Find a GPT/batch answer for a baseTemplate field label (exact + normalized). */
export function answerForTemplateFieldLabel(
  answers: Record<string, string>,
  templateLabel: string,
  options?: { fieldType?: string; choiceOptions?: string[] }
): string {
  const label = templateLabel.trim();
  if (!label) return "";

  const directKeys = [
    label,
    label.toLowerCase(),
    normalizeQuestionKey(label),
    normalizeQuestionKey(questionLabelForMatch(label)),
    questionLabelForMatch(label),
    questionLabelForMatch(label).toLowerCase(),
  ];
  for (const key of directKeys) {
    const value = answers[key]?.trim();
    if (value) return mapChoiceAnswer(label, value, options);
  }

  const fromVariants = findAnswerByLabelVariants(answers, label);
  if (fromVariants) return mapChoiceAnswer(label, fromVariants, options);

  const want = normalizeLabelForLookup(questionLabelForMatch(label));
  for (const [key, value] of Object.entries(answers)) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    const keyNorm = normalizeLabelForLookup(questionLabelForMatch(key));
    if (keyNorm === want) return mapChoiceAnswer(label, trimmed, options);
    if (isVisaSponsorshipQuestionLabel(label) && isVisaSponsorshipQuestionLabel(key)) {
      return mapChoiceAnswer(label, trimmed, options);
    }
    if (
      isWorkAuthorizationWithoutSponsorshipLabel(label) &&
      isWorkAuthorizationWithoutSponsorshipLabel(key)
    ) {
      return mapChoiceAnswer(label, trimmed, options);
    }
  }

  if (isVisaSponsorshipQuestionLabel(label)) {
    const sponsorship = findVisaSponsorshipAnswer(answers);
    if (sponsorship) return mapChoiceAnswer(label, sponsorship, options);
  }

  if (/attend\w* end date/i.test(label)) {
    for (const [key, value] of Object.entries(answers)) {
      const trimmed = value?.trim();
      if (!trimmed) continue;
      if (/attend\w* end date/i.test(key)) return mapChoiceAnswer(label, trimmed, options);
    }
  }

  return "";
}

/** Map GPT label answers onto every `cards[uuid][fieldN]` using baseTemplate metadata. */
export function resolveLeverCardAnswersFromTemplates(
  answers: Record<string, string>,
  templates?: Record<string, LeverCardTemplateField[]>
): Record<string, string> {
  const map: Record<string, string> = {};
  const source =
    templates ??
    (isDomAvailable() ? Object.fromEntries(parseLeverCardBaseTemplates()) : {});

  for (const [cardId, fields] of Object.entries(source)) {
    fields.forEach((field, index) => {
      const inputName = leverCardInputName(cardId, index);
      const domType = templateFieldTypeToDom(field.type);
      const choiceOptions =
        domType === "radio" || domType === "checkbox"
          ? field.options?.length
            ? field.options
            : leverChoiceOptionsForName(inputName)
          : undefined;

      const value =
        findAnswerForInputName(answers, inputName) ||
        answerForTemplateFieldLabel(answers, field.label, {
          fieldType: domType,
          choiceOptions,
        });
      if (value) map[inputName] = value;
    });
  }

  return map;
}

function profileFallbackForTemplateLabel(
  templateLabel: string,
  profile?: BidJobProfileInfo | null,
  profileRecord?: Record<string, unknown> | null
): string {
  const key = normalizeText(templateLabel);
  if (key === "street") return streetFromProfileRecord(profileRecord);
  if (!profile?.location?.trim()) return "";
  const parts = parseProfileLocationParts(profile.location);
  if (key === "city") return parts.city;
  if (key === "state") return parts.state;
  if (key === "zip code" || key === "zip") return parts.zip;
  if (key === "country") {
    if (parts.country) return parts.country;
    if (parts.city && parts.state) return "United States";
  }
  return "";
}

/**
 * Authoritative Lever card mapping: baseTemplate labels + raw GPT JSON + pending index.
 * Writes results into `answers` under `cards[uuid][fieldN]` keys.
 */
export function applyLeverTemplateCardAnswers(params: {
  answers: Record<string, string>;
  batchAnswers: Record<string, string>;
  cardTemplates?: Record<string, LeverCardTemplateField[]>;
  pending?: Array<{ key: string; label: string; inputName?: string }>;
  questionLabels?: string[];
  parsedBatch?: unknown;
  profileInfo?: BidJobProfileInfo | null;
  profileRecord?: Record<string, unknown> | null;
}): Record<string, string> {
  const {
    answers,
    batchAnswers,
    cardTemplates,
    pending,
    questionLabels,
    parsedBatch,
    profileInfo,
    profileRecord,
  } = params;
  if (!cardTemplates || !Object.keys(cardTemplates).length) return {};

  const merged = { ...batchAnswers, ...answers };
  const map = resolveLeverCardAnswersFromTemplates(merged, cardTemplates);

  for (const [cardId, fields] of Object.entries(cardTemplates)) {
    fields.forEach((field, index) => {
      const inputName = leverCardInputName(cardId, index);
      if (map[inputName]?.trim()) return;

      const direct =
        findAnswerForInputName(merged, inputName) || merged[inputName]?.trim();
      if (direct) {
        map[inputName] = direct;
        return;
      }

      const fromRaw = parsedBatch
        ? findAnswerInParsedObjectById(parsedBatch, inputName) ||
          findAnswerInParsedObject(parsedBatch, field.label)
        : undefined;
      if (fromRaw?.trim()) {
        map[inputName] = fromRaw.trim();
        return;
      }

      if (pending?.length && questionLabels?.length) {
        const pendingIndex = pending.findIndex((p) => p.inputName === inputName);
        if (pendingIndex >= 0) {
          const answerKey = questionLabels[pendingIndex]!;
          const ans =
            findAnswerForInputName(batchAnswers, inputName) ||
            findAnswerForInputName(merged, inputName) ||
            findAnswerForInputName(batchAnswers, answerKey) ||
            findAnswerForInputName(merged, answerKey);
          if (ans) {
            map[inputName] = ans;
            return;
          }
        }
      }

      const profileFallback = profileFallbackForTemplateLabel(
        field.label,
        profileInfo,
        profileRecord
      );
      if (profileFallback) map[inputName] = profileFallback;
    });
  }

  for (const [inputName, value] of Object.entries(map)) {
    if (!value.trim()) continue;
    storeLeverFieldAnswer(answers, { key: `lever-${inputName}`, inputName }, value);
  }

  return map;
}

/** Resolve an answer for a Lever `cards[uuid][fieldN]` input name. */
export function findAnswerForLeverCardInputName(
  answers: Record<string, string>,
  inputName: string,
  label: string,
  options?: { fieldType?: string; choiceOptions?: string[] }
): string {
  const field = { key: `lever-${inputName}`, inputName, label };
  for (const key of leverAnswerStorageKeys(field)) {
    const value = answers[key]?.trim();
    if (value) return mapChoiceAnswer(label, value, options);
  }

  const fromLabel = findAnswerByLabelVariants(answers, label);
  if (fromLabel) return mapChoiceAnswer(label, fromLabel, options);

  if (isVisaSponsorshipQuestionLabel(label)) {
    const sponsorship = findVisaSponsorshipAnswer(answers);
    if (sponsorship) return mapChoiceAnswer(label, sponsorship, options);
  }

  const cardMatch = inputName.match(/^cards\[([^\]]+)\]\[field(\d+)\]$/);
  if (cardMatch) {
    if (isDomAvailable()) {
      const templates = Object.fromEntries(parseLeverCardBaseTemplates());
      const templateLabel = templates[cardMatch[1]!]?.[Number(cardMatch[2])]?.label;
      if (templateLabel) {
        const fromTemplate = answerForTemplateFieldLabel(answers, templateLabel, options);
        if (fromTemplate) return fromTemplate;
      }
    }

    const needle = `cards[${cardMatch[1]}][field${cardMatch[2]}]`;
    for (const [key, value] of Object.entries(answers)) {
      const trimmed = value?.trim();
      if (!trimmed) continue;
      if (key === needle || key === `lever-${needle}` || key.includes(needle)) {
        return mapChoiceAnswer(label, trimmed, options);
      }
    }
  }

  for (const [key, value] of Object.entries(answers)) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    if (key === inputName || key === `lever-${inputName}`) {
      return mapChoiceAnswer(label, trimmed, options);
    }
    if (isVisaSponsorshipQuestionLabel(label) && isVisaSponsorshipQuestionLabel(key)) {
      return mapChoiceAnswer(label, trimmed, options);
    }
  }

  return "";
}

/** Build `inputName` → answer for every scanned Lever field (cards + header fields). */
export function buildLeverCardAnswerMap(
  fields: Array<{
    key: string;
    label: string;
    inputName?: string;
    type?: string;
    options?: string[];
  }>,
  answers: Record<string, string>,
  options?: {
    gptQuestionLabels?: string[];
    cardTemplates?: Record<string, LeverCardTemplateField[]>;
    scanFields?: Array<{
      key: string;
      label: string;
      inputName?: string;
      resolvedAnswer?: string;
      type?: string;
      options?: string[];
    }>;
  }
): Record<string, string> {
  const map: Record<string, string> = {};
  const mergedFields = [...fields];
  for (const sf of options?.scanFields ?? []) {
    if (!sf.inputName || mergedFields.some((f) => f.inputName === sf.inputName)) continue;
    mergedFields.push({
      key: sf.key,
      label: sf.label,
      inputName: sf.inputName,
      type: sf.type,
      options: sf.options,
    });
  }

  for (const field of mergedFields) {
    const inputName = leverInputNameFromField(field);
    if (!inputName) continue;
    const fromAnswers = findAnswerForInputName(answers, inputName);
    if (fromAnswers) map[inputName] = fromAnswers;
  }

  for (const sf of options?.scanFields ?? []) {
    if (!sf.inputName) continue;
    const resolved =
      sf.resolvedAnswer?.trim() || findAnswerForInputName(answers, sf.inputName);
    if (resolved) map[sf.inputName] = resolved;
  }

  for (const [key, value] of Object.entries(answers)) {
    const trimmed = value?.trim();
    if (!trimmed || !isStableFieldId(key) || map[key]) continue;
    map[key] = trimmed;
  }

  return map;
}

function leverChoiceOptionsForName(name: string): string[] {
  if (!isDomAvailable()) return [];
  return Array.from(document.getElementsByName(name))
    .filter((el): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === "radio")
    .map((input) => leverOptionLabelForInput(input))
    .filter(Boolean);
}

/** Find the question `li` / block that contains an input with this `name`. */
export function findLeverQuestionBlockByInputName(inputName: string): HTMLElement | null {
  if (!isDomAvailable() || !inputName.trim()) return null;
  const first = document.getElementsByName(inputName.trim())[0];
  if (!first) return null;
  return (
    (first.closest("li.application-question") as HTMLElement | null) ||
    (first.closest(".application-question") as HTMLElement | null)
  );
}

/** Scan each Lever question block into `{ question, uniqids, inputName }` for GPT + fill. */
export function collectLeverQuestionGroupsFromDom(): LeverQuestionGroup[] {
  const byInputName = new Map<string, LeverQuestionGroup>();
  if (!isDomAvailable()) return [];

  document.querySelectorAll<HTMLElement>(".application-question").forEach((block, index) => {
    if (block.classList.contains("awli-application-row")) return;

    const question = cleanFieldLabel(leverQuestionLabelFromBlock(block) || `Question ${index + 1}`);

    const radios = Array.from(block.querySelectorAll<HTMLInputElement>('input[type="radio"]')).filter(
      (r) => r.name
    );
    if (radios.length > 0) {
      const inputName = radios[0]!.name;
      if (byInputName.has(inputName)) return;
      byInputName.set(inputName, {
        question,
        inputName,
        type: "radio",
        uniqids: radios.map((radio) => ({
          id: radio.name,
          option: radio.value || leverOptionLabelForInput(radio),
        })),
      });
      return;
    }

    const checkboxes = Array.from(
      block.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    ).filter((c) => c.name);
    if (checkboxes.length > 0) {
      const inputName = checkboxes[0]!.name;
      if (byInputName.has(inputName)) return;
      byInputName.set(inputName, {
        question,
        inputName,
        type: "checkbox",
        uniqids: checkboxes.map((cb) => ({
          id: cb.name,
          option: cb.value || leverOptionLabelForInput(cb),
        })),
      });
      return;
    }

    const select = block.querySelector<HTMLSelectElement>("select[name]");
    if (select?.name) {
      if (byInputName.has(select.name)) return;
      byInputName.set(select.name, {
        question,
        inputName: select.name,
        type: "select",
        uniqids: [{ id: select.name }],
      });
      return;
    }

    const textInputs = Array.from(
      block.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        'input[type="text"], input[type="email"], input[type="tel"], input.card-field-input, input[name], textarea.card-field-input, textarea'
      )
    ).filter((el) => {
      if (!el.name || el.name.endsWith("[baseTemplate]")) return false;
      if (el instanceof HTMLInputElement) {
        const t = el.type;
        if (t === "hidden" || t === "file" || t === "radio" || t === "checkbox") return false;
      }
      return true;
    });

    const primary = textInputs.find((el) => el.name) ?? textInputs[0];
    if (!primary?.name) return;
    if (byInputName.has(primary.name)) return;

    byInputName.set(primary.name, {
      question,
      inputName: primary.name,
      type: primary instanceof HTMLTextAreaElement ? "textarea" : "text",
      uniqids: [{ id: primary.name }],
    });
  });

  return Array.from(byInputName.values());
}

export function exportLeverQuestionGroupsFromDom(): LeverQuestionGroup[] {
  return collectLeverQuestionGroupsFromDom();
}

/** Fill one question block found via `uniqids[0].id` / input `name`. */
export function fillLeverQuestionBlock(
  block: HTMLElement,
  inputName: string,
  answer: string,
  group?: Pick<LeverQuestionGroup, "type" | "uniqids">
): boolean {
  const value = answer.trim();
  if (!value) return false;

  const radios = Array.from(block.querySelectorAll<HTMLInputElement>('input[type="radio"]')).filter(
    (r) => r.name === inputName
  );
  if (radios.length > 0) {
    const opts =
      group?.uniqids?.map((u) => u.option).filter((o): o is string => Boolean(o)) ??
      radios.map((r) => leverOptionLabelForInput(r));
    const mapped = mapFreeformAnswerToChoiceOptions("", value, opts) || value;
    return setLeverRadioFromAnswer(radios, mapped);
  }

  const checkboxes = Array.from(
    block.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
  ).filter((c) => c.name === inputName);
  if (checkboxes.length === 1) {
    const opts =
      group?.uniqids?.map((u) => u.option).filter((o): o is string => Boolean(o)) ?? [value];
    return setLeverCheckboxFromAnswer(checkboxes[0]!, value, opts);
  }
  if (checkboxes.length > 1) {
    return setLeverCheckboxGroupFromAnswer(checkboxes, value);
  }

  const select = block.querySelector<HTMLSelectElement>(`select`);
  if (select?.name === inputName && setNativeSelectValue(select, value)) {
    return true;
  }

  const textEls = Array.from(block.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")).filter(
    (el) => {
      if (el.name !== inputName) return false;
      if (el instanceof HTMLInputElement) {
        const t = el.type;
        if (t === "hidden" || t === "file" || t === "radio" || t === "checkbox") return false;
      }
      return true;
    }
  );
  const target = textEls[0];
  if (!target) return false;
  if (target.value.trim()) return true;
  setLeverInputValue(target, value);
  leverLog("question block fill text", { inputName, value: value.slice(0, 80) });
  return true;
}

/**
 * Primary Lever fill: for each answer, find the `li.application-question` containing
 * `uniqids[0].id` and fill inside that block only.
 */
export function fillLeverAnswersByQuestionBlocks(
  answers: Record<string, string>,
  groups?: LeverQuestionGroup[]
): number {
  if (!isDomAvailable()) return 0;

  const questionGroups = groups ?? collectLeverQuestionGroupsFromDom();
  let filled = 0;
  const done = new Set<string>();

  for (const group of questionGroups) {
    const primaryId = group.uniqids[0]?.id || group.inputName;
    if (!primaryId || done.has(primaryId)) continue;

    const answer = findAnswerForInputName(answers, primaryId);
    if (!answer) continue;

    const block = findLeverQuestionBlockByInputName(primaryId);
    if (!block) {
      leverLog("question block not found for id", { primaryId, question: group.question.slice(0, 60) });
      continue;
    }

    if (fillLeverQuestionBlock(block, primaryId, answer, group)) {
      filled++;
      done.add(primaryId);
      leverLog("question block filled", {
        primaryId,
        answer: answer.slice(0, 60),
        type: group.type,
      });
    }
  }

  for (const [id, raw] of Object.entries(answers)) {
    const answer = raw?.trim();
    if (!answer || done.has(id) || !isStableFieldId(id)) continue;
    const block = findLeverQuestionBlockByInputName(id);
    if (!block) continue;
    if (fillLeverQuestionBlock(block, id, answer)) {
      filled++;
      done.add(id);
    }
  }

  return filled;
}

/** Fill every Lever field by finding its question `li` via input `name` (uniqids[0].id). */
export function fillLeverCardFieldsFromAnswers(
  answers: Record<string, string>,
  cardAnswers?: Record<string, string>,
  _cardTemplates?: Record<string, LeverCardTemplateField[]>
): number {
  if (!isDomAvailable()) return 0;
  const merged = { ...answers, ...cardAnswers };
  const groups = collectLeverQuestionGroupsFromDom();
  return fillLeverAnswersByQuestionBlocks(merged, groups);
}

/** Optional Lever header fields — never autofill (Lever may parse resume into these). */
export function isLeverOptionalProfileField(field: {
  label: string;
  inputName?: string;
  input?: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
}): boolean {
  const name = field.inputName || "";
  if (name === "org") return true;
  if (name === "location") return true;
  if (field.input instanceof HTMLInputElement && isLeverLocationInputElement(field.input)) {
    return true;
  }
  const key = normalizeText(field.label);
  if (key === "current company") return true;
  if (isLeverCurrentLocationLabel(field.label)) return true;
  if (name.startsWith("urls[")) return true;
  return false;
}

export function isLeverCardInputName(inputName?: string | null): boolean {
  return Boolean(inputName?.startsWith("cards["));
}

export function pendingIndexForLeverField<
  T extends { key: string; label: string; inputName?: string }
>(field: T, pending: T[]): number {
  const byKey = pending.findIndex((p) => p.key === field.key);
  if (byKey >= 0) return byKey;
  if (field.inputName) {
    const byName = pending.findIndex((p) => p.inputName === field.inputName);
    if (byName >= 0) return byName;
  }
  return pending.findIndex(
    (p) => normalizeQuestionKey(p.label) === normalizeQuestionKey(field.label)
  );
}

/** Copy GPT/batch label answers onto every Lever `cards[...]` field key. */
export function backfillLeverCardAnswersFromLabels(
  fields: Array<{ key: string; label: string; inputName?: string; maxLength?: number }>,
  sources: Record<string, string>[],
  answers: Record<string, string>
): void {
  for (const field of fields) {
    if (!isLeverCardInputName(field.inputName)) continue;
    if (answers[field.key]?.trim()) continue;

    let found = "";
    for (const source of sources) {
      const fromInputName = findAnswerForInputName(source, field.inputName)?.trim();
      if (fromInputName) {
        found = fromInputName;
        break;
      }
    }

    if (found) storeLeverFieldAnswer(answers, field, found);
  }
}

/** Copy GPT batch answers onto every Lever `cards[...]` field by stable input name. */
export function mapLeverBatchAnswersToNamedFields(params: {
  fields: Array<{ key: string; label: string; inputName?: string; maxLength?: number }>;
  pending: Array<{ key: string; label: string; inputName?: string; maxLength?: number }>;
  batchAnswers: Record<string, string>;
  answers: Record<string, string>;
  questionLabels: string[];
  promptLabelFor: (field: { label: string; key: string }, index: number) => string;
}): void {
  const { fields, pending, batchAnswers, answers, questionLabels } = params;
  for (const field of fields) {
    if (!isLeverCardInputName(field.inputName)) continue;

    if (leverFieldHasStoredAnswer(field, answers)) {
      continue;
    }

    const pendingIndex = pendingIndexForLeverField(field, pending);
    const ans =
      findAnswerForInputName(batchAnswers, field.inputName) ||
      findAnswerForInputName(answers, field.inputName) ||
      (pendingIndex >= 0
        ? findAnswerForInputName(batchAnswers, questionLabels[pendingIndex]) ||
          findAnswerForInputName(answers, questionLabels[pendingIndex])
        : undefined);
    if (ans) storeLeverFieldAnswer(answers, field, ans);
  }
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

function normalizeLeverCompareText(value: string): string {
  return normalizeText(value)
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .replace(/[\u201C\u201D\u2033]/g, '"');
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

/**
 * Score how well a Lever radio/checkbox option matches a GPT answer.
 * Higher is better. Exact label/value beats substring; pure Yes/No answers never
 * substring-match into longer options (e.g. "no" inside "I do not live...").
 */
export function leverOptionMatchScore(input: HTMLInputElement, answer: string): number {
  const target = normalizeLeverCompareText(answer);
  if (!target) return 0;
  const label = normalizeLeverCompareText(leverOptionLabelForInput(input));
  const value = normalizeLeverCompareText(input.value);
  if (!label && !value) return 0;

  if (label === target || value === target) {
    return 1000 + Math.max(label.length, value.length);
  }

  const isNoOption = label === "no" || label === "n0" || value === "no" || value === "n0";
  const isYesOption = label === "yes" || value === "yes";
  const answerIsNo =
    target === "no" || target === "n0" || /^(no|n0)([\s.,!]|$)/i.test(answer.trim());
  const answerIsYes = target === "yes" || /^yes([\s.,!]|$)/i.test(answer.trim());

  // Yes/No answers must only select Yes/No options — never first-option substring hits.
  if (answerIsNo || answerIsYes) {
    if (answerIsNo && isNoOption) return 900;
    if (answerIsYes && isYesOption) return 900;
    return 0;
  }

  // Substring only with a meaningful needle length (avoids "" / "or" / "no"-in-"not").
  const MIN_SUB = 4;
  if (label.length >= MIN_SUB && target.includes(label)) return 100 + label.length;
  if (value.length >= MIN_SUB && target.includes(value)) return 100 + value.length;
  if (target.length >= MIN_SUB && label.includes(target)) return 50 + target.length;
  if (target.length >= MIN_SUB && value.includes(target)) return 50 + target.length;

  return 0;
}

/** True when a Lever radio/checkbox option matches a GPT answer (handles typos like "N0" for No). */
export function leverOptionMatchesAnswer(input: HTMLInputElement, answer: string): boolean {
  return leverOptionMatchScore(input, answer) > 0;
}

function leverRadioGroupMatchesAnswer(groupInputs: HTMLInputElement[], answer: string): boolean {
  const checked = groupInputs.find((radio) => radio.checked);
  if (!checked) return false;
  return leverOptionMatchScore(checked, answer) > 0;
}

/** Fill a Lever radio group by stable input name — scopes to the question `li` block. */
export function fillLeverRadioInQuestionBlock(inputName: string, answer: string): boolean {
  if (!isDomAvailable() || !inputName.trim() || !answer.trim()) return false;
  const block = findLeverQuestionBlockByInputName(inputName);
  if (!block) return false;
  return fillLeverQuestionBlock(block, inputName.trim(), answer);
}

export function setLeverRadioFromAnswer(
  groupInputs: HTMLInputElement[],
  answer: string
): boolean {
  if (!groupInputs.length || !answer.trim()) return false;

  let best: { input: HTMLInputElement; score: number } | null = null;
  for (const input of groupInputs) {
    const score = leverOptionMatchScore(input, answer);
    if (score <= 0) continue;
    if (!best || score > best.score) best = { input, score };
  }
  if (!best) return false;

  const chosen = best.input;
  chosen.scrollIntoView({ block: "nearest" });

  const applyChecked = (): void => {
    for (const input of groupInputs) {
      input.checked = input === chosen;
    }
    chosen.focus();
    chosen.dispatchEvent(new Event("input", { bubbles: true }));
    chosen.dispatchEvent(new Event("change", { bubbles: true }));
  };

  applyChecked();

  // Click the input (not the wrapping label). Label clicks on some Lever skins
  // re-activate the first radio in the group and ignore the option we just set.
  try {
    chosen.click();
  } catch {
    /* ignore */
  }

  if (!chosen.checked || groupInputs.some((radio) => radio.checked && radio !== chosen)) {
    applyChecked();
  }

  return chosen.checked;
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
        inputName: leverInputNameFromElement(radios[0]),
        options: radios.map((input) => leverOptionLabelForInput(input)),
        groupInputs: radios,
        choiceMode: "single",
      });
      return;
    }

    const checkboxes = Array.from(
      block.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    );
    if (checkboxes.length === 1) {
      const cb = checkboxes[0];
      const optLabel = leverOptionLabelForInput(cb);
      fields.push({
        key: leverFieldKey(cb, label, index),
        label,
        type: "checkbox",
        required: isLeverQuestionRequired(block, cb),
        element: block,
        input: cb,
        inputName: leverInputNameFromElement(cb),
        options: [optLabel || "Yes"],
        groupInputs: [cb],
        choiceMode: "single",
      });
      return;
    }
    if (checkboxes.length > 1) {
      const named = checkboxes.filter((cb) => cb.name);
      const group = named.length > 1 ? named : checkboxes;
      fields.push({
        key: leverFieldKey(group[0], label, index, group[0].name || undefined),
        label,
        type: "checkbox",
        required: isLeverQuestionRequired(block, group[0]),
        element: block,
        input: group[0],
        inputName: leverInputNameFromElement(group[0]),
        options: group.map((input) => leverOptionLabelForInput(input)),
        groupInputs: group,
        choiceMode: "multi",
      });
      return;
    }

    const nativeSelect = block.querySelector<HTMLSelectElement>("select");
    if (nativeSelect) {
      fields.push({
        key: leverFieldKey(nativeSelect, label, index),
        label,
        type: "select",
        required: isLeverQuestionRequired(block, nativeSelect),
        element: block,
        input: nativeSelect,
        inputName: leverInputNameFromElement(nativeSelect),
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
      inputName: leverInputNameFromElement(input),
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
      inputName: name,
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
      inputName: leverInputNameFromElement(el),
    });
  }
  return fields;
}

export function findLeverSubmitButton(): HTMLButtonElement | HTMLInputElement | null {
  const btn = findBidSubmitButton("lever");
  return btn instanceof HTMLButtonElement || btn instanceof HTMLInputElement ? btn : null;
}

export function isHcaptchaBlockingSubmit(): boolean {
  const resp = document.querySelector<HTMLInputElement>(
    '#hcaptchaResponseInput, input[name="h-captcha-response"]'
  );
  const token = resp?.value?.trim();
  if (token && token.length > 20) return false;
  const widget = document.querySelector<HTMLElement>("#h-captcha, .h-captcha");
  if (widget) {
    const style = getComputedStyle(widget);
    if (style.display !== "none" && style.visibility !== "hidden") {
      const rect = widget.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return true;
    }
  }
  for (const iframe of document.querySelectorAll<HTMLIFrameElement>(
    'iframe[src*="hcaptcha.com"]'
  )) {
    const rect = iframe.getBoundingClientRect();
    if (rect.width > 10 && rect.height > 10) return true;
  }
  return false;
}

export function isLeverApplicationPage(): boolean {
  return /jobs\.lever\.co/i.test(location.href) && /\/apply/i.test(location.pathname);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function leverLog(...args: unknown[]): void {
  console.log("[HereX Lever]", ...args);
}

function leverPersonalInfoCardId(inputName?: string | null): string | null {
  const m = inputName?.match(/^cards\[([^\]]+)\]/);
  return m?.[1] ?? null;
}

function isLeverPersonalInfoAddressField(field: BidFormField): boolean {
  return (
    isLeverAddressComponentLabel(field.label) &&
    isLeverCardInputName(field.inputName) &&
    leverPersonalInfoCardId(field.inputName) !== null
  );
}

function debugLeverAnswerLookup(
  field: BidFormField,
  answers: Record<string, string>
): {
  value: string;
  storageKeys: string[];
  storageHits: Array<{ key: string; value: string }>;
  labelKeys: string[];
  labelHits: Array<{ key: string; value: string }>;
} {
  const storageKeys = leverAnswerStorageKeys(field);
  const storageHits: Array<{ key: string; value: string }> = [];
  for (const key of storageKeys) {
    const v = answers[key]?.trim();
    if (v) storageHits.push({ key, value: v.slice(0, 80) });
  }

  const labelKeys = leverExactLabelAnswerKeys(field);
  const labelHits: Array<{ key: string; value: string }> = [];
  for (const key of labelKeys) {
    const v = answers[key]?.trim();
    if (v) labelHits.push({ key, value: v.slice(0, 80) });
  }

  const value = leverAnswerForField(field, answers);
  return { value, storageKeys, storageHits, labelKeys, labelHits };
}

function leverExactLabelAnswerKeys(field: BidFormField): string[] {
  const core = questionLabelForMatch(field.label);
  return [
    field.label.trim(),
    core,
    normalizeQuestionKey(core),
    normalizeQuestionKey(field.label),
    field.label.toLowerCase(),
    core.toLowerCase(),
  ].filter(Boolean);
}

const LEVER_PERSONAL_INFO_CARD_ID = "2ff575bd-e7c8-4226-b10c-3ee208d63806";

function parseProfileLocationParts(location: string): {
  city: string;
  state: string;
  zip: string;
  country: string;
} {
  const trimmed = location.trim();
  if (!trimmed) return { city: "", state: "", zip: "", country: "" };
  const parts = trimmed.split(",").map((p) => p.trim()).filter(Boolean);
  const zipMatch = trimmed.match(/\b(\d{5}(?:-\d{4})?)\b/);
  const city = parts[0] || "";
  const state = (parts[1] || "").replace(/\d+/g, "").trim();
  const country =
    parts.length >= 3 ? parts.slice(2).join(", ") : /united states/i.test(trimmed) ? "United States" : "";
  return {
    city,
    state,
    zip: zipMatch?.[1] || "",
    country,
  };
}

function profileFallbackForPersonalInfoField(
  field: BidFormField,
  profile: BidJobProfileInfo,
  profileRecord?: Record<string, unknown> | null
): string {
  const cardId = leverPersonalInfoCardId(field.inputName);
  if (cardId !== LEVER_PERSONAL_INFO_CARD_ID) return "";
  const parts = parseProfileLocationParts(profile.location);
  const key = normalizeText(field.label);
  if (key === "city") return parts.city;
  if (key === "state") return parts.state;
  if (key === "zip code" || key === "zip") return parts.zip;
  if (key === "country") {
    if (parts.country) return parts.country;
    if (parts.city && parts.state) return "United States";
    return "";
  }
  if (key === "street") return streetFromProfileRecord(profileRecord);
  return "";
}

function streetFromProfileRecord(profile: Record<string, unknown> | null | undefined): string {
  if (!profile) return "";
  const direct =
    (typeof profile.street === "string" && profile.street.trim()) ||
    (typeof profile.address === "string" && profile.address.trim()) ||
    "";
  if (direct) return direct;
  const addr = profile.address;
  if (addr && typeof addr === "object" && !Array.isArray(addr)) {
    const street = (addr as Record<string, unknown>).street;
    if (typeof street === "string" && street.trim()) return street.trim();
    const line1 = (addr as Record<string, unknown>).line1;
    if (typeof line1 === "string" && line1.trim()) return line1.trim();
  }
  return "";
}

function leverAnswerForField(field: BidFormField, answers: Record<string, string>): string {
  const fromInputName = findAnswerForInputName(answers, field.inputName);
  if (fromInputName) return fromInputName;

  for (const key of leverAnswerStorageKeys(field)) {
    const value = answers[key]?.trim();
    if (value) return value;
  }

  for (const key of leverExactLabelAnswerKeys(field)) {
    const value = answers[key]?.trim();
    if (value) return value;
  }

  if (isLeverAddressComponentLabel(field.label)) {
    const fromVariants = findAnswerByLabelVariants(answers, field.label);
    if (fromVariants) return fromVariants;
  }

  const coreLabel = questionLabelForMatch(field.label);
  const normalizedKey = normalizeQuestionKey(coreLabel);
  const structuredLocation = isLeverStructuredLocationLabel(field.label);
  const addressComponent = isLeverAddressComponentLabel(field.label);
  const allowFuzzy = !structuredLocation && !addressComponent && !isExactMatchOnlyLabel(field.label);

  for (const [k, v] of Object.entries(answers)) {
    if (!v?.trim()) continue;
    const kn = normalizeQuestionKey(questionLabelForMatch(k));
    if (structuredLocation && isLeverCurrentLocationLabel(k)) continue;
    if (kn === normalizedKey) return v;
    if (allowFuzzy && questionLabelsMatchForFuzzy(kn, normalizedKey)) return v;
  }

  if (isVisaSponsorshipQuestionLabel(field.label)) {
    const sponsorship = findVisaSponsorshipAnswer(answers);
    if (sponsorship) return sponsorship;
    for (const [k, v] of Object.entries(answers)) {
      if (!v?.trim()) continue;
      if (!isVisaSponsorshipQuestionLabel(k)) continue;
      return v;
    }
  }

  if (addressComponent && normalizedKey === "street") {
    for (const alias of ["address", "address line 1", "address line1", "street address"]) {
      const v = answers[alias] ?? answers[normalizeQuestionKey(alias)];
      if (v?.trim()) return v.trim();
    }
  }

  return "";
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
  if (key.includes("email")) return normalizeEmail(profile.email);
  if (key.includes("phone")) return profile.phone;
  if (key.includes("linkedin")) return normalizeLinkedInUrl(profile.linkedin);
  if (isLeverStructuredLocationLabel(label)) return null;
  if (isLeverCurrentLocationLabel(label)) return null;
  if (key.includes("where will you reside") && key.includes("city")) return profile.location;
  return null;
}

function isLeverLocationUrlLabel(label: string): boolean {
  const key = normalizeText(label);
  return key.includes("location") && key.includes("url");
}

/** Employment/education/reference location text fields — not the candidate's current location autocomplete. */
export function isLeverStructuredLocationLabel(label: string): boolean {
  const key = normalizeText(label);
  if (isLeverLocationUrlLabel(label)) return false;
  return (
    /employer location/i.test(key) ||
    /location of institution/i.test(key) ||
    (key.includes("employer") && key.includes("location")) ||
    (key.includes("institution") && key.includes("location")) ||
    (key.includes("employment") && key.includes("location") && !key.includes("current"))
  );
}

/** Contact/address card fields — must not fuzzy-match longer questions (e.g. "City" vs institution location). */
export function isLeverAddressComponentLabel(label: string): boolean {
  const key = normalizeText(label);
  return /^(street|city|state|zip code|zip|country|county|postal code)$/.test(key);
}

export function isLeverCurrentLocationLabel(label: string): boolean {
  const key = normalizeText(label);
  if (isLeverLocationUrlLabel(label)) return false;
  if (isLeverStructuredLocationLabel(label)) return false;
  if (/relocation|relocate|willing to relocate/i.test(key)) return false;
  return (
    key === "current location" ||
    key.startsWith("current location") ||
    key.includes("where are you located") ||
    key === "location"
  );
}

/** Stable GPT JSON key for a Lever field — prefer HTML `name` attribute. */
export function leverGptKeyForField(field: {
  key: string;
  label: string;
  inputName?: string;
}): string {
  const name = leverInputNameFromField(field);
  return name || field.label;
}

/** Disambiguate duplicate Lever labels (e.g. five "Employer Location" fields) for GPT prompts. */
export function leverPromptLabelForField(
  field: { label: string; key: string },
  allFields: Array<{ label: string; key: string }>
): string {
  const norm = normalizeQuestionKey(field.label);
  const siblings = allFields.filter((f) => normalizeQuestionKey(f.label) === norm);
  if (siblings.length <= 1) return field.label;

  const idx = siblings.findIndex((f) => f.key === field.key);
  const fromKey =
    field.key.match(/\[(\d+)\]/)?.[1] ||
    field.key.match(/(?:employment|employer)[^\d]*(\d+)/i)?.[1];
  const n = fromKey ?? String(idx + 1);

  if (/employer location/i.test(field.label)) {
    return `${field.label} (employer ${n})`;
  }
  if (/location of institution/i.test(field.label)) {
    return `${field.label} (entry ${n})`;
  }
  return `${field.label} (#${n})`;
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
  if (isLeverStructuredLocationLabel(field.label)) return false;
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
    if (options.length > 0) {
      await sleep(AUTOCOMPLETE_OPTIONS_SETTLE_MS);
      return options;
    }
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

function isLeverAcknowledgmentOption(label: string): boolean {
  return /have read|i agree|i acknowledge|i accept|i understand/i.test(normalizeText(label));
}

function setLeverCheckboxFromAnswer(
  input: HTMLInputElement,
  answer: string,
  options?: string[]
): boolean {
  const target = normalizeText(answer);
  if (!target) return false;
  if (options?.length === 1) {
    const opt = normalizeText(options[0]);
    const wantChecked =
      target === opt ||
      target.includes(opt) ||
      opt.includes(target) ||
      /yes|true|agree|accept|checked|select|have read|read this|acknowledge/i.test(target);
    if (wantChecked && !input.checked) {
      input.click();
      return true;
    }
    if (wantChecked && input.checked) return true;
    if (/no|false|decline|not/i.test(target) && input.checked) {
      input.click();
      return true;
    }
    if (/no|false|decline|not/i.test(target) && !input.checked) return true;
    return false;
  }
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
  const wantChecked = /yes|true|agree|accept|checked|select|have read|read this|acknowledge/i.test(
    target
  );
  const wantUnchecked = /no|false|decline|not/i.test(target);
  if (wantChecked && !input.checked) {
    input.click();
    return true;
  }
  if (wantChecked && input.checked) return true;
  if (wantUnchecked && input.checked) {
    input.click();
    return true;
  }
  if (wantUnchecked && !input.checked) return true;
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
  if (input instanceof HTMLInputElement && input.type === "email" && input.hasAttribute("pattern")) {
    input.removeAttribute("pattern");
  }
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

async function uploadLeverBytes(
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

function isLeverResumeFileField(field: BidFormField): boolean {
  if (field.type !== "file") return false;
  const name = (field.inputName || field.input?.name || field.key || "").toLowerCase();
  if (/resume|cv/.test(name)) return true;
  return /resume|cv\b/i.test(field.label) && !isCoverLetterFileFieldLabel(field.label);
}

function isLeverCoverLetterField(field: BidFormField): boolean {
  if (field.type !== "file") return false;
  if (isLeverResumeFileField(field)) return false;
  const name = (field.inputName || field.input?.name || field.key || "").toLowerCase();
  if (/cover.?letter|coverletter|motivation/.test(name)) return true;
  return isCoverLetterFileFieldLabel(field.label);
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

/** Re-check fill state from live DOM (stale `field.input` refs can lie after later fill passes). */
function isLeverFieldFilledLive(field: BidFormField): boolean {
  if (field.type === "radio") {
    return resolveLeverRadioGroup(field).some((r) => r.checked);
  }
  if (field.type === "checkbox") {
    const boxes = resolveLeverCheckboxGroup(field);
    if (boxes.length > 1 && field.choiceMode === "multi") {
      return boxes.some((c) => c.checked);
    }
    return boxes[0]?.checked ?? false;
  }
  const live = resolveLeverFieldInput(field);
  if (!live) return isLeverFieldFilled(field);
  if (field.customSelect && field.element) {
    return isCustomSelectFilled(field.element);
  }
  if (live instanceof HTMLSelectElement) {
    return isLeverFieldFilled({ ...field, input: live });
  }
  if (live instanceof HTMLInputElement || live instanceof HTMLTextAreaElement) {
    return isLeverFieldFilled({ ...field, input: live });
  }
  return isLeverFieldFilled(field);
}

function reconcileLeverUnanswered(
  fields: BidFormField[],
  unanswered: BidFillResult["unanswered"],
  unansweredKeys: Set<string>
): void {
  for (let i = unanswered.length - 1; i >= 0; i--) {
    const entry = unanswered[i]!;
    const field = fields.find((f) => f.key === entry.key);
    if (!field || !isLeverFieldFilledLive(field)) continue;
    unanswered.splice(i, 1);
    unansweredKeys.delete(entry.key);
  }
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

/** Lever-only scan + fill — all Lever auto-apply logic lives in this file. */
export async function fillLeverBidForm(params: {
  profileInfo: BidJobProfileInfo;
  answers: Record<string, string>;
  pdfBytes?: ArrayBuffer | null;
  pdfFilename?: string | null;
  coverLetterDocxBytes?: ArrayBuffer | null;
  autoSubmit?: boolean;
  skipNavigate?: boolean;
  fillMode?: "all" | "profile" | "answers";
  profileRecord?: Record<string, unknown> | null;
  scanFields?: Array<{
    key: string;
    label: string;
    type?: string;
    required?: boolean;
    inputName?: string;
    resolvedAnswer?: string;
    options?: string[];
  }>;
  gptQuestionLabels?: string[];
  leverCardAnswers?: Record<string, string>;
  cardTemplates?: Record<string, LeverCardTemplateField[]>;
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
    profileRecord = null,
    scanFields,
    gptQuestionLabels,
    leverCardAnswers,
    cardTemplates,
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

  const resolvedByKey = new Map<string, string>();
  const resolvedByInputName = new Map<string, string>();
  const resolvedByLabel = new Map<string, string>();
  for (const sf of scanFields ?? []) {
    const resolved = sf.resolvedAnswer?.trim();
    if (!resolved) continue;
    resolvedByKey.set(sf.key, resolved);
    if (sf.inputName) {
      resolvedByInputName.set(sf.inputName, resolved);
      resolvedByInputName.set(`lever-${sf.inputName}`, resolved);
    }
    resolvedByLabel.set(normalizeQuestionKey(sf.label), resolved);
  }

  const personalCardFields = fields.filter(
    (f) => isLeverCardInputName(f.inputName) && isLeverAddressComponentLabel(f.label)
  );

  if (fillMode === "answers" || fillMode === "all") {
    const templates = resolveLeverCardTemplates(cardTemplates);
    const templateMap = resolveLeverCardAnswersFromTemplates(answers, templates);
    for (const [inputName, value] of Object.entries(templateMap)) {
      if (!value.trim()) continue;
      storeLeverFieldAnswer(answers, { key: `lever-${inputName}`, inputName }, value);
    }
    if (leverCardAnswers) {
      for (const [name, value] of Object.entries(leverCardAnswers)) {
        if (!value.trim()) continue;
        storeLeverFieldAnswer(answers, { key: `lever-${name}`, inputName: name }, value);
      }
    }
    hydrateLeverCardAnswers(fields, answers, {
      gptQuestionLabels,
      scanFields,
      cardTemplates: templates,
    });
    backfillLeverCardAnswersFromLabels(fields, [answers], answers);

    const earlyCardFilled = fillLeverAnswersByQuestionBlocks(
      { ...answers, ...leverCardAnswers },
      collectLeverQuestionGroupsFromDom()
    );
    if (earlyCardFilled > 0) {
      leverLog("question block fill early", { earlyCardFilled });
    }

    let radioBackfill = 0;
    for (const field of fields) {
      if (field.type !== "radio" || !field.inputName) continue;
      const ans =
        leverCardAnswers?.[field.inputName]?.trim() ||
        leverAnswerForField(field, answers);
      if (!ans) continue;
      const radios = resolveLeverRadioGroup(field);
      // Re-apply when empty OR when a prior pass left the wrong (often first) option checked.
      if (leverRadioGroupMatchesAnswer(radios, ans)) continue;
      if (fillLeverRadioInQuestionBlock(field.inputName, ans)) radioBackfill++;
    }
    if (radioBackfill > 0) {
      leverLog("radio backfill pass (early)", { radioBackfill });
    }
  }

  const templatesForLog = resolveLeverCardTemplates(cardTemplates);
  const templateMapForLog = resolveLeverCardAnswersFromTemplates(answers, templatesForLog);
  const LEVER_PERSONAL_CARD = "2ff575bd-e7c8-4226-b10c-3ee208d63806";
  const LEVER_GENERAL_CARD = "2651cb46-966d-4965-9485-9356468fae9b";
  const LEVER_EDUCATION_CARD = "568d9ff2-76d4-42a1-9b30-5786deca7798";
  leverLog("fillBidForm start", {
    fillMode,
    answerKeyCount: Object.keys(answers).length,
    templateCardCount: Object.keys(templatesForLog).length,
    templateMappedCount: Object.keys(templateMapForLog).length,
    templateStreet:
      templateMapForLog[leverCardInputName(LEVER_PERSONAL_CARD, 2)]?.slice(0, 80) || "",
    templateSponsorship:
      templateMapForLog[leverCardInputName(LEVER_GENERAL_CARD, 4)]?.slice(0, 40) || "",
    templateAttendanceEnd:
      templateMapForLog[leverCardInputName(LEVER_EDUCATION_CARD, 5)]?.slice(0, 40) || "",
    answersStreet: answers["Street"]?.slice(0, 80) || answers["street"]?.slice(0, 80) || "",
    scannedFieldCount: fields.length,
    personalAddressFieldCount: personalCardFields.length,
    personalAddressScan: personalCardFields.map((f) => ({
      label: f.label,
      key: f.key,
      inputName: f.inputName,
    })),
    answerKeysForPersonalLabels: ["street", "city", "state", "zip code", "country", "zip"].map(
      (label) => ({
        label,
        value: answers[label]?.slice(0, 80) || answers[normalizeQuestionKey(label)]?.slice(0, 80) || "",
      })
    ),
    answerKeysMatchingCards: Object.entries(answers)
      .filter(([k]) => k.includes("2ff575bd") || /cards\[.*\]\[field[2-6]\]/i.test(k))
      .slice(0, 12)
      .map(([k, v]) => ({ key: k.slice(0, 90), value: v.slice(0, 80) })),
    allCardFieldAnswers: Object.entries(answers)
      .filter(([k]) => k.startsWith("lever-cards[") || k.startsWith("cards["))
      .slice(0, 20)
      .map(([k, v]) => ({ key: k.slice(0, 90), value: v.slice(0, 80) })),
  });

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
    if (
      (fillMode === "answers" || fillMode === "all") &&
      isLeverOptionalProfileField(field)
    ) {
      continue;
    }

    let fromAnswers = leverAnswerForField(field, answers);
    const scanResolved =
      (field.inputName && resolvedByInputName.get(field.inputName)) ||
      resolvedByKey.get(field.key) ||
      resolvedByLabel.get(normalizeQuestionKey(field.label)) ||
      "";
    const profileVal = profileValueForLabel(field.label, profileInfo);
    let value =
      (field.inputName && leverCardAnswers?.[field.inputName]?.trim()) ||
      scanResolved ||
      fromAnswers ||
      profileVal ||
      "";
    if (
      !value &&
      isLeverCardInputName(field.inputName) &&
      leverPersonalInfoCardId(field.inputName) === LEVER_PERSONAL_INFO_CARD_ID &&
      isLeverAddressComponentLabel(field.label)
    ) {
      value = profileFallbackForPersonalInfoField(field, profileInfo, profileRecord);
    }
    if (
      isLeverCardInputName(field.inputName) &&
      isLeverAddressComponentLabel(field.label) &&
      fromAnswers
    ) {
      value = fromAnswers;
    }
    if (
      !value &&
      field.required &&
      field.type === "checkbox" &&
      field.options?.length === 1 &&
      isLeverAcknowledgmentOption(field.options[0])
    ) {
      value = field.options[0];
    }

    if (fillMode === "profile") {
      if (
        field.type === "file" &&
        isLeverResumeFileField(field) &&
        pdfBytes &&
        pdfFilename &&
        field.input instanceof HTMLInputElement
      ) {
        await uploadLeverResume(field.input, pdfBytes);
        filledCount++;
      }
      continue;
    }

    if (fillMode === "answers" || fillMode === "all") {
      if (field.type === "file") {
        if (
          isLeverCoverLetterField(field) &&
          coverLetterDocxBytes &&
          field.input instanceof HTMLInputElement
        ) {
          if (!field.input.files?.length) {
            await uploadLeverBytes(
              field.input,
              coverLetterDocxBytes,
              COVER_LETTER_DOCX_FILENAME,
              COVER_LETTER_DOCX_MIME
            );
            await sleep(500);
          }
          if (field.input.files?.length) filledCount++;
          else if (field.required) pushLeverUnanswered(unanswered, field, unansweredKeys);
        }
        continue;
      }
      if (!field.required) continue;
    } else {
      continue;
    }

    if (field.type === "radio" && field.groupInputs?.length) {
      const radios = resolveLeverRadioGroup(field);
      if (value && field.options?.length) {
        const mapped = mapFreeformAnswerToChoiceOptions(field.label, value, field.options);
        if (mapped) value = mapped;
      }
      if (!value && field.required) {
        const lookup = debugLeverAnswerLookup(field, answers);
        leverLog("fill radio unresolved", {
          label: field.label.slice(0, 100),
          inputName: field.inputName,
          scanResolved: scanResolved?.slice(0, 40) || "",
          lookup,
        });
      }
      const filledRadio =
        (field.inputName && value && fillLeverRadioInQuestionBlock(field.inputName, value)) ||
        (value && radios.length && setLeverRadioFromAnswer(radios, value));
      if (filledRadio) {
        filledCount++;
      } else if (field.required || value) {
        pushLeverUnanswered(unanswered, field, unansweredKeys);
      }
      continue;
    }

    if (field.type === "checkbox" && field.input instanceof HTMLInputElement) {
      const checkboxes = resolveLeverCheckboxGroup(field);
      if (checkboxes.length > 1 && field.choiceMode === "multi") {
        if (value && setLeverCheckboxGroupFromAnswer(checkboxes, value)) {
          filledCount++;
        } else if (field.required || value) {
          pushLeverUnanswered(unanswered, field, unansweredKeys);
        }
      } else if (checkboxes[0] && value && setLeverCheckboxFromAnswer(checkboxes[0], value, field.options)) {
        filledCount++;
      } else if (field.required || value) {
        pushLeverUnanswered(unanswered, field, unansweredKeys);
      }
      continue;
    }

    if (field.type === "select" && field.input instanceof HTMLSelectElement && !field.customSelect) {
      const selectEl = resolveLeverFieldInput(field);
      if (selectEl instanceof HTMLSelectElement && value && setNativeSelectValue(selectEl, value, field.options)) {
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
      const debugPersonal =
        isLeverPersonalInfoAddressField(field) || isLeverAddressComponentLabel(field.label);
      if (debugPersonal) {
        const lookup = debugLeverAnswerLookup(field, answers);
        leverLog("fill text/textarea", {
          label: field.label,
          key: field.key,
          inputName: field.inputName,
          type: field.type,
          fromAnswers,
          profileVal: profileVal?.slice(0, 80) || "",
          value: value?.slice(0, 80) || "",
          lookup,
        });
      }
      if (!value) {
        if (field.required) pushLeverUnanswered(unanswered, field, unansweredKeys);
        if (debugPersonal || field.required) {
          leverLog("fill SKIP empty value", {
            label: field.label,
            key: field.key,
            inputName: field.inputName,
            scanResolved: scanResolved?.slice(0, 40) || "",
            lookup: debugLeverAnswerLookup(field, answers),
          });
        }
        continue;
      }
      const liveInput = resolveLeverFieldInput(field);
      if (debugPersonal) {
        leverLog("fill DOM resolve", {
          label: field.label,
          inputName: field.inputName,
          liveInputFound: Boolean(liveInput),
          liveInputName: liveInput instanceof HTMLInputElement ? liveInput.name : null,
          liveInputValueBefore:
            liveInput instanceof HTMLInputElement || liveInput instanceof HTMLTextAreaElement
              ? liveInput.value
              : "",
          elementsByNameCount: field.inputName
            ? leverNamedElements(field.inputName).length
            : 0,
        });
      }
      if (liveInput instanceof HTMLInputElement && isLeverAsyncLocationField(field)) {
        const block = leverLocationBlock(field);
        if (block && (await fillLeverLocationField(block, liveInput, value))) {
          filledCount++;
        } else if (field.required || value) {
          pushLeverUnanswered(unanswered, field, unansweredKeys);
        }
        continue;
      }
      if (liveInput instanceof HTMLInputElement || liveInput instanceof HTMLTextAreaElement) {
        if (liveInput instanceof HTMLInputElement && isLeverLocationInputElement(liveInput)) {
          const block =
            leverLocationBlock(field) ||
            (liveInput.closest(".application-question") as HTMLElement | null);
          if (block && (await fillLeverLocationField(block, liveInput, value))) {
            filledCount++;
          } else if (field.required || value) {
            pushLeverUnanswered(unanswered, field, unansweredKeys);
          }
          continue;
        }
        setLeverInputValue(liveInput, value, field.maxLength);
        const filled = isLeverFieldFilled({ ...field, input: liveInput });
        if (debugPersonal) {
          leverLog("fill after setLeverInputValue", {
            label: field.label,
            intendedValue: value.slice(0, 80),
            inputValueAfter:
              liveInput instanceof HTMLInputElement || liveInput instanceof HTMLTextAreaElement
                ? liveInput.value.slice(0, 80)
                : "",
            filled,
          });
        }
        if (filled) {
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
      if (isLeverFieldFilledLive(field)) continue;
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

  if (fillMode === "answers" || fillMode === "all") {
    const blockFilled = fillLeverAnswersByQuestionBlocks(
      { ...answers, ...leverCardAnswers },
      collectLeverQuestionGroupsFromDom()
    );
    if (blockFilled > 0) {
      filledCount += blockFilled;
      leverLog("question block fill done", { blockFilled });
    }

    let radioBackfill = 0;
    for (const field of fields) {
      if (field.type !== "radio" || !field.inputName) continue;
      const ans =
        leverCardAnswers?.[field.inputName]?.trim() ||
        leverAnswerForField(field, answers);
      if (!ans) continue;
      const radios = resolveLeverRadioGroup(field);
      if (leverRadioGroupMatchesAnswer(radios, ans)) continue;
      if (fillLeverRadioInQuestionBlock(field.inputName, ans)) {
        radioBackfill++;
        removeLeverUnanswered(unanswered, field, unansweredKeys);
      }
    }
    if (radioBackfill > 0) {
      filledCount += radioBackfill;
      leverLog("radio backfill pass", { radioBackfill });
    }

    reconcileLeverUnanswered(fields, unanswered, unansweredKeys);
    if (unanswered.length > 0) {
      leverLog("unanswered after reconcile", {
        count: unanswered.length,
        labels: unanswered.map((u) => u.label.slice(0, 80)),
      });
    }
  }

  let submitted = false;
  let captchaRequired = false;
  let submitClicked = false;
  const autoResult = await maybeAutoSubmitBidApplication({
    platform: "lever",
    autoSubmit,
    unanswered,
    fillMode,
  });
  submitted = autoResult.submitted;
  captchaRequired = autoResult.captchaRequired === true;
  submitClicked = autoResult.submitClicked === true;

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
