import {
  collectFormFieldsAsync,
  fillBidForm,
} from "./bid/shared/form";
import { detectPlatformFromUrl } from "./bid/shared/platform";
import { filterScanFieldsForPlatform } from "./bid/shared/handlers";
import { greenhouseRemixRequiredCustomFieldNames, isGreenhouseCustomQuestionKey } from "./bid/platforms/greenhouse";
import {
  greenhouseJobUnavailableError,
  isGreenhouseJobUnavailablePage,
  isGreenhouseRemixEmbedForm,
} from "./bid/platforms/greenhouse/remix";
import { isGreenhouseEmailVerificationVisible } from "./bid/platforms/greenhouse/verification";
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
  | { action: "checkGreenhouseVerificationState" }
  | { action: "checkBidJobPage"; platform?: BidPlatform }
  | { action: "chatgptPing" }
  | { action: "chatgptCancelOperation" }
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
  | { action: "chatgptClearComposer" }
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
      verificationVisible?: boolean;
      error?: string;
      steps?: number;
      formReady?: boolean;
      greenhouseRemixEmbed?: boolean;
      alreadySubmitted?: boolean;
      unavailable?: boolean;
      cardTemplates?: Record<
        string,
        Array<{ label: string; type: string; options?: string[] }>
      >;
    }
  | { ok: false; error: string; unavailable?: boolean };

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
    // 2026 ChatGPT composer (no #prompt-textarea / unified-composer required)
    'div.ProseMirror[contenteditable="true"][aria-label="Ask ChatGPT"]',
    'div.ProseMirror[contenteditable="true"][data-composer-markdown]',
    '[data-composer-input] div.ProseMirror[contenteditable="true"]',
    'div#prompt-textarea.ProseMirror[contenteditable="true"]',
    'div#prompt-textarea[contenteditable="true"]',
    'div.ProseMirror[contenteditable="true"][role="textbox"]',
    'div.ProseMirror[contenteditable="true"][id="prompt-textarea"]',
    "textarea#prompt-textarea",
    "textarea[name='prompt-textarea']",
    "textarea[data-id='root']",
  ],
  sendBtn: [
    // Current ChatGPT: <button type="submit" aria-label="Send">
    'button[type="submit"][aria-label="Send"]',
    'button[aria-label="Send"]',
    "button[data-testid='send-button']",
    "#composer-submit-button",
    "button[aria-label='Send prompt']",
    "button[aria-label='Send message']",
    'button[type="submit"].bg-composer-primary',
    'button[type="submit"].size-token-button-composer',
    'form[data-type="unified-composer"] button[data-testid="send-button"]',
    'form[data-type="unified-composer"] button#composer-submit-button',
    'form[data-type="unified-composer"] button.composer-submit-button-color[aria-label="Send prompt"]',
    'form[data-type="unified-composer"] button.composer-submit-button-color[aria-label="Send message"]',
    'form[data-type="unified-composer"] button[aria-label*="Send"]',
    '[data-composer-trailing-controls] button[type="submit"]',
    '[data-composer-trailing-controls] button[aria-label*="Send" i]',
  ],
  newChatBtn: [
    '[data-testid="create-new-chat-button"]',
    'a[data-testid="create-new-chat-button"]',
    'a[href="/"][data-sidebar-item="true"]',
  ],
  stopBtn: [
    "button[data-testid='stop-button']",
    "button[data-testid='composer-stop-button']",
    "button[aria-label='Stop']",
    "button[aria-label='Stop answering']",
    "button[aria-label='Stop streaming']",
    "button[aria-label='Stop generating']",
    'button[aria-label="Stop" i]',
    'button[aria-label*="Stop answering" i]',
    'button[aria-label*="Stop generating" i]',
    'button[aria-label*="Stop streaming" i]',
    '[data-composer-trailing-controls] button[aria-label*="Stop" i]',
    'form[data-type="unified-composer"] button[data-testid="stop-button"]',
    'form[data-type="unified-composer"] button[aria-label*="Stop" i]',
  ],
  assistantMsg: [
    // ChatGPT 2026 transcript (DilRenderer / search units)
    '[data-chatgpt-search-unit-key$=":assistant"]',
    '[data-content-search-unit-key$=":assistant"]',
    "[data-response-body]",
    "[data-dil-response]",
    '[data-markdown-text-style="assistant-message"]',
    '[data-conversation-role="assistant"]',
    // Legacy
    '[data-turn-id-container*="request-WEB"]',
    'section[data-turn="assistant"]',
    'article[data-turn="assistant"]',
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

/** Keep ChatGPT's conversation pinned to the latest tokens while GPT is writing. */
function scrollChatGptThreadToEnd(): void {
  try {
    const turn = getLastAssistantTurnEl();
    if (turn) {
      turn.scrollIntoView({ block: "end", inline: "nearest", behavior: "auto" });
    }

    const candidates: HTMLElement[] = [];
    const seen = new Set<HTMLElement>();
    const push = (el: Element | null | undefined) => {
      if (!el || !(el instanceof HTMLElement) || seen.has(el)) return;
      seen.add(el);
      candidates.push(el);
    };

    push(document.querySelector("main"));
    push(document.querySelector('[class*="react-scroll"]'));
    push(document.querySelector('[data-testid="conversation-turns"]'));
    push(turn?.parentElement ?? null);

    // Walk ancestors of the last turn / composer for the real overflow scroller.
    let node: HTMLElement | null = turn || getComposerRoot();
    for (let i = 0; i < 12 && node; i++) {
      push(node);
      node = node.parentElement;
    }

    let best: HTMLElement | null = null;
    let bestScore = 0;
    for (const el of candidates) {
      const style = window.getComputedStyle(el);
      const overflowY = style.overflowY || style.overflow || "";
      const canScroll =
        el.scrollHeight > el.clientHeight + 40 &&
        (/auto|scroll|overlay/i.test(overflowY) || el === document.documentElement);
      if (!canScroll) continue;
      const score = el.scrollHeight - el.clientHeight;
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }

    if (best) {
      best.scrollTop = best.scrollHeight;
    } else {
      window.scrollTo(0, document.documentElement.scrollHeight);
    }

    // Also nudge any nested code viewer so new lines stay mounted near the bottom.
    const codeScrollers = (turn || document).querySelectorAll<HTMLElement>(
      ".cm-scroller, #code-block-viewer, pre[data-end], [class*='overflow-auto'], [class*='overflow-y']"
    );
    for (const scroller of codeScrollers) {
      if (scroller.scrollHeight > scroller.clientHeight + 20) {
        scroller.scrollTop = scroller.scrollHeight;
      }
    }
  } catch {
    /* ignore scroll failures */
  }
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
  const composer =
    document.querySelector('form[data-type="unified-composer"]') ||
    document.querySelector("[data-composer-input]")?.closest("form") ||
    document.querySelector("[data-composer-footer-responsive]")?.closest("form");
  if (composer) {
    const inComposer =
      composer.querySelector<HTMLElement>(
        'div#prompt-textarea[contenteditable="true"], div.ProseMirror[contenteditable="true"][aria-label="Ask ChatGPT"], div.ProseMirror[contenteditable="true"][data-composer-markdown], div.ProseMirror[contenteditable="true"]'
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
  if (btn.getAttribute("data-dictation-button") != null) return true;
  const label = (btn.getAttribute("aria-label") ?? "").toLowerCase();
  return /^(start )?voice|start dictation|dictat|microphone|speak/.test(label);
}

function isComposerControlDisabled(el: HTMLElement): boolean {
  if (el instanceof HTMLButtonElement && el.disabled) return true;
  if (el.getAttribute("aria-disabled") === "true") return true;
  if (el.getAttribute("data-disabled") === "true") return true;
  return false;
}

function isSendControlButton(btn: HTMLButtonElement, hasText: boolean): boolean {
  if (isComposerControlDisabled(btn) || isVoiceOrDictationButton(btn)) return false;
  if (!isVisibleElement(btn)) return false;
  const label = (btn.getAttribute("aria-label") ?? "").toLowerCase().trim();
  if (label === "send" || label.includes("send prompt") || label.includes("send message")) {
    return true;
  }
  if (label.includes("submit") && !label.includes("subscription")) return true;
  // New ChatGPT trailing submit (type=submit + composer primary styles).
  if (
    hasText &&
    btn.type === "submit" &&
    (btn.classList.contains("bg-composer-primary") ||
      btn.classList.contains("size-token-button-composer") ||
      btn.closest("[data-composer-trailing-controls]") != null)
  ) {
    return true;
  }
  if (hasText && btn.classList.contains("composer-submit-button-color")) return true;
  if (hasText && btn.getAttribute("data-testid") === "send-button") return true;
  return false;
}

function getSendButton(): HTMLButtonElement | null {
  const hasText =
    getComposerPromptTextFast().length > 0 ||
    getComposerPromptText().length > 0 ||
    composerAttachmentState() === "ready";

  for (const selector of SELECTORS.sendBtn) {
    const matches = document.querySelectorAll(selector);
    for (const el of matches) {
      if (!(el instanceof HTMLButtonElement)) continue;
      if (!isSendControlButton(el, hasText)) continue;
      return el;
    }
  }

  const root = getComposerRoot() || document;
  const buttons = root.querySelectorAll<HTMLButtonElement>(
    'button[type="submit"], button[aria-label="Send"], button[aria-label*="Send" i], button.composer-submit-button-color, button[data-testid="send-button"], button#composer-submit-button, button.bg-composer-primary, [data-composer-trailing-controls] button'
  );
  for (const btn of buttons) {
    if (isSendControlButton(btn, hasText)) return btn;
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

let chatGptOperationEpoch = 0;
let chatGptOperationBusy = false;

function beginChatGptOperation(): number {
  if (chatGptOperationBusy) {
    throw new Error("CHATGPT_BUSY: another ChatGPT operation is still finishing.");
  }
  chatGptOperationBusy = true;
  return chatGptOperationEpoch;
}

function endChatGptOperation(): void {
  chatGptOperationBusy = false;
}

function cancelChatGptOperation(): void {
  chatGptOperationEpoch += 1;
}

function throwIfChatGptOperationCancelled(epoch: number): void {
  if (epoch !== chatGptOperationEpoch) {
    throw new Error("ChatGPT operation cancelled");
  }
}

function waitUntilForOperation(
  condition: () => boolean,
  epoch: number,
  options?: { timeoutMs?: number; intervalMs?: number }
): Promise<boolean> {
  return waitUntil(() => {
    throwIfChatGptOperationCancelled(epoch);
    return condition();
  }, options);
}

function dispatchInputEvents(el: HTMLElement): void {
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function normalizeComposerText(text: string): string {
  return (text || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Fast composer read for large-paste verification.
 * Avoids cloneNode(true) on 50k–100k char ProseMirror trees (that freeze the
 * iframe and made status stick on "Pasting…" while text was already visible).
 */
function getComposerPromptTextFast(): string {
  const inputEl = getPromptInput();
  if (!inputEl) return "";
  if (inputEl instanceof HTMLTextAreaElement) return inputEl.value.trim();
  const raw = (inputEl.innerText ?? inputEl.textContent ?? "").trim();
  if (!raw) return "";
  if (/^(ask anything|message chatgpt|what should we work on\??)$/i.test(raw)) {
    return "";
  }
  return raw;
}

/**
 * Length alone is unsafe: stale composer text can satisfy an 80-character check.
 * Verify both ends plus most of the expected length before allowing Send.
 * Huge prompts (Session B batches) often fail a strict endsWith check because
 * ProseMirror lags or slightly rewrites trailing whitespace — use head + length.
 */
function composerMatchesNormalized(expected: string, actual: string): boolean {
  if (!expected || !actual) return false;
  if (actual === expected) return true;

  const edge = Math.min(120, Math.max(24, Math.floor(expected.length * 0.05)));
  const large = expected.length > 12000;
  // ChatGPT often truncates or lightly rewrites very large pastes in the composer.
  const minRatio = large ? 0.7 : 0.92;
  const lengthOk = actual.length >= Math.floor(expected.length * minRatio);
  if (!lengthOk) return false;
  // Prefer startsWith; fall back to includes for large pastes (BOM / leading ZW chars).
  const head = expected.slice(0, edge);
  if (!(actual.startsWith(head) || (large && actual.includes(head)))) return false;
  if (large) return true;
  return actual.endsWith(expected.slice(-edge));
}

function composerMatchesPrompt(prompt: string): boolean {
  const expected = normalizeComposerText(prompt);
  // Use fast read for huge prompts — cloneNode of 90k+ ProseMirror is pathological.
  const raw =
    expected.length > 8000 ? getComposerPromptTextFast() : getComposerPromptText();
  return composerMatchesNormalized(expected, normalizeComposerText(raw));
}

const COMPOSER_ATTACHMENT_SELECTOR = [
  '[data-testid="composer-file-bar"]',
  '[data-testid*="file-thumbnail"]',
  '[data-testid*="attachment"]',
  '[class*="composer-attachment"]',
  '[class*="file-thumbnail"]',
  'button[aria-label^="Remove file"]',
  'button[aria-label*="Remove attachment"]',
  'button[aria-label*="Remove file"]',
].join(",");

function getComposerRoot(): HTMLElement | null {
  const legacy = document.querySelector<HTMLElement>(
    'form[data-type="unified-composer"]'
  );
  if (legacy) return legacy;

  const input = getPromptInput();
  if (input) {
    const form = input.closest<HTMLElement>("form");
    if (form) return form;
    const footer = input.closest<HTMLElement>("[data-composer-footer-responsive]");
    if (footer?.parentElement) return footer.parentElement;
    const layout = input.closest<HTMLElement>(
      '[class*="ComposerLayout"], [data-composer-input]'
    );
    if (layout) return layout.closest<HTMLElement>("form") || layout.parentElement || layout;
  }

  return (
    document.querySelector<HTMLElement>("[data-composer-footer-responsive]")
      ?.parentElement || null
  );
}

function composerAttachmentCount(): number {
  return (
    getComposerRoot()?.querySelectorAll(COMPOSER_ATTACHMENT_SELECTOR).length ?? 0
  );
}

function composerAttachmentState(): "none" | "uploading" | "ready" | "failed" {
  const root = getComposerRoot();
  if (!root) return "none";
  const attachments = root.querySelectorAll<HTMLElement>(
    COMPOSER_ATTACHMENT_SELECTOR
  );
  if (attachments.length === 0) return "none";

  const text = Array.from(attachments)
    .map((el) => `${el.textContent || ""} ${el.getAttribute("aria-label") || ""}`)
    .join(" ")
    .toLowerCase();
  if (/failed|error|could not upload|upload failed/.test(text)) return "failed";
  if (
    root.querySelector('[role="progressbar"], [aria-busy="true"]') ||
    /uploading|processing|attaching/.test(text)
  ) {
    return "uploading";
  }
  return "ready";
}

async function copyTextToClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Extension fallback for browsers that deny Clipboard API in an iframe.
  }

  const helper = document.createElement("textarea");
  helper.value = text;
  helper.setAttribute("readonly", "true");
  helper.style.position = "fixed";
  helper.style.left = "-10000px";
  document.body.appendChild(helper);
  helper.select();
  const copied = document.execCommand("copy");
  helper.remove();
  if (!copied) {
    throw new Error("Could not copy the initial prompt to the clipboard.");
  }
}

/**
 * Copy once and paste once into ChatGPT's composer.
 * Used for: initial/master prompt (any session), and Session B QA questions.
 * Session A job JSON still uses setPromptValue inject.
 * ChatGPT may keep it as text or convert a large paste into a document.
 */
async function pasteInitialPromptAtOnce(
  prompt: string,
  operationEpoch: number,
  onProgress?: (status: string) => void
): Promise<"text" | "attachment" | null> {
  const input = getPromptInput();
  if (!input) return null;
  const attachmentsBeforePaste = composerAttachmentCount();
  const expectedNorm = normalizeComposerText(prompt);
  const large = expectedNorm.length > 8000;

  /** Resolve whether the paste is usable (strict match, soft large-paste, or attachment). */
  const resolvePasteKind = (): "text" | "attachment" | null => {
    const actualNorm = normalizeComposerText(getComposerPromptTextFast());
    if (composerMatchesNormalized(expectedNorm, actualNorm)) return "text";

    const state = composerAttachmentState();
    if (state === "failed") {
      throw new Error("ChatGPT failed to upload the pasted initial prompt.");
    }
    if (composerAttachmentCount() > attachmentsBeforePaste && state === "ready") {
      return "attachment";
    }

    // Large master prompts often sit fully visible with Send enabled while a
    // strict length check still fails (truncation / ZW chars / slow ProseMirror).
    // If Send is ready and the distinctive head is present with enough body, proceed.
    if (large && actualNorm.length > 0 && isSendButtonAvailable()) {
      const head = expectedNorm.slice(0, Math.min(64, expectedNorm.length));
      const minLen = Math.min(1500, Math.floor(expectedNorm.length * 0.35));
      if (head && actualNorm.includes(head) && actualNorm.length >= minLen) {
        return "text";
      }
    }
    return null;
  };

  if (input instanceof HTMLTextAreaElement) {
    input.focus();
    input.select();
  } else {
    clearProseMirror(input);
  }

  onProgress?.(`Copying prompt to clipboard (${prompt.length} chars)…`);
  await copyTextToClipboard(prompt);
  throwIfChatGptOperationCancelled(operationEpoch);
  input.focus();

  // Use the browser paste command first. When ChatGPT handles large clipboard
  // text, it may turn it into a "pasted text" attachment.
  onProgress?.(`Pasting into composer (${prompt.length} chars)…`);
  const nativePasteDispatched = document.execCommand("paste");
  if (!nativePasteDispatched) {
    // Chrome may block execCommand("paste") inside a cross-origin iframe.
    // Dispatch one paste event from the copied clipboard payload—never insertText.
    const transfer = new DataTransfer();
    transfer.setData("text/plain", prompt);
    input.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: transfer,
      })
    );
  }

  const pasteAppeared = await waitUntilForOperation(
    () =>
      getComposerPromptTextFast().length > 80 ||
      composerAttachmentCount() > attachmentsBeforePaste ||
      Boolean(resolvePasteKind()),
    operationEpoch,
    { timeoutMs: 3000, intervalMs: 100 }
  );
  if (!pasteAppeared && nativePasteDispatched) {
    // Some builds report success for execCommand without updating React.
    const transfer = new DataTransfer();
    transfer.setData("text/plain", prompt);
    input.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: transfer,
      })
    );
  }

  // Nudge React/ProseMirror so the Send control replaces Voice after paste.
  dispatchInputEvents(input);
  input.dispatchEvent(
    new InputEvent("input", {
      bubbles: true,
      cancelable: true,
      inputType: "insertFromPaste",
      data: prompt.slice(0, 64),
    })
  );

  const verifyStarted = Date.now();
  let lastProgressAt = 0;
  const accepted = await waitUntilForOperation(
    () => {
      const kind = resolvePasteKind();
      if (kind) return true;
      const now = Date.now();
      if (onProgress && now - lastProgressAt >= 1200) {
        lastProgressAt = now;
        const seen = getComposerPromptTextFast().length;
        const att = composerAttachmentCount();
        const secs = Math.round((now - verifyStarted) / 1000);
        if (att > attachmentsBeforePaste) {
          onProgress(`Waiting for pasted document (${secs}s)…`);
        } else {
          onProgress(
            `Verifying paste (composer ${seen}/${prompt.length} chars, ${secs}s)…`
          );
        }
      }
      return false;
    },
    operationEpoch,
    { timeoutMs: 120000, intervalMs: 250 }
  );
  if (!accepted) return null;
  return resolvePasteKind() ?? "text";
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

    if (composerMatchesPrompt(prompt)) {
      dispatchInputEvents(el);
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
    return composerMatchesPrompt(prompt);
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
  return composerMatchesPrompt(prompt);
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

function clickSendButtonElement(btn: HTMLButtonElement): void {
  btn.focus();
  try {
    btn.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
      })
    );
    btn.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window })
    );
    btn.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
      })
    );
    btn.dispatchEvent(
      new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window })
    );
  } catch {
    // PointerEvent may be restricted in some frames; click() below is enough.
  }
  btn.click();
}

