import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { promises as fs } from "fs";
import {
  ensureExtensionStorageDirExists,
  listTopLevelJsonFiles,
  stableStringify,
  stripMarkdownCodeFences,
} from "@/lib/extension-job-json";

type UpdateBody = {
  json?: string;
  data?: Record<string, unknown>;
  code?: string;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeProfile(profile: Record<string, unknown>): Record<string, unknown> {
  const normalized = { ...profile };
  
  // Convert exp to experience
  if (Array.isArray(normalized.exp)) {
    normalized.experience = normalized.exp;
    delete normalized.exp;
  }
  
  // Normalize experience entries: description → descriptionLines
  if (Array.isArray(normalized.experience)) {
    normalized.experience = normalized.experience.map((exp) => {
      if (!isObject(exp)) return exp;
      
      const normalizedExp = { ...exp };
      
      // Convert description to descriptionLines
      if (normalizedExp.description !== undefined) {
        const desc = normalizedExp.description;
        
        // If it's a string, convert to array
        if (typeof desc === "string") {
          normalizedExp.descriptionLines = [desc];
        }
        // If it's already an array, rename it
        else if (Array.isArray(desc)) {
          normalizedExp.descriptionLines = desc;
        }
        
        delete normalizedExp.description;
      }
      
      return normalizedExp;
    });
  }
  
  return normalized;
}

function findMatchScore(
  fileJson: Record<string, unknown>,
  incomingData: Record<string, unknown> | null,
  incomingJson: string
): number {
  let score = 0;
  if (incomingData) {
    const storedAt = readString(fileJson._storedAt);
    const incomingStoredAt = readString(incomingData._storedAt);
    if (storedAt && incomingStoredAt && storedAt === incomingStoredAt) score += 100;

    const company = readString(fileJson.company).toLowerCase();
    const incomingCompany = readString(incomingData.company).toLowerCase();
    if (company && incomingCompany && company === incomingCompany) score += 10;

    const profileId = readString(fileJson.profileId);
    const incomingProfileId = readString(incomingData.profileId);
    if (profileId && incomingProfileId && profileId === incomingProfileId) score += 10;

    const link = readString(fileJson.link);
    const incomingLink = readString(incomingData.link);
    if (link && incomingLink && link === incomingLink) score += 5;
  }

  if (incomingJson && stableStringify(fileJson) === incomingJson) score += 50;
  return score;
}

export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const body = (await request.json()) as UpdateBody;
    const incomingJson = readString(body.json);
    const incomingData = isObject(body.data) ? body.data : null;
    const rawCode = readString(body.code);
    if (!rawCode) {
      return NextResponse.json({ success: false, error: "code is required" }, { status: 400 });
    }

    const cleaned = stripMarkdownCodeFences(rawCode);
    let generatedProfile: unknown;
    try {
      generatedProfile = JSON.parse(cleaned);
    } catch {
      return NextResponse.json({ success: false, error: "code is not valid JSON" }, { status: 400 });
    }
    if (!isObject(generatedProfile)) {
      return NextResponse.json({ success: false, error: "generated JSON must be an object" }, { status: 400 });
    }

    // Normalize the profile structure
    const normalizedProfile = normalizeProfile(generatedProfile);

    const storageDir = await ensureExtensionStorageDirExists();
    const files = await listTopLevelJsonFiles(storageDir);

    let bestPath = "";
    let bestData: Record<string, unknown> | null = null;
    let bestScore = -1;

    for (const filePath of files) {
      try {
        const raw = await fs.readFile(filePath, "utf8");
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const score = findMatchScore(parsed, incomingData, incomingJson);
        if (score > bestScore) {
          bestScore = score;
          bestPath = filePath;
          bestData = parsed;
        }
      } catch {
        // ignore malformed files
      }
    }

    if (!bestPath || !bestData || bestScore <= 0) {
      return NextResponse.json(
        { success: false, error: "Cannot match job json file for update" },
        { status: 404 }
      );
    }

    const updated = {
      ...bestData,
      profile: normalizedProfile,
      _profileStatus: "generated",
      _updatedAt: new Date().toISOString(),
      _updatedBy: session.user.email,
    };
    await fs.writeFile(bestPath, JSON.stringify(updated, null, 2), "utf8");

    return NextResponse.json({
      success: true,
      file: bestPath,
    });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Update failed",
      },
      { status: 500 }
    );
  }
}
