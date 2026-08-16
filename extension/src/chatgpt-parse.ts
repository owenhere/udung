export interface QaJsonAnswer {
  question: string;
  answer: string;
}

export interface QaJsonBatchResponse {
  answers: QaJsonAnswer[];
}

function stripLanguagePrefix(text: string): string {
  return text.replace(/^(?:json|javascript|js|typescript|ts)\s*\r?\n/i, "").trim();
}

function stripInvisibleJsonChars(raw: string): string {
  return (raw || "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\u00A0/g, " ");
}

function repairUnescapedControlsInJsonStrings(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = false;
        out += ch;
        continue;
      }
      if (ch === "\n") {
        out += "\\n";
        continue;
      }
      if (ch === "\r") continue;
      if (ch === "\t") {
        out += "\\t";
        continue;
      }
      if (ch.charCodeAt(0) < 32) continue;
      out += ch;
      continue;
    }
    if (ch === '"') inString = true;
    out += ch;
  }
  return out;
}

function stripMarkdownCodeFences(raw: string): string {
  const text = stripInvisibleJsonChars(raw || "").trim();
  const fenced = text.match(/^```(?:json|javascript|js)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) return stripLanguagePrefix(fenced[1].trim());
  const inline = text.match(/```(?:json|javascript|js)?\s*([\s\S]*?)\s*```/i);
  if (inline) return stripLanguagePrefix(inline[1].trim());
  return stripLanguagePrefix(text);
}

function normalizeJsonText(raw: string): string {
  return stripInvisibleJsonChars(raw)
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    // GPT markdown-escapes underscores (`question\_123`) — invalid JSON, breaks parse.
    .replace(/\\_/g, "_")
    .replace(/,\s*([}\]])/g, "$1");
}

function extractJsonCandidates(raw: string): string[] {
  const candidates: string[] = [];
  const stripped = stripMarkdownCodeFences(raw);
  if (stripped) candidates.push(stripped.trim());

  const fenceRe = /```(?:json|javascript|js)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRe.exec(raw)) !== null) {
    candidates.push(stripLanguagePrefix(match[1].trim()));
  }

  for (const text of [stripped, raw]) {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      candidates.push(text.slice(start, end + 1));
    }
    const aStart = text.indexOf("[");
    const aEnd = text.lastIndexOf("]");
    if (aStart >= 0 && aEnd > aStart) {
      candidates.push(text.slice(aStart, aEnd + 1));
    }
  }

  return [...new Set(candidates.filter(Boolean))].sort((a, b) => b.length - a.length);
}

function tryParseJson(raw: string): unknown {
  for (const candidate of extractJsonCandidates(raw)) {
    const normalized = normalizeJsonText(candidate);
    for (const attempt of [normalized, repairUnescapedControlsInJsonStrings(normalized)]) {
      try {
        return JSON.parse(attempt);
      } catch {
        // try next
      }
    }
  }
  return null;
}

const BATCH_WRAPPER_KEYS = ["answers", "responses", "questions", "data", "results", "application_answers"];

/** GPT often markdown-escapes underscores in ids (`question\_123` → should be `question_123`). */
export function normalizeStableFieldId(id: string): string {
  return (id || "")
    .trim()
    .replace(/\\+_+/g, "_")
    .replace(/\\+$/g, "");
}

function ingestBatchEntry(result: Record<string, string>, question: string, answer: string): void {
  const q = question.trim();
  const a = answer.trim();
  if (!q || !a) return;
  result[q] = a;
  const match = questionLabelForMatch(q);
  const shortKey = normalizeQuestionKey(match || q);
  const isPhoneDialAnswer = /\+\d+\s*$/.test(a);
  // Phone-country dial answers ("United States +1") must not own the short "country"
  // key — that collides with address/text Country custom questions.
  const skipShortAlias =
    isPhoneDialAnswer && isExactMatchOnlyLabel(shortKey) && /^(country|phone)$/i.test(shortKey);

  if (!skipShortAlias) {
    result[normalizeQuestionKey(q)] = a;
    result[q.toLowerCase()] = a;
  }
  if (match && match !== q) {
    result[match] = a;
    if (!skipShortAlias) {
      result[normalizeQuestionKey(match)] = a;
      result[match.toLowerCase()] = a;
    }
  }
}

/** Store a batch answer under a stable field id (Lever `name`, `cards[uuid][fieldN]`, etc.). */
function ingestBatchEntryById(result: Record<string, string>, id: string, answer: string): void {
  const key = normalizeStableFieldId(id);
  const a = answer.trim();
  if (!key || !a) return;
  result[key] = a;
  result[`lever-${key}`] = a;
  result[`gh-${key}`] = a;
  result[`workable-${key}`] = a;
  result[normalizeQuestionKey(key)] = a;
  result[key.toLowerCase()] = a;
  // Also keep the raw escaped form so either lookup style works.
  const raw = id.trim();
  if (raw && raw !== key) {
    result[raw] = a;
    result[`gh-${raw}`] = a;
    result[`workable-${raw}`] = a;
  }
}

function idTextFromRow(row: Record<string, unknown>): string {
  for (const key of ["id", "inputName", "fieldId", "key", "name"]) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function primaryIdFromRow(row: Record<string, unknown>): string {
  const uniqids = row.uniqids;
  if (Array.isArray(uniqids) && uniqids.length > 0) {
    const first = uniqids[0];
    if (first && typeof first === "object") {
      const id = (first as Record<string, unknown>).id;
      if (typeof id === "string" && id.trim()) return normalizeStableFieldId(id);
    }
  }
  if (typeof row.id === "string" && row.id.trim()) return normalizeStableFieldId(row.id);
  const fromKeys = idTextFromRow(row);
  return fromKeys ? normalizeStableFieldId(fromKeys) : "";
}

function questionTextFromRow(row: Record<string, unknown>): string {
  for (const key of ["question", "label", "field", "title", "text"]) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function answerTextFromRow(row: Record<string, unknown>): string | null {
  return (
    coerceAnswerValue(row.answer) ??
    coerceAnswerValue(row.value) ??
    coerceAnswerValue(row.response) ??
    coerceAnswerValue(row.text)
  );
}

function parseBatchFromArray(items: unknown[], result: Record<string, string>): boolean {
  let found = false;
  for (const item of items) {
    if (typeof item === "string") {
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const id = primaryIdFromRow(row);
    const question = questionTextFromRow(row);
    const answer = answerTextFromRow(row);
    if (!answer) continue;
    if (id) {
      ingestBatchEntryById(result, id, answer);
      found = true;
    }
    // Always index by question text too — ids alone miss when GPT escapes underscores.
    if (question) {
      ingestBatchEntry(result, question, answer);
      found = true;
    }
  }
  return found;
}

function parseBatchFromObject(obj: Record<string, unknown>, result: Record<string, string>): boolean {
  if (typeof obj.question === "string") {
    const answer = coerceAnswerValue(obj.answer);
    if (answer) {
      ingestBatchEntry(result, obj.question, answer);
      return true;
    }
  }

  for (const wrapperKey of BATCH_WRAPPER_KEYS) {
    const nested = obj[wrapperKey];
    if (Array.isArray(nested) && parseBatchFromArray(nested, result)) return true;
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      let found = false;
      for (const [key, value] of Object.entries(nested as Record<string, unknown>)) {
        const answer = coerceAnswerValue(value);
        if (answer) {
          ingestBatchEntry(result, key, answer);
          found = true;
        }
      }
      if (found) return true;
    }
  }

  let found = false;
  for (const [key, value] of Object.entries(obj)) {
    if (BATCH_WRAPPER_KEYS.includes(key) || key === "question") continue;
    const answer = coerceAnswerValue(value);
    if (answer) {
      ingestBatchEntry(result, key, answer);
      found = true;
    }
  }
  return found;
}

function stripPromptDecorations(label: string): string {
  return (label || "")
    .replace(/\s*\[[^\]]*\]\s*/g, " ")
    .replace(/\s*\(preferred:\s*[^)]*\)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function mapNumberedBatchKeys(
  parsed: unknown,
  questionLabels: string[],
  result: Record<string, string>
): void {
  if (Array.isArray(parsed)) {
    parsed.forEach((item, index) => {
      const answer = coerceAnswerValue(item);
      if (!answer) return;
      if (item && typeof item === "object") {
        const id = primaryIdFromRow(item as Record<string, unknown>);
        if (id) {
          ingestBatchEntryById(result, id, answer);
          return;
        }
      }
      const label = questionLabels[index];
      if (label) ingestBatchEntryById(result, label, answer);
    });
    return;
  }
  if (!parsed || typeof parsed !== "object") return;
  const obj = parsed as Record<string, unknown>;
  questionLabels.forEach((label, index) => {
    const core = stripPromptDecorations(label);
    const keys = [
      String(index + 1),
      String(index),
      `${index + 1}. ${label}`,
      `${index + 1}. ${core}`,
      label,
      core,
      normalizeQuestionKey(label),
      normalizeQuestionKey(core),
    ];
    for (const key of keys) {
      const answer = coerceAnswerValue(obj[key]);
      if (answer) {
        ingestBatchEntry(result, label, answer);
        return;
      }
    }
  });
}

/** Return normalized JSON text when raw contains a parseable JSON object or array. */
export function extractValidJsonString(raw: string): string | null {
  const parsed = tryParseJson(raw);
  if (parsed === null) return null;
  if (typeof parsed !== "object") return null;
  return JSON.stringify(parsed);
}

function looksLikeResumePatch(obj: Record<string, unknown>): boolean {
  const summary = obj.summary;
  const summaryIsPatch =
    summary !== null &&
    typeof summary === "object" &&
    !Array.isArray(summary) &&
    ("original" in summary || "updated" in summary);
  return (
    "original" in obj ||
    "updated" in obj ||
    "exp" in obj ||
    "exp_add" in obj ||
    "skills_add" in obj ||
    summaryIsPatch ||
    (obj.skills !== undefined && !("answer" in obj) && !("question" in obj))
  );
}

/** Parse single-question JSON: { "question": "...", "answer": "..." } */
export function parseSingleQaJsonResponse(raw: string, expectedQuestion?: string): string {
  const parsed = tryParseJson(raw);
  if (parsed && typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>;
    // Resume update/generate JSON is not a QA answer — even if ChatGPT prefixed `json`.
    if (looksLikeResumePatch(obj)) return "";
    if (typeof obj.answer === "string" && obj.answer.trim()) {
      return obj.answer.trim();
    }
    // Parsed object but not QA — let extractValidJsonString handle it.
    return "";
  }

  const trimmed = stripMarkdownCodeFences(raw).trim();
  // Do not swallow resume JSON that ChatGPT prefixed with a language label (`json\n{...}`).
  if (trimmed && !trimmed.startsWith("{") && !trimmed.startsWith("[") && trimmed.indexOf("{") < 0) {
    return trimmed;
  }

  if (expectedQuestion && trimmed) {
    const lines = trimmed.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length === 1) return lines[0];
  }

  return "";
}

function coerceAnswerValue(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || null;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => coerceAnswerValue(item))
      .filter((item): item is string => Boolean(item));
    return parts.length > 0 ? parts.join(", ") : null;
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const nested =
      coerceAnswerValue(obj.answer) ??
      coerceAnswerValue(obj.value) ??
      coerceAnswerValue(obj.text);
    if (nested) return nested;
  }
  return null;
}