function trySubmitComposerForm(submitBtn?: HTMLButtonElement | null): boolean {
  const btn = submitBtn ?? getSendButton();
  const form =
    (btn?.form as HTMLFormElement | null) ||
    (document.querySelector('form[data-type="unified-composer"]') as HTMLFormElement | null) ||
    (getPromptInput()?.closest("form") as HTMLFormElement | null) ||
    (getComposerRoot() instanceof HTMLFormElement
      ? (getComposerRoot() as HTMLFormElement)
      : null);
  if (!form) return false;
  try {
    if (typeof form.requestSubmit === "function") {
      if (btn) form.requestSubmit(btn);
      else form.requestSubmit();
      return true;
    }
  } catch {
    // fall through
  }
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  return true;
}

/**
 * Prefer form.requestSubmit (most reliable with React) then a real Send click.
 * Returns false if nothing actionable was found (do not treat as sent).
 */
function clickSendPrompt(): boolean {
  const inputEl = getPromptInput();
  if (inputEl) {
    inputEl.focus();
  }
  const btn = getSendButton();
  // requestSubmit goes through the form's React submit handler — synthetic
  // pointer events alone often no-op on the new ChatGPT composer.
  if (trySubmitComposerForm(btn)) return true;
  if (btn) {
    clickSendButtonElement(btn);
    return true;
  }
  if (inputEl && composerLooksReadyToSend()) {
    submitPromptViaEnter(inputEl);
    return true;
  }
  return false;
}

function isSendButtonAvailable(): boolean {
  // Require a real Send control. "Text present" alone used to proceed, then
  // fallback Enter never submitted — prompt sat in the composer forever.
  return Boolean(getSendButton());
}

function composerLooksReadyToSend(prompt?: string): boolean {
  if (prompt && composerMatchesPrompt(prompt)) return true;
  if (composerAttachmentState() === "ready") return true;
  // Soft match for pasted prompts ChatGPT slightly rewrites/wraps.
  if (prompt && getComposerPromptText().trim().length >= Math.min(40, prompt.trim().length)) {
    return true;
  }
  return getComposerPromptText().trim().length > 0;
}

function composerLooksStacked(prompt: string): boolean {
  const expected = normalizeComposerText(prompt);
  const actual = normalizeComposerText(getComposerPromptText());
  if (!expected || !actual) return false;
  // Leftover prior question + new inject → much longer than this prompt alone.
  if (actual.length > Math.ceil(expected.length * 1.2) + 100) return true;
  const head = expected.slice(0, Math.min(96, expected.length));
  if (head.length < 40) return false;
  const first = actual.indexOf(head);
  if (first < 0) return false;
  return actual.indexOf(head, first + head.length) >= 0;
}

/** Empty the ChatGPT composer (text + best-effort remove file chips). */
async function clearComposerContents(): Promise<void> {
  if (isGenerating()) return;
  const input = getPromptInput();
  if (!input) return;

  if (input instanceof HTMLTextAreaElement) {
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value"
    )?.set;
    nativeInputValueSetter?.call(input, "");
    dispatchInputEvents(input);
  } else {
    clearProseMirror(input);
    dispatchInputEvents(input);
  }

  const root = getComposerRoot();
  if (root) {
    const removeBtns = root.querySelectorAll<HTMLButtonElement>(
      'button[aria-label^="Remove file"], button[aria-label*="Remove attachment"], button[aria-label*="Remove"]'
    );
    for (const btn of removeBtns) {
      if (!isVisibleElement(btn) || isComposerControlDisabled(btn)) continue;
      try {
        btn.click();
      } catch {
        // ignore
      }
    }
  }

  await sleep(80);
}

