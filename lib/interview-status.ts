import { INTERVIEW_STATUSES, type InterviewStatus } from "@/types";

/** Map legacy statuses + validate. */
export function normalizeInterviewStatus(value: unknown): InterviewStatus {
  if (value === "pass" || value === "failed" || value === "waiting") return value;
  if (value === "completed") return "pass";
  if (value === "cancelled") return "failed";
  if (value === "scheduled") return "waiting";
  return "waiting";
}

export function isValidInterviewStatus(value: unknown): value is InterviewStatus {
  return typeof value === "string" && INTERVIEW_STATUSES.includes(value as InterviewStatus);
}
