import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import {
  classifyQuestion,
  findAnswerInBank,
  saveAnswerToBank,
  serializeAnswerBankEntry,
} from "@/lib/answer-bank";

export async function GET(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const questionLabel = searchParams.get("question")?.trim() ?? "";
    const profileId = searchParams.get("profileId")?.trim() ?? undefined;

    if (!questionLabel) {
      return NextResponse.json({ success: false, error: "question is required" }, { status: 400 });
    }

    const entry = await findAnswerInBank({
      questionLabel,
      profileId,
      createdBy: session.user.email,
    });

    return NextResponse.json({
      success: true,
      found: !!entry,
      entry: entry ? serializeAnswerBankEntry(entry) : null,
      suggestedCategory: classifyQuestion(questionLabel),
    });
  } catch (error) {
    console.error("GET /api/extension/answer-bank failed:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to lookup answer",
      },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const questionLabel =
      typeof body.questionLabel === "string" ? body.questionLabel.trim() : "";
    const answer = typeof body.answer === "string" ? body.answer.trim() : "";
    const profileId = typeof body.profileId === "string" ? body.profileId.trim() : undefined;
    const category =
      body.category === "personal" || body.category === "technical" || body.category === "other"
        ? body.category
        : undefined;

    if (!questionLabel || !answer) {
      return NextResponse.json(
        { success: false, error: "questionLabel and answer are required" },
        { status: 400 }
      );
    }

    const resolvedCategory = category ?? classifyQuestion(questionLabel);
    if (resolvedCategory !== "personal") {
      return NextResponse.json(
        { success: false, error: "Only personal information answers can be saved" },
        { status: 400 }
      );
    }

    const doc = await saveAnswerToBank({
      questionLabel,
      answer,
      profileId,
      category: "personal",
      createdBy: session.user.email,
    });

    return NextResponse.json({
      success: true,
      entry: serializeAnswerBankEntry(doc),
    });
  } catch (error) {
    console.error("POST /api/extension/answer-bank failed:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to save answer",
      },
      { status: 500 }
    );
  }
}
