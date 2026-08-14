import {
  collectFormFieldsAsync,
  fillBidForm,
} from "./bid/shared/form";
import { detectPlatformFromUrl } from "./bid/shared/platform";
import { filterScanFieldsForPlatform } from "./bid/shared/handlers";
import { greenhouseRemixRequiredCustomFieldNames, isGreenhouseCustomQuestionKey } from "./bid/platforms/greenhouse";
import { isGreenhouseRemixEmbedForm } from "./bid/platforms/greenhouse/remix";
import { exportLeverCardTemplatesFromDom } from "./bid/platforms/lever";
import { collectWorkableApiScanFields, collectWorkableFormFieldsAsync } from "./bid/platforms/workable";
import { prepareBidPage } from "./bid/shared/navigate";
import { isBidApplicationSubmitted } from "./bid/shared/submit";
import { extractValidJsonString, parseSingleQaJsonResponse } from "./chatgpt-parse";
import type { BidJobProfileInfo, BidPlatform } from "./bid/shared/api";

/** Content script uses shared QA JSON parser from chatgpt-parse (bundled by esbuild). */

type ContentMessage =
  | { action: "getSelection" }
  | { action: "extractAutoFillJob" }
  | { action: "collectJobUrls"; maxJobs: number; excludeUrls?: string[] }
  | { action: "markJobApplied" }
  | { action: "scanBidForm"; platform?: BidPlatform }
  | { action: "prepareBidPage"; platform?: BidPlatform }
  | {
      action: "fillBidForm";
      platform: BidPlatform;
      profileInfo: BidJobProfileInfo;
      resumeProfile?: Record<string, unknown> | null;
      answers: Record<string, string>;
      pdfBytes?: number[];
      pdfFilename?: string | null;
      autoSubmit?: boolean;
      fillMode?: "all" | "profile" | "answers";
      profileId?: string;
      companyName?: string;
      scanFields?: Array<{
        key: string;
        label: string;
        options?: string[];
        resolvedAnswer?: string;
      }>;
      greenhouseRemixEmbed?: boolean;
      gptQuestionLabels?: string[];
      coverLetterDocxBytes?: number[];
      leverCardAnswers?: Record<string, string>;
      cardTemplates?: Record<
        string,
        Array<{ label: string; type: string; options?: string[] }>
      >;
      bidDebug?: {
        answerKeyCount?: number;
        cardTemplateCardCount?: number;
        leverCardAnswerCount?: number;
        street?: string;
        sponsorship?: string;
      };
    }
  | { action: "bidPing" }
  | { action: "checkBidSubmitted"; platform: BidPlatform }
  | { action: "chatgptPing" }
  | {
      action: "chatgptNewChat";
      initialPrompt?: string;
      delayMsAfterCreate?: number;
      timeoutMs?: number;
    }
  | {
      action: "chatgptSubmitPrompt";
      prompt: string;
      delayMsBeforePoll?: number;
      delayMsAfterDone?: number;
      timeoutMs?: number;
      /** Background already filled the composer via CDP — only send + wait. */
      preFilled?: boolean;
    }
  | { action: "chatgptFocusComposer" }
  | {
      action: "highlightKeywords";
      positive: string[];
      negative: string[];
    };

type ContentResponse =
  | {
      ok: true;
      selection?: string;
      isChatGpt?: boolean;
      slot?: "resume" | "bidqa";
      code?: string;
      raw?: string;
      negativeCount?: number;
      positiveCount?: number;
      company?: string;
      title?: string;
      description?: string;
      link?: string;
      salary?: string;
      jobUrls?: string[];
      fields?: { label: string; key: string; type: string }[];
      filledCount?: number;
      unanswered?: { label: string; key: string; suggestedCategory: string }[];
      submitted?: boolean;
      captchaRequired?: boolean;
      submitClicked?: boolean;
      verificationRequired?: boolean;
      error?: string;
      steps?: number;
      formReady?: boolean;
      greenhouseRemixEmbed?: boolean;
      alreadySubmitted?: boolean;
      cardTemplates?: Record<
        string,
        Array<{ label: string; type: string; options?: string[] }>
      >;
    }
  | { ok: false; error: string };

const HIGHLIGHT_CLASS_NEGATIVE = "herex-highlight-negative";
const HIGHLIGHT_CLASS_POSITIVE = "herex-highlight-positive";

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Click "Already Applied" button to hide job from search
async function markJobAsApplied(): Promise<{ ok: boolean; error?: string }> {
  try {
    // Find the "not interest" button that triggers the dropdown
    const triggerButton = document.querySelector('button[class*="index_not-interest-button"]') as HTMLButtonElement;
    if (!triggerButton) {
      return { ok: false, error: "Could not find dropdown trigger button" };
    }

    // Click to open dropdown
    triggerButton.click();
    console.log("[markJobAsApplied] Clicked dropdown trigger");

    // Wait for dropdown menu to appear (increased wait time)
    await sleep(800);

    // Find the menu item
    const appliedMenuItem = document.querySelector('li[data-menu-id*="applied"]') as HTMLElement;
    if (!appliedMenuItem) {
      console.error("[markJobAsApplied] Could not find li[data-menu-id*='applied']");
      return { ok: false, error: "Could not find 'Already Applied' menu item" };
    }

    // Find the span inside the li and click it
    const spanElement = appliedMenuItem.querySelector('span') as HTMLElement;
    if (!spanElement) {
      console.error("[markJobAsApplied] Could not find span inside menu item");
      return { ok: false, error: "Could not find span element" };
    }

    // Click the span element (this is what triggers the action)
    spanElement.click();
    console.log("[markJobAsApplied] Clicked span inside 'Already Applied' menu item");

    // Wait for the action to complete
    await sleep(500);

    return { ok: true };
  } catch (err) {
    console.error("[markJobAsApplied] Error:", err);
    return { ok: false, error: err instanceof Error ? err.message : "Unknown error" };
  }
}

function clearHighlights(): void {
  document.querySelectorAll(`.${HIGHLIGHT_CLASS_NEGATIVE}, .${HIGHLIGHT_CLASS_POSITIVE}`).forEach((el) => {
    const parent = el.parentNode;
    if (!parent) return;
    const text = document.createTextNode(el.textContent ?? "");
    parent.replaceChild(text, el);
    parent.normalize();
  });
}

function wrapMatchesInTextNode(
  textNode: Text,
  regex: RegExp,
  className: string,
  backgroundColor: string
): void {
  const text = textNode.textContent ?? "";
  const matches: { index: number; length: number }[] = [];
  let m: RegExpExecArray | null;
  const re = new RegExp(regex.source, "gi");
  while ((m = re.exec(text)) !== null) {
    matches.push({ index: m.index, length: m[0].length });
  }
  if (matches.length === 0) return;
  const parent = textNode.parentNode;
  if (!parent || parent instanceof HTMLScriptElement || parent instanceof HTMLStyleElement) return;
  const frag = document.createDocumentFragment();
  let lastEnd = 0;
  for (const { index, length } of matches) {
    if (index > lastEnd) {
      frag.appendChild(document.createTextNode(text.slice(lastEnd, index)));
    }
    const span = document.createElement("span");
    span.className = className;
    span.style.backgroundColor = backgroundColor;
    span.textContent = text.slice(index, index + length);
    frag.appendChild(span);
    lastEnd = index + length;
  }
  if (lastEnd < text.length) {
    frag.appendChild(document.createTextNode(text.slice(lastEnd)));
  }
  parent.replaceChild(frag, textNode);
}

function highlightPage(negativeKeywords: string[], positiveKeywords: string[]): { negativeCount: number; positiveCount: number } {
  clearHighlights();
  const negFiltered = negativeKeywords.map((k) => k.trim().toLowerCase()).filter(Boolean);
  const posFiltered = positiveKeywords.map((k) => k.trim().toLowerCase()).filter(Boolean);
  if (negFiltered.length === 0 && posFiltered.length === 0) {
    return { negativeCount: 0, positiveCount: 0 };
  }

  const negRegex = negFiltered.length > 0 ? new RegExp(negFiltered.map(escapeRegex).join("|"), "gi") : null;
  const posRegex = posFiltered.length > 0 ? new RegExp(posFiltered.map(escapeRegex).join("|"), "gi") : null;

  const walker = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (p.closest("script, style, noscript") || p.closest(`.${HIGHLIGHT_CLASS_NEGATIVE}, .${HIGHLIGHT_CLASS_POSITIVE}`)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    }
  );

  const textNodes: Text[] = [];
  let n: Node | null;
  while ((n = walker.nextNode()) !== null) {
    if (n.textContent && n.textContent.trim().length > 0) textNodes.push(n as Text);
  }

  for (const textNode of textNodes) {
    if (negRegex) {
      wrapMatchesInTextNode(textNode, negRegex, HIGHLIGHT_CLASS_NEGATIVE, "rgba(220, 38, 38, 0.35)");
    }
  }

  const textNodesAfterNeg: Text[] = [];
  const walker2 = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (p.closest("script, style, noscript") || p.closest(`.${HIGHLIGHT_CLASS_NEGATIVE}`)) {
          return NodeFilter.FILTER_REJECT;
        }
        if (p.closest(`.${HIGHLIGHT_CLASS_POSITIVE}`)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    }
  );
  while ((n = walker2.nextNode()) !== null) {
    if (n.textContent && n.textContent.trim().length > 0) textNodesAfterNeg.push(n as Text);
  }

  for (const textNode of textNodesAfterNeg) {
    if (posRegex) {
      wrapMatchesInTextNode(textNode, posRegex, HIGHLIGHT_CLASS_POSITIVE, "rgba(22, 163, 74, 0.35)");
    }
  }

  return {
    negativeCount: document.querySelectorAll(`.${HIGHLIGHT_CLASS_NEGATIVE}`).length,
    positiveCount: document.querySelectorAll(`.${HIGHLIGHT_CLASS_POSITIVE}`).length,
  };
}