/** Pull answers from GPT text when strict JSON.parse fails (unescaped quotes in long keys). */
function extractBatchAnswersFromBrokenJson(
  raw: string,
  questionLabels: string[]
): Record<string, string> {
  const result: Record<string, string> = {};
  const text = stripMarkdownCodeFences(raw);

  const findAnswerAfterLabelFragment = (label: string): string | null => {
    const fragments = [
      label,
      stripPromptDecorations(label),
      label.slice(0, 80),
      stripPromptDecorations(label).slice(0, 80),
    ].filter((f) => f.length >= 8);

    for (const frag of fragments) {
      const idx = text.indexOf(frag);
      if (idx < 0) continue;
      const tail = text.slice(idx);
      const m = tail.match(/.*?"\s*:\s*"((?:[^"\\]|\\.)*)"/s);
      if (m?.[1]) {
        const val = m[1].replace(/\\"/g, '"').trim();
        if (val) return val;
      }
    }
    return null;
  };

  for (let i = 0; i < questionLabels.length; i++) {
    const label = questionLabels[i];
    let found = findAnswerAfterLabelFragment(label);

    if (!found) {
      const numKeys = [String(i + 1), String(i)];
      for (const numKey of numKeys) {
        const re = new RegExp(`"${numKey}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`);
        const m = text.match(re);
        if (m?.[1]) {
          found = m[1].replace(/\\"/g, '"').trim();
          break;
        }
      }
    }

    if (found) ingestBatchEntry(result, label, found);
  }

  if (Object.keys(result).length === 0) {
    const pairRe = /"((?:[^"\\]|\\.)*)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
    let match: RegExpExecArray | null;
    while ((match = pairRe.exec(text)) !== null) {
      const key = match[1].replace(/\\"/g, '"').trim();
      const val = match[2].replace(/\\"/g, '"').trim();
      if (key && val && !BATCH_WRAPPER_KEYS.includes(key)) {
        ingestBatchEntry(result, key, val);
      }
    }
  }

  return result;
}

export function parseRawBatchJson(raw: string): unknown {
  return tryParseJson(raw);
}

/** Look up an answer from the raw GPT JSON object by question label (before alias expansion). */
export function findAnswerInParsedObject(parsed: unknown, label: string): string | undefined {
  if (!parsed || typeof parsed !== "object") return undefined;
  const want = normalizeLabelForLookup(questionLabelForMatch(label));

  const read = (obj: Record<string, unknown>): string | undefined => {
    for (const [key, value] of Object.entries(obj)) {
      if (BATCH_WRAPPER_KEYS.includes(key)) continue;
      const answer = coerceAnswerValue(value);
      if (!answer) continue;
      const keyNorm = normalizeLabelForLookup(questionLabelForMatch(key));
      if (keyNorm === want) return answer;
      if (isVisaSponsorshipQuestionLabel(label) && isVisaSponsorshipQuestionLabel(key)) {
        return answer;
      }
      if (
        isWorkAuthorizationWithoutSponsorshipLabel(label) &&
        isWorkAuthorizationWithoutSponsorshipLabel(key)
      ) {
        return answer;
      }
      if (/attend\w* end date/i.test(label) && /attend\w* end date/i.test(key)) {
        return answer;
      }
      if (want.length >= 20 && keyNorm.startsWith(want.slice(0, 40))) return answer;
      if (want.length >= 20 && want.startsWith(keyNorm.slice(0, 40))) return answer;
    }
    return undefined;
  };

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      const id = primaryIdFromRow(row);
      const question = questionTextFromRow(row);
      const answer = answerTextFromRow(row);
      if (id && answer && id === want) return answer;
      if (question && answer && normalizeLabelForLookup(questionLabelForMatch(question)) === want) {
        return answer;
      }
    }
    return undefined;
  }

  const direct = read(parsed as Record<string, unknown>);
  if (direct) return direct;

  for (const wrapperKey of BATCH_WRAPPER_KEYS) {
    const nested = (parsed as Record<string, unknown>)[wrapperKey];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      const fromNested = read(nested as Record<string, unknown>);
      if (fromNested) return fromNested;
    }
  }

  return undefined;
}

/** Look up an answer from parsed GPT JSON by stable field id (`name`, `cards[uuid][fieldN]`, etc.). */
export function findAnswerInParsedObjectById(parsed: unknown, id: string): string | undefined {
  const want = normalizeStableFieldId(id);
  if (!want || !parsed) return undefined;

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      if (primaryIdFromRow(row) !== want) continue;
      const answer = answerTextFromRow(row);
      if (answer) return answer;
    }
    return undefined;
  }

  if (typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    const direct =
      coerceAnswerValue(obj[want]) ||
      coerceAnswerValue(obj[id.trim()]) ||
      coerceAnswerValue(obj[id.trim().replace(/_/g, "\\_")]);
    if (direct) return direct;
    for (const wrapperKey of BATCH_WRAPPER_KEYS) {
      const nested = obj[wrapperKey];
      if (Array.isArray(nested)) {
        const fromArray = findAnswerInParsedObjectById(nested, want);
        if (fromArray) return fromArray;
      }
    }
  }

  return undefined;
}

/** True when a key is a stable HTML field name (Lever `name`, `cards[uuid][fieldN]`, etc.). */
export function isStableFieldId(key: string): boolean {
  const k = key.trim();
  if (!k) return false;
  if (
    k === "name" ||
    k === "email" ||
    k === "phone" ||
    k === "location" ||
    k === "org" ||
    k === "first_name" ||
    k === "last_name" ||
    k === "preferred_name" ||
    k === "race" ||
    k === "gender" ||
    k === "veteran_status" ||
    k === "disability_status" ||
    k === "hispanic_ethnicity"
  ) {
    return true;
  }
  if (k === "candidate-location") return true;
  // Greenhouse custom questions: question_123 or multi-select question_123[]
  return (
    k.startsWith("cards[") ||
    k.startsWith("urls[") ||
    /^question_\d+(?:\[\])?$/i.test(k)
  );
}

