export interface QaJsonAnswer {
  question: string;
  answer: string;
}

export interface QaJsonBatchResponse {
  answers: QaJsonAnswer[];
}

function stripMarkdownCodeFences(raw: string): string {
  const text = (raw || "").trim();
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) return fenced[1].trim();
  const inline = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (inline) return inline[1].trim();
  return text;
}

function normalizeJsonText(raw: string): string {
  return raw
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/,\s*([}\]])/g, "$1");
}

function extractJsonCandidates(raw: string): string[] {
  const candidates: string[] = [];
  const stripped = stripMarkdownCodeFences(raw);
  if (stripped) candidates.push(stripped.trim());

  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRe.exec(raw)) !== null) {
    candidates.push(match[1].trim());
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
    try {
      return JSON.parse(normalizeJsonText(candidate));
    } catch {
      // try next candidate
    }
  }
  return null;
}

const BATCH_WRAPPER_KEYS = ["answers", "responses", "questions", "data", "results", "application_answers"];

function ingestBatchEntry(result: Record<string, string>, question: string, answer: string): void {
  const q = question.trim();
  const a = answer.trim();
  if (!q || !a) return;
  result[q] = a;
  result[normalizeQuestionKey(q)] = a;
  result[q.toLowerCase()] = a;
  const match = questionLabelForMatch(q);
  if (match && match !== q) {
    result[match] = a;
    result[normalizeQuestionKey(match)] = a;
    result[match.toLowerCase()] = a;
  }
}