const SELECTORS = {
  input: [
    'form[data-type="unified-composer"] div#prompt-textarea.ProseMirror[contenteditable="true"]',
    'form[data-type="unified-composer"] div#prompt-textarea[contenteditable="true"]',
    'form[data-type="unified-composer"] div.ProseMirror[contenteditable="true"]',
    'div#prompt-textarea.ProseMirror[contenteditable="true"]',
    'div#prompt-textarea[contenteditable="true"]',
    'div.ProseMirror[contenteditable="true"][role="textbox"]',
    'div.ProseMirror[contenteditable="true"][id="prompt-textarea"]',
    "textarea#prompt-textarea",
    "textarea[name='prompt-textarea']",
    "textarea[data-id='root']",
  ],
  sendBtn: [
    "button[data-testid='send-button']",
    "#composer-submit-button",
    "button[aria-label='Send prompt']",
    "button[aria-label='Send message']",
    'form[data-type="unified-composer"] button[data-testid="send-button"]',
    'form[data-type="unified-composer"] button#composer-submit-button',
    'form[data-type="unified-composer"] button.composer-submit-button-color[aria-label="Send prompt"]',
    'form[data-type="unified-composer"] button.composer-submit-button-color[aria-label="Send message"]',
    'form[data-type="unified-composer"] button[aria-label*="Send"]',
  ],
  newChatBtn: [
    '[data-testid="create-new-chat-button"]',
    'a[data-testid="create-new-chat-button"]',
    'a[href="/"][data-sidebar-item="true"]',
  ],
  stopBtn: [
    "button[data-testid='stop-button']",
    "button[aria-label='Stop answering']",
    "button[aria-label='Stop streaming']",
    "button[aria-label='Stop generating']",
    'button[aria-label*="Stop answering" i]',
    'button[aria-label*="Stop generating" i]',
    'button[aria-label*="Stop streaming" i]',
    'form[data-type="unified-composer"] button[data-testid="stop-button"]',
    'form[data-type="unified-composer"] button[aria-label*="Stop" i]',
  ],
  assistantMsg: [
    'section[data-turn="assistant"]',
    '[data-testid^="conversation-turn-"][data-turn="assistant"]',
    '[data-message-author-role="assistant"]',
    '[data-testid="assistant-message"]',
    ".agent-turn",
    '[data-testid*="conversation-turn"]:has([data-message-author-role="assistant"])',
  ],
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFirstElement<T extends Element>(selectors: string[]): T | null {
  for (const selector of selectors) {
    const el = document.querySelector(selector);
    if (el) return el as T;
  }
  return null;
}

function isVisibleElement(el: Element): boolean {
  const html = el as HTMLElement;
  const style = window.getComputedStyle(html);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return false;
  }
  if (html.getAttribute("aria-hidden") === "true") return false;
  const rect = html.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return false;
  return true;
}

/** Prefer the visible ChatGPT composer (ProseMirror div), not the hidden fallback textarea. */
function getPromptInput(): HTMLElement | null {
  const composer = document.querySelector('form[data-type="unified-composer"]');
  if (composer) {
    const inComposer =
      composer.querySelector<HTMLElement>(
        'div#prompt-textarea[contenteditable="true"], div.ProseMirror[contenteditable="true"]'
      ) ?? null;
    if (inComposer && isVisibleElement(inComposer)) return inComposer;
  }

  for (const selector of SELECTORS.input) {
    const matches = document.querySelectorAll(selector);
    for (const el of matches) {
      if (!(el instanceof HTMLElement)) continue;
      if (el instanceof HTMLTextAreaElement) {
        if (el.style.display === "none") continue;
        if (!isVisibleElement(el)) continue;
        return el;
      }
      if (el.getAttribute("contenteditable") !== "true") continue;
      // ProseMirror can report odd computed visibility during layout; prefer it when present.
      if (!isVisibleElement(el) && el.getBoundingClientRect().height <= 0) continue;
      return el;
    }
  }
  return null;
}

function isVoiceOrDictationButton(btn: HTMLButtonElement): boolean {
  const label = (btn.getAttribute("aria-label") ?? "").toLowerCase();
  return /^(start )?voice|start dictation|dictation|microphone|speak/.test(label);
}

function getSendButton(): HTMLButtonElement | null {
  const hasText = getComposerPromptText().length > 0;

  for (const selector of SELECTORS.sendBtn) {
    const btn = document.querySelector(selector);
    if (!(btn instanceof HTMLButtonElement) || btn.disabled) continue;
    if (isVoiceOrDictationButton(btn)) continue;
    return btn;
  }

  const composer = document.querySelector('form[data-type="unified-composer"]');
  if (composer) {
    const buttons = composer.querySelectorAll<HTMLButtonElement>(
      'button.composer-submit-button-color, button[data-testid="send-button"], button#composer-submit-button, [grid-area="trailing"] button'
    );
    for (const btn of buttons) {
      if (btn.disabled || isVoiceOrDictationButton(btn)) continue;
      const label = (btn.getAttribute("aria-label") ?? "").toLowerCase();
      if (label.includes("send") || label.includes("submit")) return btn;
      // After text is entered, ChatGPT replaces Voice with an unlabeled/icon send control.
      if (hasText && btn.classList.contains("composer-submit-button-color")) return btn;
    }
  }
  return null;
}

function clickNewChatButton(): boolean {
  const btn = getFirstElement<HTMLElement>(SELECTORS.newChatBtn);
  if (!btn) return false;
  btn.click();
  return true;
}

function isChatGptPage(): boolean {
  return /(^|\.)chatgpt\.com$/i.test(location.hostname) || /(^|\.)chat\.openai\.com$/i.test(location.hostname);
}

/**
 * Session A/B identity. Prefer window.name set by the dashboard iframe
 * (name="chatgpt-resume" | "chatgpt-bidqa") — that is per-frame and survives SPA nav.
 * Do NOT use sessionStorage: both chatgpt.com iframes share it and overwrite each other.
 */
function getHerexSlot(): "resume" | "bidqa" | null {
  if (!isChatGptPage()) return null;
  if (window.name === "chatgpt-resume") return "resume";
  if (window.name === "chatgpt-bidqa") return "bidqa";
  try {
    const fromQuery = new URLSearchParams(location.search).get("herex_slot");
    if (fromQuery === "resume" || fromQuery === "bidqa") {
      // Re-assert frame name if the parent set it but something cleared window.name.
      return fromQuery;
    }
  } catch {
    // ignore
  }
  return null;
}

function isJobrightPage(): boolean {
  return /(^|\.)jobright\.ai$/i.test(location.hostname);
}

function isIndeedPage(): boolean {
  return /(^|\.)indeed\.com$/i.test(location.hostname);
}

function innerTextTrim(el: Element | null | undefined): string {
  if (!el) return "";
  return (el as HTMLElement).innerText?.trim() ?? "";
}

