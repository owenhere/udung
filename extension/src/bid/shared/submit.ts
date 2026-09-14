import type { BidPlatform } from "./api";
import { isJobdivaApplicationSubmitted } from "../platforms/jobdiva/index";
import { isApplytojobApplicationSubmitted } from "../platforms/applytojob/index";
import { isGemApplicationSubmitted, gemFormRoot } from "../platforms/gem/index";
import { isPaylocityApplicationSubmitted } from "../platforms/paylocity/index";
import { fetchGreenhouseVerificationCodeFromBackground } from "./verification-proxy";
import {
  isGreenhouseEmailVerificationVisible,
  resolveGreenhouseEmailVerification,
  waitForGreenhouseEmailVerification,
} from "../platforms/greenhouse/verification";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Greenhouse redirects to …/confirmation after a successful application submit. */
export function isGreenhouseSubmitConfirmationUrl(url?: string): boolean {
  const href = (url ?? (typeof location !== "undefined" ? location.href : "")).trim();
  if (!href) return false;
  try {
    const pathname = new URL(href).pathname.toLowerCase();
    return pathname.includes("/confirmation");
  } catch {
    return /\/confirmation(?:[/?#]|$)/i.test(href);
  }
}

export async function waitForGreenhouseSubmitConfirmation(
  timeoutMs = 15000
): Promise<boolean> {
  return waitForBidApplicationSubmitted("greenhouse", timeoutMs);
}

/** URL-only submit confirmation (background tab polling — no DOM). */
export function isBidSubmitConfirmationUrl(platform: BidPlatform, url?: string): boolean {
  const href = (url ?? "").trim();
  if (!href) return false;
  if (isGreenhouseSubmitConfirmationUrl(href)) return true;
  const lower = href.toLowerCase();
  switch (platform) {
    case "lever":
      return /\/thanks\b|confirmation|application-received|successfully applied|\/applied\b/i.test(
        lower
      );
    case "ashby":
      return /\/success\b|confirmation|thank-you|thankyou|\/applied\b/i.test(lower);
    case "workable":
      return /\/thanks\b|confirmation|application-submitted|successfully-applied/i.test(lower);
    case "rippling":
      return /\/success\b|confirmation|thank|submitted|\/applied\b/i.test(lower);
    case "jobdiva":
      return /quick-apply-success/i.test(lower);
    case "gem":
      return /success|submitted|received|congratulations/i.test(lower);
    case "paylocity":
      // Apply URL must never count as confirmation (Next Step ≠ submitted).
      return /\/(thank|thanks|confirmation)\b/i.test(lower) || /application[-_]?(submitted|received|complete)/i.test(lower);
    case "workday":
      return /confirmation|success|completed|submitted/i.test(lower);
    default:
      return /thank|success|confirm|submitted|\/applied\b/i.test(lower);
  }
}

/** Post-submit confirmation poll duration (ms). Lever/Rippling need extra time for SPA transitions. */
export function bidSubmitConfirmationTimeoutMs(platform: BidPlatform): number {
  if (platform === "lever" || platform === "rippling") return 20_000;
  if (platform === "greenhouse") return 15_000;
  return 15_000;
}

export async function waitForBidApplicationSubmitted(
  platform: BidPlatform,
  timeoutMs = bidSubmitConfirmationTimeoutMs(platform)
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isBidApplicationSubmitted(platform)) return true;
    await sleep(350);
  }
  return isBidApplicationSubmitted(platform);
}

function buttonText(el: Element): string {
  return ((el as HTMLInputElement).value || el.textContent || "").replace(/\s+/g, " ").trim();
}

function findButtonByText(patterns: RegExp[]): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(
    "button, [role='button'], input[type='submit']"
  )) {
    const text = buttonText(el);
    if (patterns.some((pattern) => pattern.test(text))) return el;
  }
  return null;
}

