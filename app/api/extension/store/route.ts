import { NextResponse } from "next/server";
import { getDb, collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import { promises as fs } from "fs";
import path from "path";
import {
  findDuplicateJob,
  isLinkedInJobLink,
  isPersonioJobLink,
  normalizeJobCompany,
  parseDuplicatePolicy,
  type DuplicateMatchInfo,
} from "@/lib/job-duplicate";
import { getExtensionStorageDir } from "@/lib/extension-job-json";
import {
  detectJobRoles,
  profilesMatchingJobRoles,
  type DetectedJobRole,
} from "@/lib/job-role";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";

const GOOGLE_SHEET_ID = process.env.GOOGLE_SHEET_ID;
/** Path to service account JSON file (e.g. ./keys/sheet-service-account.json) */
const GOOGLE_APPLICATION_CREDENTIALS = process.env.GOOGLE_APPLICATION_CREDENTIALS;

function formatDuplicateError(
  company: string,
  email: string,
  where: string,
  match?: DuplicateMatchInfo
): string {
  const base = `A job for "${company}" with email ${email} already exists in ${where}.`;
  if (!match) return base;
  const bits: string[] = [];
  if (match.via === "link") {
    bits.push("matched by apply URL");
    if (match.company && normalizeJobCompany(match.company) !== normalizeJobCompany(company)) {
      bits.push(`stored company "${match.company}"`);
    }
  } else if (match.via === "company") {
    bits.push("matched by company name");
  }
  if (match.applicationId) bits.push(`applicationId=${match.applicationId}`);
  if (match.filePath) bits.push(`file=${match.filePath}`);
  if (match.link) bits.push(`link=${match.link}`);
  return bits.length ? `${base} (${bits.join("; ")})` : base;
}

function duplicateWhereLabel(inDb: boolean, inFiles: boolean): string {
  if (inDb && inFiles) return "the database and saved job JSON files";
  if (inDb) return "the database";
  return "saved job JSON files";
}

/** Serialize check+write per email so parallel JobRight workers cannot race-save the same job. */
const storeLocks = new Map<string, Promise<unknown>>();

async function withStoreLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = storeLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate);
  storeLocks.set(key, chained);
  await prev.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    if (storeLocks.get(key) === chained) storeLocks.delete(key);
  }
}

function getStorageDir(): string {
  return getExtensionStorageDir();
}

function safeFilename(company: string): string {
  return (company || "job").replace(/[^a-zA-Z0-9-_]/g, "_").slice(0, 80) || "job";
}

async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