async function ensureComposerIdleAndEmpty(
  operationEpoch: number,
  emitProgress?: (status: string) => void
): Promise<void> {
  const idle = await waitUntilForOperation(
    () => Boolean(getPromptInput()) && !isGenerating(),
    operationEpoch,
    { timeoutMs: 25000, intervalMs: 200 }
  );
  if (!idle) {
    throw new Error(
      isGenerating()
        ? "CHATGPT_STUCK: still generating from a previous turn (long chat). Worker will open a new chat and retry."
        : "Prompt input not found. Open chatgpt.com with the composer visible, then reload the herex extension."
    );
  }

  // Drop leftover unsent text from a prior failed Send so the next question cannot stack.
  for (let attempt = 0; attempt < 3; attempt++) {
    throwIfChatGptOperationCancelled(operationEpoch);
    const leftover =
      getComposerPromptText().trim().length > 0 || composerAttachmentState() !== "none";
    if (!leftover) return;
    emitProgress?.("Clearing leftover ChatGPT composer text…");
    await clearComposerContents();
    await sleep(120);
  }

  if (getComposerPromptText().trim().length > 0 || composerAttachmentState() === "ready") {
    throw new Error(
      "ChatGPT composer still has leftover text from a previous question. Open a new chat and retry."
    );
  }
}

function countUserTurns(): number {
  // ChatGPT 2026: unique "...:user" search-unit keys (preferred).
  const keys = new Set<string>();
  document
    .querySelectorAll<HTMLElement>(
      "[data-chatgpt-search-unit-key], [data-content-search-unit-key]"
    )
    .forEach((el) => {
      const key =
        el.getAttribute("data-chatgpt-search-unit-key") ||
        el.getAttribute("data-content-search-unit-key") ||
        "";
      if (/:user$/i.test(key)) keys.add(key);
    });
  if (keys.size > 0) return keys.size;

  const bubbles = document.querySelectorAll(
    '[data-user-message-bubble="true"], [data-conversation-role="user"]'
  ).length;
  if (bubbles > 0) return bubbles;

  let userViaAttr = 0;
  document.querySelectorAll("[data-turn-id-container]").forEach((el) => {
    if (isUserTurnIdContainer(el)) userViaAttr += 1;
  });
  if (userViaAttr > 0) return userViaAttr;

  const byRole = document.querySelectorAll(
    '[data-message-author-role="user"], section[data-turn="user"], article[data-turn="user"], [data-testid^="conversation-turn-"][data-turn="user"]'
  ).length;
  if (byRole > 0) return byRole;
  const byTurnId = document.querySelectorAll("[data-turn-id-container]").length;
  return Math.max(0, byTurnId - countAssistantTurns());
}

/** True once Send has clearly taken effect (even before tokens stream). */
function replyStartDetected(
  assistantTurnsBeforeSend: number,
  userTurnsBeforeSend: number,
  composerCharsBeforeSend: number
): boolean {
  if (hasVisibleStopButton()) return true;
  if (countAssistantTurns() > assistantTurnsBeforeSend) return true;
  // Message left the composer as a user bubble — reply may still be warming up.
  if (countUserTurns() > userTurnsBeforeSend) {
    const remaining = getComposerPromptTextFast().length;
    if (remaining < Math.max(40, Math.floor(composerCharsBeforeSend * 0.15))) {
      return true;
    }
  }
  // Composer emptied after a non-empty send (attachment or text).
  if (
    composerCharsBeforeSend > 80 &&
    getComposerPromptTextFast().length < 20 &&
    composerAttachmentState() === "none"
  ) {
    return true;
  }
  return false;
}

/** Click Send (with retries) until Stop / new turn / composer-cleared signals appear. */
async function sendPromptUntilReplyStarts(
  assistantTurnsBeforeSend: number,
  operationEpoch: number,
  emitProgress?: (status: string) => void
): Promise<void> {
  const deadline = Date.now() + 45000;
  let attempt = 0;
  const userTurnsBeforeSend = countUserTurns();
  let composerCharsBeforeSend = Math.max(
    getComposerPromptTextFast().length,
    getComposerPromptText().length
  );

  while (Date.now() < deadline) {
    throwIfChatGptOperationCancelled(operationEpoch);
    if (
      replyStartDetected(
        assistantTurnsBeforeSend,
        userTurnsBeforeSend,
        composerCharsBeforeSend
      )
    ) {
      return;
    }

    attempt += 1;
    const remaining = getComposerPromptTextFast().length;
    emitProgress?.(
      attempt === 1
        ? "Sending prompt to ChatGPT…"
        : `Retrying Send (${attempt}) — waiting for reply start (composer ${remaining} chars)…`
    );

    // If text is present but Send is still missing, React may not have accepted the inject.
    if (!getSendButton()) {
      const input = getPromptInput();
      if (input) {
        input.focus();
        dispatchInputEvents(input);
      }
      await sleep(200);
    }

    // Snapshot composer size right before this click so clear/user-turn checks are accurate.
    composerCharsBeforeSend = Math.max(
      composerCharsBeforeSend,
      getComposerPromptTextFast().length,
      getComposerPromptText().length
    );

    const clicked = clickSendPrompt();
    // Alternate Enter on later attempts — some builds ignore synthetic button clicks.
    if (attempt > 1 && attempt % 2 === 0) {
      const input = getPromptInput();
      if (input) submitPromptViaEnter(input);
    }
    if (!clicked && !getSendButton()) {
      await sleep(250);
      continue;
    }

    const started = await waitUntilForOperation(
      () =>
        replyStartDetected(
          assistantTurnsBeforeSend,
          userTurnsBeforeSend,
          composerCharsBeforeSend
        ),
      operationEpoch,
      // Large master prompts can sit several seconds before Stop / assistant DOM appears.
      { timeoutMs: attempt === 1 ? 6000 : 3500, intervalMs: 100 }
    );
    if (started) return;
  }

  throw new Error(
    "ChatGPT did not start a new reply after Send. The prompt stayed in the composer — keep the ChatGPT tab focused and try again."
  );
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

function turnIdContainerValue(el: Element | null): string {
  if (!el || typeof el.closest !== "function") return "";
  const host = el.closest("[data-turn-id-container]");
  return (host?.getAttribute("data-turn-id-container") || "").trim();
}

/** ChatGPT assistant/answer turns use `data-turn-id-container="request-WEB:..."`. */
function isAssistantTurnIdContainer(el: Element | null): boolean {
  return /request-WEB/i.test(turnIdContainerValue(el));
}

/** ChatGPT user/prompt turns use a bare UUID in `data-turn-id-container` (no `request-WEB`). */
function isUserTurnIdContainer(el: Element | null): boolean {
  const value = turnIdContainerValue(el);
  return Boolean(value) && !/request-WEB/i.test(value);
}

function getAssistantTurnSections(): HTMLElement[] {
  // ChatGPT 2026: assistant messages are search units / Dil response bodies,
  // often nested in the same virtualized turn as the user bubble.
  const bySearchUnit = Array.from(
    document.querySelectorAll<HTMLElement>(
      '[data-chatgpt-search-unit-key$=":assistant"], [data-content-search-unit-key$=":assistant"]'
    )
  );
  if (bySearchUnit.length > 0) return bySearchUnit;

  const byDil = Array.from(
    document.querySelectorAll<HTMLElement>(
      "[data-response-body], [data-dil-response], [data-markdown-text-style='assistant-message']"
    )
  );
  if (byDil.length > 0) return byDil;

  const byRoleHeading = Array.from(
    document.querySelectorAll<HTMLElement>('[data-conversation-role="assistant"]')
  )
    .map((el) => el.closest<HTMLElement>("[data-content-search-unit-key], [data-response-body], .block-BQZwFn") || el.parentElement)
    .filter((el): el is HTMLElement => Boolean(el));
  if (byRoleHeading.length > 0) return byRoleHeading;

  const byTurnId = Array.from(
    document.querySelectorAll<HTMLElement>("[data-turn-id-container]")
  ).filter((el) => /request-WEB/i.test(el.getAttribute("data-turn-id-container") || ""));
  if (byTurnId.length > 0) return byTurnId;

  const sections = Array.from(
    document.querySelectorAll<HTMLElement>(
      'section[data-turn="assistant"], article[data-turn="assistant"]'
    )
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
  operationEpoch,
}: {
  timeoutMs?: number;
  minDelayMs?: number;
  operationEpoch?: number;
} = {}): Promise<boolean> {
  if (minDelayMs > 0) {
    await sleep(minDelayMs);
  }
  const condition = () => {
    if (isSendButtonAvailable()) return true;
    // Injected/pasted text can sit in the DOM before React enables Send — nudge once.
    if (getComposerPromptText().length > 0 || composerAttachmentState() === "ready") {
      const input = getPromptInput();
      if (input) {
        input.focus();
        dispatchInputEvents(input);
      }
    }
    return isSendButtonAvailable();
  };
  if (operationEpoch == null) {
    return waitUntil(condition, {
      timeoutMs,
      intervalMs: 200,
    });
  }
  return waitUntilForOperation(condition, operationEpoch, {
    timeoutMs,
    intervalMs: 200,
  });
}

function isAssistantMessageElement(el: Element | null): boolean {
  if (!el || typeof el.closest !== "function") return false;
  if (isAssistantTurnIdContainer(el)) return true;
  return Boolean(
    el.closest('[data-chatgpt-search-unit-key$=":assistant"]') ||
      el.closest('[data-content-search-unit-key$=":assistant"]') ||
      el.closest("[data-response-body]") ||
      el.closest("[data-dil-response]") ||
      el.closest('[data-markdown-text-style="assistant-message"]') ||
      el.closest('[data-conversation-role="assistant"]') ||
      el.closest('[data-message-author-role="assistant"]')
  );
}

function isUserOrComposerElement(el: Element | null): boolean {
  if (!el || typeof el.closest !== "function") return false;
  if (isAssistantMessageElement(el)) return false;
  if (isUserTurnIdContainer(el)) return true;
  return Boolean(
    el.closest('form[data-type="unified-composer"]') ||
      el.closest("#prompt-textarea") ||
      el.closest("[data-composer-input]") ||
      el.closest("[data-composer-footer-responsive]") ||
      el.closest('div.ProseMirror[aria-label="Ask ChatGPT"]') ||
      el.closest('[data-user-message-bubble="true"]') ||
      el.closest('[data-conversation-role="user"]') ||
      el.closest('[data-chatgpt-search-unit-key$=":user"]') ||
      el.closest('[data-content-search-unit-key$=":user"]') ||
      el.closest('[data-message-author-role="user"]') ||
      el.closest('section[data-turn="user"]') ||
      el.closest('[data-testid^="conversation-turn-"][data-turn="user"]')
  );
}

function getLastAssistantTurnEl(): HTMLElement | null {
  const messages = getAssistantMessageElements();
  return messages.length > 0 ? messages[messages.length - 1] : null;
}

function isStopAnsweringButton(btn: HTMLButtonElement): boolean {
  if (btn.disabled) return false;
  if (!isVisibleElement(btn)) return false;
  const testId = (btn.getAttribute("data-testid") || "").toLowerCase();
  // Exact stop control only — `includes("stop")` false-positives leave isGenerating stuck true.
  if (testId === "stop-button" || testId === "composer-stop-button") return true;
  const label = [
    btn.getAttribute("aria-label") || "",
    btn.getAttribute("title") || "",
    btn.textContent || "",
  ]
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  // Current ChatGPT often uses a plain "Stop" label on the trailing control.
  if (label === "stop") return true;
  return /stop answering|stop generating|stop streaming|stop output|^stop$/i.test(
    label
  );
}

function hasVisibleStopButton(): boolean {
  // Only inspect the composer trailing slot — scanning `document` caused false
  // "Stop" hits that stuck resume on "waiting for initial reply to settle".
  const roots: ParentNode[] = [];
  const trailing = document.querySelector("[data-composer-trailing-controls]");
  if (trailing) roots.push(trailing);
  const legacy = document.querySelector('form[data-type="unified-composer"]');
  if (legacy) roots.push(legacy);
  const composerRoot = getComposerRoot();
  if (composerRoot && composerRoot !== legacy) roots.push(composerRoot);

  if (roots.length === 0) {
    // Last resort: exact Stop testids only (no broad document aria-label sweep).
    for (const sel of [
      "button[data-testid='stop-button']",
      "button[data-testid='composer-stop-button']",
    ]) {
      const btn = document.querySelector(sel);
      if (btn instanceof HTMLButtonElement && isStopAnsweringButton(btn)) return true;
    }
    return false;
  }

  const seen = new Set<ParentNode>();
  for (const root of roots) {
    if (seen.has(root)) continue;
    seen.add(root);
    for (const selector of SELECTORS.stopBtn) {
      const matches = root.querySelectorAll<HTMLButtonElement>(selector);
      for (const btn of matches) {
        if (isStopAnsweringButton(btn)) return true;
      }
    }
    const composerBtns = root.querySelectorAll<HTMLButtonElement>(
      "button[aria-label], button[data-testid]"
    );
    for (const btn of composerBtns) {
      if (isStopAnsweringButton(btn)) return true;
    }
  }
  return false;
}

/** True only while ChatGPT shows Stop answering — that is the generating signal. */
function isGenerating(): boolean {
  return hasVisibleStopButton();
}

function getAssistantMessageElements(): HTMLElement[] {
  const turns = getAssistantTurnSections().filter((el) => !isUserOrComposerElement(el));
  if (turns.length > 0) return turns;

  const seen = new Set<HTMLElement>();
  const found: HTMLElement[] = [];

  for (const selector of SELECTORS.assistantMsg) {
    document.querySelectorAll<HTMLElement>(selector).forEach((el) => {
      if (seen.has(el) || isUserOrComposerElement(el)) return;
      seen.add(el);
      found.push(el);
    });
  }
  if (found.length > 0) return found;

  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>(
      'article, [data-testid*="conversation-turn"], .agent-turn'
    )
  ).filter((el) => !isUserOrComposerElement(el) && !el.closest('[data-turn="user"]') && !isUserTurnIdContainer(el));
  return candidates.filter((el) => {
    const head = (el.textContent || "").slice(0, 240);
    if (/You are helping complete a job application/i.test(head)) return false;
    return Boolean(
      isAssistantTurnIdContainer(el) ||
        el.querySelector(".markdown, .cm-editor, pre, code, [data-message-author-role='assistant'], [data-turn-id-container*='request-WEB']")
    );
  });
}

