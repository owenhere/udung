import { Document, Packer, Paragraph, TextRun } from "docx";

/** Build a minimal .docx from plain-text cover letter (for Greenhouse file upload). */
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

export function isCoverLetterQuestionLabel(label: string): boolean {
  const key = (label || "").trim().toLowerCase();
  return /cover letter|coverletter|motivation letter/.test(key);
}

export function extractCoverLetterTextFromAnswers(
  answers: Record<string, string>,
  labelHint?: string
): string {
  const labels = [
    labelHint,
    "Cover Letter",
    "cover letter",
    "Motivation Letter",
  ].filter((l): l is string => Boolean(l?.trim()));

  for (const label of labels) {
    const direct =
      answers[label]?.trim() ||
      answers[label.toLowerCase()]?.trim() ||
      answers[label.replace(/\s+/g, " ").toLowerCase()]?.trim();
    if (direct) return direct;
  }

  const synthetic =
    answers["gh-cover_letter_text"]?.trim() ||
    answers["workable-cover_letter_text"]?.trim();
  if (synthetic) return synthetic;

  for (const [key, value] of Object.entries(answers)) {
    if (!value?.trim()) continue;
    if (isCoverLetterQuestionLabel(key)) return value.trim();
  }

  return "";
}
