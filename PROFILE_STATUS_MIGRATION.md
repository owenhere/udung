# Profile Status Migration Guide

## What Changed

The system now uses an explicit `_profileStatus` field to track the lifecycle of each JSON file:

### Status Values

1. **`"pending_generation"`** - New JSON file, profile needs to be generated
   - Set when first saved via extension
   - Picked up by "Start auto" button

2. **`"generated"`** - Profile has been generated but not yet tailored to JD
   - Set when "Start auto" completes generation
   - Picked up by "Start auto update" button

3. **`"updated"`** - Profile has been tailored to the specific JD
   - Set when "Start auto update" completes
   - Won't be picked up by either automation

## Why This Change?

**Old logic:**
- "Start auto" checked if profile title was empty ❌ Breaks when profile already has a title
- "Start auto update" checked if profile was complete ❌ Not reliable

**New logic:**
- Uses explicit status tracking ✅ Clear and reliable
- Works regardless of profile content ✅ More robust

## Migration Required

If you have existing JSON files, they won't have `_profileStatus` and won't be picked up by the automation.

### Option 1: Run Migration Script (Recommended)

```bash
npx tsx scripts/migrate-profile-status.ts
```

This will:
- Scan all JSON files in `data/job-json`
- Analyze each file and set appropriate status:
  - Files with complete profiles → `"generated"`
  - Files with empty profiles → `"pending_generation"`
  - Files already updated → `"updated"`

### Option 2: Manual Update

Edit each JSON file and add `_profileStatus`:

```json
{
  "company": "Company Name",
  "title": "Job Title",
  "jd": "...",
  "_profileStatus": "generated",  // ← Add this line
  "profile": {
    // ... your profile data
  }
}
```

Choose status based on current state:
- Has full profile but needs JD updates → `"generated"`
- Empty profile needs generation → `"pending_generation"`  
- Already tailored to JD → `"updated"`

## After Migration

Your automations will work properly:
- **"Start auto"** → Processes files with `_profileStatus: "pending_generation"`
- **"Start auto update"** → Processes files with `_profileStatus: "generated"`

## For New Files

All new files saved through the extension will automatically get `_profileStatus: "pending_generation"`, so no manual work needed! ✅
