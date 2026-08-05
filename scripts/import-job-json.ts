/**
 * Batch import: thin wrapper around importOneJobJson.
 *
 * Auto (dated run folder when useQueueFolder=false):
 *   data/auto/job/{runFolder}/ + data/auto/pdf/{runFolder}/
 * Auto pipeline (resume worker) uses flat queue via import-one API:
 *   data/auto/job/queue/ + data/auto/pdf/queue/
 * Manual: data/manually/{profileSlug}/job|pdf/{runFolder}/
 *
 * Usage: npm run import-job-json
 * Env: MONGODB_URI (required), EXTENSION_STORAGE_DIR (optional, default data/job-json)
 */
import dotenv from "dotenv";
import { promises as fs } from "fs";
import path from "path";

dotenv.config({ path: path.join(process.cwd(), ".env.local") });
dotenv.config();

import { importOneJobJson } from "@/lib/import-one-job-json";

const JOB_JSON_DIR = process.env.EXTENSION_STORAGE_DIR || "data/job-json";

function getJobJsonDir(): string {
  return path.isAbsolute(JOB_JSON_DIR) ? JOB_JSON_DIR : path.join(process.cwd(), JOB_JSON_DIR);
}

async function main() {
  const jobDir = getJobJsonDir();
  let entries: string[];
  try {
    entries = (await fs.readdir(jobDir)).filter((n) => n.endsWith(".json")).sort();
  } catch (e) {
    console.error("Cannot read job-json dir:", jobDir, e);
    process.exit(1);
  }

  if (entries.length === 0) {
    console.log("No JSON files in", jobDir);
    return;
  }

  console.log(`Importing ${entries.length} file(s) from ${jobDir} (dated run folders)…`);

  let ok = 0;
  let skipped = 0;
  const bucketCounts = { auto: 0, manually: 0 };

  for (const name of entries) {
    const filePath = path.join(jobDir, name);
    const result = await importOneJobJson(filePath, { useQueueFolder: false });
    if (result.ok) {
      ok++;
      bucketCounts[result.bucket]++;
      console.log(
        "OK:",
        result.company,
        `[${result.bucket}]`,
        "->",
        path.relative(process.cwd(), result.pdfPath),
        "| appId:",
        result.appId
      );
    } else {
      skipped++;
      console.log("Skip:", name, "—", result.reason, result.company || "");
    }
  }

  console.log(
    `Done. ok=${ok} skipped=${skipped} auto=${bucketCounts.auto} manually=${bucketCounts.manually}`
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