function findMarkdownContent(root: ParentNode): HTMLElement | null {
  return (
    root.querySelector<HTMLElement>("[data-dil-response]") ||
    root.querySelector<HTMLElement>('[data-markdown-text-style="assistant-message"]') ||
    root.querySelector<HTMLElement>(".markdown.prose") ||
    root.querySelector<HTMLElement>(".markdown-new-styling") ||
    root.querySelector<HTMLElement>(".markdown") ||
    root.querySelector<HTMLElement>('[class*="markdown"]') ||
    root.querySelector<HTMLElement>('[data-d-component="text"]')?.parentElement ||
    null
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

/** Isolated world cannot see page `cmView`. Ask the MAIN-world reader for the full doc. */
let cmReadSeq = 0;
function readCodeMirrorViaPostMessage(
  messageType:
    | "HEREX_READ_CODEMIRROR"
    | "HEREX_SCROLL_AND_READ_CODEMIRROR"
    | "HEREX_COPY_ASSISTANT_JSON",
  timeoutMs: number
): Promise<string> {
  const requestId = `cm-${Date.now()}-${++cmReadSeq}`;
  return new Promise((resolve) => {
    const onMsg = (event: MessageEvent) => {
      if (event.source !== window) return;
      if (event.data?.type !== "HEREX_CODEMIRROR_TEXT") return;
      if (event.data.requestId !== requestId) return;
      window.removeEventListener("message", onMsg);
      resolve(String(event.data.text || "").trim());
    };
    window.addEventListener("message", onMsg);
    window.postMessage({ type: messageType, requestId }, "*");
    window.setTimeout(() => {
      window.removeEventListener("message", onMsg);
      resolve("");
    }, timeoutMs);
  });
}

function readCodeMirrorViaBackground(): Promise<string> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(
        { action: "readPageWorldCodeMirror" },
        (res) => {
          void chrome.runtime.lastError;
          resolve(String(res?.text || "").trim());
        }
      );
    } catch {
      resolve("");
    }
  });
}

/** Click ChatGPT Copy in MAIN world and capture clipboard.writeText payload. */
function copyAssistantJsonViaBackground(): Promise<string> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(
        { action: "copyPageWorldAssistantJson" },
        (res) => {
          void chrome.runtime.lastError;
          resolve(String(res?.text || "").trim());
        }
      );
    } catch {
      resolve("");
    }
  });
}

function expectedCodeBlockLength(root: ParentNode): number {
  let max = 0;
  root.querySelectorAll("pre[data-end]").forEach((pre) => {
    const end = Number(pre.getAttribute("data-end") || 0);
    const start = Number(pre.getAttribute("data-start") || 0);
    if (Number.isFinite(end) && Number.isFinite(start) && end > start) {
      max = Math.max(max, end - start);
    }
  });
  return max;
}

function pickBestJsonCandidate(candidates: string[], expectQa = false): string {
  if (expectQa) {
    let best = "";
    let bestN = 0;
    for (const raw of candidates) {
      const slice = bestQaJsonFromText(raw || "");
      if (!slice) continue;
      try {
        const n = countRealAnswerRowsFromParsed(JSON.parse(slice));
        if (n > bestN) {
          bestN = n;
          best = slice;
        }
      } catch {
        /* ignore */
      }
    }
    if (best) return best;
  }
  const texts = candidates
    .map((raw) => (raw || "").trim())
    .filter((text) => text && !looksLikeGptPrompt(text) && !looksLikeJobInputPayload(text));
  let bestRaw = "";
  for (const text of texts) {
    if (text.length > bestRaw.length) bestRaw = text;
  }
  const qa = texts.filter((text) => isQaReplyJson(text));
  const pool = expectQa
    ? qa
    : qa.length > 0
      ? qa
      : texts.filter((text) => isRootResumeJson(text));
  if (pool.length === 0) return expectQa ? "" : bestRaw;

  let bestRoot = "";
  let bestRootScore = -1;
  for (const text of pool) {
    const parsed = completeJsonFromText(text) || extractValidJsonString(text) || text;
    const score = scoreAssistantCodeBlock(parsed);
    if (score > bestRootScore) {
      bestRootScore = score;
      bestRoot = parsed;
    }
  }
  return bestRoot || (expectQa ? "" : bestRaw);
}