function isAshbyApplicationSubmitted(): boolean {
  const success = document.querySelector(
    ".ashby-application-form-success-container, [class*='ashby-application-form-success']"
  );
  if (!success) return false;
  const text = (success.textContent || "").replace(/\s+/g, " ").trim();
  return (
    /successfully submitted|application was successfully submitted|we'll contact you if there are next steps/i.test(
      text
    ) || /^success\b/i.test(text.split(/\s+/)[0] ?? "")
  );
}

export function isBidApplicationSubmitted(platform?: BidPlatform): boolean {
  // Security-code step is NOT a successful submit — do not false-positive.
  if (
    (!platform || platform === "greenhouse") &&
    isGreenhouseEmailVerificationVisible()
  ) {
    return false;
  }
  if (isGreenhouseSubmitConfirmationUrl()) return true;
  if (platform === "greenhouse") {
    // Greenhouse: only trust /confirmation URL or explicit already-submitted copy.
    // Broad thank/success/confirm heuristics false-positive during verification.
    const body = document.body?.innerText || "";
    return isAlreadySubmittedApplicationText(body);
  }
  if (platform && isBidSubmitConfirmationUrl(platform, location.href)) return true;
  if (platform === "jobdiva" && isJobdivaApplicationSubmitted()) return true;
  if (platform === "applytojob" && isApplytojobApplicationSubmitted()) return true;
  if (platform === "gem" && isGemApplicationSubmitted()) return true;
  if (platform === "paylocity") {
    // Paylocity-only detector — do not fall through to generic URL/body heuristics
    // (those false-positive on the apply wizard after a failed Next Step).
    return isPaylocityApplicationSubmitted();
  }
  if (!platform || platform === "ashby") {
    if (isAshbyApplicationSubmitted()) return true;
  }
  const body = document.body.innerText || "";
  if (isAlreadySubmittedApplicationText(body)) return true;
  if (
    /application (has been )?submitted|thanks for applying|thank you for applying|we received your application|successfully applied|application received|your application was successfully submitted|you'?ve applied.*good luck/i.test(
      body
    )
  ) {
    return true;
  }
  if (
    document.querySelector(
      ".application-confirmation, [data-qa='application-confirmation'], .ashby-application-form-success-container, [class*='application-form-success'], [data-testid*='confirmation'], [class*='thank-you']"
    )
  ) {
    return true;
  }
  return /thank|success|confirm|applied/i.test(location.href);
}

/** True when the ATS says this application was already submitted (treat as success). */
export function isAlreadySubmittedApplicationText(text: string): boolean {
  const t = (text || "").replace(/\s+/g, " ").trim();
  if (!t) return false;
  return (
    /your application was already submitted/i.test(t) ||
    /application (has )?already (been )?submitted/i.test(t) ||
    /you have already (applied|submitted)/i.test(t) ||
    /already applied (for|to) this (job|position|role)/i.test(t) ||
    /you'?ve already applied/i.test(t)
  );
}

