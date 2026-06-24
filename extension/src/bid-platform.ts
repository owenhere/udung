import type { BidPlatform } from "./bid-api";

import { ASHBY_BID_STRATEGY } from "./bid-ashby";
import { GREENHOUSE_BID_STRATEGY } from "./bid-greenhouse";
import { LEVER_BID_STRATEGY } from "./bid-lever";
import { RIPPLING_BID_STRATEGY } from "./bid-rippling";
import { APPLYTOJOB_BID_STRATEGY } from "./bid-applytojob";
import { GEM_BID_STRATEGY } from "./bid-gem";
import { JOBDIVA_BID_STRATEGY } from "./bid-jobdiva";
import { WORKABLE_BID_STRATEGY } from "./bid-workable";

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
  if (/jobdiva\.com/.test(u)) return "jobdiva";
  if (/applytojob\.com/.test(u)) return "applytojob";
  if (/jobs\.gem\.com/.test(u) || /\.gem\.com\/.*job/i.test(u)) return "gem";
  if (/adp\.com/.test(u)) return "adp";
  if (/paycomonline\.net/.test(u)) return "paycom";
  return "generic";
}

export interface BidPlatformStrategy {
  fillScope: "required_only" | "all_fields";
  /** all_non_profile: every non-file field; all_required: required fields incl. name/email; required_only: required except profile labels */
  gptScope: "required_only" | "all_non_profile" | "all_required";
}

const STRATEGIES: Record<string, BidPlatformStrategy> = {
  ashby: ASHBY_BID_STRATEGY,
  lever: LEVER_BID_STRATEGY,
  greenhouse: GREENHOUSE_BID_STRATEGY,
  rippling: RIPPLING_BID_STRATEGY,
  workable: WORKABLE_BID_STRATEGY,
  jobdiva: JOBDIVA_BID_STRATEGY,
  applytojob: APPLYTOJOB_BID_STRATEGY,
  gem: GEM_BID_STRATEGY,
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
