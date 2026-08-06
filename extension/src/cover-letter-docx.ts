import { Document, Packer, Paragraph, TextRun } from "docx";

export const COVER_LETTER_DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export const COVER_LETTER_DOCX_FILENAME = "cover-letter.docx";

/** Synthetic answer key used when GPT writes cover-letter text for a required file upload. */
export const COVER_LETTER_TEXT_ANSWER_KEY = "cover_letter_text";

/** Build a minimal .docx from plain-text cover letter (for ATS file upload). */
export async function buildCoverLetterDocx(plainText: string): Promise<ArrayBuffer> {
  const blocks = plainText
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean);

  const children =
    blocks.length > 0
      ? blocks.map(
          (text) =>
            new Paragraph({
              children: [new TextRun(text)],
              spacing: { after: 200 },
            })
        )
      : [
          new Paragraph({
            children: [new TextRun(plainText.trim())],
          }),
        ];

  const doc = new Document({
    sections: [{ children }],
  });

  return Packer.toArrayBuffer(doc);
}

/**
 * True for a cover-letter *file-upload* label (short), not long legal questions
 * or portfolio URL fields that merely mention "cover letter".
 */
export function isCoverLetterFileFieldLabel(label: string): boolean {
  const key = (label || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!key) return false;
  if (!/(cover\s*letter|coverletter|motivation\s*letter)/.test(key)) return false;
  if (key.length > 90) return false;
  if (
    /privacy|acknowledg|consent|accuracy|misrepresent|questionnaire|assessment|recording|candidate privacy/i.test(
      key
    )
  ) {
    return false;
  }
  // URL / portfolio combo fields (Ashby etc.) are not file uploads.
  if (
    /portfolio\s*\/\s*cover|supporting documents|http|website|url\b|link to/i.test(key) &&
    !/upload|attach|file|document upload/i.test(key)
  ) {
    return false;
  }
  return true;
}

/** @deprecated Use isCoverLetterFileFieldLabel — kept for imports that mean file-field labels. */
export function isCoverLetterQuestionLabel(label: string): boolean {
  return isCoverLetterFileFieldLabel(label);
}

export function extractCoverLetterTextFromAnswers(
  answers: Record<string, string>,
  labelHint?: string
): string {
  const synthetic =
    answers[COVER_LETTER_TEXT_ANSWER_KEY]?.trim() ||
    answers["gh-cover_letter_text"]?.trim() ||
    answers["workable-cover_letter_text"]?.trim();
  if (synthetic) return synthetic;

  const labels = [
    labelHint,
    "Cover Letter",
    "cover letter",
    "Motivation Letter",
  ].filter((l): l is string => Boolean(l?.trim() && isCoverLetterFileFieldLabel(l)));

  for (const label of labels) {
    const direct =
      answers[label]?.trim() ||
      answers[label.toLowerCase()]?.trim() ||
      answers[label.replace(/\s+/g, " ").toLowerCase()]?.trim();
    if (direct) return direct;
  }

  return "";
}
