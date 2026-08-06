import { findBidSubmitButton } from "../../shared/submit";
import type { GreenhouseVerificationCodeFetch } from "../../shared/verification-proxy";

/** Greenhouse email verification timing — keep polls short; Gmail fetch is the slow part. */
const GH_VERIFY = {
  fetchDeadlineMs: 45_000,
  pollIntervalMs: 1_500,
  /** Brief pause so a second code email can arrive before we fill. */
  replacementSettleMs: 1_200,
  replacementRechecks: 1,
  formVisibleTimeoutMs: 8_000,
  formVisiblePollMs: 250,
  submitEnabledTimeoutMs: 5_000,
  submitEnabledPollMs: 150,
  afterFillMs: 200,
  afterSubmitMs: 600,
  resubmitRetryMs: 800,
} as const;
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Greenhouse treats dispatchEvent(click) + click() as two submits — use one click only. */
function clickSubmitButtonOnce(submitBtn: HTMLElement): void {
  submitBtn.scrollIntoView({ block: "center", behavior: "instant" });
  submitBtn.click();
}

function setSingleCharInput(input: HTMLInputElement, char: string): void {
  input.focus();
  input.click();
  const tracker = (input as unknown as { _valueTracker?: { setValue: (v: string) => void } })
    ._valueTracker;
  if (tracker) {
    tracker.setValue(input.value);
  }
  const nativeSetter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value"
  )?.set;
  if (nativeSetter) {
    nativeSetter.call(input, char);
  } else {
    input.value = char;
  }
  input.dispatchEvent(
    new InputEvent("input", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: char,
    })
  );
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

export function isGreenhouseEmailVerificationVisible(): boolean {
  return !!document.querySelector(
    "#email-verification, .email-verification #security-input-0, #security-input-0"
  );
}

export function greenhouseVerificationTargetEmail(): string | null {
  const legend = document.querySelector("#email-verification legend");
  const text = legend?.textContent ?? document.body.innerText;
  const match = text.match(/sent to\s+([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/i);
  return match?.[1]?.trim().toLowerCase() ?? null;
}

export function getGreenhouseSecurityInputs(): HTMLInputElement[] {
  return Array.from({ length: 8 }, (_, index) =>
    document.querySelector<HTMLInputElement>(`#security-input-${index}`)
  ).filter((input): input is HTMLInputElement => input instanceof HTMLInputElement);
}

export async function fillGreenhouseSecurityCode(code: string): Promise<boolean> {
  const normalized = code.trim();
  if (!/^[A-Za-z0-9]{8}$/.test(normalized)) return false;

  const fieldset = document.querySelector("#email-verification, .email-verification");
  fieldset?.scrollIntoView({ block: "center", behavior: "instant" });

  const inputs = getGreenhouseSecurityInputs();
  if (inputs.length !== 8) return false;

  for (const input of inputs) {
    setSingleCharInput(input, "");
    await sleep(40);
  }

  for (let index = 0; index < 8; index++) {
    setSingleCharInput(inputs[index]!, normalized[index]!);
    await sleep(80);
  }

  return inputs.every((input, index) => input.value === normalized[index]);
}

async function waitForGreenhouseSubmitEnabled(
  timeoutMs: number = GH_VERIFY.submitEnabledTimeoutMs
): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const btn = findBidSubmitButton("greenhouse");
    if (btn instanceof HTMLButtonElement && !btn.disabled) return true;
    if (btn && !(btn instanceof HTMLButtonElement)) return true;
    await sleep(GH_VERIFY.submitEnabledPollMs);
  }
  return false;
}

export async function waitForGreenhouseEmailVerification(
  timeoutMs: number = GH_VERIFY.formVisibleTimeoutMs
): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (isGreenhouseEmailVerificationVisible()) return true;
    await sleep(GH_VERIFY.formVisiblePollMs);
  }
  return isGreenhouseEmailVerificationVisible();
}