function questionTextFromRow(row: Record<string, unknown>): string {
  for (const key of ["question", "label", "key", "name", "field", "title"]) {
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
    const question = questionTextFromRow(row);
    const answer = answerTextFromRow(row);
    if (question && answer) {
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
    questionLabels.forEach((label, index) => {
      const answer = coerceAnswerValue(parsed[index]);
      if (answer) ingestBatchEntry(result, label, answer);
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

/** Parse single-question JSON: { "question": "...", "answer": "..." } */
export function parseSingleQaJsonResponse(raw: string, expectedQuestion?: string): string {
  const parsed = tryParseJson(raw);
  if (parsed && typeof parsed === "object" && parsed !== null) {
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.answer === "string" && obj.answer.trim()) {
      return obj.answer.trim();
    }
  }

  const trimmed = stripMarkdownCodeFences(raw).trim();
  if (trimmed && !trimmed.startsWith("{")) {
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
  return text.includes("{") && text.includes('"') && text.length > 20;
}

/** Find a batch answer by exact, numbered, or fuzzy question label match. */
export function findBatchAnswerForLabel(
  batchAnswers: Record<string, string>,
  label: string,
  options?: { index?: number; questionLabels?: string[] }
): string | undefined {
  const coreLabel = questionLabelForMatch(label);
  const normalized = normalizeQuestionKey(coreLabel);

  const direct =
    batchAnswers[normalized] ||
    batchAnswers[normalizeQuestionKey(coreLabel)] ||
    batchAnswers[normalizeQuestionKey(label)] ||
    batchAnswers[coreLabel.toLowerCase()] ||
    batchAnswers[label.toLowerCase()] ||
    batchAnswers[label];
  if (direct) return direct;

  if (options?.index !== undefined) {
    const idx = options.index;
    const numeric =
      batchAnswers[String(idx + 1)] ||
      batchAnswers[String(idx)] ||
      batchAnswers[`${idx + 1}. ${label}`] ||
      batchAnswers[`${idx + 1}. ${coreLabel}`];
    if (numeric) return numeric;
  }

  let best: { score: number; value: string } | null = null;
  for (const [key, value] of Object.entries(batchAnswers)) {
    const keyNorm = normalizeQuestionKey(questionLabelForMatch(stripPromptDecorations(key)));
    if (!keyNorm) continue;
    if (keyNorm === normalized || keyNorm.includes(normalized) || normalized.includes(keyNorm)) {
      const score = Math.min(keyNorm.length, normalized.length);
      if (!best || score > best.score) best = { score, value };
    }
  }
  return best?.value;
}

export function applyBatchAnswersToFields(
  fields: Array<{ key: string; label: string }>,
  batchAnswers: Record<string, string>,
  existing: Record<string, string> = {}
): Record<string, string> {
  const answers = { ...existing };
  const questionLabels = fields.map((field) => field.label);

  fields.forEach((field, index) => {
    if (answers[field.key]) return;
    const ans = findBatchAnswerForLabel(batchAnswers, field.label, { index, questionLabels });
    if (!ans) return;
    const matchLabel = questionLabelForMatch(field.label);
    answers[field.key] = ans;
    const bareKey = field.key.replace(/^gh-/, "");
    if (bareKey) answers[bareKey] = ans;
    answers[field.label.toLowerCase()] = ans;
    answers[normalizeQuestionKey(field.label)] = ans;
    answers[normalizeQuestionKey(matchLabel)] = ans;
    answers[normalizeQuestionKey(stripPromptDecorations(field.label))] = ans;
    answers[matchLabel.toLowerCase()] = ans;
  });

  return answers;
}

/** Strip bracket hints and trailing description parentheses for answer matching. */
export function questionLabelForMatch(label: string): string {
  let core = stripPromptDecorations(label)
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[\u201C\u201D\u2018\u2019]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
  const idx = core.indexOf(" (");
  if (idx > 24) core = core.slice(0, idx).trim();
  // Long Greenhouse questions often include extra sentences after the main "?".
  if (core.length > 100) {
    const qIdx = core.indexOf("?");
    if (qIdx > 40) core = core.slice(0, qIdx + 1).trim();
  }
  return core;
}

/** True when the label is a standard profile/contact field — not an application question that mentions phone/email. */
export function isDirectProfileFieldLabel(label: string): boolean {
  const key = (label || "")
    .trim()
    .toLowerCase()
    .replace(/[\u200B-\u200D\uFEFF]/g, "");
  if (!key) return false;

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

  if (
    key.includes("full name") ||
    key === "name" ||
    /legal name/i.test(key) ||
    /preferred name/i.test(key) ||
    key.includes("first name") ||
    key.includes("last name")
  ) {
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

  if (key.includes("linkedin")) return key.length < 40;
  if (key.includes("resume") || key.includes("cv") || key.includes("curriculum") || key.includes("attachment")) {
    return true;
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

export function formatQuestionForPrompt(q: {
  label: string;
  type?: string;
  options?: string[];
  choiceMode?: "single" | "multi" | "dropdown";
  preferredAnswer?: string;
  maxLength?: number;
}): string {
  const opts = (q.options ?? []).filter(Boolean);
  const optsStr = opts.join(", ");
  const mode =
    q.choiceMode ??
    (q.type === "select" ? "dropdown" : q.type === "radio" ? "single" : q.type === "checkbox" ? "multi" : undefined);

  let base: string;
  if (mode === "multi") {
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
  } else {
    base = q.label;
    if (isPhoneQuestionForPrompt(q.label)) {
      base += " [phone — national number only, no country code or +1]";
    }
  }

  if (q.preferredAnswer?.trim()) {
    base += ` (preferred: ${q.preferredAnswer.trim()})`;
  }
  if (q.maxLength && q.maxLength > 0) {
    base += ` [max ${q.maxLength} characters]`;
  }
  return base;
}

export function buildBatchQuestionsJsonPrompt(params: {
  questions: Array<{
    label: string;
    type?: string;
    options?: string[];
    choiceMode?: "single" | "multi" | "dropdown";
    preferredAnswer?: string;
    maxLength?: number;
  }>;
  company?: string;
  title?: string;
  jdSnippet?: string;
  profile?: Record<string, unknown> | null;
  maxWords?: number;
  conditions?: string;
}): string {
  const maxWords = params.maxWords ?? 150;
  const formatted = params.questions.map((q) => formatQuestionForPrompt(q));
  const numbered = formatted.map((q, i) => `${i + 1}. ${q}`).join("\n");
  const exampleQuestion = params.questions[0]?.label || "Question text here";
  const personalHints = params.questions
    .filter((q) => q.preferredAnswer?.trim())
    .map((q) => `- ${q.label}: ${q.preferredAnswer!.trim()}`);
  const charLimits = params.questions
    .filter((q) => q.maxLength && q.maxLength > 0)
    .map((q) => `- ${q.label}: max ${q.maxLength} characters`);
  const lines = [
    "You are helping complete a job application form with multiple questions.",
    "Respond with ONLY valid JSON inside a ```json code block.",
    "Do not include any text outside the JSON code block.",
    "",
    "Required JSON shape — use each question label as the key and the answer as the value:",
    `{"${exampleQuestion.replace(/"/g, '\\"')}":"<paste-ready answer>"}`,
    "",
    "Rules:",
    "- JSON keys must exactly match the question label text (do not include the bracket hints or preferred hints)",
    "- For single-select / dropdown: answer with exactly one listed option — copy option text verbatim from the list",
    "- For multi-select: answer with comma-separated option texts copied verbatim from the list",
    "- When (preferred: ...) is shown, pick the listed option that best matches that intent; still copy exact option text, not the preferred phrase",
    `- Each value is plain text only (no markdown), max ${maxWords} words unless [max N characters] is shown — then stay within N characters`,
    "- For phone number fields: use the national number only (10 digits for US), no country code and no +1 prefix",
    "- No extra keys, no explanation, no nested objects",
  ];
  if (params.conditions?.trim()) {
    lines.push("- Follow the candidate answer conditions below for every answer");
  }
  appendPromptConditions(lines, params.conditions);
  lines.push("", "Questions:", numbered);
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
  if (params.jdSnippet) lines.push("", "Job description excerpt:", params.jdSnippet.slice(0, 2500));
  if (params.profile && Object.keys(params.profile).length > 0) {
    lines.push("", "Full candidate profile (JSON):", JSON.stringify(params.profile, null, 2));
  }
  return lines.join("\n");
}
