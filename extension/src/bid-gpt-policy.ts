/** Shared auto-bid policy: GPT for every application question; files uploaded separately. */

export interface BidPlatformStrategy {
  fillScope: "required_only" | "all_fields";
  gptScope: "all_fields";
}

export const GPT_ONLY_BID_STRATEGY: BidPlatformStrategy = {
  fillScope: "all_fields",
  gptScope: "all_fields",
};

export function shouldSendFieldToGpt(field: { type: string }): boolean {
  return field.type !== "file";
}

export function filterGptScanFields<T extends { type: string }>(fields: T[]): T[] {
  return fields.filter(shouldSendFieldToGpt);
}
