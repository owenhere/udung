import type { BidPlatform } from "./api";

import { ASHBY_BID_STRATEGY } from "../platforms/ashby/index";
import { GREENHOUSE_BID_STRATEGY } from "../platforms/greenhouse/index";
import { LEVER_BID_STRATEGY } from "../platforms/lever/index";
import { RIPPLING_BID_STRATEGY } from "../platforms/rippling/index";
import { APPLYTOJOB_BID_STRATEGY } from "../platforms/applytojob/index";
import { GEM_BID_STRATEGY } from "../platforms/gem/index";
import { PAYLOCITY_BID_STRATEGY } from "../platforms/paylocity/index";
import { JOBDIVA_BID_STRATEGY } from "../platforms/jobdiva/index";
import { WORKABLE_BID_STRATEGY } from "../platforms/workable/index";
import {
  GPT_ONLY_BID_STRATEGY,
  filterGptScanFields,
  shouldSendFieldToGpt,
  type BidPlatformStrategy,
} from "./gpt-policy";

export type { BidPlatformStrategy };
export { GPT_ONLY_BID_STRATEGY, filterGptScanFields, shouldSendFieldToGpt };

/** Detect ATS platform from job URL (extension-side). Keep in sync with lib/bid-jobs.ts */
export function detectPlatformFromUrl(url: string): BidPlatform {
  const u = (url || "").toLowerCase();
  if (/\.lever\.co\b/.test(u) || /:\/\/lever\.co\b/.test(u)) return "lever";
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
  if (/paylocity\.com/.test(u)) return "paylocity";
  return "generic";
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
  paylocity: PAYLOCITY_BID_STRATEGY,
};

const DEFAULT_STRATEGY: BidPlatformStrategy = GPT_ONLY_BID_STRATEGY;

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
