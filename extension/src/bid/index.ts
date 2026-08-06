/** Auto-bid public barrel — prefer importing from here or from shared/platforms paths. */

export type { BidPlatform, BidJob, BidJobProfileInfo } from "./shared/api";
export {
  fetchBidJobs,
  fetchBidJobPdf,
  updateBidJobStatusApi,
  deleteBidJobApi,
  BID_JOB_LIMIT_MAX,
  parseBidJobLimit,
} from "./shared/api";

export type { BidFormField, BidFillResult } from "./shared/types";
export { AUTOCOMPLETE_OPTIONS_SETTLE_MS } from "./shared/types";

export {
  collectFormFields,
  collectFormFieldsAsync,
  fillBidForm,
} from "./shared/form";

export {
  detectPlatformFromUrl,
  getBidPlatformStrategy,
  shouldFillFieldInAnswersPass,
  filterGptScanFields,
  shouldSendFieldToGpt,
  GPT_ONLY_BID_STRATEGY,
} from "./shared/platform";
export type { BidPlatformStrategy } from "./shared/platform";

export { prepareBidPage } from "./shared/navigate";
export {
  isBidApplicationSubmitted,
  isAlreadySubmittedApplicationText,
  maybeAutoSubmitBidApplication,
  findBidSubmitButton,
  waitForBidApplicationSubmitted,
  isBidSubmitConfirmationUrl,
  isGreenhouseSubmitConfirmationUrl,
  waitForGreenhouseSubmitConfirmation,
  bidSubmitConfirmationTimeoutMs,
} from "./shared/submit";

export {
  getBidPlatformHandlers,
  filterScanFieldsForPlatform,
} from "./shared/handlers";
export type { BidPlatformHandlers, BidPlatformFillParams } from "./shared/handlers";