/** True when the parsed object is a resume patch/profile (generate or update). */
function isRootResumeJson(text: string): boolean {
  if (looksLikeGptPrompt(text) || looksLikeJobInputPayload(text)) return false;
  const parsed = completeJsonFromText(text) || extractValidJsonString(text);
  if (!parsed) return false;
  try {
    const obj = JSON.parse(parsed) as Record<string, unknown>;
    if (Array.isArray(obj)) return false;
    // Update-mode patches: `{ original, updated }` (and optional exp_add / skills_add).
    if (obj.original != null && obj.updated != null) return true;
    if (Array.isArray(obj.exp) || Array.isArray(obj.experience)) return true;
    if (obj.exp_add != null || obj.skills_add != null) return true;
    if (typeof obj.info === "object" && obj.info) return true;
    // Generate prompt asks for full updated profile using the input schema:
    // `{ company, title, jd, profile: { info, exp, skills, ... }, ... }`.
    const profile = obj.profile;
    if (profile && typeof profile === "object" && !Array.isArray(profile)) {
      const p = profile as Record<string, unknown>;
      if (Array.isArray(p.exp) || Array.isArray(p.experience)) return true;
      if (typeof p.info === "object" && p.info) return true;
      if (Array.isArray(p.skills) || Array.isArray(p.Skills)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Apply/QA reply: `{ question, answer }`, `[{ uniqids, answer }]`, or label-keyed strings. */
function isQaReplyJson(text: string): boolean {
  if (!text || looksLikeJobInputPayload(text) || looksLikeGptPrompt(text)) return false;
  if (bestQaJsonFromText(text)) return true;
  const parsed = completeJsonFromText(text) || extractValidJsonString(text);
  if (!parsed) return false;
  try {
    const data = JSON.parse(parsed) as unknown;
    const isRealAnswerRow = (item: unknown): boolean => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return false;
      const row = item as Record<string, unknown>;
      if (typeof row.answer === "string") {
        const a = row.answer.trim();
        return Boolean(a) && !/^\\*<answer for question/i.test(a) && !a.includes("<answer for question");
      }
      return false;
    };
    if (Array.isArray(data)) {
      const filled = data.filter(isRealAnswerRow).length;
      return filled > 0;
    }
    if (!data || typeof data !== "object") return false;
    const obj = data as Record<string, unknown>;
    if (obj.jd != null && obj.profile != null) return false;
    if (obj.exp_add != null || obj.skills_add != null) return false;
    if (typeof obj.info === "object" && obj.info) return false;
    if (isRealAnswerRow(obj)) return true;
    if (Array.isArray(obj.answers)) {
      const filled = obj.answers.filter(isRealAnswerRow).length;
      return filled > 0;
    }
    const values = Object.values(obj);
    return (
      values.length > 0 &&
      values.every(
        (value) =>
          typeof value === "string" ||
          typeof value === "number" ||
          typeof value === "boolean"
      )
    );
  } catch {
    return false;
  }
}

function isCompleteReplyJson(text: string): boolean {
  return isQaReplyJson(text) || isRootResumeJson(text);
}

async function captureAssistantJsonFromEditor(
  onProgress?: (status: string) => void,
  expectQa = false
): Promise<string> {
  const expected = expectedCodeBlockLength(getLastAssistantTurnEl() ?? document.body);

  // Resume/generate: prefer ChatGPT Copy (code-block or answer-end icon).
  // Virtualized editors often report 0 visible chars even when GPT finished.
  let fromCopy = "";
  if (!expectQa) {
    onProgress?.(
      expected > 0
        ? `Copying ChatGPT answer via Copy icon (expect ~${expected} chars)…`
        : "Copying ChatGPT answer via Copy icon…"
    );
    fromCopy = await copyLastAssistantCodeBlockToText();
    const copyParsed =
      completeJsonFromText(fromCopy) || extractValidJsonString(fromCopy) || fromCopy;
    if (
      isCompleteReplyJson(copyParsed) &&
      (expected <= 0 ||
        copyParsed.length >= Math.min(expected * 0.55, expected - 80) ||
        copyParsed.length >= 1500)
    ) {
      return copyParsed;
    }
  }

  onProgress?.(
    expected > 0
      ? `Reading full JSON from ChatGPT editor (expect ~${expected} chars)…`
      : "Reading full JSON from ChatGPT editor…"
  );

  const fromBg = await readCodeMirrorViaBackground();
  let fromPage =
    fromBg.length > 80
      ? ""
      : await readCodeMirrorViaPostMessage("HEREX_READ_CODEMIRROR", 1500);

  // Virtualized viewers often expose only ~50–200 visible chars until we scroll-stitch.
  const bestSoFar = Math.max(fromBg.length, fromPage.length, fromCopy.length);
  if (expected > 500 && bestSoFar < expected * 0.5) {
    onProgress?.(`Editor JSON incomplete (${bestSoFar}/${expected} chars) — scrolling code block…`);
    const scrolled = await readCodeMirrorViaPostMessage("HEREX_SCROLL_AND_READ_CODEMIRROR", 8000);
    if (scrolled.length > fromPage.length) fromPage = scrolled;
  }

  // Retry Copy after scroll if still truncated (button may hydrate late).
  const afterScroll = Math.max(fromBg.length, fromPage.length, fromCopy.length);
  if (
    !expectQa &&
    !fromCopy &&
    ((expected > 500 && afterScroll < expected * 0.5) || afterScroll < 400)
  ) {
    onProgress?.("Editor still truncated — retrying ChatGPT Copy icon…");
    fromCopy = await copyLastAssistantCodeBlockToText();
  }

  const fromDom = getLastAssistantRawText();
  const best = pickBestJsonCandidate([fromCopy, fromBg, fromPage, fromDom], expectQa);
  if (expectQa ? isQaReplyJson(best) : isCompleteReplyJson(best)) {
    const parsed = completeJsonFromText(best) || extractValidJsonString(best) || best;
    // Reject tiny fragments when ChatGPT advertised a large code block.
    if (!expectQa && expected > 1000 && parsed.length < expected * 0.35) {
      return best; // still incomplete — caller will keep polling
    }
    return parsed;
  }
  return expectQa && !isQaReplyJson(best) ? "" : best;
}

async function copyLastAssistantCodeBlockToText(): Promise<string> {
  // 1) MAIN-world: click Copy and intercept clipboard.writeText (reliable).
  let text = await copyAssistantJsonViaBackground();
  if (!text) {
    text = await readCodeMirrorViaPostMessage("HEREX_COPY_ASSISTANT_JSON", 5000);
  }
  if (text && !looksLikeGptPrompt(text) && !looksLikeJobInputPayload(text)) {
    if (text.includes("{") || text.includes("[")) return text.trim();
  }

  // 2) Isolated-world fallback: click Copy + clipboard.readText (often blocked).
  const turn = getLastAssistantTurnEl();
  if (!turn) return "";

  const before = await readClipboardTextSafe();
  // Include sibling action row (ChatGPT puts Copy just after the assistant body).
  const searchRoot =
    turn.closest("[data-talvt-turn-state], [data-virtualized-turn], [data-turn-key]") || turn;
  const buttons = Array.from(searchRoot.querySelectorAll<HTMLButtonElement>("button"));

  const isCodeBlockCopy = (btn: HTMLButtonElement) => {
    const label = (btn.getAttribute("aria-label") || "").toLowerCase();
    if (/copy code/.test(label)) return true;
    if (
      btn.closest(
        "pre, .cm-editor, #code-block-viewer, [class*='code-block'], [class*='CodeBlock'], [class*='codeblock']"
      )
    ) {
      return true;
    }
    let node: HTMLElement | null = btn.parentElement;
    for (let d = 0; d < 6 && node; d++) {
      if (
        node.querySelector("pre, .cm-editor, #code-block-viewer, pre.cm-content") &&
        !node.matches("main, body, [data-rail-chat-transcript]")
      ) {
        return true;
      }
      node = node.parentElement;
    }
    return false;
  };

  const isFooterCopy = (btn: HTMLButtonElement) =>
    !isCodeBlockCopy(btn) &&
    Boolean(
      btn.closest(
        ".actionRow-nqqZbm, .turn-action-controls, [class*='actionRow'], [class*='turn-action']"
      )
    );

  const ranked = buttons
    .map((btn, index) => {
      if (!isVisibleElement(btn)) return null;
      if (isUserOrComposerElement(btn)) return null;
      if (
        btn.closest(
          '[data-user-message-bubble="true"], [data-conversation-role="user"], [data-chatgpt-search-unit-key$=":user"], [data-content-search-unit-key$=":user"]'
        )
      ) {
        return null;
      }
      const label = [
        btn.getAttribute("aria-label") || "",
        btn.getAttribute("title") || "",
        btn.textContent || "",
        btn.getAttribute("data-testid") || "",
      ]
        .join(" ")
        .toLowerCase();
      if (!/\bcopy\b/.test(label)) return null;
      if (
        /copied|copy link|copy conversation|copy message|copy prompt|share|bookmark|read aloud|edit message/.test(
          label
        )
      ) {
        return null;
      }
      const codeBlock = isCodeBlockCopy(btn);
      const footer = isFooterCopy(btn);
      let score = 10 + index * 0.01;
      if (codeBlock) score += 200;
      if (footer) score -= 50;
      if (/copy code/.test(label)) score += 40;
      if (/^copy$/.test((btn.getAttribute("aria-label") || "").trim().toLowerCase())) {
        score += codeBlock ? 30 : 5;
      }
      return { btn, score, codeBlock, footer };
    })
    .filter(
      (
        row
      ): row is {
        btn: HTMLButtonElement;
        score: number;
        codeBlock: boolean;
        footer: boolean;
      } => Boolean(row)
    )
    .sort((a, b) => b.score - a.score);

  const tryClick = async (btn: HTMLButtonElement): Promise<string> => {
    try {
      btn.focus();
      btn.click();
    } catch {
      return "";
    }
    for (let i = 0; i < 12; i++) {
      await sleep(120);
      const clip = await readClipboardTextSafe();
      if (!clip || clip === before) continue;
      if (looksLikeGptPrompt(clip) || looksLikeJobInputPayload(clip)) continue;
      if (clip.includes("{") || clip.includes("[")) return clip.trim();
      return "";
    }
    return "";
  };

  // Click ONLY code-block Copy first; footer Copy is a single fallback — never both at once.
  const codeBtn = ranked.find((r) => r.codeBlock)?.btn;
  if (codeBtn) {
    const clip = await tryClick(codeBtn);
    if (clip) return clip;
  }
  const footerBtn = ranked.find((r) => r.footer)?.btn;
  if (footerBtn) {
    const clip = await tryClick(footerBtn);
    if (clip) return clip;
  }
  const otherBtn = ranked.find((r) => !r.codeBlock && !r.footer)?.btn;
  if (otherBtn) {
    const clip = await tryClick(otherBtn);
    if (clip) return clip;
  }
  return "";
}

async function readClipboardTextSafe(): Promise<string> {
  try {
    const text = await navigator.clipboard.readText();
    return String(text || "").trim();
  } catch {
    return "";
  }
}

function extractCodeMirrorBlock(root: ParentNode): string {
  let best = "";
  let bestScore = -1;

  const consider = (text: string) => {
    const trimmed = text.trim();
    if (trimmed.length < 2) return;
    if (looksLikeGptPrompt(trimmed) || looksLikeJobInputPayload(trimmed)) return;
    if (!trimmed.includes("{") && !trimmed.startsWith("[")) return;
    const score = scoreAssistantCodeBlock(trimmed);
    if (score > bestScore) {
      bestScore = score;
      best = trimmed;
    }
  };

  // Isolated world usually cannot see `cmView`; still try in case Chrome exposes it.
  root.querySelectorAll<HTMLElement>(".cm-editor, .cm-content, pre.cm-content, #code-block-viewer").forEach((el) => {
    if (isUserOrComposerElement(el)) return;
    const fromCm6 = codeMirror6DocText(el);
    if (fromCm6) consider(fromCm6);
  });
  if (best && extractValidJsonString(best)) return best;

  for (const selector of CODE_MIRROR_SELECTORS) {
    const elements = root.querySelectorAll<HTMLElement>(selector);
    for (let i = elements.length - 1; i >= 0; i--) {
      if (isUserOrComposerElement(elements[i])) continue;
      consider((elements[i].textContent ?? "").trim());
    }
  }
  return best;
}

function looksLikeJobInputPayload(text: string): boolean {
  // Raw job JSON we paste into ChatGPT. Generate replies often reuse the same outer
  // schema ({ jd, profile, company, ... }) with a filled profile — those are answers.
  if (
    !(
      text.includes('"jd"') &&
      text.includes('"profile"') &&
      (text.includes('"company"') || text.includes('"title"'))
    )
  ) {
    return false;
  }
  if (text.includes('"original"') && text.includes('"updated"')) return false;
  if (text.includes('"exp_add"') || text.includes('"skills_add"')) return false;

  try {
    const parsed = completeJsonFromText(text) || extractValidJsonString(text);
    if (parsed) {
      const obj = JSON.parse(parsed) as Record<string, unknown>;
      const profile = obj.profile;
      if (profile && typeof profile === "object" && !Array.isArray(profile)) {
        const p = profile as Record<string, unknown>;
        const hasInfo = typeof p.info === "object" && p.info != null;
        const hasExp = Array.isArray(p.exp) || Array.isArray(p.experience);
        const hasSkills = Array.isArray(p.skills) || Array.isArray(p.Skills);
        if (hasInfo && (hasExp || hasSkills)) return false;
      }
      if (typeof obj.info === "object" && obj.info) return false;
      if (Array.isArray(obj.exp) || Array.isArray(obj.experience)) return false;
    }
  } catch {
    /* fall through */
  }

  // Heuristic: unprocessed queue file without a readable nested profile body.
  if (/"info"\s*:\s*\{/.test(text) && (/"exp"\s*:\s*\[/.test(text) || /"experience"\s*:\s*\[/.test(text))) {
    return false;
  }
  return true;
}

function looksLikeGptPrompt(text: string): boolean {
  const t = text || "";
  // GPT answers often acknowledge the instructions ("I'll respond with only valid JSON").
  // Never treat a payload with real answer values as the sent prompt.
  if (hasRealAnswerKeyValues(t)) return false;
  if (t.includes('"original"') && t.includes('"updated"')) return false;
  // Resume master / initial prompt (not the assistant JSON answer).
  if (/PRINCIPAL ENGINEERING RESUME TAILORING/i.test(t)) return true;
  if (/STANDING USER JD EXPERIENCE AUTHORIZATION/i.test(t)) return true;
  if (/CORE PRINCIPLE/i.test(t) && /Master Profile/i.test(t) && t.length > 4000) return true;
  let hits = 0;
  if (/You are helping complete a job application/i.test(t)) hits += 1;
  if (/You must answer ALL \d+ questions/i.test(t)) hits += 1;
  if (/Candidate answer conditions/i.test(t)) hits += 1;
  if (/CORRECT — array of/i.test(t)) hits += 1;
  if (/Questions \(\d+ total/i.test(t)) hits += 1;
  if (/<answer for question/i.test(t)) hits += 1;
  if (/Respond with ONLY valid JSON/i.test(t) && /Do not include any text outside/i.test(t)) {
    hits += 1;
  }
  if (hits >= 2) return true;
  if (/^\s*You are helping complete a job application/i.test(t)) return true;
  if (/Job description excerpt:/i.test(t) && /"uniqids"/i.test(t) && !hasRealAnswerKeyValues(t)) {
    return true;
  }
  return false;
}

function isEchoOfSentPrompt(captured: string, sent: string): boolean {
  const a = (captured || "").trim();
  const b = (sent || "").trim();
  if (!a || !b) return false;
  if (hasRealAnswerKeyValues(a)) return false;
  if (a.includes('"original"') && a.includes('"updated"')) return false;
  if (a === b) return true;
  if (looksLikeGptPrompt(a)) return true;
  // Resume update: we paste job JSON; copying the user bubble echoes that payload.
  if (looksLikeJobInputPayload(a) && !isRootResumeJson(a)) return true;
  const head = b.slice(0, 180).replace(/\s+/g, " ").trim();
  if (head.length > 60 && a.replace(/\s+/g, " ").includes(head.slice(0, 120))) return true;
  return false;
}

/** Ask the dashboard host to focus Session A/B — display sleep / background tabs throttle ChatGPT. */
function requestChatGptFrameFocus(): void {
  const slot = getHerexSlot();
  try {
    window.parent?.postMessage({ type: "HEREX_FOCUS_CHATGPT_FRAME", slot }, "*");
  } catch {
    // ignore
  }
  try {
    window.top?.postMessage({ type: "HEREX_FOCUS_CHATGPT_FRAME", slot }, "*");
  } catch {
    // ignore
  }
}

async function ensureChatGptSurfaceVisible(
  operationEpoch: number,
  emitProgress?: (status: string) => void
): Promise<void> {
  if (!document.hidden && document.visibilityState === "visible") return;
  emitProgress?.(
    "Screen/tab hidden — wake the display and keep the HereX dashboard focused…"
  );
  requestChatGptFrameFocus();
  await waitUntilForOperation(
    () => !document.hidden && document.visibilityState === "visible",
    operationEpoch,
    { timeoutMs: 90000, intervalMs: 500 }
  );
  await sleep(300);
  scrollChatGptThreadToEnd();
}

function expectedQuestionCount(prompt: string): number | null {
  const match =
    (prompt || "").match(/You must answer ALL (\d+) questions/i) ||
    (prompt || "").match(/Questions \((\d+) total/i) ||
    (prompt || "").match(/array MUST contain exactly (\d+) objects/i);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function qaReplyCoversPrompt(raw: string, prompt: string): boolean {
  const slice = bestQaJsonFromText(raw);
  if (!slice) return false;
  const expected = expectedQuestionCount(prompt);
  if (!expected) return true;
  try {
    const data = JSON.parse(slice) as unknown;
    const filled = countRealAnswerRowsFromParsed(data);
    return filled >= Math.max(1, Math.ceil(expected * 0.5));
  } catch {
    return false;
  }
}

function isPlaceholderAnswer(value: string): boolean {
  const a = (value || "").trim();
  return !a || /^\\*<answer for question/i.test(a) || a.includes("<answer for question");
}

function hasRealAnswerKeyValues(text: string): boolean {
  const matches = (text || "").match(/"answer"\s*:\s*"(?:\\.|[^"\\])*"/g) || [];
  for (const match of matches) {
    const val = match.replace(/^"answer"\s*:\s*"/, "").replace(/"$/, "").trim();
    if (!isPlaceholderAnswer(val)) return true;
  }
  return false;
}

function countRealAnswerRowsFromParsed(data: unknown): number {
  const rows = Array.isArray(data)
    ? data
    : data && typeof data === "object" && Array.isArray((data as { answers?: unknown }).answers)
      ? (data as { answers: unknown[] }).answers
      : data && typeof data === "object"
        ? [data]
        : [];
  let filled = 0;
  for (const item of rows) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const answer = (item as Record<string, unknown>).answer;
    if (typeof answer !== "string" || isPlaceholderAnswer(answer)) continue;
    filled += 1;
  }
  return filled;
}

function bestQaJsonFromText(text: string): string | null {
  const t = text || "";
  if (!t || !hasRealAnswerKeyValues(t)) return null;
  let best: string | null = null;
  let bestCount = 0;
  const consider = (slice: string | null) => {
    if (!slice) return;
    try {
      const parsed = extractValidJsonString(slice) || slice;
      const data = JSON.parse(parsed) as unknown;
      const n = countRealAnswerRowsFromParsed(data);
      if (n > bestCount) {
        bestCount = n;
        best = typeof parsed === "string" ? parsed : JSON.stringify(data);
      }
    } catch {
      /* ignore */
    }
  };
  consider(completeJsonFromText(t));
  consider(extractValidJsonString(t));
  let inString = false;
  let escaped = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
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
    if (ch === "[" || ch === "{") {
      const slice = closedRootSliceFrom(t, i, ch, ch === "[" ? "]" : "}");
      if (slice && slice.length > 20) consider(slice);
    }
  }
  return bestCount > 0 ? best : null;
}

function qaArrayHasRealAnswers(text: string): boolean {
  return hasRealAnswerKeyValues(text);
}

function scoreAssistantCodeBlock(text: string): number {
  let score = Math.min(text.length, 25000);
  if (looksLikeGptPrompt(text) || looksLikeJobInputPayload(text)) score -= 500000;
  if (qaArrayHasRealAnswers(text)) score += 80000;
  if (text.includes('"answer"')) score += 20000;
  if (text.includes('"answers"')) score += 20000;
  if (text.includes('"uniqids"') && !qaArrayHasRealAnswers(text)) score -= 150000;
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
    if (isUserOrComposerElement(el) || isCodeBlockWrapperPre(el)) return;
    if (el.tagName === "CODE") {
      if (el.closest("pre.cm-content, #code-block-viewer, .cm-editor")) {
        // CodeMirror keeps JSON inside pre.cm-content > code — do not skip.
      } else if (el.closest("pre")) {
        return;
      }
    }
    const text = (el.textContent ?? "").trim();
    if (text.length < 2) return;
    if (looksLikeGptPrompt(text) || looksLikeJobInputPayload(text)) return;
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

function isUsableAssistantPlainText(text: string): boolean {
  const trimmed = (text || "").trim();
  if (trimmed.length < 2) return false;
  if (looksLikeGptPrompt(trimmed)) return false;
  if (looksLikeJobInputPayload(trimmed) && !trimmed.includes('"original"')) return false;
  return true;
}

/** Short master-prompt acknowledgements ("Understood… send JSON…"). */
function looksLikeInitialPromptAck(text: string): boolean {
  const t = (text || "").trim();
  if (t.length < 8) return false;
  // Match on the head so a longer ack that quotes rules still counts.
  const head = t.slice(0, 2000);
  if (looksLikeJobInputPayload(head)) return false;
  // Full pasted master prompt is not an acknowledgement.
  if (looksLikeGptPrompt(t) && t.length > 6000) return false;
  if (looksLikeGptPrompt(head) && t.length > 3000) return false;
  return (
    /^(understood|ready|got it|ok\b|okay|sure|acknowledged|please send|please provide)/i.test(
      head
    ) ||
    /\b(please (provide|send)|send (me )?(one |the )?(complete )?(single[- ])?job|awaiting|ready for|when you('re| are) ready)\b/i.test(
      head
    ) ||
    /\b(json payload|fenced json|valid json|I('ll| will) return|governing resume-tailoring)\b/i.test(
      head
    )
  );
}

function extractTextFromAssistantNode(node: HTMLElement): string {
  const searchRoot =
    (node.matches(
      '[data-chatgpt-search-unit-key$=":assistant"], [data-content-search-unit-key$=":assistant"], [data-response-body], [data-dil-response], [data-markdown-text-style="assistant-message"]'
    )
      ? node
      : null) ||
    node.querySelector<HTMLElement>(
      '[data-chatgpt-search-unit-key$=":assistant"], [data-content-search-unit-key$=":assistant"], [data-response-body], [data-dil-response], [data-markdown-text-style="assistant-message"]'
    ) ||
    (isAssistantTurnIdContainer(node)
      ? node
      : node.matches('[data-message-author-role="assistant"]')
        ? node
        : node.querySelector<HTMLElement>(
            '[data-turn-id-container*="request-WEB"], [data-message-author-role="assistant"]'
          ) ?? node);

  // DilRenderer paragraphs (current ChatGPT assistant body).
  const dilTexts = Array.from(
    searchRoot.querySelectorAll<HTMLElement>(
      '[data-dil-response] [data-d-component="text"], [data-markdown-text-style="assistant-message"] [data-d-component="text"], [data-d-component="text"]'
    )
  )
    .map((el) => (el.textContent ?? "").trim())
    .filter(Boolean);
  if (dilTexts.length > 0) {
    const joined = dilTexts.join("\n\n").trim();
    if (isUsableAssistantPlainText(joined)) return joined;
  }

  const dilRoot =
    searchRoot.matches("[data-dil-response], [data-markdown-text-style='assistant-message']")
      ? searchRoot
      : searchRoot.querySelector<HTMLElement>(
          "[data-dil-response], [data-markdown-text-style='assistant-message']"
        );
  if (dilRoot) {
    const dilText = (dilRoot.textContent ?? "").trim();
    if (isUsableAssistantPlainText(dilText)) return dilText;
  }

  const markdown = findMarkdownContent(searchRoot) ?? findMarkdownContent(node);
  const codeRoot = markdown ?? searchRoot;

  const bestCode = extractBestCodeBlock(codeRoot);
  if (bestCode && (bestCode.includes("{") || bestCode.startsWith("["))) {
    return bestCode;
  }

  const pres = searchRoot.querySelectorAll("pre");
  for (let i = pres.length - 1; i >= 0; i--) {
    const text = (pres[i].textContent ?? "").trim();
    if (isUsableAssistantPlainText(text)) return text;
  }

  if (markdown) {
    const md = (markdown.textContent ?? "").trim();
    if (isUsableAssistantPlainText(md)) return md;
  }

  // Outer turn nodes sometimes include the user's pasted master prompt. Prefer the
  // deepest usable markdown bubble so short "Understood…" replies are not discarded.
  const nestedMarkdown = Array.from(
    searchRoot.querySelectorAll<HTMLElement>(
      "[data-dil-response], [data-markdown-text-style='assistant-message'], .markdown.prose, .markdown-new-styling, .markdown, [class*='markdown']"
    )
  )
    .map((el) => (el.textContent ?? "").trim())
    .filter((t) => isUsableAssistantPlainText(t));
  if (nestedMarkdown.length > 0) {
    return nestedMarkdown[nestedMarkdown.length - 1]!;
  }

  const fallback = (searchRoot.textContent ?? "").trim();
  return isUsableAssistantPlainText(fallback) ? fallback : "";
}

function extractLastJsonLikeBlock(root: ParentNode = document.body): string {
  const codeMirror = extractCodeMirrorBlock(root);
  if (codeMirror) return codeMirror;

  let best = "";
  let bestScore = -1;
  root.querySelectorAll("pre, code").forEach((el) => {
    if (isUserOrComposerElement(el) || isCodeBlockWrapperPre(el)) return;
    if (el.tagName === "CODE") {
      if (el.closest("pre.cm-content, #code-block-viewer, .cm-editor")) {
        // keep CodeMirror code nodes
      } else if (el.closest("pre")) {
        return;
      }
    }
    const text = (el.textContent ?? "").trim();
    if (!text.includes("{") && !text.startsWith("[")) return;
    if (looksLikeGptPrompt(text) || looksLikeJobInputPayload(text)) return;
    const score = scoreAssistantCodeBlock(text);
    if (score > bestScore) {
      bestScore = score;
      best = text;
    }
  });
  return best;
}

function getLastAssistantRawText(): string {
  const last = getLastAssistantTurnEl();
  if (last) {
    const text = extractTextFromAssistantNode(last);
    if (text.length > 0 && !looksLikeGptPrompt(text)) return text;
    const jsonFromTurn = extractLastJsonLikeBlock(last);
    if (jsonFromTurn && !looksLikeGptPrompt(jsonFromTurn)) return jsonFromTurn;
  }
  return "";
}

function hasMeaningfulAssistantResponse(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 2) return false;
  if (looksLikeGptPrompt(trimmed)) return false;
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

/** Slice the first matching `{…}` or `[…]` root so a nested complete value is not treated as "done". */
function closedRootSliceFrom(
  raw: string,
  start: number,
  openChar: "{" | "[",
  closeChar: "}" | "]"
): string | null {
  const text = raw || "";
  if (start < 0 || start >= text.length || text[start] !== openChar) return null;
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
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
      if (depth < 0) return null;
    }
  }
  return null;
}

function closedRootSlice(raw: string, openChar: "{" | "[", closeChar: "}" | "]"): string | null {
  const start = (raw || "").indexOf(openChar);
  return closedRootSliceFrom(raw, start, openChar, closeChar);
}

function completeJsonFromText(text: string): string | null {
  const trimmed = (text || "").trim();
  const firstObj = trimmed.indexOf("{");
  const firstArr = trimmed.indexOf("[");
  const preferArray = firstArr >= 0 && (firstObj < 0 || firstArr < firstObj);
  const root = preferArray
    ? closedRootSlice(trimmed, "[", "]")
    : closedRootSlice(text, "{", "}");
  if (!root) return null;
  return extractValidJsonString(root);
}

function countAssistantTurns(): number {
  return getAssistantMessageElements().length;
}

function getLastAssistantPreview(maxLen = 200): string {
  const text = getLastAssistantRawText().trim();
  if (!text) return "";
  return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text;
}

function composerLooksIdleForNextPrompt(): boolean {
  if (isGenerating()) return false;
  if (!getPromptInput()) return false;
  // Empty composer with no Stop control ≈ ready for the job JSON paste.
  return getComposerPromptText().trim().length === 0 && composerAttachmentState() === "none";
}

function hasCompletedInitialPromptReply(assistantTurnsBeforeSend: number): boolean {
  const text = getLastAssistantRawText().trim();
  const ack = looksLikeInitialPromptAck(text);
  const sendReady = isSendButtonAvailable();
  const generating = isGenerating();

  // Ack + composer ready for the next paste — do not require turn-count or perfect Stop state.
  if (text.length >= 8 && ack && (sendReady || !generating || composerLooksIdleForNextPrompt())) {
    return true;
  }

  const turns = countAssistantTurns();
  if (turns <= assistantTurnsBeforeSend) return false;
  if (text.length < 8) return false;

  // Prefer idle composer; also accept clear acknowledgements even if Stop flickers.
  if (!generating || ack || composerLooksIdleForNextPrompt() || sendReady) {
    return true;
  }
  return false;
}

async function waitForInitialPromptReply(
  assistantTurnsBeforeSend: number,
  timeoutMs: number,
  operationEpoch: number,
  emitProgress?: (status: string) => void
): Promise<void> {
  emitProgress?.("Waiting for ChatGPT to start answering the initial prompt…");
  const started = await waitUntilForOperation(
    () =>
      isGenerating() ||
      countAssistantTurns() > assistantTurnsBeforeSend ||
      looksLikeInitialPromptAck(getLastAssistantRawText()),
    operationEpoch,
    { timeoutMs: Math.min(timeoutMs, 60000), intervalMs: 300 }
  );
  if (!started) {
    throw new Error(
      "ChatGPT never started answering the initial prompt. Keep the ChatGPT tab focused and try again."
    );
  }

  emitProgress?.("Initial prompt sent — waiting for ChatGPT acknowledgement…");

  // ChatGPT can create an assistant shell before the Stop button appears.
  // Short acknowledgements settle faster than long JSON replies.
  const deadline = Date.now() + timeoutMs;
  let lastText = "";
  let stableSince = 0;
  let lastProgressAt = 0;
  let ackReadyTicks = 0;
  while (Date.now() < deadline) {
    throwIfChatGptOperationCancelled(operationEpoch);
    const text = getLastAssistantRawText().trim();
    const generating = isGenerating();
    const ack = looksLikeInitialPromptAck(text);
    const sendReady = isSendButtonAvailable();
    const now = Date.now();
    if (now - lastProgressAt >= 2000) {
      lastProgressAt = now;
      const preview = text
        ? text.length > 80
          ? `${text.slice(0, 80)}…`
          : text
        : generating
          ? "(still generating…)"
          : "(no assistant text yet)";
      emitProgress?.(
        `Waiting for initial reply to settle… ${preview}` +
          (ack ? " [ack]" : "") +
          (generating ? " [stop?]" : "") +
          (sendReady ? " [send]" : "")
      );
    }

    // Fast path: ack visible + Send ready + no real Stop → proceed (job JSON is ready to paste).
    if (ack && sendReady && !generating) {
      ackReadyTicks += 1;
      if (ackReadyTicks >= 2) {
        emitProgress?.("Initial prompt acknowledged — ready for job JSON.");
        return;
      }
    } else {
      ackReadyTicks = 0;
    }

    if (hasCompletedInitialPromptReply(assistantTurnsBeforeSend)) {
      const settleMs = ack || text.length < 600 ? 500 : 1200;
      if (text !== lastText) {
        lastText = text;
        stableSince = now;
      } else if (stableSince > 0 && now - stableSince >= settleMs) {
        if (!generating || composerLooksIdleForNextPrompt() || ack || sendReady) {
          emitProgress?.("Initial prompt acknowledged — ready for job JSON.");
          return;
        }
      }
    } else {
      stableSince = 0;
      lastText = text;
    }
    await sleep(200);
  }

  // Soft success: ack text is on screen and composer can accept the next paste.
  if (
    looksLikeInitialPromptAck(getLastAssistantRawText()) &&
    (isSendButtonAvailable() || composerLooksIdleForNextPrompt())
  ) {
    emitProgress?.("Initial prompt acknowledged — ready for job JSON.");
    return;
  }

  throw new Error(
    `Timed out waiting for ChatGPT to finish the initial prompt reply. Last preview: ${
      getLastAssistantPreview() || "(empty)"
    }`
  );
}

async function createNewChat(
  initialPrompt: string | undefined,
  timeoutMs = 60000,
  delayMsAfterCreate = 600,
  operationEpoch = chatGptOperationEpoch
): Promise<void> {
  const emitProgress = (status: string) => {
    chrome.runtime.sendMessage({ type: "RESUME_CHATGPT_PROGRESS", status }).catch(() => {});
  };

  emitProgress("Opening new ChatGPT chat…");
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
  throwIfChatGptOperationCancelled(operationEpoch);
  let inputReady = await waitUntilForOperation(() => Boolean(getPromptInput()), operationEpoch, {
    timeoutMs: Math.min(timeoutMs, 8000),
    intervalMs: 200,
  });

  if (!inputReady) {
    clickNewChatButton();
    await sleep(Math.min(delayMsAfterCreate, 500));
    inputReady = await waitUntilForOperation(() => Boolean(getPromptInput()), operationEpoch, {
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

    const composerReady = await waitUntilForOperation(
      () => !isGenerating() && Boolean(getPromptInput()),
      operationEpoch,
      {
        timeoutMs: Math.min(replyTimeoutMs, 20000),
        intervalMs: 200,
      }
    );
    if (!composerReady) {
      throw new Error(
        "ChatGPT was still generating or the composer was unavailable before the initial prompt."
      );
    }

    emitProgress(`Pasting initial prompt (${prompt.length} chars)…`);
    const pasteResult = await pasteInitialPromptAtOnce(
      prompt,
      operationEpoch,
      emitProgress
    );
    if (!pasteResult) {
      throw new Error(
        "ChatGPT did not accept the initial prompt as text or as an uploaded document."
      );
    }

    const sendReady = await waitForSendButton({
      timeoutMs: Math.min(replyTimeoutMs, pasteResult === "attachment" ? 30000 : 12000),
      minDelayMs: 100,
      operationEpoch,
    });
    if (!sendReady) throw new Error("Send button did not become available for initial prompt.");

    emitProgress("Sending initial prompt…");
    const assistantTurnsBeforeSend = countAssistantTurns();
    await sendPromptUntilReplyStarts(assistantTurnsBeforeSend, operationEpoch, emitProgress);

    await waitForInitialPromptReply(
      assistantTurnsBeforeSend,
      replyTimeoutMs,
      operationEpoch,
      emitProgress
    );
    // Give React/ProseMirror a brief settling window before inserting job JSON.
    await sleep(500);
  }
}

async function submitPromptAndGetCode(
  prompt: string,
  timeoutMs = 180000,
  _delayMsBeforePoll = 2000,
  _delayMsAfterDone = 1200,
  preFilled = false,
  operationEpoch = chatGptOperationEpoch
): Promise<string> {
  const emitProgress = (status: string) => {
    chrome.runtime.sendMessage({ type: "RESUME_CHATGPT_PROGRESS", status }).catch(() => {});
  };

  emitProgress(`Preparing ChatGPT composer (${prompt.length} chars)…`);
  // Mid-run ChatGPT often leaves a sticky "generating" UI after a long chat.
  // Fail fast so the worker can open a new chat (same as Stop → Start) instead of hanging.
  if (preFilled) {
    const idle = await waitUntilForOperation(
      () => Boolean(getPromptInput()) && !isGenerating(),
      operationEpoch,
      { timeoutMs: Math.min(timeoutMs, 25000), intervalMs: 250 }
    );
    if (!idle) {
      throw new Error(
        isGenerating()
          ? "CHATGPT_STUCK: still generating from a previous turn (long chat). Worker will open a new chat and retry."
          : "Prompt input not found. Open chatgpt.com with the composer visible, then reload the herex extension."
      );
    }
    focusComposer();
    const ready = await waitUntilForOperation(
      () => composerMatchesPrompt(prompt) || composerLooksReadyToSend(prompt),
      operationEpoch,
      { timeoutMs: 8000, intervalMs: 150 }
    );
    if (!ready) {
      throw new Error(
        `Composer was not pre-filled (len=${prompt.length}, seen=${getComposerPromptText().length}).`
      );
    }
  } else {
    // Clear leftover unsent text so the next prompt cannot stack in the composer.
    await ensureComposerIdleAndEmpty(operationEpoch, emitProgress);

    // Session B only: same copy → paste once as the initial prompt (handles ~30k reliably).
    // Session A / resume job JSON: keep chunked insertText inject.
    const usePaste = getHerexSlot() === "bidqa";

    if (usePaste) {
      emitProgress(
        prompt.length > 8000
          ? `Pasting large question into Session B (${prompt.length} chars)…`
          : `Pasting question into Session B (${prompt.length} chars)…`
      );
      let pasteResult: "text" | "attachment" | null = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        throwIfChatGptOperationCancelled(operationEpoch);
        if (attempt > 0) {
          emitProgress(`Paste verify failed — retry ${attempt + 1}/3…`);
          await clearComposerContents();
        }
        pasteResult = await pasteInitialPromptAtOnce(
          prompt,
          operationEpoch,
          emitProgress
        );
        if (!pasteResult) {
          await sleep(300);
          continue;
        }
        if (pasteResult === "attachment") break;
        if (composerMatchesPrompt(prompt) && !composerLooksStacked(prompt)) break;
        // Text landed but look stacked / incomplete — retry paste from empty composer.
        pasteResult = null;
        await sleep(300);
      }
      if (!pasteResult) {
        throw new Error(
          `Unable to paste prompt into Session B composer (len=${prompt.length}, seen=${getComposerPromptText().length}).`
        );
      }
      if (pasteResult === "text" && composerLooksStacked(prompt)) {
        await clearComposerContents();
        throw new Error(
          "ChatGPT composer had stacked questions (leftover + new prompt). Cleared — worker will retry on a fresh chat."
        );
      }
    } else {
      emitProgress(
        prompt.length > 8000
          ? `Inserting large prompt into ChatGPT (${prompt.length} chars, chunked)…`
          : `Inserting into ChatGPT (${prompt.length} chars)…`
      );

      // Clear ONCE before the first inject. Do NOT clear after every failed match —
      // that caused enter→delete→enter loops on large prompts when ProseMirror
      // needed a moment to settle before composerMatchesPrompt passed.
      let promptSet = false;
      for (let attempt = 0; attempt < 5; attempt++) {
        throwIfChatGptOperationCancelled(operationEpoch);

        if (attempt > 0) {
          const seen = getComposerPromptText().length;
          emitProgress(
            `Composer verify failed (seen ${seen}/${prompt.length}) — settling before retry ${attempt + 1}/5…`
          );
          const settled = await waitUntilForOperation(
            () => composerMatchesPrompt(prompt) && !composerLooksStacked(prompt),
            operationEpoch,
            { timeoutMs: prompt.length > 8000 ? 6000 : 1500, intervalMs: 200 }
          );
          if (settled) {
            promptSet = true;
            break;
          }
          await clearComposerContents();
        }

        promptSet = await setPromptValue(prompt);
        if (prompt.length > 4000) {
          await waitUntilForOperation(
            () => composerMatchesPrompt(prompt) || composerLooksStacked(prompt),
            operationEpoch,
            { timeoutMs: 8000, intervalMs: 200 }
          );
        }
        if (composerMatchesPrompt(prompt) && !composerLooksStacked(prompt)) {
          promptSet = true;
          break;
        }
        promptSet = false;
        await sleep(300);
      }
      if (!promptSet) {
        throw new Error(
          `Unable to set prompt text into ChatGPT composer (len=${prompt.length}, seen=${getComposerPromptText().length}).`
        );
      }
      if (!composerMatchesPrompt(prompt)) {
        throw new Error("Could not insert prompt text into ChatGPT composer.");
      }
      if (composerLooksStacked(prompt)) {
        await clearComposerContents();
        throw new Error(
          "ChatGPT composer had stacked questions (leftover + new prompt). Cleared — worker will retry on a fresh chat."
        );
      }
    }
  }

  const sendReady = await waitForSendButton({
    timeoutMs: Math.min(timeoutMs, 20000),
    minDelayMs: preFilled ? 80 : 150,
    operationEpoch,
  });
  if (!sendReady) {
    throw new Error(
      "Send button not available after setting prompt. ChatGPT may still show Voice — the composer text may not have registered."
    );
  }

  const assistantTurnsBeforeSend = countAssistantTurns();
  await sendPromptUntilReplyStarts(assistantTurnsBeforeSend, operationEpoch, emitProgress);

  emitProgress("Prompt sent to ChatGPT — waiting for a new reply…");
  await sleep(50);

  // sendPromptUntilReplyStarts already confirmed reply start; keep a short guard.
  const replyStarted = await waitUntilForOperation(
    () => hasVisibleStopButton() || countAssistantTurns() > assistantTurnsBeforeSend,
    operationEpoch,
    {
      timeoutMs: Math.min(timeoutMs, 5000),
      intervalMs: 100,
    }
  );
  if (!replyStarted) {
    throw new Error(
      "ChatGPT did not start a new reply after the prompt was sent. Keep the ChatGPT tab focused and try again."
    );
  }

  emitProgress("ChatGPT reply started — waiting until it finishes…");
  let lastStopEmit = 0;
  let lastWaitEmit = 0;
  const stopDeadline = Date.now() + timeoutMs;
  let goneTicks = 0;

  /** Reply finished even when virtualized turn-count never increments past before-send. */
  const replyLooksFinished = (): boolean => {
    if (hasVisibleStopButton()) return false;
    // Newest turn marked complete in ChatGPT 2026 transcript.
    const completeTurns = document.querySelectorAll(
      '[data-talvt-turn-state="complete"]'
    );
    if (completeTurns.length > 0 && isSendButtonAvailable()) return true;
    // Complete JSON already painted in the last assistant body.
    const preview = getLastAssistantRawText().trim();
    const parsed =
      completeJsonFromText(preview) || extractValidJsonString(preview) || preview;
    if (isCompleteReplyJson(parsed) && parsed.length >= 200) return true;
    // Code fence / cm viewer present + Send back = generation done.
    const last = getLastAssistantTurnEl();
    if (
      last &&
      isSendButtonAvailable() &&
      last.querySelector(
        "pre, .cm-editor, #code-block-viewer, [data-dil-response], code"
      )
    ) {
      return true;
    }
    return false;
  };

  while (Date.now() < stopDeadline) {
    throwIfChatGptOperationCancelled(operationEpoch);
    scrollChatGptThreadToEnd();

    if (hasVisibleStopButton()) {
      goneTicks = 0;
      const now = Date.now();
      if (now - lastStopEmit > 1500) {
        lastStopEmit = now;
        emitProgress("Stop answering visible — GPT still writing (scrolled to end)…");
      }
      await sleep(150);
      continue;
    }

    const turnAdvanced = countAssistantTurns() > assistantTurnsBeforeSend;
    const finishedSoft = replyLooksFinished();

    // Do NOT hard-block on turn count — ChatGPT's virtualized transcript often
    // keeps the same assistant-unit count after Stop disappears while JSON is done.
    if (turnAdvanced || finishedSoft || composerLooksIdleForNextPrompt()) {
      goneTicks += 1;
      if (goneTicks >= 3) break;
    } else {
      goneTicks = 0;
      const now = Date.now();
      if (now - lastWaitEmit > 2000) {
        lastWaitEmit = now;
        emitProgress(
          `Waiting for reply to finish… (assistant turns=${countAssistantTurns()}, before=${assistantTurnsBeforeSend})`
        );
      }
    }
    await sleep(150);
  }
  if (hasVisibleStopButton() || (goneTicks < 3 && !replyLooksFinished())) {
    throw new Error("Timed out waiting for the new ChatGPT reply to finish.");
  }

  scrollChatGptThreadToEnd();
  emitProgress("Stop answering gone — waiting for editor to finish hydrating…");
  await ensureChatGptSurfaceVisible(operationEpoch, emitProgress);
  // Large resume JSON often lands in a virtualized code viewer after Stop disappears.
  const hydrateMs = 1200;
  await sleep(hydrateMs);
  scrollChatGptThreadToEnd();

  const expectQa = looksLikeGptPrompt(prompt);
  let raw = "";
  let promptEchoStreak = 0;
  const expectedHint = expectedCodeBlockLength(getLastAssistantTurnEl() ?? document.body);
  const captureWindowMs = Math.min(
    timeoutMs,
    expectedHint > 8000 ? 120000 : expectedHint > 2000 ? 90000 : 60000
  );
  const captureDeadline = Date.now() + captureWindowMs;
  while (Date.now() < captureDeadline) {
    throwIfChatGptOperationCancelled(operationEpoch);
    await ensureChatGptSurfaceVisible(operationEpoch, emitProgress);
    if (hasVisibleStopButton()) {
      emitProgress("Stop answering came back — still writing…");
      await waitUntilForOperation(
        () => {
          scrollChatGptThreadToEnd();
          return !hasVisibleStopButton();
        },
        operationEpoch,
        { timeoutMs, intervalMs: 150 }
      );
      scrollChatGptThreadToEnd();
      await sleep(600);
    }
    raw = await captureAssistantJsonFromEditor(emitProgress, expectQa);
    const qaSlice = expectQa ? bestQaJsonFromText(raw) : null;
    if (qaSlice) raw = qaSlice;
    if (
      !qaSlice &&
      (isEchoOfSentPrompt(raw, prompt) ||
        looksLikeGptPrompt(raw) ||
        (looksLikeJobInputPayload(raw) && !isCompleteReplyJson(raw)))
    ) {
      promptEchoStreak += 1;
      emitProgress(
        promptEchoStreak > 3
          ? "Still seeing prompt/job JSON (not the answer) — keep display awake + dashboard focused…"
          : "Ignored ChatGPT prompt — waiting for assistant JSON…"
      );
      if (promptEchoStreak % 4 === 0) {
        requestChatGptFrameFocus();
        scrollChatGptThreadToEnd();
      }
      await sleep(400);
      continue;
    }
    promptEchoStreak = 0;
    const expected = expectedCodeBlockLength(getLastAssistantTurnEl() ?? document.body);
    const parsed = completeJsonFromText(raw) || extractValidJsonString(raw) || raw;
    const structurallyComplete = expectQa
      ? Boolean(qaSlice) && qaReplyCoversPrompt(raw, prompt)
      : isCompleteReplyJson(parsed);
    // ChatGPT data-end advertises full code length; reject tiny virtualized windows.
    const lengthOk =
      expectQa ||
      expected <= 0 ||
      parsed.length >= Math.min(expected * 0.55, expected - 80) ||
      (structurallyComplete && parsed.length >= 1500);

    if (structurallyComplete && lengthOk) {
      raw = parsed;
      emitProgress(`JSON ready (${parsed.length} chars).`);
      break;
    }
    emitProgress(
      `Answer JSON incomplete (${raw.length}${expected ? `/${expected}` : ""} chars) — retrying Copy / editor…`
    );
    await sleep(400);
  }

  const qaSlice = bestQaJsonFromText(raw);
  if (qaSlice) return qaSlice;
  if (!hasMeaningfulAssistantResponse(raw)) {
    throw new Error("ChatGPT returned an empty answer");
  }
  if (
    looksLikeGptPrompt(raw) ||
    isEchoOfSentPrompt(raw, prompt) ||
    (looksLikeJobInputPayload(raw) && !isCompleteReplyJson(raw))
  ) {
    throw new Error(
      "Scraped ChatGPT prompt instead of assistant JSON. " +
        "Usually the display went to sleep or the dashboard tab was backgrounded — " +
        "ChatGPT's answer unmounts and Copy grabs the sent prompt. " +
        "Keep the screen on and the HereX Resume tab focused, then retry."
    );
  }
  if (expectQa && !qaReplyCoversPrompt(raw, prompt)) {
    throw new Error("Could not read ChatGPT JSON answers from the assistant message");
  }
  if (!expectQa && !isCompleteReplyJson(raw)) {
    const expected = expectedCodeBlockLength(getLastAssistantTurnEl() ?? document.body);
    throw new Error(
      `ChatGPT reply finished, but a complete resume JSON object was not available yet` +
        ` (got ${raw.length}${expected ? `/${expected}` : ""} chars). ` +
        `Keep Session A focused and retry — the extension clicks ChatGPT's Copy icon to capture the answer.`
    );
  }
  if (
    looksLikeJobInputPayload(raw) &&
    !isQaReplyJson(raw) &&
    !raw.includes('"original"')
  ) {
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
          datePicker: field.datePicker === true ? true : undefined,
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

    if (msg.action === "checkGreenhouseVerificationState") {
      const verificationVisible = isGreenhouseEmailVerificationVisible();
      sendResponse({
        ok: true,
        verificationVisible,
        // Never count verification UI as submitted.
        submitted: verificationVisible ? false : isBidApplicationSubmitted("greenhouse"),
      });
      return;
    }

    if (msg.action === "checkBidJobPage") {
      const platform = msg.platform ?? detectPlatformFromUrl(window.location.href);
      if (platform === "greenhouse" && isGreenhouseJobUnavailablePage()) {
        sendResponse({
          ok: false,
          unavailable: true,
          error: greenhouseJobUnavailableError(),
        });
        return;
      }
      sendResponse({
        ok: true,
        unavailable: false,
        submitted: isBidApplicationSubmitted(platform),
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

    if (msg.action === "chatgptCancelOperation") {
      cancelChatGptOperation();
      sendResponse({ ok: true });
      return;
    }

    if (msg.action === "chatgptFocusComposer") {
      const ok = focusComposer();
      sendResponse(ok ? { ok: true } : { ok: false, error: "Prompt input not found." });
      return;
    }

    if (msg.action === "chatgptClearComposer") {
      try {
        if (isGenerating()) {
          sendResponse({
            ok: false,
            error: "Cannot clear composer while ChatGPT is still answering.",
          });
          return;
        }
        await clearComposerContents();
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Failed to clear composer",
        });
      }
      return;
    }

    if (msg.action === "chatgptNewChat") {
      const operationEpoch = beginChatGptOperation();
      try {
        await createNewChat(
          msg.initialPrompt,
          msg.timeoutMs,
          msg.delayMsAfterCreate,
          operationEpoch
        );
        sendResponse({ ok: true });
      } finally {
        endChatGptOperation();
      }
      return;
    }

    if (msg.action === "chatgptSubmitPrompt") {
      if (!msg.prompt?.trim()) {
        sendResponse({ ok: false, error: "Prompt is empty." });
        return;
      }
      const operationEpoch = beginChatGptOperation();
      let submitOk = false;
      try {
        const raw = await submitPromptAndGetCode(
          msg.prompt,
          msg.timeoutMs,
          msg.delayMsBeforePoll,
          msg.delayMsAfterDone,
          Boolean(msg.preFilled),
          operationEpoch
        );
        const code = normalizeAssistantCode(raw);
        console.log("[HereX] GPT answer received", {
          slot: getHerexSlot() ?? "",
          rawLength: raw.length,
          codeLength: code.length,
          raw,
          code,
        });
        submitOk = true;
        sendResponse({ ok: true, code, raw });
      } finally {
        endChatGptOperation();
        // If Send never happened, leave nothing sitting in the composer for the next job.
        if (!submitOk && !isGenerating()) {
          try {
            const leftover = getComposerPromptText().trim();
            if (
              leftover &&
              (composerMatchesPrompt(msg.prompt) || composerLooksStacked(msg.prompt))
            ) {
              await clearComposerContents();
            }
          } catch {
            // ignore cleanup errors
          }
        }
      }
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
