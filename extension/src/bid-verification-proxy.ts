export type GreenhouseVerificationCodeFetch = (
  email: string,
  requestedAfter: string,
  profileId?: string,
  companyName?: string
) => Promise<string | null>;

/** Content scripts cannot use chrome.cookies — proxy verification fetch through the background SW. */
export function fetchGreenhouseVerificationCodeFromBackground(
  email: string,
  requestedAfter: string,
  profileId?: string,
  companyName?: string
): Promise<string | null> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(
      {
        action: "fetchGreenhouseVerificationCode",
        email,
        requestedAfter,
        profileId: profileId?.trim() || undefined,
        companyName: companyName?.trim() || undefined,
      },
      (response) => {
        const err = chrome.runtime.lastError;
        if (err) {
          reject(new Error(err.message));
          return;
        }
        if (!response?.ok) {
          reject(new Error(response?.error || "Failed to fetch Greenhouse verification code"));
          return;
        }
        const code = typeof response.code === "string" ? response.code.trim() : "";
        resolve(code || null);
      }
    );
  });
}