function matchPendingInputNameByQuestion(
  question: string,
  pending: Array<{ label: string; inputName?: string }>
): string | undefined {
  const want = normalizeQuestionKey(questionLabelForMatch(stripPromptDecorations(question)));
  if (!want) return undefined;
  for (const field of pending) {
    if (!field.inputName?.trim()) continue;
    const fieldWant = normalizeQuestionKey(questionLabelForMatch(stripPromptDecorations(field.label)));
    if (fieldWant === want) return field.inputName.trim();
  }
  return undefined;
}

function answerForLeverBatchRow(
  item: unknown,
  index: number,
  pending: Array<{ label: string; inputName?: string }>
): { id?: string; answer: string } | null {
  if (item && typeof item === "object") {
    const row = item as Record<string, unknown>;
    const answer = answerTextFromRow(row);
    if (!answer) return null;
    const id = primaryIdFromRow(row);
    if (id) return { id, answer };
    const question = questionTextFromRow(row);
    const fromQuestion = question ? matchPendingInputNameByQuestion(question, pending) : undefined;
    if (fromQuestion) return { id: fromQuestion, answer };
    const pendingField = pending[index];
    if (pendingField?.inputName) return { id: pendingField.inputName, answer };
    return { answer };
  }
  const answer = coerceAnswerValue(item);
  if (!answer) return null;
  const pendingField = pending[index];
  if (pendingField?.inputName) return { id: pendingField.inputName, answer };
  return { answer };
}

function ingestLeverArrayItems(
  items: unknown[],
  pending: Array<{ label: string; inputName?: string }>,
  storeId: (id: string, answer: string) => void
): void {
  items.forEach((item, index) => {
    const row = answerForLeverBatchRow(item, index, pending);
    if (!row) return;
    if (row.id) storeId(row.id, row.answer);
  });
}

/** Pull Lever/Greenhouse answers from broken GPT JSON by stable field ids. */
function extractLeverAnswersByFieldIds(
  raw: string,
  fieldIds: string[]
): Record<string, string> {
  const result: Record<string, string> = {};
  const text = stripMarkdownCodeFences(raw);
  // Also search the markdown-escaped form GPT often emits (`question\_123`).
  const idSearchForms = (id: string): string[] => {
    const forms = [id];
    if (id.includes("_")) {
      forms.push(id.replace(/_/g, "\\_"));
      forms.push(id.replace(/_/g, "\\\\_"));
    }
    return forms;
  };

  for (const id of fieldIds) {
    if (!id.trim() || result[id]) continue;
    const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    const keyRe = new RegExp(`"${escapedId}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`);
    const keyMatch = text.match(keyRe);
    if (keyMatch?.[1]) {
      const val = keyMatch[1].replace(/\\"/g, '"').trim();
      if (val) {
        result[id] = val;
        continue;
      }
    }

    let idIdx = -1;
    for (const form of idSearchForms(id)) {
      const markers = [`"id":"${form}"`, `"id": "${form}"`, `"id" : "${form}"`];
      for (const marker of markers) {
        idIdx = text.indexOf(marker);
        if (idIdx >= 0) break;
      }
      if (idIdx < 0) idIdx = text.indexOf(form);
      if (idIdx >= 0) break;
    }
    if (idIdx < 0) continue;
    // Prefer the "answer" that follows this field id in the same object.
    const slice = text.slice(idIdx, idIdx + 12000);
    const answerMatch =
      slice.match(/"answer"\s*:\s*"((?:[^"\\]|\\.)*)"/) ||
      slice.match(/"answer"\s*:\s*'((?:[^'\\]|\\.)*)'/);
    if (answerMatch?.[1]) {
      const val = answerMatch[1].replace(/\\"/g, '"').replace(/\\'/g, "'").trim();
      if (val) result[id] = val;
    }
  }

  return result;
}

function mapLabelKeyedBatchToPendingIds(
  labelAnswers: Record<string, string>,
  pending: Array<{ label: string; inputName?: string }>,
  storeId: (id: string, answer: string) => void,
  existing?: Record<string, string>
): void {
  // Short labels like "Country" collide (phone dial vs address country). Count them.
  const shortLabelCounts = new Map<string, number>();
  for (const field of pending) {
    const core = normalizeQuestionKey(questionLabelForMatch(field.label));
    if (!core || !isExactMatchOnlyLabel(core)) continue;
    shortLabelCounts.set(core, (shortLabelCounts.get(core) ?? 0) + 1);
  }

  for (const field of pending) {
    if (!field.inputName?.trim()) continue;
    if (findAnswerForInputName(existing ?? {}, field.inputName)) continue;
    const label = field.label.trim();
    const core = questionLabelForMatch(label);
    const coreKey = normalizeQuestionKey(core);
    const inputName = field.inputName.trim();
    const isCustomQuestion = /^question_/i.test(inputName);

    // Prefer the stable id key already present in label-keyed parse output.
    const byId =
      labelAnswers[inputName]?.trim() ||
      labelAnswers[`gh-${inputName}`]?.trim() ||
      labelAnswers[normalizeStableFieldId(inputName)]?.trim();
    if (byId) {
      storeId(inputName, byId);
      continue;
    }

    // Ambiguous short labels (two "Country" fields) — never assign via short label alone.
    if (isCustomQuestion && isExactMatchOnlyLabel(coreKey) && (shortLabelCounts.get(coreKey) ?? 0) > 1) {
      continue;
    }

    const candidates = [
      label,
      core,
      normalizeQuestionKey(label),
      coreKey,
      label.toLowerCase(),
      core.toLowerCase(),
    ];
    for (const key of candidates) {
      const value = labelAnswers[key]?.trim();
      if (!value) continue;
      // Phone dial codes must not fill custom text Country questions.
      if (isCustomQuestion && /\bcountry\b/i.test(core) && /\+\d+\s*$/.test(value)) continue;
      storeId(inputName, value);
      break;
    }
  }
}

/**
 * Parse Lever GPT batch JSON — map answers only by stable field id (`inputName` / uniqids[0].id).
 * Never uses fuzzy label matching (prevents "I have read this" leaking to unrelated fields).
 */
export function parseLeverBatchQaJsonResponse(
  raw: string,
  pending: Array<{ label: string; inputName?: string }>
): Record<string, string> {
  const result: Record<string, string> = {};
  const parsed = tryParseJson(raw);

  const storeId = (id: string, answer: string) => {
    const key = id.trim();
    const value = answer.trim();
    if (!key || !value) return;
    ingestBatchEntryById(result, key, value);
    const keyNorm = normalizeQuestionKey(key);
    if (key === "candidate-location" || keyNorm === "location city" || key === "Location (City)") {
      ingestBatchEntryById(result, "candidate-location", value);
      ingestBatchEntryById(result, "gh-candidate-location", value);
      ingestBatchEntryById(result, "Location (City)", value);
    }
  };

  if (Array.isArray(parsed)) {
    ingestLeverArrayItems(parsed, pending, storeId);
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;

    for (const [key, value] of Object.entries(obj)) {
      const answer = coerceAnswerValue(value);
      if (!answer) continue;
      if (isStableFieldId(key)) storeId(key, answer);
    }

    for (const wrapperKey of BATCH_WRAPPER_KEYS) {
      const nested = obj[wrapperKey];
      if (Array.isArray(nested)) ingestLeverArrayItems(nested, pending, storeId);
    }
  }

  if (parsed) {
    for (const field of pending) {
      if (!field.inputName?.trim() || findAnswerForInputName(result, field.inputName)) continue;
      const fromId = findAnswerInParsedObjectById(parsed, field.inputName);
      if (fromId) storeId(field.inputName, fromId);
    }
  }

  const labelKeyed = parseBatchQaJsonResponse(raw, {
    questionLabels: pending.map((f) => f.inputName || f.label),
  });
  mapLabelKeyedBatchToPendingIds(labelKeyed, pending, storeId, result);

  const missingIds = pending
    .map((f) => f.inputName?.trim())
    .filter((id): id is string => Boolean(id && !findAnswerForInputName(result, id)));
  if (missingIds.length > 0 && looksLikeBatchJson(raw)) {
    const extracted = extractLeverAnswersByFieldIds(raw, missingIds);
    for (const [id, answer] of Object.entries(extracted)) {
      storeId(id, answer);
    }
  }

  return result;
}

