/** Shared auto-bid policy: GPT for every application question; files uploaded separately. */

import { isCoverLetterFileFieldLabel } from "../../cover-letter-docx";

export interface BidPlatformStrategy {
  fillScope: "required_only" | "all_fields";
  gptScope: "all_fields";
}

export const GPT_ONLY_BID_STRATEGY: BidPlatformStrategy = {
  fillScope: "all_fields",
  gptScope: "all_fields",
};

/** Non-file questions go to GPT. Resume/other files do not. */
export function shouldSendFieldToGpt(field: { type: string }): boolean {
  return field.type !== "file";
}

/** Required cover-letter file fields must stay in the scan payload so background can GPT→docx→upload. */
export function isRequiredCoverLetterFileField(field: {
  type: string;
  required?: boolean;
  label?: string;
}): boolean {
  return (
    field.type === "file" &&
    field.required === true &&
    isCoverLetterFileFieldLabel(field.label || "")
  );
}

/**
 * Scan filter for GPT/auto-bid:
 * - Keep normal non-file questions
 * - Also keep required cover-letter *file* fields (metadata only — GPT gets a synthetic textarea)
 */
export function filterGptScanFields<
  T extends { type: string; required?: boolean; label?: string }
>(fields: T[]): T[] {
  return fields.filter(
    (field) => shouldSendFieldToGpt(field) || isRequiredCoverLetterFileField(field)
  );
}
