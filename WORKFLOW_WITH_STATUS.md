# Complete Workflow with Profile Status

## Status Lifecycle

```
New JSON File
    ↓
_profileStatus: "pending_generation"  ← Set when first saved
    ↓
[Start auto] button → Generate profile sections
    ↓
_profileStatus: "generated"  ← Set after generation complete
    ↓
[Start auto update] button → Tailor profile to JD
    ↓
_profileStatus: "updated"  ← Set after JD optimization complete
_updatedForJD: true
```

## Detailed Flow

### 1️⃣ Save New Job

**User Action:** Click "Store to app" in extension

**What Happens:**
- JSON file created in `data/job-json/`
- Status set to `"pending_generation"`
- Profile copied from database (if profileId provided)

**File Structure:**
```json
{
  "company": "Company Name",
  "title": "Job Title",
  "jd": "Job description...",
  "link": "https://...",
  "_profileStatus": "pending_generation",  ← Needs generation
  "_storedAt": "2026-04-23T10:00:00.000Z",
  "profile": {
    // Basic profile from database
  }
}
```

### 2️⃣ Generate Profile (Start auto)

**User Action:** Click "Start auto" button

**What Happens:**
- Fetches all files with `_profileStatus: "pending_generation"`
- For each file:
  1. Sends JSON to ChatGPT
  2. ChatGPT generates optimized experience, skills, summary
  3. Updates JSON with generated content
  4. Sets `_profileStatus: "generated"`

**After Generation:**
```json
{
  "company": "Company Name",
  "title": "Job Title",
  "jd": "Job description...",
  "_profileStatus": "generated",  ← Ready for JD updates
  "_updatedAt": "2026-04-23T10:15:00.000Z",
  "profile": {
    "summary": "Generated summary...",
    "exp": [...],  // Generated experiences
    "skills": {...}  // Generated skills
  }
}
```

### 3️⃣ Tailor to JD (Start auto update)

**User Action:** Click "Start auto update" button

**What Happens:**
- Fetches all files with `_profileStatus: "generated"`
- For each file:
  1. Sends complete profile + JD to ChatGPT
  2. ChatGPT analyzes and returns suggested updates
  3. Matches original content and applies updates
  4. Sets `_profileStatus: "updated"` and `_updatedForJD: true`

**After JD Updates:**
```json
{
  "company": "Company Name",
  "title": "Job Title",
  "jd": "Job description...",
  "_profileStatus": "updated",  ← Completed!
  "_updatedForJD": true,
  "_updatedAt": "2026-04-23T10:30:00.000Z",
  "profile": {
    "summary": "Updated summary with JD keywords...",
    "exp": [...],  // Experiences tailored to JD
    "skills": {...}  // Skills reordered for relevance
  }
}
```

## Button Behavior

### "Start auto" Button
- ✅ Processes: `_profileStatus: "pending_generation"`
- ❌ Ignores: `"generated"` and `"updated"`
- Purpose: Generate profile sections from scratch

### "Start auto update" Button  
- ❌ Ignores: `"pending_generation"` (not ready)
- ✅ Processes: `_profileStatus: "generated"`
- ❌ Ignores: `"updated"` (already done)
- Purpose: Tailor existing profile to specific JD

## Migration for Existing Files

If you have existing JSON files without `_profileStatus`:

```bash
# Run migration script
npx tsx scripts/migrate-profile-status.ts
```

This analyzes each file and sets appropriate status:
- Complete profiles → `"generated"` (ready for JD updates)
- Empty/incomplete profiles → `"pending_generation"` (needs generation)
- Already updated profiles → `"updated"` (completed)

## Quick Reference

| Status | Meaning | Picked up by |
|--------|---------|--------------|
| `"pending_generation"` | New, needs profile generation | "Start auto" |
| `"generated"` | Has profile, needs JD tailoring | "Start auto update" |
| `"updated"` | Fully processed | Neither (completed) |

## Benefits

✅ **Clear tracking** - Always know what stage each file is at  
✅ **Reliable automation** - Status-based filtering works regardless of content  
✅ **No confusion** - Each button has a specific purpose  
✅ **Idempotent** - Already processed files won't be picked up again