/** DOM scrape for jobright.ai job detail pages (selectors match their current layout). */
function extractJobrightJobFromDom(): { company: string; title: string; description: string; link: string; salary: string } {
  try {
    // Filter function to avoid promotional content
    const isPromoContent = (text: string): boolean => {
      const promoKeywords = ['up next', 'deep dive', 'save my spot', 'register', 'webinar', 'event'];
      return promoKeywords.some(keyword => text.toLowerCase().includes(keyword));
    };

    // Extract company - try multiple strategies
    let company = "";
    const companySelectors = [
      "h2 span",
      '[class*="company-name"]',
      'h2[class*="company"]',
      'div[class*="company"] h2',
    ];
    for (const selector of companySelectors) {
      try {
        const text = innerTextTrim(document.querySelector(selector));
        if (text && !isPromoContent(text) && text.length < 100 && text.length > 1) {
          company = text.replace(/·.*$/, '').trim(); // Remove "· 5 hours ago" suffix
          break;
        }
      } catch {
        continue;
      }
    }

  // Extract title - filter out promo content (check only first 5 h1 elements)
  let title = "";
  const titleElements = Array.from(document.querySelectorAll("h1")).slice(0, 5);
  for (const el of titleElements) {
    const text = innerTextTrim(el);
    if (text && !isPromoContent(text) && text.length > 5 && text.length < 200) {
      title = text;
      break;
    }
  }

  // Extract description sections
  const companySummary = innerTextTrim(document.querySelector('div[class^="index_company-summary"]'));
  
  // Find sections with actual job content (not promo) - limit to first 10 sections
  const sections = Array.from(document.querySelectorAll("section")).slice(0, 10);
  const contentSections = sections.filter(section => {
    const text = innerTextTrim(section);
    return text.length > 50 && !isPromoContent(text);
  });
  
  const responsibilities = contentSections.length > 0 ? innerTextTrim(contentSections[0]) : "";
  const qualification = innerTextTrim(document.querySelector("section #skills-section"));

  // Extract apply link - try multiple strategies
  let link = "";
  const linkSelectors = [
    'a[class^="index_origin"]',
    'a:has-text("Apply on Employer Site")',
    'a[href*="apply"]',
    'button:has-text("APPLY NOW")',
  ];
  for (const selector of linkSelectors) {
    try {
      const linkEl = document.querySelector(selector) as HTMLAnchorElement | null;
      if (linkEl?.href && !linkEl.href.includes('jobright.ai')) {
        link = linkEl.href.trim();
        break;
      }
    } catch {
      continue;
    }
  }

  // Extract salary/compensation - use more targeted selectors
  let salary = "";
  try {
    // Look for salary in specific areas only (top of job posting)
    const jobInfoArea = document.querySelector('main, [class*="job-detail"], [class*="job-info"]');
    const targetArea = jobInfoArea || document.body;
    
    // Search only first 100 elements for performance
    const salaryElements = targetArea.querySelectorAll('[class*="salary"], [class*="compensation"], span, div');
    const maxCheck = Math.min(salaryElements.length, 100);
    
    for (let i = 0; i < maxCheck; i++) {
      const el = salaryElements[i];
      const text = innerTextTrim(el);
      if (text && text.includes('$') && (text.includes('/yr') || text.includes('/hr') || text.includes('K') || text.match(/\d{2,3},?\d{3}/)) && text.length < 100) {
        salary = text;
        break;
      }
    }
    
    // Also look for experience/seniority info - limited search
    const infoSelectors = '[class*="position"], [class*="info"], [class*="level"], [class*="experience"]';
    const infoElements = targetArea.querySelectorAll(infoSelectors);
    const maxInfoCheck = Math.min(infoElements.length, 50);
    
    for (let i = 0; i < maxInfoCheck; i++) {
      const el = infoElements[i];
      const text = innerTextTrim(el);
      if (text && (text.includes('years exp') || text.includes('Level') || text.match(/\d+\+?\s*years/i)) && text.length < 150) {
        salary = salary ? `${salary}\n${text}` : text;
        break;
      }
    }
  } catch (e) {
    console.error("[JobRight Scraper] Salary extraction error:", e);
    salary = "";
  }

  const parts = [companySummary, responsibilities, qualification].filter((p) => p.length > 0);
  const description = parts.join("\n\n");

  // Log warning if critical fields are missing
  if (!company || !title || description.length < 50) {
    console.warn("[JobRight Scraper] Incomplete extraction:", { 
      company: company || "(empty)", 
      title: title || "(empty)", 
      descriptionLength: description.length,
      link: link || "(empty)"
    });
  }

  return { company, title, description, link, salary };
  } catch (error) {
    console.error("[JobRight Scraper] Fatal error during extraction:", error);
    // Return empty result on fatal error
    return { company: "", title: "", description: "", link: "", salary: "" };
  }
}

/** DOM scrape for indeed.com job view pages. */
function extractIndeedJobFromDom(): { company: string; title: string; description: string; link: string; salary: string } {
  const companyEl = document.querySelector(
    'div[data-testid="inlineHeader-companyName"] a'
  ) as HTMLAnchorElement | null;
  const company = innerTextTrim(companyEl);

  const title = document.querySelector('[data-testid="jobsearch-JobInfoHeader-title"] span')?.firstChild?.textContent ?? "";

  const description = innerTextTrim(document.querySelector("#jobDescriptionText"));

  // Extract salary
  let salary = "";
  try {
    const salaryEl = document.querySelector('[data-testid="inlineHeader-salary"]');
    if (salaryEl) {
      salary = innerTextTrim(salaryEl);
    }
  } catch {
    salary = "";
  }

  let link = "";
  if (companyEl?.href) {
    try {
      const fromjk = new URL(companyEl.href, location.origin).searchParams.get("fromjk");
      if (fromjk) {
        link = `https://www.indeed.com/viewjob?jk=${encodeURIComponent(fromjk)}`;
      }
    } catch {
      /* ignore */
    }
  }
  if (!link) {
    try {
      const jk = new URL(location.href).searchParams.get("jk");
      if (jk) {
        link = `https://www.indeed.com/viewjob?jk=${encodeURIComponent(jk)}`;
      }
    } catch {
      /* ignore */
    }
  }

  return { company, title, description, link, salary };
}

type ExtractedJob = { company: string; title: string; description: string; link: string; salary: string };

function extractJobForAutoFill():
  | { ok: true; data: ExtractedJob; linkForForm: string }
  | { ok: false; error: string } {
  if (isJobrightPage()) {
    const data = extractJobrightJobFromDom();
    return { ok: true, data, linkForForm: "" };
  }
  if (isIndeedPage()) {
    const data = extractIndeedJobFromDom();
    return { ok: true, data, linkForForm: data.link };
  }
  return {
    ok: false,
    error: "Auto-fill works on JobRight or Indeed job pages. Open one of those tabs.",
  };
}

async function waitUntil(
  condition: () => boolean,
  { timeoutMs = 60000, intervalMs = 250 }: { timeoutMs?: number; intervalMs?: number } = {}
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (condition()) return true;
    await sleep(intervalMs);
  }
  return false;
}

function dispatchInputEvents(el: HTMLElement): void {
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function composerHasPromptText(minLength = 1): boolean {
  return getComposerPromptText().length >= minLength;
}

function promptVerifyLength(prompt: string): number {
  const trimmed = prompt.trim();
  // For large JSON, require a meaningful prefix so we don't treat leftover "Ready" text as success.
  if (trimmed.length >= 200) return Math.min(80, trimmed.length);
  return Math.min(20, Math.max(1, trimmed.length));
}

function clearProseMirror(el: HTMLElement): void {
  el.focus();
  el.click();
  const selection = window.getSelection();
  if (selection) {
    const range = document.createRange();
    range.selectNodeContents(el);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  document.execCommand("selectAll", false);
  document.execCommand("delete", false);
}

async function setProseMirrorValue(el: HTMLElement, prompt: string): Promise<boolean> {
  try {
    clearProseMirror(el);
    // Chunk large JSON — a single 30k+ execCommand freezes ProseMirror in iframes
    // (composer stays empty, SW stuck on "Inserting…" for minutes).
    const CHUNK = 4000;
    const insertOnce = (text: string): boolean => {
      const ok = document.execCommand("insertText", false, text);
      if (ok) return true;
      el.dispatchEvent(
        new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          inputType: "insertText",
          data: text.slice(0, 64),
        })
      );
      return document.execCommand("insertText", false, text);
    };

    if (prompt.length <= CHUNK) {
      insertOnce(prompt);
    } else {
      for (let i = 0; i < prompt.length; i += CHUNK) {
        insertOnce(prompt.slice(i, i + CHUNK));
        // Yield occasionally so ChatGPT can paint and the message channel stays alive.
        if (i > 0 && i % (CHUNK * 3) === 0) await sleep(16);
      }
    }

    if (composerHasPromptText(promptVerifyLength(prompt))) {
      return true;
    }
    console.warn("[HereX] setProseMirrorValue: insertText failed", {
      promptLen: prompt.length,
      composerLen: getComposerPromptText().length,
    });
    return false;
  } catch (err) {
    console.warn("[HereX] setProseMirrorValue error", err);
    return false;
  }
}

async function setPromptValue(prompt: string): Promise<boolean> {
  const inputEl = getPromptInput();
  if (!inputEl) {
    console.warn("[HereX] setPromptValue: prompt input not found");
    return false;
  }

  if (inputEl instanceof HTMLTextAreaElement) {
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value"
    )?.set;
    nativeInputValueSetter?.call(inputEl, prompt);
    dispatchInputEvents(inputEl);
    return inputEl.value.trim().length >= promptVerifyLength(prompt);
  }

  if (
    inputEl.getAttribute("contenteditable") === "true" ||
    inputEl.classList.contains("ProseMirror")
  ) {
    // DOM-only. Never call background from here — that deadlocks while SW awaits this frame.
    return setProseMirrorValue(inputEl, prompt);
  }

  inputEl.textContent = prompt;
  dispatchInputEvents(inputEl);
  return composerHasPromptText(promptVerifyLength(prompt));
}

