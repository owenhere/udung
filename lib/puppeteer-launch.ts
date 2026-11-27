import fs from "fs";
import path from "path";
import type { Browser, LaunchOptions } from "puppeteer";

const WINDOWS_CHROME_CANDIDATES = [
  process.env.PUPPETEER_EXECUTABLE_PATH,
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, "Google\\Chrome\\Application\\chrome.exe")
    : "",
].filter(Boolean) as string[];

function firstExisting(paths: string[]): string | undefined {
  for (const p of paths) {
    try {
      if (p && fs.existsSync(p)) return p;
    } catch {
      // ignore
    }
  }
  return undefined;
}

/** Resolve a Chrome/Chromium binary Puppeteer can launch on this machine. */
export function resolveChromeExecutablePath(): string | undefined {
  return firstExisting(WINDOWS_CHROME_CANDIDATES);
}

export type LaunchPdfBrowserOptions = LaunchOptions & {
  /** Prefer system Chrome when available. Default true on Windows. */
  preferSystemChrome?: boolean;
};

/**
 * Launch Chromium for PDF/HTML rendering.
 * Uses installed Google Chrome when Puppeteer's ~/.cache/puppeteer browser is missing.
 */
export async function launchPuppeteerBrowser(
  options: LaunchPdfBrowserOptions = {}
): Promise<Browser> {
  const puppeteerMod = await import("puppeteer");
  const puppeteer = puppeteerMod.default ?? puppeteerMod;
  const { preferSystemChrome = process.platform === "win32", ...launchOptions } = options;

  const base: LaunchOptions = {
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
    ...launchOptions,
  };

  const systemChrome =
    preferSystemChrome && !base.executablePath
      ? resolveChromeExecutablePath()
      : undefined;

  if (systemChrome) {
    try {
      return await puppeteer.launch({ ...base, executablePath: systemChrome });
    } catch (err) {
      // Fall through to bundled Chromium if system Chrome refuses to launch.
      console.warn(
        "[puppeteer-launch] system Chrome failed, trying bundled browser:",
        err instanceof Error ? err.message : err
      );
    }
  }

  try {
    return await puppeteer.launch(base);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const missingBundled =
      /Could not find Chrome/i.test(message) ||
      /Could not find expected browser/i.test(message);
    const executablePath = resolveChromeExecutablePath();
    if (!missingBundled || !executablePath || executablePath === systemChrome) {
      throw err;
    }
    return puppeteer.launch({ ...base, executablePath });
  }
}
