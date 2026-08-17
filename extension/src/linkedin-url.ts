/**
 * GPT sometimes emits contact fields as markdown (`[url](url)`) or with
 * escaped punctuation (`user\\@gmail.com`). Resume PDFs and ATS URL inputs
 * need the plain value.
 */

const MARKDOWN_LINK = /\[([^\]]*)\]\(\s*<?([^)\s>]+)>?\s*\)/;

export function normalizeEmail(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().replace(/\\+@/g, "@");
}

export function normalizeLinkedInUrl(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let value = raw.trim();
  if (!value) return "";

  const md = value.match(MARKDOWN_LINK);
  if (md) {
    const href = (md[2] || "").trim();
    const label = (md[1] || "").trim();
    value = href || label;
  }

  value = value
    .replace(/^<|>$/g, "")
    .replace(/\\([@._/-])/g, "$1")
    .trim()
    .replace(/[.,;]+$/g, "");

  const httpUrl = value.match(/https?:\/\/[^\s)\]>"']+/i);
  if (httpUrl && /[\[\]()]/.test(value)) {
    value = httpUrl[0].replace(/[.,;]+$/g, "");
  }

  if (!value) return "";

  if (!/^https?:\/\//i.test(value) && /linkedin\.com/i.test(value)) {
    value = `https://${value.replace(/^\/+/, "")}`;
  }

  return value;
}