function focusComposer(): boolean {
  const inputEl = getPromptInput();
  if (!inputEl) return false;
  inputEl.focus();
  inputEl.click();
  return true;
}

function submitPromptViaEnter(inputEl: HTMLElement): void {
  inputEl.focus();
  const eventInit: KeyboardEventInit = {
    key: "Enter",
    code: "Enter",
    keyCode: 13,
    which: 13,
    bubbles: true,
    cancelable: true,
  };
  inputEl.dispatchEvent(new KeyboardEvent("keydown", eventInit));
  inputEl.dispatchEvent(new KeyboardEvent("keypress", eventInit));
  inputEl.dispatchEvent(new KeyboardEvent("keyup", eventInit));
}

function clickSendPrompt(): boolean {
  const btn = getSendButton();
  if (btn) {
    btn.click();
    return true;
  }
  const inputEl = getPromptInput();
  if (inputEl) {
    submitPromptViaEnter(inputEl);
    return true;
  }
  return false;
}

function isSendButtonAvailable(): boolean {
  if (getSendButton()) return true;
  // Text present in composer is enough — Enter submit can be used if send btn is still Voice.
  return getComposerPromptText().length > 0;
}

function getComposerPromptText(): string {
  const inputEl = getPromptInput();
  if (!inputEl) return "";
  if (inputEl instanceof HTMLTextAreaElement) return inputEl.value.trim();

  // Ignore empty ProseMirror placeholder-only content.
  const clone = inputEl.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(".placeholder, [data-placeholder]").forEach((node) => {
    const text = (node.textContent ?? "").trim();
    if (!text || node.getAttribute("data-empty-paragraph") != null) {
      node.remove();
    }
  });
  return (clone.textContent ?? "").trim();
}

function getAssistantTurnSections(): HTMLElement[] {
  const sections = Array.from(
    document.querySelectorAll<HTMLElement>('section[data-turn="assistant"]')
  );
  if (sections.length > 0) return sections;

  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '[data-testid^="conversation-turn-"][data-turn="assistant"]'
    )
  );
}

async function waitForSendButton({
  timeoutMs = 15000,
  minDelayMs = 1200,
}: { timeoutMs?: number; minDelayMs?: number } = {}): Promise<boolean> {
  if (minDelayMs > 0) {
    await sleep(minDelayMs);
  }
  return waitUntil(() => isSendButtonAvailable(), { timeoutMs, intervalMs: 200 });
}

function getLastAssistantTurnEl(): HTMLElement | null {
  const messages = getAssistantMessageElements();
  return messages.length > 0 ? messages[messages.length - 1] : null;
}

function isStopAnsweringButton(btn: HTMLButtonElement): boolean {
  if (btn.disabled) return false;
  if (!isVisibleElement(btn)) return false;
  const testId = (btn.getAttribute("data-testid") || "").toLowerCase();
  if (testId === "stop-button" || testId.includes("stop")) return true;
  const label = [
    btn.getAttribute("aria-label") || "",
    btn.getAttribute("title") || "",
    btn.textContent || "",
  ]
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return /stop answering|stop generating|stop streaming|stop output/i.test(label);
}

function hasVisibleStopButton(): boolean {
  const composer = document.querySelector('form[data-type="unified-composer"]');
  const roots: ParentNode[] = [];
  if (composer) roots.push(composer);
  roots.push(document);

  for (const root of roots) {
    for (const selector of SELECTORS.stopBtn) {
      const matches = root.querySelectorAll<HTMLButtonElement>(selector);
      for (const btn of matches) {
        if (isStopAnsweringButton(btn)) return true;
      }
    }
    // Composer send slot becomes Stop answering while GPT is writing.
    if (root !== document) {
      const composerBtns = root.querySelectorAll<HTMLButtonElement>("button");
      for (const btn of composerBtns) {
        if (isStopAnsweringButton(btn)) return true;
      }
    }
  }
  return false;
}

/** True only while ChatGPT shows Stop answering — that is the generating signal. */
function isGenerating(): boolean {
  return hasVisibleStopButton();
}

function getAssistantMessageElements(): HTMLElement[] {
  const turns = getAssistantTurnSections();
  if (turns.length > 0) return turns;

  const seen = new Set<HTMLElement>();
  const found: HTMLElement[] = [];

  for (const selector of SELECTORS.assistantMsg) {
    document.querySelectorAll<HTMLElement>(selector).forEach((el) => {
      if (seen.has(el)) return;
      seen.add(el);
      found.push(el);
    });
  }
  if (found.length > 0) return found;

  const articles = Array.from(document.querySelectorAll<HTMLElement>("article"));
  const assistantArticles = articles.filter(
    (article) =>
      article.querySelector('[data-message-author-role="assistant"]') ||
      article.querySelector(".markdown.prose, .markdown-new-styling, .markdown")
  );
  if (assistantArticles.length > 0) return assistantArticles;

  return articles;
}

function findMarkdownContent(root: ParentNode): HTMLElement | null {
  return (
    root.querySelector<HTMLElement>(".markdown.prose") ||
    root.querySelector<HTMLElement>(".markdown-new-styling") ||
    root.querySelector<HTMLElement>(".markdown") ||
    root.querySelector<HTMLElement>('[class*="markdown"]')
  );
}

const CODE_MIRROR_SELECTORS = [
  "#code-block-viewer pre.cm-content",
  "#code-block-viewer code",
  ".cm-editor pre.cm-content",
  "pre.cm-content",
] as const;

function isCodeBlockWrapperPre(el: Element): boolean {
  return (
    el.tagName === "PRE" &&
    Boolean(el.querySelector("#code-block-viewer, .cm-editor, pre.cm-content"))
  );
}

type Cm6Host = {
  cmView?: { view?: { state?: { doc?: { toString(): string } } } };
};

/** Full CodeMirror 6 document — not the virtualized visible lines. */
function codeMirror6DocText(el: Element | null): string {
  let cur: Element | null = el;
  for (let i = 0; i < 8 && cur; i++) {
    const doc = (cur as Cm6Host).cmView?.view?.state?.doc;
    const text = typeof doc?.toString === "function" ? doc.toString().trim() : "";
    if (text) return text;
    cur = cur.parentElement;
  }
  return "";
}

function collectVisibleCmLines(content: HTMLElement): Map<number, string> {
  const byTop = new Map<number, string>();
  content.querySelectorAll(".cm-line").forEach((line) => {
    const top = Math.round((line as HTMLElement).offsetTop);
    byTop.set(top, line.textContent ?? "");
  });
  return byTop;
}

function joinCmLines(byTop: Map<number, string>): string {
  return [...byTop.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, text]) => text)
    .join("\n")
    .trim();
}

/** Scroll a virtualized CodeMirror so every line is collected — no clipboard. */
async function extractCodeMirrorByScrolling(content: HTMLElement): Promise<string> {
  const scroller = (content.closest(".cm-scroller") || content.parentElement) as HTMLElement | null;
  const fromCm6 = codeMirror6DocText(content);
  if (fromCm6 && completeJsonFromText(fromCm6)) return fromCm6;

  if (!scroller) {
    return joinCmLines(collectVisibleCmLines(content)) || (content.textContent ?? "").trim();
  }

  const byTop = new Map<number, string>();
  const collect = () => {
    collectVisibleCmLines(content).forEach((text, top) => byTop.set(top, text));
  };

  const orig = scroller.scrollTop;
  try {
    scroller.scrollTop = 0;
    await sleep(40);
    collect();
    const max = scroller.scrollHeight;
    const step = Math.max(60, Math.floor(scroller.clientHeight * 0.7) || 120);
    for (let y = step; y <= max + step; y += step) {
      scroller.scrollTop = y;
      await sleep(25);
      collect();
    }
  } finally {
    scroller.scrollTop = orig;
  }
  return joinCmLines(byTop) || fromCm6 || (content.textContent ?? "").trim();
}

async function extractFullCodeMirrorJson(root: ParentNode): Promise<string> {
  const editors = Array.from(
    root.querySelectorAll<HTMLElement>(".cm-editor, .cm-content, pre.cm-content")
  );
  let best = "";
  let bestScore = -1;
  for (const el of editors) {
    const fromCm6 = codeMirror6DocText(el);
    const scrolled = await extractCodeMirrorByScrolling(el);
    for (const text of [fromCm6, scrolled]) {
      if (!text) continue;
      const score = scoreAssistantCodeBlock(text);
      if (score > bestScore) {
        bestScore = score;
        best = text;
      }
    }
    if (best && completeJsonFromText(best)) return best;
  }
  return best;
}