/** Platform-aware submit button lookup — used by auto-submit on every ATS adapter. */
export function findBidSubmitButton(platform: BidPlatform): HTMLElement | null {
  switch (platform) {
    case "ashby":
      return (
        document.querySelector<HTMLButtonElement>("button.ashby-application-form-submit-button") ||
        document.querySelector<HTMLButtonElement>("[class*='application-form-submit-button']") ||
        findButtonByText([/^submit application$/i, /^submit$/i])
      );
    case "lever":
      return (
        document.querySelector<HTMLButtonElement>("#btn-submit") ||
        document.querySelector<HTMLButtonElement>('[data-qa="btn-submit"]') ||
        document.querySelector<HTMLButtonElement>(".postings-btn.template-btn-submit") ||
        document.querySelector<HTMLButtonElement>('button[type="submit"]') ||
        document.querySelector<HTMLInputElement>('input[type="submit"]')
      );
    case "greenhouse":
      return (
        document.querySelector<HTMLButtonElement>(
          "#submit_app, .application--submit button[type='submit'], button[type='submit'], input[type='submit']"
        ) ||
        document.querySelector<HTMLInputElement>("input[type='submit']") ||
        findButtonByText([/^submit application$/i, /^submit$/i])
      );
    case "workable":
      return findButtonByText([/^submit application$/i, /^submit$/i]);
    case "rippling":
      for (const btn of document.querySelectorAll<HTMLElement>("button")) {
        const text = buttonText(btn);
        if (text === "Apply" && btn.getAttribute("data-testid") !== "Apply now") return btn;
      }
      return document.querySelector<HTMLElement>('[data-testid="Apply"]');
    case "jobdiva": {
      const root = document.getElementById("quickApplyModal");
      if (root) {
        for (const btn of root.querySelectorAll<HTMLButtonElement>("button")) {
          const text = buttonText(btn);
          if (/^submit/i.test(text) && !btn.disabled) return btn;
        }
      }
      return findButtonByText([/^submit application$/i, /^submit$/i]);
    }
    case "applytojob":
      return (
        document.querySelector<HTMLElement>("#resumator-submit-resume") ||
        findButtonByText([/^submit application$/i, /^submit$/i])
      );
    case "gem":
      return (
        document.querySelector<HTMLElement>('[class*="form-42"] button[type="submit"]') ||
        gemFormRoot()?.querySelector<HTMLElement>('button[type="submit"]') ||
        findButtonByText([/^apply$/i])
      );
    case "paylocity": {
      // Do not treat "Next Step" (#btn-submit) as final submit.
      const labeled = findButtonByText([/^submit application$/i, /^submit$/i]);
      if (labeled && !/^next/i.test(buttonText(labeled))) return labeled;
      const btn =
        document.querySelector<HTMLElement>('[data-automation-id="btnNext"]') ||
        document.querySelector<HTMLElement>("#btn-submit");
      if (btn) {
        const text = buttonText(btn);
        if (/^submit application$/i.test(text) || /^submit$/i.test(text)) return btn;
      }
      return null;
    }
    case "workday":
      return (
        document.querySelector<HTMLElement>('[data-automation-id="submitButton"]') ||
        document.querySelector<HTMLElement>('[data-automation-id="bottom-navigation-next-button"]') ||
        findButtonByText([/^submit$/i, /^submit application$/i])
      );
    case "pinpoint":
      return (
        findButtonByText([/^submit application$/i, /^submit$/i, /^apply$/i]) ||
        document.querySelector<HTMLElement>('button[type="submit"]')
      );
    case "hirebridge":
      return (
        findButtonByText([/^submit$/i, /^submit application$/i, /^apply$/i]) ||
        document.querySelector<HTMLElement>('input[type="submit"]')
      );
    case "adp":
    case "paycom":
    case "generic":
    default:
      return (
        document.querySelector<HTMLElement>(
          "#submit_app, button[type='submit'], input[type='submit']"
        ) || findButtonByText([/^submit application$/i, /^submit$/i])
      );
  }
}

function isHcaptchaWidgetVisible(): boolean {
  const widget = document.querySelector<HTMLElement>("#h-captcha, .h-captcha");
  if (widget) {
    const style = getComputedStyle(widget);
    if (style.display !== "none" && style.visibility !== "hidden") {
      const rect = widget.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return true;
    }
  }
  for (const iframe of document.querySelectorAll<HTMLIFrameElement>(
    'iframe[src*="hcaptcha.com"]'
  )) {
    const rect = iframe.getBoundingClientRect();
    if (rect.width <= 10 || rect.height <= 10) continue;
    const style = getComputedStyle(iframe);
    if (style.display !== "none" && style.visibility !== "hidden") return true;
  }
  return false;
}

function isHcaptchaBlockingSubmit(): boolean {
  const resp = document.querySelector<HTMLInputElement>(
    '#hcaptchaResponseInput, input[name="h-captcha-response"]'
  );
  const token = resp?.value?.trim();
  if (token && token.length > 20) return false;
  return isHcaptchaWidgetVisible();
}

function isTurnstileChallengeVisible(): boolean {
  for (const iframe of document.querySelectorAll<HTMLIFrameElement>(
    'iframe[src*="challenges.cloudflare.com"]'
  )) {
    const rect = iframe.getBoundingClientRect();
    if (rect.width > 10 && rect.height > 10) return true;
  }
  return !!document.querySelector('[class*="turnstile"][style*="visible"]');
}