export function parseBatchQaJsonResponse(
  raw: string,
  options?: { questionLabels?: string[] }
): Record<string, string> {
  const result: Record<string, string> = {};
  const parsed = tryParseJson(raw);

  if (parsed && typeof parsed === "object") {
    if (Array.isArray(parsed)) {
      parseBatchFromArray(parsed, result);
    } else {
      parseBatchFromObject(parsed as Record<string, unknown>, result);
    }

    if (options?.questionLabels?.length) {
      mapNumberedBatchKeys(parsed, options.questionLabels, result);
    }
  }

  if (
    Object.keys(result).length === 0 &&
    options?.questionLabels?.length &&
    looksLikeBatchJson(raw)
  ) {
    const fuzzy = extractBatchAnswersFromBrokenJson(raw, options.questionLabels);
    for (const [key, value] of Object.entries(fuzzy)) {
      ingestBatchEntry(result, key, value);
    }
  }

  return result;
}

/** True if raw text looks like batch JSON (for lenient worker acceptance). */
export function looksLikeBatchJson(raw: string): boolean {
  const parsed = tryParseJson(raw);
  if (Array.isArray(parsed) && parsed.length > 0) return true;
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    return Object.keys(parsed as Record<string, unknown>).length > 0;
  }
  const text = stripMarkdownCodeFences(raw);
  // Compact Paylocity/Lever shape: [{"id":"...","answer":"..."}]
  if (/"id"\s*:/.test(text) && /"answer"\s*:/.test(text)) return true;
  if (/"uniqids"\s*:/.test(text) && /"answer"\s*:/.test(text)) return true;
  return text.includes("{") && text.includes('"') && text.length > 20;
}

/** GPT refused / hit output cap — treat as hard failure, not empty success. */
export function extractGptBatchRefusalMessage(raw: string): string | null {
  const text = stripMarkdownCodeFences(raw || "").trim();
  if (!text) return null;
  // Real apply JSON copies long question text; do not treat it as a model refusal.
  if (/"answer"\s*:/.test(text) && (/"uniqids"\s*:/.test(text) || /"question"\s*:/.test(text))) {
    const parsedOk = tryParseJson(text);
    if (Array.isArray(parsedOk) || (parsedOk && typeof parsedOk === "object")) {
      return null;
    }
  }
  const parsed = tryParseJson(text);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const err = (parsed as Record<string, unknown>).error;
    if (typeof err === "string" && err.trim()) return err.trim().slice(0, 300);
  }
  if (
    /unable to provide|response length limit|available response length|cannot (fit|complete|provide)|output (limit|cap)|too long to/i.test(
      text
    )
  ) {
    return text.slice(0, 300);
  }
  return null;
}

const MIN_FUZZY_LABEL_LEN = 8;

/** Short/generic form labels must match exactly — never via substring (e.g. "state" in "United States"). */
export function isExactMatchOnlyLabel(label: string): boolean {
  const key = normalizeQuestionKey(questionLabelForMatch(label));
  if (!key) return true;
  if (key.length < MIN_FUZZY_LABEL_LEN) return true;
  return /^(street|city|state|zip|country|county|email|phone|name|zip code|postal code|first name|last name|email address|phone number|country of origin|country of residence|country of citizenship)$/.test(
    key
  );
}

/** Safer label overlap for fuzzy matching — requires word boundaries, not raw substring. */
export function questionLabelsMatchForFuzzy(a: string, b: string): boolean {
  const left = normalizeQuestionKey(questionLabelForMatch(a));
  const right = normalizeQuestionKey(questionLabelForMatch(b));
  if (!left || !right) return false;
  if (left === right) return true;
  if (isExactMatchOnlyLabel(left) || isExactMatchOnlyLabel(right)) return false;

  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  if (shorter.length < MIN_FUZZY_LABEL_LEN) return false;
  if (!longer.includes(shorter)) return false;

  const idx = longer.indexOf(shorter);
  const beforeOk = idx === 0 || /\s/.test(longer[idx - 1]!);
  const afterIdx = idx + shorter.length;
  const afterOk = afterIdx >= longer.length || /\s/.test(longer[afterIdx]!);
  return beforeOk && afterOk;
}

