import { ObjectId } from "mongodb";

export type ExtensionQaJobStatus =
  | "pending"
  | "processing"
  | "answered"
  | "failed"
  | "timeout";

export interface ExtensionQaJobContext {
  company?: string;
  title?: string;
  jdSnippet?: string;
  platform?: string;
  [key: string]: unknown;
}

export interface ExtensionQaJobDoc {
  _id?: ObjectId;
  status: ExtensionQaJobStatus;
  profileId?: string;
  applicationId?: string;
  questionLabel: string;
  questionKey: string;
  fieldType?: string;
  prompt: string;
  context?: ExtensionQaJobContext;
  answer?: string;
  rawChatGptResponse?: string;
  error?: string;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  claimedAt?: Date;
  claimedBy?: string;
  answeredAt?: Date;
  processingExpiresAt?: Date;
}

export const QA_JOB_PROCESSING_TTL_MS = 5 * 60 * 1000;

export function normalizeQuestionKey(label: string): string {
  return (label || "")
    .trim()
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function serializeQaJob(doc: ExtensionQaJobDoc) {
  return {
    id: doc._id?.toString() ?? "",
    status: doc.status,
    profileId: doc.profileId ?? null,
    applicationId: doc.applicationId ?? null,
    questionLabel: doc.questionLabel,
    questionKey: doc.questionKey,
    fieldType: doc.fieldType ?? null,
    prompt: doc.prompt,
    context: doc.context ?? null,
    answer: doc.answer ?? null,
    rawChatGptResponse: doc.rawChatGptResponse ?? null,
    error: doc.error ?? null,
    createdBy: doc.createdBy,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
    claimedAt: doc.claimedAt?.toISOString() ?? null,
    claimedBy: doc.claimedBy ?? null,
    answeredAt: doc.answeredAt?.toISOString() ?? null,
  };
}
