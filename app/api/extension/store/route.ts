import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import { promises as fs } from "fs";
import path from "path";

const STORAGE_DIR_ENV = process.env.EXTENSION_STORAGE_DIR || "data/job-json";
const GOOGLE_SHEET_ID = process.env.GOOGLE_SHEET_ID;
/** Path to service account JSON file (e.g. ./keys/sheet-service-account.json) */
const GOOGLE_APPLICATION_CREDENTIALS = process.env.GOOGLE_APPLICATION_CREDENTIALS;

function getStorageDir(): string {
  const dir = path.isAbsolute(STORAGE_DIR_ENV)
    ? STORAGE_DIR_ENV
    : path.join(process.cwd(), STORAGE_DIR_ENV);
  return dir;
}

function normalizeCompany(s: string): string {
  return (s || "").trim().toLowerCase();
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

/** Returns true if any application in DB has the same company AND profileId. */
async function isDuplicateJobInDb(
  companyNorm: string,
  profileIdNorm: string
): Promise<boolean> {
  if (!companyNorm || !profileIdNorm) return false;
  try {
    // profileIdNorm should be a valid ObjectId string
    if (!ObjectId.isValid(profileIdNorm)) return false;
    
    const db = await getDb();
    const count = await db
      .collection(collections.applications)
      .countDocuments({
        "associatedJob.company": { 
          $regex: new RegExp(`^${companyNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') 
        },
        associatedProfile: new ObjectId(profileIdNorm)
      });
    return count > 0;
  } catch (err) {
    console.error("Error checking duplicate job in DB:", err);
    return false;
  }
}

/** Returns true if any existing file has the same company AND same profileId (duplicate job). */
async function isDuplicateJobInStore(
  storageDir: string,
  companyNorm: string,
  profileIdNorm: string
): Promise<boolean> {
  if (!companyNorm || !profileIdNorm) return false;
  
  // Check active storage directory (data/job-json)
  try {
    const entries = await fs.readdir(storageDir, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith(".json")) continue;
      try {
        const raw = await fs.readFile(path.join(storageDir, e.name), "utf8");
        const data = JSON.parse(raw) as { company?: string; profileId?: string };
        const storedCompany = normalizeCompany(String(data.company ?? ""));
        const storedProfileId = String(data.profileId ?? "").trim();
        if (storedCompany === companyNorm && storedProfileId === profileIdNorm) return true;
      } catch {
        // skip unreadable/invalid files
      }
    }
  } catch {
    // dir may not exist yet
  }
  
  // Also check processed jobs directory (data/job)
  const processedJobDir = process.env.IMPORT_PROCESSED_JOB_DIR || "data/job";
  const processedDir = path.isAbsolute(processedJobDir)
    ? processedJobDir
    : path.join(process.cwd(), processedJobDir);
  
  try {
    const dateFolders = await fs.readdir(processedDir, { withFileTypes: true });
    for (const folder of dateFolders) {
      if (!folder.isDirectory()) continue;
      try {
        const folderPath = path.join(processedDir, folder.name);
        const files = await fs.readdir(folderPath, { withFileTypes: true });
        for (const file of files) {
          if (!file.isFile() || !file.name.endsWith(".json")) continue;
          try {
            const raw = await fs.readFile(path.join(folderPath, file.name), "utf8");
            const data = JSON.parse(raw) as { company?: string; profileId?: string };
            const storedCompany = normalizeCompany(String(data.company ?? ""));
            const storedProfileId = String(data.profileId ?? "").trim();
            if (storedCompany === companyNorm && storedProfileId === profileIdNorm) return true;
          } catch {
            // skip unreadable/invalid files
          }
        }
      } catch {
        // skip unreadable folders
      }
    }
  } catch {
    // processed dir may not exist
  }
  
  return false;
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
    const company = typeof payload.company === "string" ? payload.company : "";
    const companyNorm = normalizeCompany(company);
    const profileId = typeof payload.profileId === "string" ? payload.profileId : "";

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

    const profileIdNorm = profileId.trim();
    
    // Check for duplicate job (company + profileId) in both JSON files and database
    // OPTIMIZATION: Skip expensive duplicate check if skipDuplicateCheck flag is set
    const skipDuplicateCheck = payload.skipDuplicateCheck === true;
    
    if (!skipDuplicateCheck) {
      let duplicateJob = false;
      try {
        const duplicateInFiles = await isDuplicateJobInStore(storageDir, companyNorm, profileIdNorm);
        const duplicateInDb = await isDuplicateJobInDb(companyNorm, profileIdNorm);
        duplicateJob = duplicateInFiles || duplicateInDb;
      } catch {
        // proceed without duplicate flag
      }
      
      if (duplicateJob) {
        return NextResponse.json(
          { error: `A job for company "${company}" with this profile already exists. Please check your saved applications or JSON files.` },
          { status: 409 }
        );
      }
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