function emailFromProfileJson(profileJson: unknown): string {
  if (!profileJson || typeof profileJson !== "object" || Array.isArray(profileJson)) {
    return "";
  }
  const info = (profileJson as { info?: unknown }).info;
  if (!info || typeof info !== "object" || Array.isArray(info)) return "";
  const email = (info as { email?: unknown }).email;
  return typeof email === "string" ? email.trim().toLowerCase() : "";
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

async function writeJobJsonFile(params: {
  payload: Record<string, unknown>;
  profileId: string;
  profileJson: unknown;
  userEmail: string;
  detectedRoles: DetectedJobRole[];
  skipGoogleSheet: boolean;
}): Promise<{ file: string; sheet?: string }> {
  const storageDir = getStorageDir();
  await ensureDir(storageDir);

  const company =
    typeof params.payload.company === "string" ? params.payload.company.trim() : "";
  const timestamp = Date.now();
  const slug = safeFilename(company);
  const profileSuffix = params.profileId.slice(-6);
  const filename = `${timestamp}_${slug}_${profileSuffix}.json`;
  const filePath = path.join(storageDir, filename);
  const storedAt = new Date().toISOString();

  const toWrite: Record<string, unknown> = {
    ...params.payload,
    profileId: params.profileId,
    profile: params.profileJson,
    detectedRoles: params.detectedRoles,
    _storedAt: storedAt,
    _userId: params.userEmail,
    _profileStatus: "pending_generation",
    _updatedForJD: false,
  };
  delete toWrite.skipGoogleSheet;
  delete toWrite.matchProfiles;

  await fs.writeFile(filePath, JSON.stringify(toWrite, null, 2), "utf8");

  const results: { file: string; sheet?: string } = { file: filePath };
  if (
    !params.skipGoogleSheet &&
    GOOGLE_SHEET_ID?.trim() &&
    GOOGLE_APPLICATION_CREDENTIALS?.trim()
  ) {
    try {
      await appendToGoogleSheet(toWrite, storedAt);
      results.sheet = "appended";
    } catch (e) {
      console.warn("Google Sheet append failed:", e);
    }
  }
  return results;
}

async function loadAccessibleProfiles(userEmail: string, isAdmin: boolean) {
  const db = await getDb();
  let filter: { _id?: { $in: ObjectId[] } } = {};
  if (!isAdmin) {
    const user = await db.collection(collections.users).findOne({
      email: userEmail,
    });
    const ids = ((user?.accessibleProfiles || []) as ObjectId[]) ?? [];
    if (!ids.length) return [];
    filter._id = { $in: ids };
  }
  return db.collection(collections.profiles).find(filter).toArray();
}

export async function POST(request: Request) {
  try {
    const auth = await authorizeExtensionOrRunner(request);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "JSON body required" }, { status: 400 });
    }

    const payload = body as Record<string, unknown>;
    const skipGoogleSheet = payload.skipGoogleSheet === true;
    const matchProfiles = payload.matchProfiles === true;
    const duplicatePolicy = parseDuplicatePolicy(payload, true);
    const company = typeof payload.company === "string" ? payload.company.trim() : "";
    const profileId = typeof payload.profileId === "string" ? payload.profileId.trim() : "";
    const link = typeof payload.link === "string" ? payload.link.trim() : "";
    const title = typeof payload.title === "string" ? payload.title.trim() : "";
    const jd =
      typeof payload.jd === "string"
        ? payload.jd.trim()
        : typeof payload.description === "string"
          ? payload.description.trim()
          : "";

    if (!company) {
      return NextResponse.json({ error: "Company is required" }, { status: 400 });
    }
    if (isLinkedInJobLink(link)) {
      return NextResponse.json(
        { error: "LinkedIn jobs are not saved.", linkedin: true },
        { status: 422 }
      );
    }
    if (isPersonioJobLink(link)) {
      return NextResponse.json(
        { error: "Personio jobs are not saved (Germany/EU platform).", personio: true },
        { status: 422 }
      );
    }

    const isAdmin = auth.isAdmin;
    const userEmail = auth.email;

    // ── Selected-profile role match (JobRight bulk with profile picker) ────
    if (matchProfiles && profileId) {
      if (!ObjectId.isValid(profileId)) {
        return NextResponse.json(
          { error: "A valid profile must be selected before storing a job." },
          { status: 400 }
        );
      }

      const detectedRoles = detectJobRoles({ title, jd });
      if (detectedRoles.length === 0) {
        return NextResponse.json(
          {
            skipped: true,
            reason: "unclassified_role",
            detectedRoles: [],
            error: "Could not detect a job role from title/JD; skipped.",
          },
          { status: 422 }
        );
      }

      const db = await getDb();
      const profileDoc = await db
        .collection(collections.profiles)
        .findOne({ _id: new ObjectId(profileId) });
      if (!profileDoc) {
        return NextResponse.json(
          {
            error:
              "Selected profile could not be loaded. Please reselect a valid profile and try again.",
          },
          { status: 400 }
        );
      }

      const profileForMatch = {
        _id: profileDoc._id as ObjectId,
        roles: (profileDoc as { roles?: unknown }).roles,
        useForJobSave: (profileDoc as { useForJobSave?: unknown }).useForJobSave,
        profile: (profileDoc as { profile?: unknown }).profile,
      };

      const matched = profilesMatchingJobRoles([profileForMatch], detectedRoles);
      if (matched.length === 0) {
        return NextResponse.json(
          {
            skipped: true,
            reason: "no_matching_profiles",
            detectedRoles,
            profileId,
            error: `Job role(s) [${detectedRoles.join(", ")}] do not match the selected profile.`,
          },
          { status: 422 }
        );
      }

      const profileJson = profileForMatch.profile;
      if (!profileJson) {
        return NextResponse.json(
          {
            error:
              "Selected profile could not be loaded. Please reselect a valid profile and try again.",
          },
          { status: 400 }
        );
      }

      const profileEmail = emailFromProfileJson(profileJson);
      if (!profileEmail) {
        return NextResponse.json(
          {
            skipped: true,
            reason: "no_savable_profiles",
            detectedRoles,
            error:
              "Selected profile has no email. Add an email to the profile before storing a job.",
          },
          { status: 422 }
        );
      }

      return await withStoreLock(profileEmail, async () => {
        let duplicateResult;
        try {
          duplicateResult = await findDuplicateJob({
            company,
            email: profileEmail,
            link,
            ignoreGrace: duplicatePolicy.ignoreGrace,
            graceMonths: duplicatePolicy.graceMonths,
          });
        } catch (err) {
          console.error("Duplicate check failed:", err);
          return NextResponse.json(
            {
              error:
                "Could not verify whether this job already exists. Please try again.",
            },
            { status: 503 }
          );
        }

        if (duplicateResult.duplicate) {
          const where = duplicateWhereLabel(duplicateResult.inDb, duplicateResult.inFiles);
          return NextResponse.json(
            {
              ok: false,
              duplicate: true,
              detectedRoles,
              profileId,
              email: profileEmail,
              inDb: duplicateResult.inDb,
              inFiles: duplicateResult.inFiles,
              match: duplicateResult.match,
              error: formatDuplicateError(company, profileEmail, where, duplicateResult.match),
            },
            { status: 409 }
          );
        }

        const written = await writeJobJsonFile({
          payload,
          profileId,
          profileJson,
          userEmail,
          detectedRoles,
          skipGoogleSheet,
        });

        return NextResponse.json({
          ok: true,
          matchProfiles: true,
          profileId,
          detectedRoles,
          file: written.file,
          saved: [{ profileId, file: written.file, email: profileEmail }],
          savedCount: 1,
        });
      });
    }

    // ── Multi-profile match mode (no profileId) ───────────────────────────
    if (matchProfiles || !profileId) {
      const detectedRoles = detectJobRoles({ title, jd });
      if (detectedRoles.length === 0) {
        return NextResponse.json(
          {
            skipped: true,
            reason: "unclassified_role",
            detectedRoles: [],
            error: "Could not detect a job role from title/JD; skipped.",
          },
          { status: 422 }
        );
      }

      const allProfiles = await loadAccessibleProfiles(userEmail, isAdmin);
      const matched = profilesMatchingJobRoles(
        allProfiles.map((p) => ({
          _id: p._id as ObjectId,
          roles: (p as { roles?: unknown }).roles,
          useForJobSave: (p as { useForJobSave?: unknown }).useForJobSave,
          profile: (p as { profile?: unknown }).profile,
        })),
        detectedRoles
      );

      if (matched.length === 0) {
        return NextResponse.json(
          {
            skipped: true,
            reason: "no_matching_profiles",
            detectedRoles,
            error: `No profiles tagged for role(s): ${detectedRoles.join(", ")}.`,
          },
          { status: 422 }
        );
      }

      const saved: { profileId: string; file: string; email: string }[] = [];
      const skippedDuplicates: {
        profileId: string;
        email: string;
        inDb: boolean;
        inFiles: boolean;
        match?: DuplicateMatchInfo;
      }[] = [];
      const skippedNoEmail: string[] = [];

      for (const match of matched) {
        const pid = match._id.toString();
        const profileJson = match.profile;
        const profileEmail = emailFromProfileJson(profileJson);
        if (!profileEmail) {
          skippedNoEmail.push(pid);
          continue;
        }

        let duplicateResult;
        try {
          duplicateResult = await findDuplicateJob({
          company,
          email: profileEmail,
          link,
          ignoreGrace: duplicatePolicy.ignoreGrace,
          graceMonths: duplicatePolicy.graceMonths,
        });
        } catch (err) {
          console.error("Duplicate check failed:", err);
          return NextResponse.json(
            {
              error:
                "Could not verify whether this job already exists. Please try again.",
            },
            { status: 503 }
          );
        }

        if (duplicateResult.duplicate) {
          skippedDuplicates.push({
            profileId: pid,
            email: profileEmail,
            inDb: duplicateResult.inDb,
            inFiles: duplicateResult.inFiles,
            match: duplicateResult.match,
          });
          continue;
        }

        const written = await withStoreLock(profileEmail, async () => {
          // Re-check inside the lock — another worker may have just saved this job.
          const again = await findDuplicateJob({
            company,
            email: profileEmail,
            link,
            ignoreGrace: duplicatePolicy.ignoreGrace,
            graceMonths: duplicatePolicy.graceMonths,
          });
          if (again.duplicate) {
            return null;
          }
          return writeJobJsonFile({
            payload,
            profileId: pid,
            profileJson,
            userEmail,
            detectedRoles,
            skipGoogleSheet,
          });
        });

        if (!written) {
          skippedDuplicates.push({
            profileId: pid,
            email: profileEmail,
            inDb: false,
            inFiles: true,
          });
          continue;
        }

        saved.push({ profileId: pid, file: written.file, email: profileEmail });
      }

      if (saved.length === 0 && skippedDuplicates.length > 0) {
        return NextResponse.json(
          {
            ok: false,
            duplicate: true,
            detectedRoles,
            saved: [],
            skippedDuplicates,
            skippedNoEmail,
            error: `All matching profiles already have "${company}".`,
          },
          { status: 409 }
        );
      }

      if (saved.length === 0) {
        return NextResponse.json(
          {
            skipped: true,
            reason: "no_savable_profiles",
            detectedRoles,
            skippedDuplicates,
            skippedNoEmail,
            error: "Matching profiles found but none could be saved (missing email?).",
          },
          { status: 422 }
        );
      }

      return NextResponse.json({
        ok: true,
        matchProfiles: true,
        detectedRoles,
        saved,
        skippedDuplicates,
        skippedNoEmail,
        savedCount: saved.length,
      });
    }

    // ── Legacy single-profile mode ────────────────────────────────────────
    if (!ObjectId.isValid(profileId)) {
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

    if (!profileJson) {
      return NextResponse.json(
        {
          error:
            "Selected profile could not be loaded. Please reselect a valid profile and try again.",
        },
        { status: 400 }
      );
    }

    const profileEmail = emailFromProfileJson(profileJson);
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
      duplicateResult = await findDuplicateJob({
        company,
        email: profileEmail,
        link,
        ignoreGrace: duplicatePolicy.ignoreGrace,
        graceMonths: duplicatePolicy.graceMonths,
      });
    } catch (err) {
      console.error("Duplicate check failed:", err);
      return NextResponse.json(
        { error: "Could not verify whether this job already exists. Please try again." },
        { status: 503 }
      );
    }

    if (duplicateResult.duplicate) {
      const where = duplicateWhereLabel(duplicateResult.inDb, duplicateResult.inFiles);
      return NextResponse.json(
        {
          error: formatDuplicateError(company, profileEmail, where, duplicateResult.match),
          duplicate: true,
          inDb: duplicateResult.inDb,
          inFiles: duplicateResult.inFiles,
          match: duplicateResult.match,
          email: profileEmail,
        },
        { status: 409 }
      );
    }

    const detectedRoles = detectJobRoles({ title, jd });
    const written = await writeJobJsonFile({
      payload,
      profileId,
      profileJson,
      userEmail,
      detectedRoles,
      skipGoogleSheet,
    });

    return NextResponse.json({
      ok: true,
      file: written.file,
      sheet: written.sheet,
      detectedRoles,
    });
  } catch (e) {
    console.error("Extension store failed:", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Store failed" },
      { status: 500 }
    );
  }
}
