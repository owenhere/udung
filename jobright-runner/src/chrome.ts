import fs from "fs";
import path from "path";
import type { LaunchOptions } from "puppeteer";

const CANDIDATES = [
  process.env.PUPPETEER_EXECUTABLE_PATH,
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, "Google\\Chrome\\Application\\chrome.exe")
    : "",
].filter(Boolean) as string[];

export function resolveChromeExecutablePath(): string | undefined {
  for (const p of CANDIDATES) {
    try {
      if (p && fs.existsSync(p)) return p;
    } catch {
      // ignore
    }
  }
  return undefined;
}

/** Launch options that fall back to system Chrome when Puppeteer cache is empty. */
export function withChromeExecutable(options: LaunchOptions = {}): LaunchOptions {
  if (options.executablePath) return options;
  const executablePath = resolveChromeExecutablePath();
  return executablePath ? { ...options, executablePath } : options;
}
