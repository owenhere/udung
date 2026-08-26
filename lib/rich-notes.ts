import DOMPurify from "dompurify";

const PURIFY = {
  ALLOWED_TAGS: [
    "p",
    "br",
    "div",
    "span",
    "b",
    "strong",
    "i",
    "em",
    "u",
    "s",
    "ul",
    "ol",
    "li",
    "a",
    "font",
    "h1",
    "h2",
    "h3",
    "h4",
    "blockquote",
    "table",
    "thead",
    "tbody",
    "tr",
    "td",
    "th",
  ],
  ALLOWED_ATTR: [
    "href",
    "target",
    "rel",
    "style",
    "face",
    "size",
    "class",
    "colspan",
    "rowspan",
  ],
  ALLOW_DATA_ATTR: false,
};

export function looksLikeHtml(value: string): boolean {
  return /<[a-z][\s\S]*>/i.test(value);
}

export function htmlToPlain(value: string): string {
  if (!value) return "";
  if (typeof document !== "undefined") {
    const el = document.createElement("div");
    el.innerHTML = value;
    return (el.textContent || "").replace(/\s+/g, " ").trim();
  }
  return value.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

const DROP_STYLE_RE =
  /(?:^|;)\s*(?:background(?:-color|-image)?|mso-highlight|mso-background|highlight|color|-webkit-text-fill-color|mso-color-alt|mso-style-textfill-fill-color|(?:min-|max-)?height|mso-height|mso-line-height-alt|line-height|margin(?:-top|-bottom|-left|-right)?|padding(?:-top|-bottom|-left|-right)?|overflow|position|top|bottom|left|right|float|text-indent|letter-spacing|transform|z-index|white-space|unicode-bidi|direction)\s*:[^;]*/gi;

const BIDI_MARKS = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g;

function stripThemeClashStyles(html: string): string {
  if (!html || typeof document === "undefined") return html;
  const wrap = document.createElement("div");
  wrap.innerHTML = html;
  wrap.querySelectorAll("*").forEach((el) => {
    el.removeAttribute("bgcolor");
    el.removeAttribute("background");
    el.removeAttribute("color");
    const style = el.getAttribute("style");
    if (!style) return;
    const next = style
      .replace(DROP_STYLE_RE, "")
      .replace(/^[;\s]+|[;\s]+$/g, "")
      .replace(/;;+/g, ";");
    if (next) el.setAttribute("style", next);
    else el.removeAttribute("style");
  });
  return wrap.innerHTML;
}

/** Keep family/bold/italic; drop oversized Word/Outlook type. */
function normalizePastedFonts(html: string): string {
  if (!html || typeof document === "undefined") return html;
  const wrap = document.createElement("div");
  wrap.innerHTML = html;
  wrap.querySelectorAll("h1,h2,h3,h4,h5,h6").forEach((el) => {
    const div = document.createElement("div");
    div.innerHTML = el.innerHTML;
    el.replaceWith(div);
  });
  // Google Calendar wraps the whole invite in <b style="font-weight:normal">.
  wrap.querySelectorAll("b,strong").forEach((el) => {
    const weight = (el.getAttribute("style") || "").toLowerCase();
    if (/font-weight\s*:\s*(normal|400)/.test(weight) || !(el as HTMLElement).style.fontWeight) {
      const fw = (el as HTMLElement).style.fontWeight;
      if (!fw || fw === "normal" || fw === "400") {
        el.replaceWith(...Array.from(el.childNodes));
      }
    }
  });
  wrap.querySelectorAll("table").forEach((table) => {
    const holder = document.createElement("div");
    table.querySelectorAll("tr").forEach((tr) => {
      const line = document.createElement("div");
      line.innerHTML = [...tr.querySelectorAll("td,th")]
        .map((cell) => cell.innerHTML)
        .join(" ");
      holder.appendChild(line);
    });
    table.replaceWith(...Array.from(holder.childNodes));
  });
  while (
    wrap.children.length === 1 &&
    wrap.children[0].tagName === "DIV" &&
    wrap.children[0].children.length > 0
  ) {
    wrap.replaceChildren(...Array.from(wrap.children[0].childNodes));
  }
  wrap.querySelectorAll("*").forEach((el) => {
    if (el.tagName === "FONT") el.setAttribute("size", "3");
    const style = el.getAttribute("style");
    if (!style) return;
    const family =
      /font-family\s*:\s*([^;]+)/i.exec(style)?.[1]?.trim() ||
      /(?:^|;)\s*font\s*:[^;]*?["']?([\w][\w\s-]+)["']?\s*$/i.exec(style)?.[1]?.trim();
    const kept = style
      .replace(/font-size\s*:[^;]*/gi, "")
      .replace(/(?:^|;)\s*font\s*:[^;]*/gi, "")
      .replace(/font-family\s*:[^;]*/gi, "")
      .replace(/^[;\s]+|[;\s]+$/g, "")
      .replace(/;;+/g, ";");
    const parts = [kept, family ? `font-family: ${family}` : ""]
      .filter(Boolean)
      .join("; ");
    if (parts) el.setAttribute("style", parts);
    else el.removeAttribute("style");
  });
  return wrap.innerHTML;
}

export function sanitizeNotesHtml(html: string): string {
  if (!html) return "";
  if (typeof window === "undefined") return html;
  return stripThemeClashStyles(DOMPurify.sanitize(html, PURIFY));
}

/** Pull the useful fragment out of Word/Outlook clipboard HTML. */
export function extractPastedHtml(raw: string): string {
  let html = raw;
  const body = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  if (body) html = body[1];
  html = html.replace(/<!--[\s\S]*?-->/g, "");
  html = html.replace(/<style[\s\S]*?<\/style>/gi, "");
  html = html.replace(/<xml[\s\S]*?<\/xml>/gi, "");
  html = html.replace(/<o:p>\s*<\/o:p>/gi, "");
  html = html.replace(/<\/?o:[^>]*>/gi, "");
  return normalizePastedFonts(sanitizeNotesHtml(html));
}

export function escapePlainToHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "<br>");
}

function escapeText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** One block per line so Enter after paste goes after the last line, not after the title. */
export function notesHtmlFromPlain(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").replace(BIDI_MARKS, "").split("\n");
  return lines
    .map((line) => {
      const linked = escapeText(line).replace(
        /(https?:\/\/[^\s<]+)/g,
        (url) => {
          const href = url.replace(/[.,;]+$/, "");
          return `<a href="${href}">${href}</a>`;
        }
      );
      return `<div>${linked || "<br>"}</div>`;
    })
    .join("");
}
