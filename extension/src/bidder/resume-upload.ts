export type ResumeUploadResult = {
  ok: boolean;
  uploaded?: number;
  error?: string;
};

/** Runs inside the job application page. Keep this function self-contained for script injection. */
export function uploadResumeInPage(pdfBase64: string): ResumeUploadResult {
  const isResumeText = (text: string) => /resume|r[ée]sum[ée]|curriculum|\bcv\b/.test(text);
  const isCoverLetterText = (text: string) => /cover\s*letter|coverletter|motivation letter/.test(text);
  const isOtherDocument = (text: string) =>
    /portfolio|transcript|writing sample|certificate|photo|avatar|passport|identification|recommendation/.test(text);

  const specificText = (input: HTMLInputElement) => {
    const parts: string[] = [
      input.name,
      input.id,
      input.getAttribute("aria-label") || "",
      input.getAttribute("data-ui") || "",
      input.getAttribute("data-testid") || "",
      input.getAttribute("data-automation-id") || "",
      input.getAttribute("data-qa") || "",
      input.title || "",
    ];
    if (input.labels) {
      for (const label of Array.from(input.labels)) parts.push(label.textContent || "");
    }
    const labelledBy = input.getAttribute("aria-labelledby");
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        const el = input.ownerDocument.getElementById(id);
        if (el) parts.push(el.textContent || "");
      }
    }
    const wrappingLabel = input.closest("label");
    if (wrappingLabel) parts.push(wrappingLabel.textContent || "");
    return parts.join(" ").replace(/\s+/g, " ").trim().toLowerCase();
  };

  const nearbyText = (input: HTMLInputElement) => {
    const parts: string[] = [];
    const container = input.closest(
      "label, fieldset, .field, .form-group, .application-question, .application-field, [class*='upload'], [class*='file'], [data-ui], li"
    );
    if (container && container.querySelectorAll('input[type="file"]').length <= 1) {
      const text = (container.textContent || "").replace(/\s+/g, " ").trim();
      if (text.length > 0 && text.length <= 280) parts.push(text);
    }
    const parent = input.parentElement;
    if (parent) {
      const text = (parent.textContent || "").replace(/\s+/g, " ").trim();
      if (text.length > 0 && text.length <= 220) parts.push(text);
      const prev = parent.previousElementSibling;
      if (prev) {
        const prevText = (prev.textContent || "").replace(/\s+/g, " ").trim();
        if (prevText.length > 0 && prevText.length <= 180) parts.push(prevText);
      }
    }
    const sibling = input.previousElementSibling;
    if (sibling) {
      const text = (sibling.textContent || "").replace(/\s+/g, " ").trim();
      if (text.length > 0 && text.length <= 180) parts.push(text);
    }
    let node: HTMLElement | null = input.parentElement;
    for (let i = 0; i < 4 && node; i += 1) {
      if (node.querySelectorAll('input[type="file"]').length > 1) break;
      const heading = node.querySelector("label, legend, h2, h3, h4, .label, [class*='label']");
      if (heading && node.contains(input)) {
        const text = (heading.textContent || "").replace(/\s+/g, " ").trim();
        if (text.length > 0 && text.length <= 120) parts.push(text);
      }
      node = node.parentElement;
    }
    return parts.join(" ").replace(/\s+/g, " ").trim().toLowerCase();
  };

  const scoreInput = (input: HTMLInputElement) => {
    const specific = specificText(input);
    const nearby = nearbyText(input);
    if (isCoverLetterText(specific) || isOtherDocument(specific)) return -10;
    if (isResumeText(specific)) return 10;
    if ((isCoverLetterText(nearby) || isOtherDocument(nearby)) && !isResumeText(nearby)) return -8;
    if (isResumeText(nearby) && !isCoverLetterText(nearby)) return 6;
    if (isResumeText(nearby) && isCoverLetterText(nearby)) return 0;
    return 1;
  };

  const collectFileInputs = () => {
    const found: HTMLInputElement[] = [];
    const seen = new Set<HTMLInputElement>();
    const visit = (root: Document | ShadowRoot | Element) => {
      root.querySelectorAll('input[type="file"]').forEach((el) => {
        if (!(el instanceof HTMLInputElement) || seen.has(el)) return;
        seen.add(el);
        found.push(el);
      });
      root.querySelectorAll("*").forEach((el) => {
        if (el.shadowRoot) visit(el.shadowRoot);
      });
    };
    visit(document);
    return found;
  };

  const inputs = collectFileInputs();
  if (!inputs.length) {
    return { ok: false, error: "No resume upload found on this page" };
  }

  const scored = inputs.map((input) => ({
    input,
    score: scoreInput(input),
    specific: specificText(input),
    nearby: nearbyText(input),
  }));
  let chosen = scored.filter((item) => item.score >= 6).map((item) => item.input);
  if (!chosen.length) {
    const possible = scored.filter(
      (item) =>
        item.score > 0 &&
        !isCoverLetterText(`${item.specific} ${item.nearby}`) &&
        !isOtherDocument(item.specific)
    );
    if (possible.length === 1) chosen = [possible[0].input];
  }
  if (!chosen.length) {
    return { ok: false, error: "Could not find the resume upload on this page" };
  }

  const binary = atob(pdfBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  const file = new File([bytes], "resume.pdf", { type: "application/pdf", lastModified: Date.now() });

  let uploaded = 0;
  for (const input of chosen) {
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    if (input.files?.[0]?.name === "resume.pdf") uploaded += 1;
  }

  if (!uploaded) return { ok: false, error: "The resume upload did not accept resume.pdf" };
  return { ok: true, uploaded };
}
