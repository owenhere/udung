/**
 * Migration script to add _profileStatus to existing JSON files
 * 
 * Run with: npx tsx scripts/migrate-profile-status.ts
 */

import { promises as fs } from "fs";
import path from "path";

const STORAGE_DIR = process.env.EXTENSION_STORAGE_DIR || "data/job-json";

function getStorageDir(): string {
  return path.isAbsolute(STORAGE_DIR)
    ? STORAGE_DIR
    : path.join(process.cwd(), STORAGE_DIR);
}

function hasCompleteProfile(record: Record<string, unknown>): boolean {
  const profile = (record.profile ?? {}) as Record<string, unknown>;
  
  if (Object.keys(profile).length === 0) return false;
  
  const profileInfo = (profile.info ?? {}) as Record<string, unknown>;
  const titleInInfo = typeof profileInfo.title === "string" ? profileInfo.title.trim() : "";
  const titleInProfile = typeof profile.title === "string" ? profile.title.trim() : "";
  const hasTitle = !!(titleInInfo || titleInProfile);
  
  const exp = profile.exp;
  const summary = typeof profile.summary === "string" ? profile.summary.trim() : "";
  const hasExp = Array.isArray(exp) && exp.length > 0;
  const hasSummary = !!summary;
  
  return hasTitle && (hasExp || hasSummary);
}

async function migrateFiles() {
  const storageDir = getStorageDir();
  
  try {
    const entries = await fs.readdir(storageDir, { withFileTypes: true });
    const jsonFiles = entries.filter(e => e.isFile() && e.name.endsWith(".json"));
    
    console.log(`Found ${jsonFiles.length} JSON files in ${storageDir}`);
    
    let updated = 0;
    let skipped = 0;
    let errors = 0;
    
    for (const entry of jsonFiles) {
      const filePath = path.join(storageDir, entry.name);
      
      try {
        const raw = await fs.readFile(filePath, "utf8");
        const data = JSON.parse(raw) as Record<string, unknown>;
        
        // Skip if already has _profileStatus
        if (data._profileStatus) {
          console.log(`  ✓ ${entry.name} - already has status: ${data._profileStatus}`);
          skipped++;
          continue;
        }
        
        let newStatus = "";
        
        // Determine status based on current state
        if (data._updatedForJD) {
          newStatus = "updated";
        } else if (hasCompleteProfile(data)) {
          newStatus = "generated";
        } else {
          newStatus = "pending_generation";
        }
        
        // Update the file
        data._profileStatus = newStatus;
        await fs.writeFile(filePath, JSON.stringify(data, null, 2), "utf8");
        
        console.log(`  ✓ ${entry.name} - set status to: ${newStatus}`);
        updated++;
        
      } catch (err) {
        console.error(`  ✗ ${entry.name} - error:`, err instanceof Error ? err.message : err);
        errors++;
      }
    }
    
    console.log(`\n=== Migration Summary ===`);
    console.log(`Total files: ${jsonFiles.length}`);
    console.log(`Updated: ${updated}`);
    console.log(`Skipped (already had status): ${skipped}`);
    console.log(`Errors: ${errors}`);
    
  } catch (err) {
    console.error("Failed to read directory:", err);
    process.exit(1);
  }
}

migrateFiles().catch(err => {
  console.error("Migration failed:", err);
  process.exit(1);
});
