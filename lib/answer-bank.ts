import { ObjectId } from "mongodb";
import { getDb, collections } from "@/lib/db";
import { normalizeQuestionKey } from "@/lib/extension-qa-jobs";

export type AnswerBankCategory = "personal" | "technical" | "other";

export interface AnswerBankDoc {
  _id?: ObjectId;
  profileId?: string;
  questionLabel: string;
  questionKey: string;
  answer: string;
  category: AnswerBankCategory;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export function classifyQuestion(label: string): AnswerBankCategory {
  const key = normalizeQuestionKey(label);
  if (
    key.includes("describe") ||
    key.includes("explain") ||
    key.includes("why") ||
    key.includes("experience with") ||
    key.includes("tell us") ||
    key.includes("cover letter")
  ) {
    return "technical";
  }
  return "other";
}

export function serializeAnswerBankEntry(doc: AnswerBankDoc) {
  return {
    id: doc._id?.toString() ?? "",
    profileId: doc.profileId ?? null,
    questionLabel: doc.questionLabel,
    questionKey: doc.questionKey,
    answer: doc.answer,
    category: doc.category,
    createdBy: doc.createdBy,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export async function findAnswerInBank(params: {
  questionLabel: string;
  profileId?: string;
  createdBy: string;
}): Promise<AnswerBankDoc | null> {
  const questionKey = normalizeQuestionKey(params.questionLabel);
  const db = await getDb();
  const coll = db.collection<AnswerBankDoc>(collections.answerBank);

  const profileFilter = params.profileId
    ? { $or: [{ profileId: params.profileId }, { profileId: { $exists: false } }, { profileId: null }] }
    : {};

  const doc = await coll.findOne(
    {
      questionKey,
      createdBy: params.createdBy,
      ...profileFilter,
    },
    { sort: { updatedAt: -1 } }
  );

  return doc;
}

export async function saveAnswerToBank(params: {
  questionLabel: string;
  answer: string;
  profileId?: string;
  category?: AnswerBankCategory;
  createdBy: string;
}): Promise<AnswerBankDoc> {
  const questionKey = normalizeQuestionKey(params.questionLabel);
  const category = params.category ?? classifyQuestion(params.questionLabel);
  const now = new Date();
  const db = await getDb();
  const coll = db.collection<AnswerBankDoc>(collections.answerBank);

  await coll.createIndex({ createdBy: 1, questionKey: 1, profileId: 1 }).catch(() => {});

  const existing = await findAnswerInBank({
    questionLabel: params.questionLabel,
    profileId: params.profileId,
    createdBy: params.createdBy,
  });

  if (existing?._id) {
    await coll.updateOne(
      { _id: existing._id },
      {
        $set: {
          answer: params.answer.trim(),
          category,
          questionLabel: params.questionLabel.trim(),
          updatedAt: now,
        },
      }
    );
    return { ...existing, answer: params.answer.trim(), category, updatedAt: now };
  }

  const doc: AnswerBankDoc = {
    profileId: params.profileId,
    questionLabel: params.questionLabel.trim(),
    questionKey,
    answer: params.answer.trim(),
    category,
    createdBy: params.createdBy,
    createdAt: now,
    updatedAt: now,
  };

  const result = await coll.insertOne(doc);
  doc._id = result.insertedId;
  return doc;
}