/** One click only — dispatchEvent + click() triggers duplicate Greenhouse submits. */
function clickSubmitButtonOnce(submitBtn: HTMLElement): void {
  submitBtn.scrollIntoView({ block: "center", behavior: "instant" });
  submitBtn.click();
}

export async function submitBidApplication(
  platform: BidPlatform,
  options?: { profileEmail?: string; profileId?: string; companyName?: string }
): Promise<{
  submitted: boolean;
  captchaRequired?: boolean;
  submitClicked?: boolean;
  verificationRequired?: boolean;
  error?: string;
}> {
  if (isBidApplicationSubmitted(platform)) return { submitted: true };

  const submitBtn = findBidSubmitButton(platform);
  if (!submitBtn) return { submitted: false };

  const requestedAfter = new Date().toISOString();

  submitBtn.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(200);
  clickSubmitButtonOnce(submitBtn);

  const waitMs =
    platform === "workable" ? 1200 : platform === "rippling" ? 800 : 500;
  await sleep(waitMs);

  if (platform === "greenhouse") {
    if (await waitForGreenhouseSubmitConfirmation(2500)) {
      return { submitted: true, submitClicked: true };
    }
    if (isBidApplicationSubmitted(platform)) {
      return { submitted: true, submitClicked: true };
    }

    const verificationVisible =
      isGreenhouseEmailVerificationVisible() ||
      (await waitForGreenhouseEmailVerification(10_000));
    if (verificationVisible) {
      const profileEmail = options?.profileEmail?.trim();
      if (!profileEmail) {
        return {
          submitted: false,
          submitClicked: true,
          verificationRequired: true,
          error:
            "Greenhouse security code required but profile email is missing — tab left open so you can enter it manually.",
        };
      }
      const verification = await resolveGreenhouseEmailVerification({
        profileEmail,
        profileId: options?.profileId,
        companyName: options?.companyName,
        requestedAfter,
        fetchCode: fetchGreenhouseVerificationCodeFromBackground,
      });
      if (!verification.resolved) {
        return {
          submitted: false,
          submitClicked: true,
          verificationRequired: true,
          error: verification.error,
        };
      }
      await sleep(500);
      if (await waitForGreenhouseSubmitConfirmation(12000)) {
        return { submitted: true, submitClicked: true };
      }
    }

    const confirmed = await waitForGreenhouseSubmitConfirmation(15000);
    return { submitted: confirmed, submitClicked: true };
  }

  const confirmed = await waitForBidApplicationSubmitted(
    platform,
    bidSubmitConfirmationTimeoutMs(platform)
  );
  if (confirmed) {
    return { submitted: true, submitClicked: true };
  }

  if (platform === "workable" && isTurnstileChallengeVisible()) {
    return { submitted: false, captchaRequired: true, submitClicked: true };
  }
  if (platform === "lever" && isHcaptchaBlockingSubmit()) {
    return { submitted: false, captchaRequired: true, submitClicked: true };
  }

  return { submitted: false, submitClicked: true };
}

export async function maybeAutoSubmitBidApplication(params: {
  platform: BidPlatform;
  autoSubmit?: boolean;
  unanswered: unknown[];
  fillMode?: "all" | "profile" | "answers";
  settleMs?: number;
  profileEmail?: string;
  profileId?: string;
  companyName?: string;
}): Promise<{
  submitted: boolean;
  captchaRequired?: boolean;
  submitClicked?: boolean;
  verificationRequired?: boolean;
  error?: string;
}> {
  const { platform, autoSubmit, unanswered, fillMode = "all", settleMs, profileEmail, profileId, companyName } =
    params;
  if (!autoSubmit || unanswered.length > 0 || fillMode === "profile") {
    return { submitted: false };
  }
  const delay =
    settleMs ?? (platform === "workable" || platform === "rippling" ? 1500 : 3000);
  await sleep(delay);
  return submitBidApplication(platform, { profileEmail, profileId, companyName });
}
