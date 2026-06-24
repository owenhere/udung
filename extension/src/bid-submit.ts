import type { BidPlatform } from "./bid-api";
import { fetchGreenhouseVerificationCodeFromBackground } from "./bid-verification-proxy";
import {
  isGreenhouseEmailVerificationVisible,
  resolveGreenhouseEmailVerification,
  waitForGreenhouseEmailVerification,
} from "./bid-greenhouse-verification";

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
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isGreenhouseSubmitConfirmationUrl()) return true;
    await sleep(350);
  }
  return isGreenhouseSubmitConfirmationUrl();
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

export function isBidApplicationSubmitted(): boolean {
  if (isGreenhouseSubmitConfirmationUrl()) return true;
  const body = document.body.innerText || "";
  if (
    /application (has been )?submitted|thanks for applying|thank you for applying|we received your application/i.test(
      body
    )
  ) {
    return true;
  }
  if (document.querySelector(".application-confirmation, [data-qa='application-confirmation']")) {
    return true;
  }
  return /thank|success|confirm/i.test(location.href);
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

function isHcaptchaBlockingSubmit(): boolean {
  const resp = document.querySelector<HTMLInputElement>(
    '#hcaptchaResponseInput, input[name="h-captcha-response"]'
  );
  const token = resp?.value?.trim();
  if (token && token.length > 20) return false;
  return !!document.querySelector("#h-captcha, .h-captcha");
}

function isTurnstileVisible(): boolean {
  return !!document.querySelector(
    'iframe[src*="challenges.cloudflare.com"], [class*="turnstile"]'
  );
}

export async function submitBidApplication(
  platform: BidPlatform,
  options?: { profileEmail?: string; profileId?: string }
): Promise<{
  submitted: boolean;
  captchaRequired?: boolean;
  submitClicked?: boolean;
  verificationRequired?: boolean;
  error?: string;
}> {
  if (isBidApplicationSubmitted()) return { submitted: true };

  const submitBtn = findBidSubmitButton(platform);
  if (!submitBtn) return { submitted: false };

  const requestedAfter = new Date().toISOString();

  submitBtn.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(200);
  submitBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  submitBtn.click();

  const waitMs =
    platform === "workable" ? 1200 : platform === "rippling" ? 800 : 500;
  await sleep(waitMs);

  if (platform === "greenhouse") {
    if (await waitForGreenhouseSubmitConfirmation(2500)) {
      return { submitted: true, submitClicked: true };
    }
    if (isBidApplicationSubmitted()) {
      return { submitted: true, submitClicked: true };
    }

    const verificationVisible =
      isGreenhouseEmailVerificationVisible() ||
      (await waitForGreenhouseEmailVerification(5000));
    if (verificationVisible) {
      const profileEmail = options?.profileEmail?.trim();
      if (!profileEmail) {
        return {
          submitted: false,
          submitClicked: true,
          verificationRequired: true,
          error: "Greenhouse email verification required but profile email is missing",
        };
      }
      const verification = await resolveGreenhouseEmailVerification({
        profileEmail,
        profileId: options?.profileId,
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

  if (platform === "workable" && isTurnstileVisible()) {
    return { submitted: false, captchaRequired: true, submitClicked: true };
  }
  if (platform === "lever" && isHcaptchaBlockingSubmit() && !isBidApplicationSubmitted()) {
    return { submitted: false, captchaRequired: true, submitClicked: true };
  }
  if (isBidApplicationSubmitted()) {
    return { submitted: true, submitClicked: true };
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
}): Promise<{
  submitted: boolean;
  captchaRequired?: boolean;
  submitClicked?: boolean;
  verificationRequired?: boolean;
  error?: string;
}> {
  const { platform, autoSubmit, unanswered, fillMode = "all", settleMs, profileEmail, profileId } =
    params;
  if (!autoSubmit || unanswered.length > 0 || fillMode === "profile") {
    return { submitted: false };
  }
  const delay =
    settleMs ?? (platform === "workable" || platform === "rippling" ? 1500 : 3000);
  await sleep(delay);
  return submitBidApplication(platform, { profileEmail, profileId });
}
