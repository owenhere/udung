import { ObjectId } from "mongodb";
import type { InterviewDoc, InterviewStatus, ResumeData } from "@/types";
import { normalizeInterviewStatus } from "@/lib/interview-status";

export type InterviewCreateInput = {
  title: string;
  details?: string;
  feedback?: string;
  startsAt: Date;
  endsAt?: Date | null;
  timezone: string;
  assigneeUserId: ObjectId;
  applicationId?: ObjectId | null;
  profileId?: ObjectId | null;
  jobLink?: string;
  jobTitle?: string;
  company?: string;
  jobDescription?: string;
  resumeSnapshot?: ResumeData | null;
  status?: InterviewStatus;
  createdBy: ObjectId;
};

export { isValidInterviewStatus, normalizeInterviewStatus } from "@/lib/interview-status";

export function serializeInterview(doc: InterviewDoc & { _id: ObjectId }) {
  return {
    _id: doc._id.toString(),
    title: doc.title,
    details: doc.details ?? "",
    feedback: doc.feedback ?? "",
    startsAt: doc.startsAt,
    endsAt: doc.endsAt ?? null,
    timezone: doc.timezone,
    absoluteTimes: doc.absoluteTimes === true,
    assigneeUserId: doc.assigneeUserId.toString(),
    applicationId: doc.applicationId?.toString() ?? null,
    profileId: doc.profileId?.toString() ?? null,
    jobLink: doc.jobLink ?? "",
    jobTitle: doc.jobTitle ?? "",
    company: doc.company ?? "",
    jobDescription: doc.jobDescription ?? "",
    resumeSnapshot: doc.resumeSnapshot ?? null,
    status: normalizeInterviewStatus(doc.status),
    createdBy: doc.createdBy.toString(),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function buildInterviewDoc(input: InterviewCreateInput): InterviewDoc {
  const now = new Date();
  return {
    title: input.title.trim(),
    details: input.details?.trim() || undefined,
    feedback: input.feedback?.trim() || undefined,
    startsAt: input.startsAt,
    endsAt: input.endsAt ?? undefined,
    timezone: input.timezone.trim() || "UTC",
    absoluteTimes: true,
    assigneeUserId: input.assigneeUserId,
    applicationId: input.applicationId ?? undefined,
    profileId: input.profileId ?? undefined,
    jobLink: input.jobLink || undefined,
    jobTitle: input.jobTitle || undefined,
    company: input.company || undefined,
    jobDescription: input.jobDescription || undefined,
    resumeSnapshot: input.resumeSnapshot ?? undefined,
    status: input.status ?? "waiting",
    createdBy: input.createdBy,
    createdAt: now,
    updatedAt: now,
  };
}