function extractCodeMirrorBlock(root: ParentNode): string {
  let best = "";
  let bestScore = -1;

  const consider = (text: string) => {
    const trimmed = text.trim();
    if (trimmed.length < 2) return;
    if (!trimmed.includes("{") && !trimmed.startsWith("[")) return;
    const score = scoreAssistantCodeBlock(trimmed);
    if (score > bestScore) {
      bestScore = score;
      best = trimmed;
    }
  };

  root.querySelectorAll<HTMLElement>(".cm-editor, .cm-content, pre.cm-content").forEach((el) => {
    const fromCm6 = codeMirror6DocText(el);
    if (fromCm6) consider(fromCm6);
  });
  if (best && extractValidJsonString(best)) return best;

  root.querySelectorAll<HTMLElement>(".cm-content, pre.cm-content").forEach((content) => {
    const lines = content.querySelectorAll(".cm-line");
    const text =
      lines.length > 0
        ? Array.from(lines)
            .map((line) => line.textContent ?? "")
            .join("\n")
            .trim()
        : (content.textContent ?? "").trim();
    consider(text);
  });
  if (best) return best;

  for (const selector of CODE_MIRROR_SELECTORS) {
    const elements = root.querySelectorAll<HTMLElement>(selector);
    for (let i = elements.length - 1; i >= 0; i--) {
      consider(codeMirror6DocText(elements[i]) || (elements[i].textContent ?? ""));
    }
  }
  return best;
}

function looksLikeJobInputPayload(text: string): boolean {
  // Full job JSON we paste into ChatGPT — never treat as the assistant update/generate reply.
  return (
    text.includes('"jd"') &&
    text.includes('"profile"') &&
    (text.includes('"company"') || text.includes('"title"'))
  );
}

function scoreAssistantCodeBlock(text: string): number {
  let score = text.length;
  if (looksLikeJobInputPayload(text)) score -= 200000;
  if (text.includes('"answer"')) score += 20000;
  if (text.includes('"answers"')) score += 20000;
  // Update-mode patches (original/updated) — prefer over full profiles / job payloads.
  if (text.includes('"original"') && text.includes('"updated"')) score += 40000;
  if (text.includes('"exp_add"') || text.includes('"skills_add"')) score += 25000;
  if (text.includes('"info"')) score += 25000;
  if (text.includes('"experience"') || text.includes('"exp"')) score += 15000;
  if (text.includes('"descriptionLines"')) score += 12000;
  if (text.includes("{")) score += 10000;
  if (text.startsWith("[")) score += 8000;
  if (/^JSON\b/i.test(text)) score -= 50000;
  if (extractValidJsonString(text)) score += 100000;
  return score;
}

function extractBestCodeBlock(root: ParentNode): string {
  const codeMirror = extractCodeMirrorBlock(root);
  if (codeMirror) return codeMirror;

  let best = "";
  let bestScore = -1;
  root.querySelectorAll("pre, code").forEach((el) => {
    if (isCodeBlockWrapperPre(el)) return;
    if (el.tagName === "CODE") {
      if (el.closest("pre.cm-content, #code-block-viewer, .cm-editor")) {
        // CodeMirror keeps JSON inside pre.cm-content > code — do not skip.
      } else if (el.closest("pre")) {
        return;
      }
    }
    const text = (el.textContent ?? "").trim();
    if (text.length < 2) return;
    const score = scoreAssistantCodeBlock(text);
    if (score > bestScore) {
      bestScore = score;
      best = text;
    }
  });
  return best;
}

function normalizeAssistantCode(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;

  const qaAnswer = parseSingleQaJsonResponse(trimmed);
  if (qaAnswer) return qaAnswer;

  const validJson = extractValidJsonString(trimmed);
  if (validJson) return validJson;

  return trimmed;
}

function extractTextFromAssistantNode(node: HTMLElement): string {
  const searchRoot =
    node.matches('[data-message-author-role="assistant"]')
      ? node
      : node.querySelector<HTMLElement>('[data-message-author-role="assistant"]') ?? node;

  const markdown = findMarkdownContent(searchRoot) ?? findMarkdownContent(node);
  const codeRoot = markdown ?? searchRoot;

  const bestCode = extractBestCodeBlock(codeRoot);
  if (bestCode && (bestCode.includes("{") || bestCode.startsWith("["))) {
    return bestCode;
  }

  const pres = searchRoot.querySelectorAll("pre");
  for (let i = pres.length - 1; i >= 0; i--) {
    const text = (pres[i].textContent ?? "").trim();
    if (text.length > 0) return text;
  }

  if (markdown) return (markdown.textContent ?? "").trim();

  return (searchRoot.textContent ?? "").trim();
}

function extractLastJsonLikeBlock(root: ParentNode = document.body): string {
  const codeMirror = extractCodeMirrorBlock(root);
  if (codeMirror) return codeMirror;

  let best = "";
  let bestScore = -1;
  root.querySelectorAll("pre, code").forEach((el) => {
    if (isCodeBlockWrapperPre(el)) return;
    if (el.tagName === "CODE") {
      if (el.closest("pre.cm-content, #code-block-viewer, .cm-editor")) {
        // keep CodeMirror code nodes
      } else if (el.closest("pre")) {
        return;
      }
    }
    const text = (el.textContent ?? "").trim();
    if (!text.includes("{") && !text.startsWith("[")) return;
    const score = scoreAssistantCodeBlock(text);
    if (score > bestScore) {
      bestScore = score;
      best = text;
    }
  });
  return best;
}

function getLastAssistantRawText(): string {
  const messages = getAssistantMessageElements();
  const last = messages[messages.length - 1];
  if (last) {
    const text = extractTextFromAssistantNode(last);
    if (text.length > 0) return text;
    const jsonFromTurn = extractLastJsonLikeBlock(last);
    if (jsonFromTurn) return jsonFromTurn;
  }
  return extractLastJsonLikeBlock();
}

function hasMeaningfulAssistantResponse(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 2) return false;
  // Ignore the job JSON we just pasted if it somehow appears as "assistant" text.
  if (looksLikeJobInputPayload(trimmed) && !trimmed.includes('"original"')) return false;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    return trimmed.length > 10;
  }
  if (/```(?:json)?/i.test(trimmed)) return true;
  if (trimmed.includes('"answer"') || trimmed.includes('"answers"')) return true;
  if (trimmed.includes('"original"') && trimmed.includes('"updated"')) return true;
  if (trimmed.includes('"info"') && trimmed.includes('"experience"')) return true;
  if (extractValidJsonString(trimmed)) return true;
  return trimmed.length > 5;
}

function looksLikeJsonPayload(text: string): boolean {
  const t = (text || "").trim();
  if (!t) return false;
  if (t.startsWith("{") || t.startsWith("[")) return true;
  if (/```(?:json)?/i.test(t)) return true;
  if (t.includes('"original"') && t.includes('"updated"')) return true;
  if (t.includes('"exp_add"') || t.includes('"skills_add"')) return true;
  if (t.includes('"info"') && (t.includes('"experience"') || t.includes('"exp"'))) return true;
  if (t.includes('"answers"')) return true;
  return false;
}

/** Slice the first `{` … matching `}` so a nested complete object is not treated as "done". */
function closedRootObjectSlice(raw: string): string | null {
  const text = raw || "";
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
      if (depth < 0) return null;
    }
  }
  return null;
}

function completeJsonFromText(text: string): string | null {
  const root = closedRootObjectSlice(text);
  if (!root) return null;
  return extractValidJsonString(root);
}

function herexSlot(): string {
  try {
    return new URLSearchParams(location.search).get("herex_slot") || "resume";
  } catch {
    return "resume";
  }
}

function installPageClipboardHook(): void {
  const scope = globalThis as typeof globalThis & { __herexClipHookInstalled?: boolean };
  if (scope.__herexClipHookInstalled) return;
  scope.__herexClipHookInstalled = true;
  const script = document.createElement("script");
  script.textContent = `(() => {
    if (window.__herexClipHook) return;
    window.__herexClipHook = true;
    const orig = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = async (text) => {
      const value = String(text || "");
      window.dispatchEvent(new CustomEvent("herex-chatgpt-copy", { detail: value }));
      try {
        return await orig(value);
      } catch {
        return undefined;
      }
    };
  })();`;
  const parent = document.documentElement || document.head || document.body;
  parent.appendChild(script);
  script.remove();
}

/** Code-block header Copy next to the JSON label — not the message-footer copy. */
function getJsonCodeBlockCopyButton(root: ParentNode): HTMLButtonElement | null {
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('button[aria-label="Copy"]'));
  for (const btn of buttons) {
    if (btn.getAttribute("data-testid") === "copy-turn-action-button") continue;
    if (btn.closest('[data-testid="copy-turn-action-button"]')) continue;
    const toolbar = btn.closest("div.flex.w-full");
    if (toolbar && /\bJSON\b/i.test(toolbar.textContent || "")) return btn;
  }
  for (const btn of buttons) {
    if (btn.closest('[class*="code-block"]')) return btn;
  }
  return (
    buttons.find(
      (btn) =>
        btn.getAttribute("data-testid") !== "copy-turn-action-button" &&
        !btn.closest('[data-testid="copy-turn-action-button"]')
    ) ?? null
  );
}

