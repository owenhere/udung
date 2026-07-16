import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import { promises as fs } from "fs";
import path from "path";
import { findDuplicateJob, isLinkedInJobLink } from "@/lib/job-duplicate";
import { getExtensionStorageDir } from "@/lib/extension-job-json";
const GOOGLE_SHEET_ID = process.env.GOOGLE_SHEET_ID;
/** Path to service account JSON file (e.g. ./keys/sheet-service-account.json) */
const GOOGLE_APPLICATION_CREDENTIALS = process.env.GOOGLE_APPLICATION_CREDENTIALS;

function getStorageDir(): string {
  return getExtensionStorageDir();
}

function safeFilename(company: string): string {
  return (company || "job").replace(/[^a-zA-Z0-9-_]/g, "_").slice(0, 80) || "job";
}

async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

async function loadServiceAccountFromFile(
  filePath: string
): Promise<{ client_email: string; private_key: string } | null> {
  try {
    const resolved = path.isAbsolute(filePath)
      ? filePath
      : path.join(process.cwd(), filePath);
    const raw = await fs.readFile(resolved, "utf8");
    const credentials = JSON.parse(raw) as {
      client_email?: string;
      private_key?: string;
    };
    if (credentials.client_email && credentials.private_key) {
      return {
        client_email: credentials.client_email,
        private_key: credentials.private_key.replace(/\\n/g, "\n"),
      };
    }
  } catch {
    // ignore
  }
  return null;
}

async function appendToGoogleSheet(
  payload: Record<string, unknown>,
  storedAt: string
): Promise<void> {
  if (!GOOGLE_SHEET_ID?.trim() || !GOOGLE_APPLICATION_CREDENTIALS?.trim()) return;
  const credentials = await loadServiceAccountFromFile(GOOGLE_APPLICATION_CREDENTIALS);
  if (!credentials) {
    console.warn("Extension store: could not load GOOGLE_APPLICATION_CREDENTIALS file");
    return;
  }
  const { google } = await import("googleapis");
  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  const sheets = google.sheets({ version: "v4", auth });
  const company = String(payload.company ?? "");
  const title = String(payload.title ?? "");
  const link = String(payload.link ?? "");
  const profile = payload.profile as { info?: { name?: string } } | undefined;
  const profileName = profile?.info?.name != null ? String(profile.info.name) : "";
  const values = [[storedAt, company, title, link, profileName]];
  await sheets.spreadsheets.values.append({
    spreadsheetId: GOOGLE_SHEET_ID.trim(),
    range: "Sheet1",
    valueInputOption: "USER_ENTERED",
    requestBody: { values },
  });
}

export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "JSON body required" }, { status: 400 });
    }

    const payload = body as Record<string, unknown>;
    const skipGoogleSheet = payload.skipGoogleSheet === true;
    const company = typeof payload.company === "string" ? payload.company.trim() : "";
    const profileId = typeof payload.profileId === "string" ? payload.profileId.trim() : "";
    const link = typeof payload.link === "string" ? payload.link.trim() : "";

    if (!company) {
      return NextResponse.json({ error: "Company is required" }, { status: 400 });
    }
    if (isLinkedInJobLink(link)) {
      return NextResponse.json(
        { error: "LinkedIn jobs are not saved.", linkedin: true },
        { status: 422 }
      );
    }
    if (!profileId || !ObjectId.isValid(profileId)) {
      return NextResponse.json(
        { error: "A valid profile must be selected before storing a job." },
        { status: 400 }
      );
    }

    let profileJson: unknown = null;
    const inlineProfile = payload.profile;
    if (inlineProfile && typeof inlineProfile === "object" && !Array.isArray(inlineProfile)) {
      profileJson = inlineProfile;
    }

    if (profileId && ObjectId.isValid(profileId)) {
      try {
        const db = await getDb();
        const profileDoc = await db
          .collection(collections.profiles)
          .findOne({ _id: new ObjectId(profileId) });
        if (profileDoc) {
          const doc = profileDoc as unknown as { profile?: unknown };
          if (doc.profile) profileJson = doc.profile;
        }
      } catch {
        // leave profileJson null
      }
    }

    if (profileId && !profileJson) {
      return NextResponse.json(
        {
          error:
            "Selected profile could not be loaded. Please reselect a valid profile and try again.",
        },
        { status: 400 }
      );
    }

    const storageDir = getStorageDir();
    await ensureDir(storageDir);

    const profileEmail = (() => {
      if (!profileJson || typeof profileJson !== "object" || Array.isArray(profileJson)) {
        return "";
      }
      const info = (profileJson as { info?: unknown }).info;
      if (!info || typeof info !== "object" || Array.isArray(info)) return "";
      const email = (info as { email?: unknown }).email;
      return typeof email === "string" ? email.trim().toLowerCase() : "";
    })();

    if (!profileEmail) {
      return NextResponse.json(
        {
          error:
            "Selected profile has no email. Add an email to the profile before storing a job.",
        },
        { status: 400 }
      );
    }

    let duplicateResult;
    try {
      duplicateResult = await findDuplicateJob({ company, email: profileEmail });
    } catch (err) {
      console.error("Duplicate check failed:", err);
      return NextResponse.json(
        { error: "Could not verify whether this job already exists. Please try again." },
        { status: 503 }
      );
    }

    if (duplicateResult.duplicate) {
      const where = duplicateResult.inDb && duplicateResult.inFiles
        ? "the database and saved job JSON files"
        : duplicateResult.inDb
        ? "the database"
        : "saved job JSON files";
      return NextResponse.json(
        {
          error: `A job for "${company}" with email ${profileEmail} already exists in ${where}.`,
          duplicate: true,
          inDb: duplicateResult.inDb,
          inFiles: duplicateResult.inFiles,
          email: profileEmail,
        },
        { status: 409 }
      );
    }

    const timestamp = Date.now();
    const slug = safeFilename(company);
    const filename = `${timestamp}_${slug}.json`;
    const filePath = path.join(storageDir, filename);
    const storedAt = new Date().toISOString();
    
    // Always queue new items for generation so "Start auto" picks them up consistently.
    const initialStatus = "pending_generation";
    
    const toWrite: Record<string, unknown> = {
      ...payload,
      profile: profileJson,
      _storedAt: storedAt,
      _userId: session.user.email,
      _profileStatus: initialStatus,
      _updatedForJD: false,
    };
    delete toWrite.skipGoogleSheet;
    await fs.writeFile(filePath, JSON.stringify(toWrite, null, 2), "utf8");

    const results: { file?: string; sheet?: string } = {
      file: filePath,
    };
    if (
      !skipGoogleSheet &&
      GOOGLE_SHEET_ID?.trim() &&
      GOOGLE_APPLICATION_CREDENTIALS?.trim()
    ) {
      try {
        await appendToGoogleSheet(toWrite, storedAt);
        results.sheet = "appended";
      } catch (e) {
        return NextResponse.json(
          {
            error: "Stored to file but Google Sheet failed",
            file: filePath,
            sheetError: e instanceof Error ? e.message : "Unknown error",
          },
          { status: 500 }
        );
      }
    }

    return NextResponse.json({
      ok: true,
      file: filePath,
      ...results,
    });
  } catch (e) {
    console.error("Extension store failed:", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Store failed" },
      { status: 500 }
    );
  }
}
