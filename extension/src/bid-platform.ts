import type { BidPlatform } from "./bid-api";

/** Detect ATS platform from job URL (extension-side). Keep in sync with lib/bid-jobs.ts */
export function detectPlatformFromUrl(url: string): BidPlatform {
  const u = (url || "").toLowerCase();
  if (/jobs\.lever\.co/.test(u)) return "lever";
  if (/greenhouse\.io/.test(u) || /grnh\.se/.test(u)) return "greenhouse";
  if (/ashbyhq\.com/.test(u)) return "ashby";
  if (/myworkdayjobs\.com/.test(u)) return "workday";
  if (/rippling\.com/.test(u)) return "rippling";
  if (/workable\.com/.test(u)) return "workable";
  if (/pinpointhq\.com/.test(u)) return "pinpoint";
  if (/hirebridge\.com/.test(u)) return "hirebridge";
  if (/adp\.com/.test(u)) return "adp";
  if (/paycomonline\.net/.test(u)) return "paycom";
  return "generic";
}

export interface BidPlatformStrategy {
  fillScope: "required_only" | "all_fields";
  gptScope: "required_only" | "all_non_profile";
}

const STRATEGIES: Record<string, BidPlatformStrategy> = {
  ashby: { fillScope: "all_fields", gptScope: "all_non_profile" },
  lever: { fillScope: "required_only", gptScope: "required_only" },
  greenhouse: { fillScope: "required_only", gptScope: "required_only" },
};

const DEFAULT_STRATEGY: BidPlatformStrategy = {
  fillScope: "required_only",
  gptScope: "required_only",
};

export function getBidPlatformStrategy(platform: BidPlatform): BidPlatformStrategy {
  return STRATEGIES[platform] ?? DEFAULT_STRATEGY;
}

export function shouldFillFieldInAnswersPass(
  platform: BidPlatform,
  field: { required: boolean }
): boolean {
  const strategy = getBidPlatformStrategy(platform);
  return strategy.fillScope === "all_fields" || field.required;
}
