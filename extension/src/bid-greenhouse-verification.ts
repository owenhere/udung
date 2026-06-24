import { findBidSubmitButton } from "./bid-submit";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

  for (let index = 0; index < 8; index++) {
    setSingleCharInput(inputs[index]!, normalized[index]!);
    await sleep(80);
  }

  return inputs.every((input, index) => input.value === normalized[index]);
}

async function waitForGreenhouseSubmitEnabled(timeoutMs = 8000): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const btn = findBidSubmitButton("greenhouse");
    if (btn instanceof HTMLButtonElement && !btn.disabled) return true;
    if (btn && !(btn instanceof HTMLButtonElement)) return true;
    await sleep(200);
  }
  return false;
}

export async function waitForGreenhouseEmailVerification(timeoutMs = 12000): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (isGreenhouseEmailVerificationVisible()) return true;
    await sleep(400);
  }
  return isGreenhouseEmailVerificationVisible();
}

export async function clickGreenhouseSubmitButton(): Promise<boolean> {
  const submitBtn = findBidSubmitButton("greenhouse");
  if (!submitBtn) return false;
  submitBtn.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(200);
  submitBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  submitBtn.click();
  return true;
}

export async function resolveGreenhouseEmailVerification(params: {
  profileEmail: string;
  profileId?: string;
  requestedAfter: string;
  fetchCode: (email: string, requestedAfter: string, profileId?: string) => Promise<string | null>;
}): Promise<{ resolved: boolean; error?: string }> {
  const visible = await waitForGreenhouseEmailVerification();
  if (!visible) return { resolved: true };

  const email = greenhouseVerificationTargetEmail() || params.profileEmail.trim().toLowerCase();
  if (!email) {
    return { resolved: false, error: "Could not determine Greenhouse verification email" };
  }

  const deadline = Date.now() + 90_000;
  let code: string | null = null;
  while (Date.now() < deadline) {
    try {
      code = await params.fetchCode(email, params.requestedAfter, params.profileId);
    } catch (err) {
      return {
        resolved: false,
        error: err instanceof Error ? err.message : "Failed to fetch Greenhouse verification code",
      };
    }
    if (code) break;
    await sleep(4000);
  }

  if (!code) {
    return {
      resolved: false,
      error: "Greenhouse verification code not found in Gmail (check server Gmail OAuth config)",
    };
  }

  if (!(await fillGreenhouseSecurityCode(code))) {
    return { resolved: false, error: "Could not fill Greenhouse security code inputs" };
  }

  await waitForGreenhouseSubmitEnabled();
  await sleep(300);
  if (!(await clickGreenhouseSubmitButton())) {
    return { resolved: false, error: "Could not click Submit application after verification code" };
  }

  await sleep(1500);
  if (isGreenhouseEmailVerificationVisible()) {
    return { resolved: false, error: "Greenhouse verification form still visible after resubmit" };
  }

  return { resolved: true };
}