/** Find a batch answer by stable HTML input `name` (Lever cards, Greenhouse question ids, etc.). */
export function findAnswerForInputName(
  answers: Record<string, string>,
  inputName?: string
): string | undefined {
  if (!inputName?.trim()) return undefined;
  const name = normalizeStableFieldId(inputName);
  const bare = name.replace(
    /^(gh|ashby|lever|workable|gem|jobdiva|applytojob|rippling|paylocity)-/,
    ""
  );
  const hyphen = name.replace(/\./g, "-");
  const dotted = name.replace(/-/g, ".");
  const bareHyphen = bare.replace(/\./g, "-");
  const bareDotted = bare.replace(/-/g, ".");
  const candidates = [
    answers[name],
    answers[hyphen],
    answers[dotted],
    answers[`lever-${name}`],
    answers[`gh-${name}`],
    answers[`workable-${name}`],
    answers[`paylocity-${name}`],
    answers[`paylocity-${hyphen}`],
    bare !== name ? answers[bare] : "",
    bare ? answers[bareHyphen] : "",
    bare ? answers[bareDotted] : "",
    bare ? answers[`gh-${bare}`] : "",
    bare ? answers[`workable-${bare}`] : "",
    bare ? answers[`paylocity-${bare}`] : "",
    // GPT markdown-escaped underscore variants
    answers[inputName.trim()],
    answers[inputName.trim().replace(/_/g, "\\_")],
    answers[`gh-${inputName.trim().replace(/_/g, "\\_")}`],
    answers[`workable-${inputName.trim().replace(/_/g, "\\_")}`],
  ];
  for (const value of candidates) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

/** Safer exact-label lookup: when multiple keys normalize to the same short label
 *  (e.g. two "Country" questions), prefer the value that is not a phone dial code
 *  when `preferNonDial` is set, otherwise return the first match. */
export function findBatchAnswerForLabel(
  batchAnswers: Record<string, string>,
  label: string,
  options?: { index?: number; questionLabels?: string[]; preferNonDial?: boolean }
): string | undefined {
  if (isStableFieldId(label) || /^question_/i.test(normalizeStableFieldId(label))) {
    return findAnswerForInputName(batchAnswers, label);
  }

  const coreLabel = questionLabelForMatch(label);
  const normalized = normalizeQuestionKey(coreLabel);

  const direct =
    batchAnswers[normalized] ||
    batchAnswers[normalizeQuestionKey(coreLabel)] ||
    batchAnswers[normalizeQuestionKey(label)] ||
    batchAnswers[coreLabel.toLowerCase()] ||
    batchAnswers[label.toLowerCase()] ||
    batchAnswers[label];
  if (direct?.trim()) {
    if (!(options?.preferNonDial && /\+\d+\s*$/.test(direct.trim()))) return direct;
  }

  if (options?.index !== undefined) {
    const idx = options.index;
    const numeric =
      batchAnswers[String(idx + 1)] ||
      batchAnswers[String(idx)] ||
      batchAnswers[`${idx + 1}. ${label}`] ||
      batchAnswers[`${idx + 1}. ${coreLabel}`];
    if (numeric) return numeric;
  }

  if (isExactMatchOnlyLabel(label)) {
    const want = normalized;
    let dialFallback = "";
    for (const [key, value] of Object.entries(batchAnswers)) {
      if (!value?.trim()) continue;
      // Prefer id-scoped custom answers over colliding short profile keys.
      if (/^(country|gh-country|phone)$/i.test(key.trim()) && options?.preferNonDial) {
        if (/\+\d+\s*$/.test(value.trim())) {
          if (!dialFallback) dialFallback = value;
          continue;
        }
      }
      const keyNorm = normalizeQuestionKey(questionLabelForMatch(stripPromptDecorations(key)));
      if (keyNorm === want || normalizeLabelForLookup(key) === want) {
        if (options?.preferNonDial && /\+\d+\s*$/.test(value.trim())) {
          if (!dialFallback) dialFallback = value;
          continue;
        }
        return value;
      }
    }
    return options?.preferNonDial ? undefined : dialFallback || undefined;
  }

  let best: { score: number; value: string } | null = null;
  for (const [key, value] of Object.entries(batchAnswers)) {
    const keyNorm = normalizeQuestionKey(questionLabelForMatch(stripPromptDecorations(key)));
    if (!keyNorm || !value?.trim()) continue;
    if (!questionLabelsMatchForFuzzy(keyNorm, normalized)) continue;
    const score = Math.min(keyNorm.length, normalized.length);
    if (!best || score > best.score) best = { score, value };
  }
  return best?.value;
}

export function applyBatchAnswersToFields(
  fields: Array<{ key: string; label: string; inputName?: string }>,
  batchAnswers: Record<string, string>,
  existing: Record<string, string> = {},
  options?: { questionLabels?: string[] }
): Record<string, string> {
  const answers = { ...existing };
  const questionLabels = options?.questionLabels ?? fields.map((field) => field.label);

  fields.forEach((field, index) => {
    if (answers[field.key]) return;
    const promptLabel = questionLabels[index] ?? field.label;
    const bareKey = field.key.replace(/^(gh|ashby|lever|workable|gem|jobdiva|applytojob|rippling)-/, "");
    const ans =
      findAnswerForInputName(batchAnswers, field.inputName) ||
      findAnswerForInputName(batchAnswers, bareKey) ||
      findAnswerForInputName(batchAnswers, promptLabel) ||
      findBatchAnswerForLabel(batchAnswers, promptLabel, { index, questionLabels });
    if (!ans) return;
    // Custom Country must not receive phone dial codes via short-label fallback.
    if (
      /^question_/i.test(bareKey) &&
      /\bcountry\b/i.test(questionLabelForMatch(field.label)) &&
      /\+\d+\s*$/.test(ans.trim())
    ) {
      return;
    }
    answers[field.key] = ans;
    if (field.inputName) {
      answers[field.inputName] = ans;
      answers[`lever-${field.inputName}`] = ans;
      return;
    }
    const matchLabel = questionLabelForMatch(field.label);
    if (bareKey) answers[bareKey] = ans;
    // Avoid clobbering phone-country keys with custom Country text answers (and vice versa).
    const isCustomQuestion = /^question_/i.test(bareKey);
    const profileCollision = (alias: string) =>
      isCustomQuestion &&
      /^(country|phone|email|first name|last name|first_name|last_name)$/i.test(alias.trim());
    if (!profileCollision(field.label.toLowerCase())) {
      answers[field.label.toLowerCase()] = ans;
    }
    if (!profileCollision(normalizeQuestionKey(field.label))) {
      answers[normalizeQuestionKey(field.label)] = ans;
    }
    if (!profileCollision(normalizeQuestionKey(matchLabel))) {
      answers[normalizeQuestionKey(matchLabel)] = ans;
    }
    if (!profileCollision(normalizeQuestionKey(stripPromptDecorations(field.label)))) {
      answers[normalizeQuestionKey(stripPromptDecorations(field.label))] = ans;
    }
    if (!profileCollision(matchLabel.toLowerCase())) {
      answers[matchLabel.toLowerCase()] = ans;
    }
  });

  return answers;
}

/** Strip bracket hints and trailing disambiguator suffixes for answer matching. */
export function questionLabelForMatch(label: string): string {
  let core = stripPromptDecorations(label)
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[\u201C\u201D\u2018\u2019]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
  core = core
    .replace(/\s*\(#\d+\)\s*$/i, "")
    .replace(/\s*\(employer\s+\d+\)\s*$/i, "")
    .replace(/\s*\(entry\s+\d+\)\s*$/i, "")
    .trim();
  if (core.length > 120) {
    const qIdx = core.indexOf("?");
    if (qIdx > 40) core = core.slice(0, qIdx + 1).trim();
  }
  return core;
}

export function normalizeLabelForLookup(label: string): string {
  return normalizeQuestionKey(label.replace(/[\u201C\u201D\u2018\u2019]/g, '"'));
}

/** Scan all answer keys for a short/exact label (e.g. Street, City). */
export function findAnswerByLabelVariants(
  answers: Record<string, string>,
  label: string
): string | undefined {
  const direct = findBatchAnswerForLabel(answers, label);
  if (direct?.trim()) return direct.trim();

  const want = new Set([
    normalizeLabelForLookup(label),
    normalizeLabelForLookup(questionLabelForMatch(label)),
  ]);
  for (const [key, value] of Object.entries(answers)) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    const keyNorm = normalizeLabelForLookup(key);
    if (want.has(keyNorm)) return trimmed;
    if (want.has(normalizeLabelForLookup(questionLabelForMatch(key)))) return trimmed;
  }
  return undefined;
}

/** Find the future visa-sponsorship answer (not work-authorization without sponsorship). */
export function findVisaSponsorshipAnswer(answers: Record<string, string>): string | undefined {
  for (const [key, value] of Object.entries(answers)) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    if (isWorkAuthorizationWithoutSponsorshipLabel(key)) continue;
    if (isVisaSponsorshipQuestionLabel(key)) return trimmed;
  }
  return undefined;
}

/** True for LinkedIn URL / profile fields (Greenhouse, Lever, etc.). */
export function isLinkedInProfileLabel(label: string): boolean {
  const key = (label || "")
    .trim()
    .toLowerCase()
    .replace(/[\u200B-\u200D\uFEFF]/g, "");
  if (!key.includes("linkedin")) return false;
  return key.length < 60;
}

/** Application questions that mention someone else's name — not the candidate profile. */
export function isReferrerOrThirdPartyNameLabel(label: string): boolean {
  const key = normalizeQuestionKey(label);
  return /referred|referrer|reference|who referred|their (first and )?last name|employee.{0,40}name/.test(
    key
  );
}

/** True when the label is a standard profile/contact field — not an application question that mentions phone/email. */
export function isDirectProfileFieldLabel(label: string): boolean {
  const key = (label || "")
    .trim()
    .toLowerCase()
    .replace(/[\u200B-\u200D\uFEFF]/g, "");
  if (!key) return false;

  if (isReferrerOrThirdPartyNameLabel(label)) return false;

  if (
    key.includes("?") &&
    (key.includes("consent") ||
      key.includes("sms") ||
      key.includes("text message") ||
      key.includes("opt-in") ||
      key.includes("opt in") ||
      key.includes("communicat"))
  ) {
    return false;
  }

  const isApplicationQuestion = key.includes("?");

  if (
    key.includes("full name") ||
    key === "name" ||
    /legal name/i.test(key) ||
    /preferred name/i.test(key) ||
    key.includes("first name") ||
    key.includes("last name")
  ) {
    if (isApplicationQuestion) {
      return /\byour (first|last) name\b|^(first|last) name\b/i.test(key);
    }
    return true;
  }

  if (key.includes("email")) {
    return key.length < 45 || /^e-?mail\b/.test(key) || key === "email address";
  }

  if (key.includes("phone")) {
    return (
      /^phone\b/.test(key) ||
      key === "phone number" ||
      (key.includes("phone number") && key.length < 45 && !key.includes("provided"))
    );
  }

  if (key === "country" || /^country\b/.test(key)) {
    return true;
  }

  // Simple location fields (not "relocation", "location preference", etc.)
  if (
    key === "location" ||
    key === "current location" ||
    key === "your location" ||
    key.startsWith("location (city") ||
    key === "location city only" ||
    /^city\b/.test(key)
  ) {
    return !key.includes("reloc") && !key.includes("prefer") && !key.includes("willing");
  }

  if (key.includes("resume") || key.includes("cv") || key.includes("curriculum") || key.includes("attachment")) {
    // "How many years… on your resume?" is not the resume upload field.
    if (isApplicationQuestion) return false;
    return key.length < 50 || /^(resume|cv)\b|upload|attach/i.test(key);
  }

  return false;
}

export function normalizeQuestionKey(label: string): string {
  return (label || "")
    .trim()
    .toLowerCase()
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when an answer is just the field label echoed back (e.g. typing "Location (City)" into Location). */
export function isAnswerEchoOfFieldLabel(answer: string, label: string): boolean {
  const a = normalizeQuestionKey(questionLabelForMatch(stripPromptDecorations(answer)));
  const l = normalizeQuestionKey(questionLabelForMatch(stripPromptDecorations(label)));
  if (!a || !l) return false;
  return a === l;
}

function workAuthorizationLabelKeyMatches(key: string): boolean {
  if (
    /require.*sponsor|need.*sponsor|will.*sponsor|commence.*sponsor|employment based visa|h ?1 ?b/.test(
      key
    ) &&
    !/without sponsorship/.test(key)
  ) {
    return false;
  }
  return (
    /authorized to work/.test(key) ||
    /legally authorized/.test(key) ||
    /eligible to work/.test(key) ||
    /work authorization/.test(key) ||
    /right to work/.test(key) ||
    (/without sponsorship/.test(key) &&
      (/work|reside|residence|authori[sz]ed|eligible/.test(key) || /right to/.test(key)))
  );
}

function visaSponsorshipLabelKeyMatches(key: string): boolean {
  return (
    /require.*sponsor|commence.*sponsor|immigration case|employment based visa|h ?1 ?b/.test(
      key
    ) ||
    (key.includes("sponsor") && key.includes("future")) ||
    (key.includes("require") && key.includes("visa") && key.includes("sponsor")) ||
    (key.includes("visa") && key.includes("sponsor") && key.includes("location"))
  );
}

/** Work authorization without employer visa sponsorship (not the future-sponsorship question). */
export function isWorkAuthorizationQuestionLabel(label: string): boolean {
  const key = normalizeLabelForLookup(label);
  if (visaSponsorshipLabelKeyMatches(key)) return false;
  return workAuthorizationLabelKeyMatches(key);
}

export function isWorkAuthorizationWithoutSponsorshipLabel(label: string): boolean {
  return isWorkAuthorizationQuestionLabel(label);
}

export function findWorkAuthorizationAnswer(answers: Record<string, string>): string | undefined {
  for (const [key, value] of Object.entries(answers)) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    if (isWorkAuthorizationQuestionLabel(key)) return trimmed;
  }
  return undefined;
}

/** Future H-1B / employment-based visa sponsorship question (distinct from "without sponsorship"). */
export function isVisaSponsorshipQuestionLabel(label: string): boolean {
  const key = normalizeLabelForLookup(label);
  if (workAuthorizationLabelKeyMatches(key)) return false;
  return visaSponsorshipLabelKeyMatches(key);
}

function appendPromptConditions(lines: string[], conditions?: string): void {
  const trimmed = conditions?.trim();
  if (!trimmed) return;
  lines.push(
    "",
    "Candidate answer conditions (apply to EVERY answer — remote work, relocation, travel, salary, work authorization, etc.):",
    trimmed,
    "",
    "When a question relates to any condition above, choose the listed option or write text that matches these preferences. Do not contradict them."
  );
}

/** @deprecated Unused — bid QA now sends one batch per job (no chunking). */
export const LEVER_BATCH_CHUNK_SIZE = 0;
/** @deprecated Unused — bid QA now sends one batch per job (no chunking). */
export const PAYLOCITY_BATCH_CHUNK_SIZE = 0;

/** Slim profile for batch prompts — full JSON blows the context window and crowds out answers. */
export function profileForBatchPrompt(
  profile: Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
  if (!profile || !Object.keys(profile).length) return null;

  const experience = Array.isArray(profile.experience)
    ? (profile.experience as Record<string, unknown>[]).map((job) => ({
        title: job.title,
        company: job.company,
        startDate: job.startDate,
        endDate: job.endDate,
        location: job.location,
        descriptionLines: Array.isArray(job.descriptionLines)
          ? (job.descriptionLines as string[]).slice(0, 2)
          : undefined,
      }))
    : undefined;

  const skills = Array.isArray(profile.skills)
    ? (profile.skills as { skills?: string[] }[])
        .flatMap((g) => (g.skills ?? []).slice(0, 6))
        .slice(0, 36)
    : undefined;

  return {
    info: profile.info,
    title: profile.title,
    summary:
      typeof profile.summary === "string" ? profile.summary.slice(0, 600) : profile.summary,
    experience,
    education: profile.education,
    certifications: profile.certifications,
    skills,
  };
}

export function buildSingleQuestionJsonPrompt(params: {
  questionLabel: string;
  company?: string;
  title?: string;
  jdSnippet?: string;
  resumeSummary?: string;
  maxWords?: number;
  maxLength?: number;
  conditions?: string;
}): string {
  const maxWords = params.maxWords ?? 180;
  const maxLengthRule = params.maxLength
    ? `- "answer" is plain text only (no markdown), max ${params.maxLength} characters`
    : `- "answer" is plain text only (no markdown), max ${maxWords} words`;
  const lines = [
    "You are helping complete a job application form.",
    "Respond with ONLY valid JSON inside a ```json code block.",
    "Do not include any text outside the JSON code block.",
    "",
    "Required JSON shape:",
    '{"question":"<exact question text>","answer":"<paste-ready answer text>"}',
    "",
    `Rules:`,
    `- "question" must exactly match the question below`,
    maxLengthRule,
    `- No extra keys, no explanation`,
  ];
  if (params.conditions?.trim()) {
    lines.push(`- Follow the candidate answer conditions below for every answer`);
  }
  appendPromptConditions(lines, params.conditions);
  lines.push("", `Question: ${params.questionLabel}`);
  if (params.company) lines.push(`Company: ${params.company}`);
  if (params.title) lines.push(`Role: ${params.title}`);
  if (params.jdSnippet) lines.push("", "Job description excerpt:", params.jdSnippet.slice(0, 2000));
  if (params.resumeSummary) lines.push("", "Candidate summary:", params.resumeSummary.slice(0, 1000));
  return lines.join("\n");
}

function isPhoneQuestionForPrompt(label: string): boolean {
  const key = (label || "")
    .trim()
    .toLowerCase()
    .replace(/[\u200B-\u200D\uFEFF]/g, "");
  if (!key.includes("phone")) return false;
  if (
    key.includes("?") &&
    (key.includes("consent") ||
      key.includes("sms") ||
      key.includes("text message") ||
      key.includes("opt-in") ||
      key.includes("opt in") ||
      key.includes("communicat"))
  ) {
    return false;
  }
  return (
    /^phone\b/.test(key) ||
    key === "phone number" ||
    (key.includes("phone number") && key.length < 45 && !key.includes("provided"))
  );
}

import { isCoverLetterFileFieldLabel } from "./cover-letter-docx";

function isCoverLetterQuestionLabel(label: string): boolean {
  return isCoverLetterFileFieldLabel(label);
}

export function formatQuestionForPrompt(q: {
  label: string;
  inputName?: string;
  type?: string;
  options?: string[];
  choiceMode?: "single" | "multi" | "dropdown";
  preferredAnswer?: string;
  maxLength?: number;
  /** Ashby (and similar) location typeahead — answer with country only. */
  locationCountryOnly?: boolean;
  /** Calendar / datepicker — answer with MM/DD/YYYY, not words like Immediately. */
  datePicker?: boolean;
}): string {
  const opts = (q.options ?? []).filter(Boolean);
  const optsStr = opts.join(", ");
  const mode =
    q.choiceMode ??
    (q.type === "select" ? "dropdown" : q.type === "radio" ? "single" : undefined);

  let base: string;
  if (q.locationCountryOnly) {
    base = `${q.label} [location — country name only, e.g. United States]`;
  } else if (q.datePicker || q.type === "date") {
    const now = new Date();
    const today = `${String(now.getMonth() + 1).padStart(2, "0")}/${String(now.getDate()).padStart(2, "0")}/${now.getFullYear()}`;
    base = `${q.label} [date picker — answer with a calendar date as MM/DD/YYYY only, e.g. ${today}. Do not write Immediately, ASAP, or now; if you can start right away, use ${today}]`;
  } else if (q.type === "number") {
    base = `${q.label} [number — digits only, e.g. 5 not "5 years" or "5+"]`;
  } else if (isPhoneQuestionForPrompt(q.label) && mode !== "single" && mode !== "multi") {
    // Phone country flag is a combobox, but the answer is always a national number.
    base = `${q.label} [phone — national number only, no country code or +1]`;
  } else if (q.type === "checkbox" && opts.length === 1) {
    base = `${q.label} [required acknowledgment checkbox — answer with exactly: ${opts[0]}]`;
  } else if (mode === "multi") {
    base = opts.length
      ? `${q.label} [multi-select — choose all that apply: ${optsStr}]`
      : `${q.label} [multi-select checkbox]`;
  } else if (mode === "dropdown") {
    base = opts.length
      ? `${q.label} [dropdown — choose one: ${optsStr}]`
      : `${q.label} [dropdown — choose one option]`;
  } else if (mode === "single" || q.type === "radio") {
    base = opts.length
      ? `${q.label} [single-select — choose one: ${optsStr}]`
      : `${q.label} [single-select — Yes or No]`;
  } else if (q.type === "checkbox") {
    base = `${q.label} [checkbox — answer Yes or No]`;
  } else if (isCoverLetterQuestionLabel(q.label)) {
    base = `${q.label} [write a complete tailored cover letter — plain text, 250-400 words, multiple paragraphs]`;
  } else {
    base = q.label;
  }

  if (q.preferredAnswer?.trim()) {
    base += ` (preferred: ${q.preferredAnswer.trim()})`;
  }
  if (q.maxLength && q.maxLength > 0) {
    base += ` [max ${q.maxLength} characters]`;
  }
  if (q.inputName?.trim()) {
    return `name="${q.inputName.trim()}" — ${base}`;
  }
  return base;
}

export type LeverUniqIdPayload = { id: string; option?: string };

export type BatchQuestionPayloadItem = {
  question: string;
  uniqids: LeverUniqIdPayload[];
};

/** One question row for array-style GPT batch prompts (Lever uses stable field ids in uniqids). */
export function buildBatchQuestionPayloadItem(q: {
  label: string;
  inputName?: string;
  type?: string;
  options?: string[];
  choiceMode?: "single" | "multi" | "dropdown";
  preferredAnswer?: string;
  maxLength?: number;
  locationCountryOnly?: boolean;
  datePicker?: boolean;
}): BatchQuestionPayloadItem {
  const id = q.inputName?.trim() || q.label.trim();
  const question = formatQuestionForPrompt({ ...q, inputName: undefined });
  const opts = (q.options ?? []).filter(Boolean);
  const isChoice =
    q.type === "radio" ||
    q.type === "select" ||
    q.type === "checkbox" ||
    q.choiceMode === "single" ||
    q.choiceMode === "multi" ||
    q.choiceMode === "dropdown";
  if (opts.length > 0 && isChoice) {
    return {
      question,
      uniqids: opts.map((option) => ({ id, option })),
    };
  }
  return { question, uniqids: [{ id }] };
}

export function buildBatchQuestionsJsonPrompt(params: {
  questions: Array<{
    label: string;
    inputName?: string;
    type?: string;
    options?: string[];
    choiceMode?: "single" | "multi" | "dropdown";
    preferredAnswer?: string;
    maxLength?: number;
    locationCountryOnly?: boolean;
    datePicker?: boolean;
  }>;
  answerKeyField?: "label" | "inputName";
  responseFormat?: "object" | "array";
  company?: string;
  title?: string;
  jdSnippet?: string;
  profile?: Record<string, unknown> | null;
  maxWords?: number;
  conditions?: string;
  batchPart?: { index: number; total: number };
}): string {
  const useInputName = params.answerKeyField === "inputName";
  const useArrayFormat = params.responseFormat === "array" || useInputName;
  const hasCoverLetter = params.questions.some((q) => isCoverLetterQuestionLabel(q.label));
  const maxWords = params.maxWords ?? (hasCoverLetter ? 400 : 150);
  const questionCount = params.questions.length;
  const questionPayload = params.questions.map((q) => buildBatchQuestionPayloadItem(q));
  const formatted = params.questions.map((q) => formatQuestionForPrompt(q));
  const numbered = formatted.map((q, i) => `${i + 1}. ${q}`).join("\n");
  const exampleQuestion = questionPayload[0]?.question || "Question text here";
  const exampleUniqids = questionPayload[0]?.uniqids ?? [{ id: "name" }];
  const exampleQuestion2 = questionPayload[1]?.question || exampleQuestion;
  const exampleUniqids2 = questionPayload[1]?.uniqids ?? exampleUniqids;
  const exampleKey = useInputName
    ? exampleUniqids[0]?.id || "name"
    : params.questions[0]?.label || "Question text here";
  const personalHints = params.questions
    .filter((q) => q.preferredAnswer?.trim())
    .map((q) => {
      const id = q.inputName?.trim() || q.label;
      return useArrayFormat ? `- ${id}: ${q.preferredAnswer!.trim()}` : `- ${q.label}: ${q.preferredAnswer!.trim()}`;
    });
  const charLimits = params.questions
    .filter((q) => q.maxLength && q.maxLength > 0)
    .map((q) => {
      const id = q.inputName?.trim() || q.label;
      return useArrayFormat
        ? `- ${id}: max ${q.maxLength} characters`
        : `- ${q.label}: max ${q.maxLength} characters`;
    });

  const sharedRules = [
    "- For single-select / dropdown: answer with exactly one listed option — copy option text verbatim from the options list",
    "- For multi-select: answer with comma-separated option texts copied verbatim from the options list",
    "- For required acknowledgment checkboxes: answer with the exact option text shown (e.g. I have read this)",
    "- When (preferred: ...) is shown, pick the listed option that best matches that intent; still copy exact option text, not the preferred phrase",
    `- Each answer is plain text only (no markdown), max ${maxWords} words unless [max N characters] is shown — then stay within N characters`,
    ...(hasCoverLetter
      ? [
          "- For Cover Letter / motivation letter: write a full tailored letter (250-400 words), plain text with paragraph breaks",
        ]
      : []),
    "- For phone number fields: use the national number only (10 digits for US), no country code and no +1 prefix",
    '- For "If you selected..." / "please specify" / not-applicable follow-ups: answer "N/A" when nothing applies — never leave a required text field answer empty',
  ];

  const lines = [
    "You are helping complete a job application form with multiple questions.",
    "Respond with ONLY valid JSON inside a ```json code block.",
    "Do not include any text outside the JSON code block.",
    "",
  ];

  if (useArrayFormat) {
    const batchNote =
      params.batchPart && params.batchPart.total > 1
        ? ` (batch ${params.batchPart.index + 1} of ${params.batchPart.total})`
        : "";
    const itemTemplate = (q: string, uniqids: LeverUniqIdPayload[], answerPlaceholder: string) =>
      `{"question":"${q.replace(/"/g, '\\"')}","uniqids":${JSON.stringify(uniqids)},"answer":"${answerPlaceholder}"}`;
    const exampleItems = [
      itemTemplate(exampleQuestion, exampleUniqids, "<answer for question 1>"),
      itemTemplate(exampleQuestion2, exampleUniqids2, "<answer for question 2>"),
      `... ${Math.max(0, questionCount - 2)} more objects — one per remaining question below, same shape ...`,
    ];
    const multiItemExample = `[\n  ${exampleItems.join(",\n  ")}\n]`;
    lines.push(
      `You must answer ALL ${questionCount} questions${batchNote} in ONE JSON array.`,
      `The array MUST contain exactly ${questionCount} objects — NOT 1, NOT 2 — exactly ${questionCount}.`,
      "Never stop after the first question. A single-item array is wrong and will be rejected.",
      "",
      `CORRECT — array of ${questionCount} objects (showing first 2 + ellipsis):`,
      multiItemExample,
      "",
      "WRONG — do NOT return only one object:",
      `[${itemTemplate(exampleQuestion, exampleUniqids, "<answer for question 1>")}]`,
      "",
      "Each object in your array must include question, uniqids, and answer:",
      "- question: copy exactly from the question list below",
      "- uniqids: copy exactly from the question list below (same ids and options)",
      "- answer: your paste-ready answer (for choices, copy one option text verbatim)",
      "",
      "Rules:",
      `- Before responding, verify your JSON array has length === ${questionCount}`,
      "- Return one array item per question below, in the same order",
      "- For text inputs uniqids has one entry with id only; for radio/select uniqids lists each option with the same id",
      "- Keep employment summaries and long text answers concise (1-3 sentences) so you can complete every item",
      ...sharedRules,
      "- No extra keys, no explanation, no wrapper object"
    );
  } else {
    lines.push(
      "Required JSON shape — use each question label as the key and the answer as the value:",
      `{"${exampleKey.replace(/"/g, '\\"')}":"<paste-ready answer>"}`,
      "",
      "Rules:",
      "- JSON keys must exactly match the question label text (do not include the bracket hints or preferred hints)",
      ...sharedRules,
      "- No extra keys, no explanation, no nested objects"
    );
  }
  if (params.conditions?.trim()) {
    lines.push("- Follow the candidate answer conditions below for every answer");
  }
  appendPromptConditions(lines, params.conditions);
  if (useArrayFormat) {
    lines.push("", `Questions (${questionCount} total — answer all ${questionCount}):`, JSON.stringify(questionPayload));
  } else {
    lines.push("", "Questions:", numbered);
  }
  if (personalHints.length > 0) {
    lines.push(
      "",
      "Answer preferences for personal/EEO/demographic questions (match intent to the closest listed option):",
      ...personalHints
    );
  }
  if (charLimits.length > 0) {
    lines.push("", "Character limits (do not exceed):", ...charLimits);
  }
  if (params.company) lines.push("", `Company: ${params.company}`);
  if (params.title) lines.push(`Role: ${params.title}`);
  if (params.jdSnippet) lines.push("", "Job description excerpt:", params.jdSnippet.slice(0, 1500));
  const profileJson = profileForBatchPrompt(params.profile);
  if (profileJson && Object.keys(profileJson).length > 0) {
    lines.push("", "Candidate profile (JSON):", JSON.stringify(profileJson));
  }
  return lines.join("\n");
}

/** Paylocity section for hierarchical GPT prompts — personal / workHistoryN / educationN. */
export function paylocitySectionKey(field: {
  key?: string;
  label?: string;
  inputName?: string;
}): string {
  const id = `${field.inputName || ""} ${field.key || ""}`;
  const wh =
    id.match(/workHistory[.\-][a-zA-Z]+[.\-](\d+)/i) ||
    id.match(/workHistory[.\-](?:companyName|position|responsibilities|reasonForLeaving|mayWeContactSupervisor|currentlyWorkingHere)[.\-](\d+)/i) ||
    id.match(/candidate-work-history-address-(\d+)/i) ||
    id.match(/workHistoryCompanyName(\d+)/i) ||
    id.match(/workHistoryPosition(\d+)/i) ||
    id.match(/txt-workHistory-(?:start|end)Date-(\d+)/i);
  if (wh) return `workHistory${Number(wh[1]) + 1}`;
  const ed =
    id.match(/educationHistory[.\-][a-zA-Z]+[.\-](\d+)/i) ||
    id.match(/educationHistory(?:Name|City|AreaOfStudy)(\d+)/i) ||
    id.match(/txt-educationHistory-graduationDate-(\d+)/i);
  if (ed) return `education${Number(ed[1]) + 1}`;
  if (/certificationsAndAwards/i.test(id)) return "education";
  return "personal";
}

export function paylocityGptPromptLabel(field: {
  label: string;
  key?: string;
  inputName?: string;
}): string {
  return `[${paylocitySectionKey(field)}] ${field.label}`;
}

/** Slim experience for Paylocity GPT — no descriptionLines (responsibilities filled locally). */
export function profileForPaylocityBatchPrompt(
  profile: Record<string, unknown> | null | undefined,
  opts?: { workHistoryIndexes?: number[] }
): Record<string, unknown> | null {
  if (!profile || !Object.keys(profile).length) return null;

  const wanted = opts?.workHistoryIndexes?.length
    ? new Set(opts.workHistoryIndexes)
    : null;

  const experience = Array.isArray(profile.experience)
    ? (profile.experience as Record<string, unknown>[])
        .map((job, index) => ({
          workHistoryIndex: index + 1,
          title: job.title,
          company: job.company,
          startDate: job.startDate,
          endDate: job.endDate,
          location: job.location,
        }))
        .filter((job) => !wanted || wanted.has(job.workHistoryIndex))
    : undefined;

  const education = Array.isArray(profile.education)
    ? (profile.education as Record<string, unknown>[]).map((ed, index) => ({
        educationIndex: index + 1,
        degree: ed.degree,
        school: ed.school,
        startDate: ed.startDate,
        endDate: ed.endDate,
      }))
    : undefined;

  const skills = Array.isArray(profile.skills)
    ? (profile.skills as { category?: string; skills?: string[] }[])
        .flatMap((g) => (g.skills ?? []).slice(0, 8))
        .slice(0, 40)
    : undefined;

  return {
    info: profile.info,
    title: profile.title,
    summary:
      typeof profile.summary === "string" ? profile.summary.slice(0, 500) : profile.summary,
    experience,
    education,
    certifications: profile.certifications,
    skills,
  };
}

/**
 * Paylocity-only batch prompt: hierarchical sections + compact {id,answer} output
 * so large forms fit GPT response limits (chunked by the caller).
 */
export function buildPaylocityBatchQuestionsJsonPrompt(params: {
  questions: Array<{
    label: string;
    inputName?: string;
    type?: string;
    options?: string[];
    choiceMode?: "single" | "multi" | "dropdown";
    preferredAnswer?: string;
    maxLength?: number;
    key?: string;
  }>;
  company?: string;
  title?: string;
  jdSnippet?: string;
  profile?: Record<string, unknown> | null;
  conditions?: string;
  batchPart?: { index: number; total: number };
}): string {
  const questionCount = params.questions.length;
  const slimQuestions = params.questions.map((q) => {
    const section = paylocitySectionKey(q);
    const id = (q.inputName || "").trim() || normalizeQuestionKey(q.label);
    const label = q.label.replace(/^\[[^\]]+\]\s*/, "").trim();
    const entry: Record<string, unknown> = {
      id,
      section,
      q: label,
    };
    const opts = (q.options ?? []).filter(Boolean);
    if (opts.length) entry.options = opts;
    if (q.maxLength && q.maxLength > 0) entry.max = q.maxLength;
    if (q.choiceMode === "dropdown" || q.type === "select") entry.type = "dropdown";
    else if (q.choiceMode === "single" || q.type === "radio") entry.type = "single";
    return entry;
  });

  const bySection = new Map<string, string[]>();
  for (const q of slimQuestions) {
    const section = String(q.section);
    const list = bySection.get(section) ?? [];
    list.push(String(q.id));
    bySection.set(section, list);
  }
  const sectionGuide = [...bySection.entries()].map(
    ([section, ids]) => `- ${section}: ${ids.join(", ")}`
  );

  const workIndexes = [
    ...new Set(
      params.questions
        .map((q) => paylocitySectionKey(q).match(/^workHistory(\d+)$/)?.[1])
        .filter(Boolean)
        .map((n) => Number(n))
    ),
  ];

  const exampleId = String(slimQuestions[0]?.id || "firstName");
  const exampleId2 = String(slimQuestions[1]?.id || exampleId);
  const batchNote =
    params.batchPart && params.batchPart.total > 1
      ? ` (batch ${params.batchPart.index + 1} of ${params.batchPart.total})`
      : "";

  const lines = [
    "You are completing a Paylocity job application form.",
    "Respond with ONLY valid JSON inside a ```json code block.",
    "Do not include any text outside the JSON code block.",
    "",
    "Sections (do not confuse fields across sections):",
    "personal = candidate contact + home address + SMS / applied-before / skills",
    "workHistoryN = ONE employer (company, title, employer location, dates, reference)",
    "educationN = ONE school",
    "",
    "Field ids in this batch:",
    ...sectionGuide,
    "",
    `Answer ALL ${questionCount} questions${batchNote} in ONE compact JSON array.`,
    `Exactly ${questionCount} objects. Use this SHORT shape (do NOT echo question/uniqids):`,
    `[{"id":"${exampleId}","answer":"<text>"},{"id":"${exampleId2}","answer":"<text>"}, ...]`,
    "",
    "Rules:",
    `- JSON array length must be ${questionCount}`,
    "- id must match the question id below exactly",
    "- answer: paste-ready text; for dropdown/single copy an option verbatim",
    "- Keep answers SHORT; no long essays in this batch",
    "- Phone: national digits only (US 10 digits), no +1",
    '- Address Line 2 / Referred by / unknown employer street/zip: "" — never "N/A"',
    "- personal address: use profile home (conditions / info)",
    '- Available to Start: "Immediately" if unsure',
    "- workHistoryN location: use that employer's profile.experience location — not home address",
    '- Country: United States for US cities — never "N/A"',
    '- County: infer when required (San Antonio→Bexar, Santa Monica→Los Angeles, McLean→Fairfax) or ""',
    '- School Type: exact option (usually "College / University")',
    "- Degree: exact option (PhD→Doctoral, BS→Bachelor, MS→Master)",
    "- Graduation Date: MM/YYYY (e.g. 05/2019)",
    "- No extra keys, no explanation",
  ];

  if (params.conditions?.trim()) {
    lines.push("- Follow the candidate answer conditions below for every answer");
  }
  appendPromptConditions(lines, params.conditions);
  lines.push(
    "",
    `Questions (${questionCount} total — answer all ${questionCount}):`,
    JSON.stringify(slimQuestions)
  );
  if (params.company) lines.push("", `Company: ${params.company}`);
  if (params.title) lines.push(`Role: ${params.title}`);
  if (params.jdSnippet) {
    lines.push("", "Job description excerpt:", params.jdSnippet.slice(0, 600));
  }
  const profileJson = profileForPaylocityBatchPrompt(params.profile, {
    workHistoryIndexes: workIndexes.length ? workIndexes : undefined,
  });
  if (profileJson && Object.keys(profileJson).length > 0) {
    lines.push("", "Candidate profile (JSON):", JSON.stringify(profileJson));
  }
  return lines.join("\n");
}