export async function clickGreenhouseSubmitButton(): Promise<boolean> {
  const submitBtn = findBidSubmitButton("greenhouse");
  if (!submitBtn) return false;
  await sleep(GH_VERIFY.afterFillMs);
  clickSubmitButtonOnce(submitBtn);
  return true;
}

/** Greenhouse may send a second code — one quick recheck after the first hit. */
async function fetchLatestGreenhouseVerificationCode(
  fetchCode: GreenhouseVerificationCodeFetch,
  email: string,
  requestedAfter: string,
  profileId?: string,
  companyName?: string
): Promise<string | null> {
  const deadline = Date.now() + GH_VERIFY.fetchDeadlineMs;
  let code: string | null = null;

  while (Date.now() < deadline) {
    code = await fetchCode(email, requestedAfter, profileId, companyName);
    if (code) break;
    await sleep(GH_VERIFY.pollIntervalMs);
  }
  if (!code) return null;

  await sleep(GH_VERIFY.replacementSettleMs);
  for (let attempt = 0; attempt < GH_VERIFY.replacementRechecks; attempt++) {
    const latest = await fetchCode(email, requestedAfter, profileId, companyName);
    if (latest) code = latest;
    if (attempt < GH_VERIFY.replacementRechecks - 1) {
      await sleep(GH_VERIFY.replacementSettleMs);
    }
  }

  return code;
}

export async function resolveGreenhouseEmailVerification(params: {
  profileEmail: string;
  profileId?: string;
  companyName?: string;
  requestedAfter: string;
  fetchCode: GreenhouseVerificationCodeFetch;
}): Promise<{ resolved: boolean; error?: string }> {
  const visible = await waitForGreenhouseEmailVerification();
  if (!visible) return { resolved: true };

  const email = greenhouseVerificationTargetEmail() || params.profileEmail.trim().toLowerCase();
  if (!email) {
    return { resolved: false, error: "Could not determine Greenhouse verification email" };
  }

  let code: string | null;
  try {
    code = await fetchLatestGreenhouseVerificationCode(
      params.fetchCode,
      email,
      params.requestedAfter,
      params.profileId,
      params.companyName
    );
  } catch (err) {
    return {
      resolved: false,
      error: err instanceof Error ? err.message : "Failed to fetch Greenhouse verification code",
    };
  }

  if (!code) {
    const companyHint = params.companyName?.trim()
      ? ` for ${params.companyName.trim()}`
      : "";
    return {
      resolved: false,
      error: `Greenhouse verification code not found in Gmail${companyHint} (check server Gmail OAuth config)`,
    };
  }

  if (!(await fillGreenhouseSecurityCode(code))) {
    return { resolved: false, error: "Could not fill Greenhouse security code inputs" };
  }

  await waitForGreenhouseSubmitEnabled();
  await sleep(GH_VERIFY.afterFillMs);
  if (!(await clickGreenhouseSubmitButton())) {
    return { resolved: false, error: "Could not click Submit application after verification code" };
  }

  await sleep(GH_VERIFY.afterSubmitMs);
  if (isGreenhouseEmailVerificationVisible()) {
    try {
      await sleep(GH_VERIFY.resubmitRetryMs);
      const retryCode = await params.fetchCode(
        email,
        params.requestedAfter,
        params.profileId,
        params.companyName
      );
      if (retryCode && retryCode !== code) {
        if (await fillGreenhouseSecurityCode(retryCode)) {
          await waitForGreenhouseSubmitEnabled();
          await sleep(GH_VERIFY.afterFillMs);
          await clickGreenhouseSubmitButton();
          await sleep(GH_VERIFY.afterSubmitMs);
        }
      }
    } catch {      // fall through to visibility check below
    }
    if (isGreenhouseEmailVerificationVisible()) {
      return { resolved: false, error: "Greenhouse verification form still visible after resubmit" };
    }
  }

  return { resolved: true };
}