async function copyJsonFromCodeBlockButton(root: ParentNode): Promise<string> {
  installPageClipboardHook();
  const btn = getJsonCodeBlockCopyButton(root);
  if (!btn) return "";

  let captured = "";
  const onCopy = (event: Event) => {
    const detail = (event as CustomEvent<string>).detail;
    if (typeof detail === "string" && detail.trim()) captured = detail.trim();
  };
  window.addEventListener("herex-chatgpt-copy", onCopy);

  try {
    window.parent.postMessage(
      { type: "HEREX_FOCUS_CHATGPT_FRAME", slot: herexSlot() },
      "*"
    );
    window.focus();
    btn.focus();
    await sleep(60);
    btn.click();
    const started = Date.now();
    while (Date.now() - started < 1500) {
      if (captured) break;
      await sleep(50);
    }
    if (captured) return captured;
    try {
      return (await navigator.clipboard.readText()).trim();
    } catch {
      return "";
    }
  } finally {
    window.removeEventListener("herex-chatgpt-copy", onCopy);
  }
}

async function captureAssistantReplyAfterStop(): Promise<string> {
  const turn = getLastAssistantTurnEl() ?? document.body;

  const copied = await copyJsonFromCodeBlockButton(turn);
  const parsedCopy = copied ? completeJsonFromText(copied) : null;
  if (parsedCopy) return parsedCopy;
  if (copied && looksLikeJsonPayload(copied)) return copied;

  const fromScroll = await extractFullCodeMirrorJson(turn);
  const parsedScroll = fromScroll ? completeJsonFromText(fromScroll) : null;
  if (parsedScroll) return parsedScroll;

  const raw = getLastAssistantRawText();
  return completeJsonFromText(raw) || copied || fromScroll || raw;
}

function countAssistantTurns(): number {
  return getAssistantMessageElements().length;
}

function getLastAssistantPreview(maxLen = 200): string {
  const text = getLastAssistantRawText().trim();
  if (!text) return "";
  return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text;
}

function hasCompletedInitialPromptReply(assistantTurnsBeforeSend: number): boolean {
  if (isGenerating()) return false;
  const turns = countAssistantTurns();
  if (turns <= assistantTurnsBeforeSend) return false;
  const text = getLastAssistantRawText().trim();
  // Initial master-prompt replies are usually short acknowledgements ("Ready...") —
  // require real content, not an empty/streaming shell.
  return text.length >= 8;
}

async function waitForInitialPromptReply(
  assistantTurnsBeforeSend: number,
  timeoutMs: number
): Promise<void> {
  const started = await waitUntil(
    () => isGenerating() || countAssistantTurns() > assistantTurnsBeforeSend,
    { timeoutMs: Math.min(timeoutMs, 60000), intervalMs: 300 }
  );
  if (!started) {
    throw new Error(
      "ChatGPT never started answering the initial prompt. Keep the ChatGPT tab focused and try again."
    );
  }

  const finished = await waitUntil(
    () => hasCompletedInitialPromptReply(assistantTurnsBeforeSend),
    { timeoutMs, intervalMs: 400 }
  );
  if (!finished) {
    throw new Error(
      `Timed out waiting for ChatGPT to finish the initial prompt reply. Last preview: ${
        getLastAssistantPreview() || "(empty)"
      }`
    );
  }

  // Stabilize: ensure the reply is no longer growing.
  let lastLen = getLastAssistantRawText().trim().length;
  for (let i = 0; i < 5; i++) {
    await sleep(400);
    if (isGenerating()) {
      const reFinished = await waitUntil(
        () => hasCompletedInitialPromptReply(assistantTurnsBeforeSend),
        { timeoutMs: Math.min(timeoutMs, 120000), intervalMs: 400 }
      );
      if (!reFinished) {
        throw new Error("ChatGPT resumed generating during initial prompt wait and did not finish.");
      }
    }
    const nextLen = getLastAssistantRawText().trim().length;
    if (nextLen <= lastLen) break;
    lastLen = nextLen;
  }
}

async function createNewChat(initialPrompt?: string, timeoutMs = 60000, delayMsAfterCreate = 600): Promise<void> {
  document.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "O",
      code: "KeyO",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
    })
  );

  await sleep(delayMsAfterCreate);
  let inputReady = await waitUntil(() => Boolean(getPromptInput()), {
    timeoutMs: Math.min(timeoutMs, 8000),
    intervalMs: 200,
  });

  if (!inputReady) {
    clickNewChatButton();
    await sleep(Math.min(delayMsAfterCreate, 500));
    inputReady = await waitUntil(() => Boolean(getPromptInput()), {
      timeoutMs: Math.min(timeoutMs, 15000),
      intervalMs: 200,
    });
  }

  if (!inputReady) {
    throw new Error(
      "Prompt input not found after creating new chat. Open chatgpt.com, confirm the composer is visible, and reload the extension."
    );
  }

  if (initialPrompt?.trim()) {
    const prompt = initialPrompt.trim();
    const replyTimeoutMs = Math.max(timeoutMs, 180000);

    await waitUntil(() => !isGenerating() && Boolean(getPromptInput()), {
      timeoutMs: Math.min(replyTimeoutMs, 20000),
      intervalMs: 200,
    });

    let promptSet = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      promptSet = await setPromptValue(prompt);
      if (promptSet && composerHasPromptText(promptVerifyLength(prompt))) break;
      await sleep(250);
    }
    if (!promptSet) {
      throw new Error("Cannot find prompt input to send initial prompt.");
    }
    if (!composerHasPromptText(1)) {
      throw new Error("Could not insert initial prompt into ChatGPT composer.");
    }

    const sendReady = await waitForSendButton({
      timeoutMs: Math.min(replyTimeoutMs, 12000),
      minDelayMs: 100,
    });
    if (!sendReady) throw new Error("Send button did not become available for initial prompt.");

    const assistantTurnsBeforeSend = countAssistantTurns();
    const sent = clickSendPrompt();
    if (!sent) throw new Error("Cannot find send button for initial prompt.");

    await waitForInitialPromptReply(assistantTurnsBeforeSend, replyTimeoutMs);
  }
}

async function submitPromptAndGetCode(
  prompt: string,
  timeoutMs = 180000,
  _delayMsBeforePoll = 2000,
  _delayMsAfterDone = 1200,
  preFilled = false
): Promise<string> {
  const emitProgress = (status: string) => {
    chrome.runtime.sendMessage({ type: "RESUME_CHATGPT_PROGRESS", status }).catch(() => {});
  };

  emitProgress(`Preparing ChatGPT composer (${prompt.length} chars)…`);
  // Mid-run ChatGPT often leaves a sticky "generating" UI after a long chat.
  // Fail fast so the worker can open a new chat (same as Stop → Start) instead of hanging.
  const readyTimeoutMs = Math.min(timeoutMs, 25000);
  const readyStarted = Date.now();
  let lastReadyEmit = 0;
  const hasInput = await waitUntil(
    () => {
      const elapsed = Date.now() - readyStarted;
      if (elapsed - lastReadyEmit >= 4000) {
        lastReadyEmit = elapsed;
        emitProgress(
          isGenerating()
            ? `Waiting for ChatGPT to finish previous reply… (${Math.round(elapsed / 1000)}s)`
            : `Waiting for ChatGPT composer… (${Math.round(elapsed / 1000)}s)`
        );
      }
      return Boolean(getPromptInput()) && !isGenerating();
    },
    {
      timeoutMs: readyTimeoutMs,
      intervalMs: 250,
    }
  );
  if (!hasInput) {
    throw new Error(
      isGenerating()
        ? "CHATGPT_STUCK: still generating from a previous turn (long chat). Worker will open a new chat and retry."
        : "Prompt input not found. Open chatgpt.com with the composer visible, then reload the herex extension."
    );
  }

  if (preFilled) {
    focusComposer();
    const ready = await waitUntil(
      () => composerHasPromptText(promptVerifyLength(prompt)),
      { timeoutMs: 8000, intervalMs: 150 }
    );
    if (!ready) {
      throw new Error(
        `Composer was not pre-filled (len=${prompt.length}, seen=${getComposerPromptText().length}).`
      );
    }
  } else {
    emitProgress(
      prompt.length > 8000
        ? `Inserting large JSON into ChatGPT (${prompt.length} chars, chunked)…`
        : `Inserting into ChatGPT (${prompt.length} chars)…`
    );
    let promptSet = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      promptSet = await setPromptValue(prompt);
      if (promptSet && composerHasPromptText(promptVerifyLength(prompt))) break;
      await sleep(300);
    }
    if (!promptSet) {
      throw new Error(
        `Unable to set prompt text into ChatGPT composer (len=${prompt.length}, seen=${getComposerPromptText().length}).`
      );
    }
    if (!composerHasPromptText(1)) {
      throw new Error("Could not insert prompt text into ChatGPT composer.");
    }
  }

  const sendReady = await waitForSendButton({
    timeoutMs: Math.min(timeoutMs, 15000),
    minDelayMs: preFilled ? 80 : 150,
  });
  if (!sendReady) throw new Error("Send button not available after setting prompt.");

  const sent = clickSendPrompt();
  if (!sent) throw new Error("Send button not available.");

  emitProgress("Sent to ChatGPT — waiting for Stop answering…");
  await sleep(50);

  const stopAppeared = await waitUntil(() => hasVisibleStopButton(), {
    timeoutMs: Math.min(timeoutMs, 45000),
    intervalMs: 100,
  });
  if (!stopAppeared) {
    throw new Error(
      "ChatGPT did not show Stop answering after send. Keep the ChatGPT tab focused and try again."
    );
  }

  emitProgress("Stop answering visible — waiting until it disappears…");
  let lastStopEmit = 0;
  const stopDeadline = Date.now() + timeoutMs;
  let goneTicks = 0;
  while (Date.now() < stopDeadline) {
    if (hasVisibleStopButton()) {
      goneTicks = 0;
      const now = Date.now();
      if (now - lastStopEmit > 1500) {
        lastStopEmit = now;
        emitProgress("Stop answering visible — GPT still writing…");
      }
      await sleep(150);
      continue;
    }
    goneTicks += 1;
    if (goneTicks >= 4) break;
    await sleep(150);
  }
  if (hasVisibleStopButton() || goneTicks < 4) {
    throw new Error("Timed out waiting for Stop answering to disappear.");
  }

  emitProgress("Stop answering gone — capturing full JSON…");
  await sleep(400);

  let raw = "";
  const captureDeadline = Date.now() + Math.min(timeoutMs, 60000);
  while (Date.now() < captureDeadline) {
    if (hasVisibleStopButton()) {
      emitProgress("Stop answering came back — still writing…");
      await waitUntil(() => !hasVisibleStopButton(), { timeoutMs, intervalMs: 150 });
      await sleep(400);
    }
    emitProgress("Copying JSON from code-block Copy button…");
    raw = await captureAssistantReplyAfterStop();
    if (completeJsonFromText(raw) || (!looksLikeJsonPayload(raw) && hasMeaningfulAssistantResponse(raw))) {
      break;
    }
    emitProgress("Copied JSON incomplete — retrying Copy button…");
    await sleep(400);
  }

  if (!hasMeaningfulAssistantResponse(raw)) {
    throw new Error("ChatGPT returned an empty answer");
  }
  if (looksLikeJobInputPayload(raw) && !raw.includes('"original"')) {
    throw new Error("Scraped job input JSON instead of ChatGPT update/generate reply");
  }
  return raw;
}

