export const JR_DUP_NEVER_KEY = "jobrightDuplicateNever";
export const JR_DUP_MONTHS_KEY = "jobrightDuplicateMonths";

export type JobRightDuplicatePolicy = {
  duplicateNever: boolean;
  duplicateGraceMonths: number;
};

export async function getJobRightDuplicatePolicy(): Promise<JobRightDuplicatePolicy> {
  const data = await chrome.storage.local.get([JR_DUP_NEVER_KEY, JR_DUP_MONTHS_KEY]);
  const months = Number(data[JR_DUP_MONTHS_KEY]);
  return {
    duplicateNever: data[JR_DUP_NEVER_KEY] !== false,
    duplicateGraceMonths:
      Number.isFinite(months) && months >= 1 ? Math.min(120, Math.trunc(months)) : 1,
  };
}

export async function setJobRightDuplicatePolicy(
  policy: JobRightDuplicatePolicy
): Promise<JobRightDuplicatePolicy> {
  const next: JobRightDuplicatePolicy = {
    duplicateNever: policy.duplicateNever === true,
    duplicateGraceMonths: Math.min(120, Math.max(1, Math.trunc(Number(policy.duplicateGraceMonths) || 1))),
  };
  await chrome.storage.local.set({
    [JR_DUP_NEVER_KEY]: next.duplicateNever,
    [JR_DUP_MONTHS_KEY]: next.duplicateGraceMonths,
  });
  return next;
}
