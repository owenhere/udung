import type { BidPlatform } from "./api";
import { collectFormFields } from "./form";
import { prepareApplytojobApplyPage } from "../platforms/applytojob/index";
import { prepareGemApplyPage } from "../platforms/gem/index";
import { prepareJobdivaApplyPage } from "../platforms/jobdiva/index";
import { preparePaylocityApplyPage } from "../platforms/paylocity/index";
import { prepareRipplingApplyPage } from "../platforms/rippling/index";
import { prepareWorkableApplyPage } from "../platforms/workable/index";
import {
  greenhouseJobUnavailableError,
  isGreenhouseJobUnavailablePage,
  isGreenhouseJobUnavailableUrl,
} from "../platforms/greenhouse/remix";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isVisible(el: Element): boolean {
  const node = el as HTMLElement;
  if (!node.offsetParent && node.tagName !== "BODY" && getComputedStyle(node).position !== "fixed") {
    return false;
  }
  const rect = node.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;
  const style = window.getComputedStyle(node);
  return style.visibility !== "hidden" && style.display !== "none" && parseFloat(style.opacity) !== 0;
}

function elementText(el: Element): string {
  if (el instanceof HTMLInputElement) return (el.value || el.getAttribute("aria-label") || "").trim();
  return (el.textContent || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
}

function looksLikeApplyForm(platform: BidPlatform): boolean {
  const fields = collectFormFields(platform);
  if (fields.length < 2) return false;

  const hasEmailOrResume = fields.some((field) => {
    const label = field.label.toLowerCase();
    if (field.type === "file") return true;
    if (label.includes("email")) return true;
    if (field.input instanceof HTMLInputElement) {
      return field.input.type === "email" || field.input.name.toLowerCase().includes("email");
    }
    return false;
  });

  return hasEmailOrResume;
}

const APPLY_PATTERN =
  /\b(apply now|apply for this|apply for the|submit application|start application|apply online|easy apply|continue application|continue to application|next step|continue)\b/i;

function scoreApplyCandidate(el: Element, platform: BidPlatform): number {
  const text = elementText(el).toLowerCase();
  const href = el instanceof HTMLAnchorElement ? (el.href || "").toLowerCase() : "";
  let score = 0;

  if (APPLY_PATTERN.test(text)) score += 10;
  else if (/^apply$/i.test(text.trim())) score += 12;
  else if (/\bapply\b/i.test(text) && text.length < 50) score += 6;

  if (href.includes("apply")) score += 8;
  if (el.id === "apply_button" || el.classList.contains("apply-button")) score += 15;

  if (platform === "hirebridge") {
    if (text.includes("apply for this position")) score += 15;
    if (href.includes("details.aspx") && text.includes("apply")) score += 5;
  }
  if (platform === "greenhouse" && (href.includes("greenhouse") || href.includes("grnh"))) {
    score += 4;
  }
  if (platform === "pinpoint" && href.includes("application")) score += 8;
  if (platform === "ashby") {
    if (href.includes("/application")) score += 12;
    if (text === "apply" || text === "apply now") score += 10;
  }
  if (platform === "rippling") {
    if (el.getAttribute("data-testid") === "Apply now") score += 15;
    if (text === "apply now") score += 12;
    if (href.includes("/apply")) score += 10;
  }
  if (platform === "workable") {
    if (text === "apply for this job") score += 15;
    if (text === "apply") score += 10;
    if (href.includes("/apply")) score += 10;
  }
  if (platform === "jobdiva") {
    if (text === "apply now") score += 15;
    if (/\bapply now\b/i.test(text)) score += 12;
    if (text === "quick apply") score += 14;
  }
  if (platform === "applytojob") {
    if (/submit application/i.test(text)) score += 12;
    if (text === "apply") score += 10;
  }
  if (platform === "gem") {
    if (text === "apply") score += 12;
    if (/ready to apply/i.test(text)) score += 8;
  }
  if (platform === "paylocity") {
    if (text === "apply") score += 12;
    if (href.includes("/jobs/apply/")) score += 10;
    if (el.classList.contains("apply-link-marker")) score += 8;
  }

  if (text.includes("save job") || text.includes("share") || text.includes("linkedin")) score -= 8;
  if (text.includes("sign in") || text.includes("log in")) score -= 4;

  return score;
}

function findApplyCandidates(platform: BidPlatform): HTMLElement[] {
  const selectors = [
    "#apply_button",
    ".apply-button",
    "a[href*='apply']",
    "a[href*='application']",
    "button[type='submit']",
    "input[type='submit']",
    "button",
    "a",
    "[role='button']",
  ];

  const seen = new Set<HTMLElement>();
  const scored: Array<{ el: HTMLElement; score: number }> = [];

  for (const selector of selectors) {
    document.querySelectorAll<HTMLElement>(selector).forEach((el) => {
      if (seen.has(el) || !isVisible(el)) return;
      seen.add(el);
      const score = scoreApplyCandidate(el, platform);
      if (score > 0) scored.push({ el, score });
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.map((item) => item.el);
}

function clickElement(el: HTMLElement): void {
  el.scrollIntoView({ block: "center", behavior: "instant" });
  el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
  el.click();
}

export interface PrepareBidPageResult {
  ok: boolean;
  steps: number;
  formReady: boolean;
  error?: string;
}

/** Click through job detail pages until an application form is visible. */
export async function prepareBidPage(platform: BidPlatform): Promise<PrepareBidPageResult> {
  // Expired Greenhouse jobs often redirect to my.greenhouse.io/users/sign_in.
  // Detect by URL/body BEFORE any Apply clicks (those open many extra tabs).
  if (
    platform === "greenhouse" &&
    (isGreenhouseJobUnavailableUrl(location.href) || isGreenhouseJobUnavailablePage())
  ) {
    return {
      ok: false,
      steps: 0,
      formReady: false,
      error: greenhouseJobUnavailableError(),
    };
  }

  await sleep(1200);

  if (
    platform === "greenhouse" &&
    (isGreenhouseJobUnavailableUrl(location.href) || isGreenhouseJobUnavailablePage())
  ) {
    return {
      ok: false,
      steps: 0,
      formReady: false,
      error: greenhouseJobUnavailableError(),
    };
  }

  if (platform === "ashby" && /\/application/i.test(location.pathname)) {
    await sleep(1500);
  }

  if (platform === "rippling") {
    const prep = await prepareRipplingApplyPage();
    return {
      ok: prep.ok,
      steps: prep.steps,
      formReady: prep.ok,
      error: prep.error,
    };
  }

  if (platform === "workable") {
    const prep = await prepareWorkableApplyPage();
    return {
      ok: prep.ok,
      steps: prep.steps,
      formReady: prep.ok,
      error: prep.error,
    };
  }

  if (platform === "jobdiva") {
    const prep = await prepareJobdivaApplyPage();
    return {
      ok: prep.ok,
      steps: prep.steps,
      formReady: prep.ok,
      error: prep.error,
    };
  }

  if (platform === "applytojob") {
    const prep = await prepareApplytojobApplyPage();
    return {
      ok: prep.ok,
      steps: prep.steps,
      formReady: prep.ok,
      error: prep.error,
    };
  }

  if (platform === "gem") {
    const prep = await prepareGemApplyPage();
    return {
      ok: prep.ok,
      steps: prep.steps,
      formReady: prep.ok,
      error: prep.error,
    };
  }

  if (platform === "paylocity") {
    const prep = await preparePaylocityApplyPage();
    return {
      ok: prep.ok,
      steps: prep.steps,
      formReady: prep.ok,
      error: prep.error,
    };
  }

  if (looksLikeApplyForm(platform)) {
    return { ok: true, steps: 0, formReady: true };
  }

  const maxSteps = platform === "hirebridge" || platform === "pinpoint" ? 8 : 6;
  let steps = 0;

  while (steps < maxSteps) {
    const candidates = findApplyCandidates(platform);
    const best = candidates[0];
    if (!best) break;

    clickElement(best);
    steps++;
    await sleep(2500);

    if (looksLikeApplyForm(platform)) {
      return { ok: true, steps, formReady: true };
    }
  }

  const fieldCount = collectFormFields(platform).length;
  if (fieldCount > 0) {
    return { ok: true, steps, formReady: false };
  }

  return {
    ok: false,
    steps,
    formReady: false,
    error: "Could not reach application form. Click Apply manually, then retry.",
  };
}