function registerMessageListener(): void {
  const scope = globalThis as typeof globalThis & { __herexContentListener?: boolean };
  if (scope.__herexContentListener) return;
  scope.__herexContentListener = true;

  chrome.runtime.onMessage.addListener((msg: ContentMessage, _sender, sendResponse: (response: ContentResponse) => void) => {
  (async () => {
    if (msg.action === "getSelection") {
      const selection = window.getSelection()?.toString()?.trim() ?? "";
      sendResponse({ ok: true, selection });
      return;
    }

    if (msg.action === "highlightKeywords") {
      try {
        const positive = Array.isArray(msg.positive) ? msg.positive : [];
        const negative = Array.isArray(msg.negative) ? msg.negative : [];
        const { negativeCount, positiveCount } = highlightPage(negative, positive);
        sendResponse({ ok: true, negativeCount, positiveCount });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Highlight failed",
        });
      }
      return;
    }

    if (msg.action === "extractAutoFillJob") {
      try {
        const result = extractJobForAutoFill();
        if (!result.ok) {
          sendResponse({ ok: false, error: result.error });
          return;
        }
        const { company, title, description, salary } = result.data;
        const hasContent = Boolean(company || title || description);
        if (!hasContent) {
          sendResponse({
            ok: false,
            error: "Could not find job details on this page.",
          });
          return;
        }
        sendResponse({
          ok: true,
          company,
          title,
          description,
          link: result.data.link || result.linkForForm,
          salary: salary || "",
        });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Failed to read job page.",
        });
      }
      return;
    }

    if (msg.action === "markJobApplied") {
      try {
        const result = await markJobAsApplied();
        sendResponse(result.ok ? { ok: true } : { ok: false, error: result.error || "Failed to mark as applied" });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : "Unknown error" });
      }
      return;
    }

    if (msg.action === "prepareBidPage") {
      try {
        const platform = msg.platform ?? detectPlatformFromUrl(window.location.href);
        const result = await prepareBidPage(platform);
        if (!result.ok) {
          sendResponse({ ok: false, error: result.error || "Could not reach application form" });
          return;
        }
        sendResponse({
          ok: true,
          steps: result.steps,
          formReady: result.formReady,
        });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Failed to prepare page",
        });
      }
      return;
    }

    if (msg.action === "scanBidForm") {
      try {
        const platform = msg.platform ?? detectPlatformFromUrl(window.location.href);
        if (isBidApplicationSubmitted(platform)) {
          sendResponse({
            ok: true,
            fields: [],
            alreadySubmitted: true,
            greenhouseRemixEmbed: platform === "greenhouse" && isGreenhouseRemixEmbedForm(),
          });
          return;
        }
        let scanned;
        let prep;

        if (platform === "workable") {
          const [prepResult, apiFields] = await Promise.all([
            prepareBidPage(platform),
            collectWorkableApiScanFields(),
          ]);
          prep = prepResult;
          if (!prep.ok) {
            sendResponse({ ok: false, error: prep.error || "Could not reach application form" });
            return;
          }
          scanned =
            apiFields.length > 0
              ? apiFields
              : await collectWorkableFormFieldsAsync({
                  skipWait: prep.formReady,
                  skipScroll: true,
                  skipOptionDiscovery: true,
                });
        } else {
          prep = await prepareBidPage(platform);
          if (!prep.ok) {
            sendResponse({ ok: false, error: prep.error || "Could not reach application form" });
            return;
          }
          scanned = await collectFormFieldsAsync(platform);
        }

        const forScan = filterScanFieldsForPlatform(platform, scanned);
        const fields = forScan.map((field) => ({
          label: field.label,
          key: field.key,
          type: field.type,
          required: field.required,
          options: field.options,
          choiceMode: field.choiceMode,
          maxLength: field.maxLength,
          inputName: field.inputName,
          ashbyLocation: field.ashbyLocation === true ? true : undefined,
        }));
        if (platform === "greenhouse") {
          const remix = isGreenhouseRemixEmbedForm();
          const custom = fields.filter((field) =>
            isGreenhouseCustomQuestionKey(field.key.replace(/^gh-/, ""))
          );
          const loaderIds = remix ? greenhouseRemixRequiredCustomFieldNames() : [];
          const loaderNote =
            remix && loaderIds.length === 0
              ? "loader JSON not in DOM (normal after React hydration — using DOM scan)"
              : undefined;
          console.log("[HereX] scanBidForm greenhouse", {
            remix,
            url: location.href,
            scannedTotal: scanned.length,
            afterFilterTotal: fields.length,
            customQuestionCount: custom.length,
            loaderQuestionCount: loaderIds.length,
            loaderNote,
            customKeys: custom.map((field) => field.key),
            loaderIds,
            missingFromScan: loaderIds.filter(
              (id) => !custom.some((field) => field.key === `gh-${id}` || field.key === id)
            ),
            customFields: custom.map((field) => ({
              key: field.key,
              required: field.required,
              optionCount: field.options?.length ?? 0,
              label: field.label.slice(0, 72),
            })),
          });
        }
        if (fields.length === 0) {
          sendResponse({ ok: false, error: "No form fields found after navigation" });
          return;
        }
        sendResponse({
          ok: true,
          fields,
          cardTemplates:
            platform === "lever" ? exportLeverCardTemplatesFromDom() : undefined,
          greenhouseRemixEmbed: platform === "greenhouse" && isGreenhouseRemixEmbedForm(),
          steps: prep.steps,
          formReady: prep.formReady,
        });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Failed to scan form",
        });
      }
      return;
    }

    if (msg.action === "fillBidForm") {
      try {
        const remixOnPage =
          msg.platform === "greenhouse" && isGreenhouseRemixEmbedForm();
        console.log("[HereX] fillBidForm received", {
          platform: msg.platform,
          fillMode: msg.fillMode ?? "all",
          url: location.href,
          bidDebug: msg.bidDebug ?? null,
          greenhouseRemixEmbedFlag: msg.greenhouseRemixEmbed === true,
          remixOnPage,
          willUseRemix:
            msg.platform === "greenhouse" &&
            (remixOnPage || msg.greenhouseRemixEmbed === true),
          answerKeyCount: Object.keys(msg.answers ?? {}).length,
          answerKeysSample: Object.keys(msg.answers ?? {}).slice(0, 12),
          answerValuesSample: Object.entries(msg.answers ?? {})
            .filter(
              ([key]) =>
                /question_|learn|sponsor|immigration|hear about/i.test(key) ||
                /learn|sponsor|immigration/i.test(key)
            )
            .map(([key, value]) => ({
              key: key.slice(0, 80),
              answer: String(value).slice(0, 80),
            })),
          leverPersonalAnswers:
            msg.platform === "lever"
              ? Object.entries(msg.answers ?? {})
                  .filter(
                    ([key]) =>
                      /^(street|city|state|zip|country)$/i.test(key) ||
                      /cards\[.*\]\[field[0-8]\]/i.test(key) ||
                      key.startsWith("lever-cards[")
                  )
                  .map(([key, value]) => ({
                    key: key.slice(0, 90),
                    answer: String(value).slice(0, 80),
                  }))
              : [],
          leverCardAnswersSample:
            msg.platform === "lever" && msg.leverCardAnswers
              ? Object.entries(msg.leverCardAnswers).slice(0, 10).map(([name, value]) => ({
                  name: name.slice(0, 80),
                  answer: String(value).slice(0, 80),
                }))
              : [],
          scanFieldCount: Array.isArray(msg.scanFields) ? msg.scanFields.length : 0,
          scanWithResolved: Array.isArray(msg.scanFields)
            ? msg.scanFields.filter(
                (f: { resolvedAnswer?: string }) => f.resolvedAnswer?.trim()
              ).length
            : 0,
          scanResolvedSample: Array.isArray(msg.scanFields)
            ? msg.scanFields
                .filter((f: { resolvedAnswer?: string; key?: string; label?: string }) =>
                  f.resolvedAnswer?.trim()
                )
                .slice(0, 6)
                .map((f: { key?: string; label?: string; resolvedAnswer?: string }) => ({
                  key: f.key,
                  label: f.label?.slice(0, 70),
                  resolvedAnswer: f.resolvedAnswer?.slice(0, 80),
                }))
            : [],
        });
        const pdfBytes =
          Array.isArray(msg.pdfBytes) && msg.pdfBytes.length > 0
            ? new Uint8Array(msg.pdfBytes).buffer
            : null;
        const coverLetterDocxBytes =
          Array.isArray(msg.coverLetterDocxBytes) && msg.coverLetterDocxBytes.length > 0
            ? new Uint8Array(msg.coverLetterDocxBytes).buffer
            : null;
        const result = await fillBidForm({
          platform: msg.platform,
          profileInfo: msg.profileInfo,
          resumeProfile: msg.resumeProfile ?? null,
          answers: msg.answers ?? {},
          pdfBytes,
          pdfFilename: msg.pdfFilename ?? null,
          coverLetterDocxBytes,
          autoSubmit: msg.autoSubmit === true,
          skipNavigate: true,
          fillMode: msg.fillMode ?? "all",
          profileId: typeof msg.profileId === "string" ? msg.profileId : undefined,
          companyName: typeof msg.companyName === "string" ? msg.companyName : undefined,
          scanFields: Array.isArray(msg.scanFields) ? msg.scanFields : undefined,
          greenhouseRemixEmbed: msg.greenhouseRemixEmbed === true,
          gptQuestionLabels: Array.isArray(msg.gptQuestionLabels) ? msg.gptQuestionLabels : undefined,
          leverCardAnswers:
            msg.leverCardAnswers && typeof msg.leverCardAnswers === "object"
              ? msg.leverCardAnswers
              : undefined,
          cardTemplates:
            msg.cardTemplates && typeof msg.cardTemplates === "object"
              ? msg.cardTemplates
              : undefined,
        });
        if (!result.ok) {
          sendResponse({ ok: false, error: result.error || "Fill failed" });
          return;
        }
        sendResponse({
          ok: true,
          filledCount: result.filledCount,
          unanswered: result.unanswered,
          submitted: result.submitted,
          captchaRequired: result.captchaRequired,
          submitClicked: result.submitClicked,
          verificationRequired: result.verificationRequired,
          error: result.error,
        });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Failed to fill form",
        });
      }
      return;
    }

    if (msg.action === "collectJobUrls") {
      try {
        const maxJobs = typeof msg.maxJobs === "number" ? msg.maxJobs : 10;
        const excludeSet = new Set(
          (Array.isArray(msg.excludeUrls) ? msg.excludeUrls : [])
            .filter((url): url is string => typeof url === "string")
            .map((url) => url.trim())
            .filter(Boolean)
        );
        const newJobUrls = new Set<string>();
        let consecutiveNoChange = 0;
        let lastCount = 0;
        let scrollAttempts = 0;
        const maxScrollAttempts = Math.max(50, maxJobs * 4);

        console.log(
          `Starting job URL collection. Target: ${maxJobs} new jobs (${excludeSet.size} excluded)`
        );

        // Find the scrollable container (JobRight uses a container, not window)
        let scrollContainer: HTMLElement | null = null;
        const possibleContainers = document.querySelectorAll<HTMLElement>('main, [class*="content"], [class*="list"], [class*="jobs"]');
        
        for (const container of Array.from(possibleContainers)) {
          const overflow = window.getComputedStyle(container).overflowY;
          if (overflow === 'auto' || overflow === 'scroll') {
            scrollContainer = container;
            console.log('✓ Found scrollable container:', container.tagName, container.className);
            break;
          }
        }

        if (!scrollContainer) {
          console.log('No scrollable container found, using window scroll');
        }

        const collectVisibleJobUrls = () => {
          const jobElements = document.querySelectorAll("a[href*='/jobs/info/']");
          jobElements.forEach((el) => {
            const href = el.getAttribute("href");
            if (href && href.includes("/jobs/info/")) {
              const fullUrl = href.startsWith("http") ? href : `https://jobright.ai${href}`;
              if (!excludeSet.has(fullUrl)) {
                newJobUrls.add(fullUrl);
              }
            }
          });
        };

        collectVisibleJobUrls();

        // Scroll and collect job URLs until we reach target or max attempts
        while (newJobUrls.size < maxJobs && consecutiveNoChange < 10 && scrollAttempts < maxScrollAttempts) {
          scrollAttempts++;
          
          // Scroll by 500px in the container or window
          if (scrollContainer) {
            const currentScroll = scrollContainer.scrollTop;
            scrollContainer.scrollTop = currentScroll + 500;
            console.log(`  Scrolled container to position ${scrollContainer.scrollTop} (scroll ${scrollAttempts})...`);
          } else {
            window.scrollBy(0, 500);
            console.log(`  Scrolled window by 500px (scroll ${scrollAttempts})...`);
          }

          // Wait for lazy loading
          await sleep(3000);

          collectVisibleJobUrls();

          console.log(`Scroll ${scrollAttempts}: Found ${newJobUrls.size} new job URLs (target: ${maxJobs})`);

          // Check progress
          if (newJobUrls.size === lastCount) {
            consecutiveNoChange++;
            console.log(`No new jobs found. Consecutive no-change: ${consecutiveNoChange}`);
          } else {
            consecutiveNoChange = 0;
            lastCount = newJobUrls.size;
          }

          // If we've reached the target, stop
          if (newJobUrls.size >= maxJobs) {
            console.log(`✓ Reached target of ${maxJobs} new jobs!`);
            break;
          }
        }

        console.log(`Collection complete. Found ${newJobUrls.size} new job URLs after ${scrollAttempts} scrolls`);
        const urlArray = Array.from(newJobUrls).slice(0, maxJobs);
        sendResponse({ ok: true, jobUrls: urlArray });
      } catch (err) {
        console.error('collectJobUrls error:', err);
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Failed to collect job URLs.",
        });
      }
      return;
    }

    if (msg.action === "checkBidSubmitted") {
      sendResponse({
        ok: true,
        submitted: isBidApplicationSubmitted(msg.platform),
      });
      return;
    }

    if (msg.action === "bidPing" || msg.action === "chatgptPing") {
      sendResponse({
        ok: true,
        isChatGpt: isChatGptPage(),
        slot: getHerexSlot() ?? undefined,
      });
      return;
    }

    if (!isChatGptPage()) {
      sendResponse({ ok: false, error: "This tab is not chatgpt.com." });
      return;
    }

    if (msg.action === "chatgptFocusComposer") {
      const ok = focusComposer();
      sendResponse(ok ? { ok: true } : { ok: false, error: "Prompt input not found." });
      return;
    }

    if (msg.action === "chatgptNewChat") {
      await createNewChat(msg.initialPrompt, msg.timeoutMs, msg.delayMsAfterCreate);
      sendResponse({ ok: true });
      return;
    }

    if (msg.action === "chatgptSubmitPrompt") {
      if (!msg.prompt?.trim()) {
        sendResponse({ ok: false, error: "Prompt is empty." });
        return;
      }
      const raw = await submitPromptAndGetCode(
        msg.prompt,
        msg.timeoutMs,
        msg.delayMsBeforePoll,
        msg.delayMsAfterDone,
        Boolean(msg.preFilled)
      );
      const code = normalizeAssistantCode(raw);
      sendResponse({ ok: true, code, raw });
      return;
    }

    sendResponse({ ok: false, error: "Unknown action." });
  })().catch((err: unknown) => {
    sendResponse({
      ok: false,
      error: err instanceof Error ? err.message : "Unknown content script error.",
    });
  });

  return true;
  });
}

registerMessageListener();
console.log("[HereX] content script ready", location.href);
