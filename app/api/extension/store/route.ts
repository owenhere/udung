import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import { promises as fs } from "fs";
import path from "path";
import { hasCompleteProfile } from "@/lib/extension-job-json";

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

/** Returns true if any existing file has the same company (normalized). */
async function isDuplicateCompanyInStore(storageDir: string, companyNorm: string): Promise<boolean> {
  if (!companyNorm) return false;
  
  // Check active storage directory (data/job-json)
  try {
    const entries = await fs.readdir(storageDir, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith(".json")) continue;
      try {
        const raw = await fs.readFile(path.join(storageDir, e.name), "utf8");
        const data = JSON.parse(raw) as { company?: string };
        const stored = normalizeCompany(String(data.company ?? ""));
        if (stored === companyNorm) return true;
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
            const data = JSON.parse(raw) as { company?: string };
            const stored = normalizeCompany(String(data.company ?? ""));
            if (stored === companyNorm) return true;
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

/** Returns true if any application in DB has the same company (normalized). */
async function isDuplicateCompanyInDb(companyNorm: string): Promise<boolean> {
  if (!companyNorm) return false;
  try {
    const db = await getDb();
    const applications = await db
      .collection(collections.applications)
      .find({ "associatedJob.company": { $exists: true } })
      .toArray();
    
    for (const app of applications) {
      const appData = app as { associatedJob?: { company?: string } };
      const storedCompany = normalizeCompany(String(appData.associatedJob?.company ?? ""));
      if (storedCompany === companyNorm) return true;
    }
  } catch {
    // skip on error
  }
  return false;
}

/** Returns true if any existing file has the same company AND same profileId (duplicate job). */
async function isDuplicateJobInStore(
  storageDir: string,
  companyNorm: string,
  profileIdNorm: string
): Promise<boolean> {
  if (!companyNorm || !profileIdNorm) return false;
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

    const storageDir = getStorageDir();
    await ensureDir(storageDir);

    const profileIdNorm = profileId.trim();
    let duplicateJob = false;
    try {
      duplicateJob = await isDuplicateJobInStore(storageDir, companyNorm, profileIdNorm);
    } catch {
      // proceed
    }
    if (duplicateJob) {
      return NextResponse.json(
        { error: "A job for this company and profile already exists in storage." },
        { status: 409 }
      );
    }

    // Check for duplicate company in both JSON files and database
    let duplicateCompany = false;
    try {
      const duplicateInFiles = await isDuplicateCompanyInStore(storageDir, companyNorm);
      const duplicateInDb = await isDuplicateCompanyInDb(companyNorm);
      duplicateCompany = duplicateInFiles || duplicateInDb;
    } catch {
      // proceed without duplicate flag
    }
    
    if (duplicateCompany) {
      return NextResponse.json(
        { error: `A job for company "${company}" already exists. Please check your saved applications or JSON files.` },
        { status: 409 }
      );
    }

    const timestamp = Date.now();
    const slug = safeFilename(company);
    const filename = `${timestamp}_${slug}.json`;
    const filePath = path.join(storageDir, filename);
    const storedAt = new Date().toISOString();
    
    // Determine initial status based on profile completeness
    const tempRecord = { profile: profileJson };
    const initialStatus = hasCompleteProfile(tempRecord) ? "generated" : "pending_generation";
    
    const toWrite: Record<string, unknown> = {
      ...payload,
      profile: profileJson,
      _storedAt: storedAt,
      _userId: session.user.email,
      _profileStatus: initialStatus,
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
