import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import {
  ensureExtensionStorageDirExists,
  listTopLevelJsonFiles,
  mergeGeneratedExperienceWithOriginal,
  normalizeProfileExperienceFields,
  parseJsonObjectFromModelText,
  dumpInvalidModelJson,
  stableStringify,
} from "@/lib/extension-job-json";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";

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
    const auth = await authorizeExtensionOrRunner(request);
    if (!auth) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const body = (await request.json()) as UpdateBody;
    const incomingJson = readString(body.json);
    const incomingData = isObject(body.data) ? body.data : null;
    const rawCode = readString(body.code);
    if (!rawCode) {
      return NextResponse.json({ success: false, error: "code is required" }, { status: 400 });
    }

    const generatedProfile = parseJsonObjectFromModelText(rawCode);
    if (!generatedProfile) {
      const dumpName =
        (isObject(incomingData) && typeof incomingData.company === "string"
          ? incomingData.company
          : "") || "generate";
      const dump = await dumpInvalidModelJson({
        raw: rawCode,
        kind: "code",
        filename: dumpName,
      });
      return NextResponse.json(
        {
          success: false,
          error: `code is not valid JSON — dumped to ${dump.relativePath} (${dump.chars} chars)`,
          dumpedTo: dump.relativePath,
          chars: dump.chars,
        },
        { status: 400 }
      );
    }

    // Normalize the profile structure
    let normalizedProfile = normalizeProfileExperienceFields(generatedProfile);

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

    // GPT often returns only the two patched roles; restore missing older companies.
    const originalProfile = isObject(bestData.profile) ? bestData.profile : null;
    normalizedProfile = mergeGeneratedExperienceWithOriginal(normalizedProfile, originalProfile);

    const updated = {
      ...bestData,
      profile: normalizedProfile,
      _profileStatus: "generated",
      _updatedAt: new Date().toISOString(),
      _updatedBy: auth.email,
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
