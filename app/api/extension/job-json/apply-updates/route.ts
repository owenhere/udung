import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import {
  ensureExtensionStorageDirExists,
  listTopLevelJsonFiles,
  normalizeExperienceEntry,
  normalizeProfileExperienceFields,
  parseJsonObjectFromModelText,
  dumpInvalidModelJson,
  stableStringify,
} from "@/lib/extension-job-json";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";

type UpdateBody = {
  json?: string;
  data?: Record<string, unknown>;
  updates?: string;
  /** Prefer direct file match when the worker already knows the job-json filename. */
  filename?: string;
  file?: string;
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

function normalizeString(str: string): string {
  return str.trim().toLowerCase().replace(/\s+/g, " ");
}

function extractDescriptionText(value: unknown): string {
  if (typeof value === "string") {
    return value.trim();
  }

  if (Array.isArray(value)) {
    const lines = value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    return lines.join(" ").trim();
  }

  return "";
}

function findAndUpdateExperience(
  experienceArray: unknown[],
  updateItem: Record<string, unknown>
): unknown[] {
  if (!isObject(updateItem.original) || !isObject(updateItem.updated)) {
    return experienceArray;
  }

  const originalContent = updateItem.original;
  const updatedContent = updateItem.updated;
  const originalDescription = extractDescriptionText(originalContent.description ?? originalContent.descriptionLines);
  const updatedDescription = extractDescriptionText(updatedContent.description ?? updatedContent.descriptionLines);

  const replaceDescriptionLines = (expItem: Record<string, unknown>, nextDescription: string): Record<string, unknown> => {
    const currentLines = Array.isArray(expItem.descriptionLines)
      ? expItem.descriptionLines.filter((line): line is string => typeof line === "string")
      : Array.isArray(expItem.description)
      ? expItem.description.filter((line): line is string => typeof line === "string")
      : typeof expItem.description === "string"
      ? [expItem.description]
      : [];

    if (currentLines.length === 0) {
      return normalizeExperienceEntry({ ...expItem, descriptionLines: [nextDescription] });
    }

    return normalizeExperienceEntry({
      ...expItem,
      descriptionLines: [nextDescription, ...currentLines.slice(1)],
    });
  };

  return experienceArray.map((expItem) => {
    if (!isObject(expItem)) return expItem;

    const expDescription = expItem.description;
    const expDescriptionLines = expItem.descriptionLines;

    if (typeof expDescription === "string" && originalDescription) {
      if (normalizeString(expDescription) === normalizeString(originalDescription)) {
        const { description: _removed, ...restUpdated } = updatedContent;
        const nextItem = { ...expItem, ...restUpdated };
        if (updatedDescription) {
          return replaceDescriptionLines(nextItem, updatedDescription);
        }
        if (Array.isArray(updatedContent.descriptionLines)) {
          return normalizeExperienceEntry({
            ...nextItem,
            descriptionLines: updatedContent.descriptionLines,
          });
        }
        return normalizeExperienceEntry(nextItem);
      }
    }

    if (Array.isArray(expDescriptionLines) && originalDescription) {
      const matchIndex = expDescriptionLines.findIndex(
        (line) => typeof line === "string" && normalizeString(line) === normalizeString(originalDescription)
      );
      
      if (matchIndex >= 0 && (updatedDescription || Array.isArray(updatedContent.descriptionLines))) {
        const newDescriptionLines = [...expDescriptionLines];
        newDescriptionLines[matchIndex] = updatedDescription || extractDescriptionText(updatedContent.descriptionLines);
        return normalizeExperienceEntry({
          ...expItem,
          descriptionLines: newDescriptionLines,
        });
      }
    }

    if (Array.isArray(expDescription) && originalDescription) {
      const matchIndex = expDescription.findIndex(
        (desc) => typeof desc === "string" && normalizeString(desc) === normalizeString(originalDescription)
      );
      
      if (matchIndex >= 0 && (updatedDescription || Array.isArray(updatedContent.descriptionLines))) {
        const currentLines = expDescription.filter((desc): desc is string => typeof desc === "string");
        currentLines[matchIndex] = updatedDescription || extractDescriptionText(updatedContent.descriptionLines);
        return normalizeExperienceEntry({
          ...expItem,
          descriptionLines: currentLines,
        });
      }
    }

    return normalizeExperienceEntry(expItem);
  });
}

function applyInfoTitleUpdate(
  originalProfile: Record<string, unknown>,
  updates: Record<string, unknown>
): Record<string, unknown> {
  const result = { ...originalProfile };
  const info = isObject(result.info) ? { ...result.info } : {};

  const infoPatch = isObject(updates.info) ? updates.info : null;
  const updatedTitle = readString(
    infoPatch && isObject(infoPatch.updated) ? infoPatch.updated.title : undefined
  );

  if (updatedTitle) {
    info.title = updatedTitle;
    result.info = info;
    result.title = updatedTitle;
  }

  return result;
}

function asStringArray(value: unknown): string[] {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function mergeUniqueStrings(base: string[], incoming: string[]): string[] {
  const seen = new Set(base.map((item) => normalizeString(item)));
  const result = [...base];
  for (const item of incoming) {
    const key = normalizeString(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

function findExperienceIndexByTarget(
  experienceArray: unknown[],
  target: Record<string, unknown>
): number {
  const targetTitle = readString(target.title).toLowerCase();
  const targetCompany = readString(target.company).toLowerCase();

  let bestIndex = -1;
  let bestScore = -1;

  experienceArray.forEach((expItem, index) => {
    if (!isObject(expItem)) return;

    const expTitle = readString(expItem.title).toLowerCase();
    const expCompany = readString(expItem.company).toLowerCase();

    let score = 0;
    if (targetTitle && expTitle && targetTitle === expTitle) score += 2;
    if (targetCompany && expCompany && targetCompany === expCompany) score += 2;
    if (targetTitle && expTitle && expTitle.includes(targetTitle)) score += 1;
    if (targetCompany && expCompany && expCompany.includes(targetCompany)) score += 1;

    if (score > bestScore) {
      bestScore = score;
      bestIndex = index;
    }
  });

  if (bestScore <= 0) {
    return experienceArray.length > 0 ? 0 : -1;
  }
  return bestIndex;
}

function insertUniqueLinesInMiddle(
  currentLines: string[],
  incomingLines: string[],
  insertAfterIndex?: number
): string[] {
  const seen = new Set(currentLines.map((line) => normalizeString(line)));
  const toInsert = incomingLines.filter((line) => {
    const key = normalizeString(line);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (toInsert.length === 0) return currentLines;
  if (currentLines.length === 0) return toInsert;

  let insertAt = Math.max(1, Math.floor(currentLines.length / 2));
  if (typeof insertAfterIndex === "number" && Number.isFinite(insertAfterIndex)) {
    insertAt = Math.min(Math.max(0, Math.floor(insertAfterIndex)), currentLines.length);
  }

  return [
    ...currentLines.slice(0, insertAt),
    ...toInsert,
    ...currentLines.slice(insertAt),
  ];
}

function appendExperienceBullets(
  currentExperience: unknown,
  additions: unknown
): unknown[] {
  const experienceArray = Array.isArray(currentExperience) ? [...currentExperience] : [];
  if (!Array.isArray(additions) || additions.length === 0) return experienceArray;

  const linesByTargetIndex = new Map<number, { lines: string[]; insertAfterIndex?: number }>();

  for (const addItem of additions) {
    if (!isObject(addItem)) continue;

    const target = isObject(addItem.target) ? addItem.target : addItem;
    const lines = mergeUniqueStrings(
      [],
      asStringArray(addItem.descriptionLines).concat(asStringArray(addItem.description))
    );
    if (lines.length === 0) continue;

    const targetIndex = findExperienceIndexByTarget(experienceArray, target);
    if (targetIndex < 0) continue;

    const insertAfterIndex =
      typeof addItem.insertAfterIndex === "number" && Number.isFinite(addItem.insertAfterIndex)
        ? Math.floor(addItem.insertAfterIndex)
        : undefined;

    const existing = linesByTargetIndex.get(targetIndex);
    linesByTargetIndex.set(targetIndex, {
      lines: mergeUniqueStrings(existing?.lines ?? [], lines),
      insertAfterIndex: insertAfterIndex ?? existing?.insertAfterIndex,
    });
  }

  for (const [targetIndex, { lines, insertAfterIndex }] of linesByTargetIndex) {
    const targetExp = experienceArray[targetIndex];
    if (!isObject(targetExp)) continue;

    const currentLines = Array.isArray(targetExp.descriptionLines)
      ? targetExp.descriptionLines.filter((line): line is string => typeof line === "string")
      : Array.isArray(targetExp.description)
      ? targetExp.description.filter((line): line is string => typeof line === "string")
      : typeof targetExp.description === "string"
      ? [targetExp.description]
      : [];

    const merged = insertUniqueLinesInMiddle(currentLines, lines, insertAfterIndex);
    experienceArray[targetIndex] = normalizeExperienceEntry({
      ...targetExp,
      descriptionLines: merged,
    });
  }

  return experienceArray;
}

type SkillAddition = {
  category: string;
  skills: string[];
};

function parseSkillAdditions(additions: unknown): SkillAddition[] {
  const result: SkillAddition[] = [];

  const pushEntry = (categoryRaw: unknown, skillsRaw: unknown) => {
    const category = readString(categoryRaw);
    const skills = mergeUniqueStrings([], asStringArray(skillsRaw));
    if (!category || skills.length === 0) return;
    result.push({ category, skills });
  };

  if (Array.isArray(additions)) {
    for (const item of additions) {
      if (!isObject(item)) continue;
      pushEntry(item.category, item.skills);
    }
    return result;
  }

  if (isObject(additions)) {
    if ("category" in additions && "skills" in additions) {
      pushEntry(additions.category, additions.skills);
      return result;
    }

    for (const [key, value] of Object.entries(additions)) {
      pushEntry(key, value);
    }
  }

  return result;
}

function appendSkillsByCategory(currentSkills: unknown, additions: unknown): unknown {
  const additionsList = parseSkillAdditions(additions);
  if (additionsList.length === 0) return currentSkills;

  if (Array.isArray(currentSkills)) {
    const result = [...currentSkills];

    for (const addition of additionsList) {
      const targetCategory = normalizeString(addition.category);
      const foundIndex = result.findIndex((item) => {
        if (!isObject(item)) return false;
        return normalizeString(readString(item.category)) === targetCategory;
      });

      if (foundIndex >= 0) {
        const categoryItem = result[foundIndex];
        if (!isObject(categoryItem)) continue;
        const existingSkills = Array.isArray(categoryItem.skills)
          ? categoryItem.skills.filter((s): s is string => typeof s === "string")
          : [];
        result[foundIndex] = {
          ...categoryItem,
          skills: mergeUniqueStrings(existingSkills, addition.skills),
        };
      } else {
        result.push({ category: addition.category, skills: addition.skills });
      }
    }

    return result;
  }

  if (isObject(currentSkills)) {
    const result = { ...currentSkills } as Record<string, unknown>;

    for (const addition of additionsList) {
      const targetCategory = normalizeString(addition.category);
      const matchedKey = Object.keys(result).find(
        (key) => normalizeString(key) === targetCategory
      );
      const keyToUse = matchedKey ?? addition.category;
      const existingSkills = Array.isArray(result[keyToUse])
        ? (result[keyToUse] as unknown[]).filter((s): s is string => typeof s === "string")
        : [];
      result[keyToUse] = mergeUniqueStrings(existingSkills, addition.skills);
    }

    return result;
  }

  return additionsList.map((addition) => ({
    category: addition.category,
    skills: addition.skills,
  }));
}

function applyUpdatesToProfile(
  originalProfile: Record<string, unknown>,
  updates: Record<string, unknown>
): Record<string, unknown> {
  const result = { ...originalProfile };

  for (const [key, value] of Object.entries(updates)) {
    if (value === null || value === undefined) {
      continue;
    }

    // Map "exp" to "experience" field
    const targetKey = key === "exp" ? "experience" : key;

    // Additive experience support
    if (key === "exp_add" || key === "experience_add" || key === "exps_add") {
      result.experience = appendExperienceBullets(result.experience, value);
      continue;
    }

    // Additive skills support
    if (key === "skills_add") {
      result.skills = appendSkillsByCategory(result.skills, value);
      continue;
    }

    // Handle experience/exp updates specially
    if ((key === "exp" || key === "experience") && Array.isArray(value)) {
      const experienceArray = Array.isArray(result.experience) ? result.experience : [];
      let updatedExperience = [...experienceArray];

      for (const updateItem of value) {
        if (isObject(updateItem)) {
          updatedExperience = findAndUpdateExperience(updatedExperience, updateItem);
        }
      }

      result.experience = updatedExperience;
      continue;
    }

    // Handle summary updates with original/updated pattern
    if (key === "summary" && isObject(value) && "original" in value && "updated" in value) {
      const currentSummary = typeof result.summary === "string" ? result.summary : "";
      const originalSummary = typeof value.original === "string" ? value.original : "";
      const updatedSummary = typeof value.updated === "string" ? value.updated : "";

      if (normalizeString(currentSummary) === normalizeString(originalSummary)) {
        result.summary = updatedSummary;
      }
      continue;
    }

    // Handle skills updates with original/updated pattern
    if (key === "skills" && isObject(value)) {
      const currentSkills = result.skills;
      
      if (Array.isArray(currentSkills) && isObject(value.technical)) {
        // Skills is array of {category, skills} objects
        // Find and update the matching category's skills array
        const techValue = value.technical;
        if (Array.isArray(techValue.original) && Array.isArray(techValue.updated)) {
          const updatedSkills = currentSkills.map((categoryItem) => {
            if (!isObject(categoryItem) || !Array.isArray(categoryItem.skills)) {
              return categoryItem;
            }
            
            // Check if this category's skills match the original
            const categorySkills = categoryItem.skills;
            const originalSkills = techValue.original as unknown[];
            
            // Normalize and compare skill arrays
            const normalizedCategory = categorySkills
              .map(s => typeof s === "string" ? normalizeString(s) : "")
              .sort()
              .join("|");
            const normalizedOriginal = originalSkills
              .map((s: unknown) => typeof s === "string" ? normalizeString(s) : "")
              .sort()
              .join("|");
            
            if (normalizedCategory === normalizedOriginal) {
              // Match found - update skills but keep category
              return {
                ...categoryItem,
                skills: techValue.updated,
              };
            }
            
            return categoryItem;
          });
          
          result.skills = updatedSkills;
        }
      } else if (isObject(currentSkills) && isObject(value.technical)) {
        // Handle skills as object with technical/soft keys
        const updatedSkills = { ...currentSkills };
        const techValue = value.technical;
        
        if (Array.isArray(techValue.updated)) {
          updatedSkills.technical = techValue.updated;
        }
        
        result.skills = updatedSkills;
      }
      continue;
    }

    // Handle nested objects
    if (isObject(value) && isObject(result[targetKey])) {
      result[targetKey] = applyUpdatesToProfile(result[targetKey] as Record<string, unknown>, value);
    }
    // Direct replacement for other fields
    else {
      result[targetKey] = value;
    }
  }

  return result;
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
    const rawUpdates = readString(body.updates);
    const incomingFilename = readString(body.filename) || readString(body.file);
    
    if (!rawUpdates) {
      return NextResponse.json({ success: false, error: "updates is required" }, { status: 400 });
    }

    const updatesData = parseJsonObjectFromModelText(rawUpdates);
    if (!updatesData) {
      const dump = await dumpInvalidModelJson({
        raw: rawUpdates,
        kind: "updates",
        filename: incomingFilename,
      });
      return NextResponse.json(
        {
          success: false,
          error: `updates is not valid JSON — dumped to ${dump.relativePath} (${dump.chars} chars)`,
          dumpedTo: dump.relativePath,
          chars: dump.chars,
        },
        { status: 400 }
      );
    }

    // Reject accidental scrape of the pasted job payload as "updates"
    if (
      typeof updatesData.jd === "string" &&
      isObject(updatesData.profile) &&
      (typeof updatesData.company === "string" || typeof updatesData.title === "string")
    ) {
      return NextResponse.json(
        {
          success: false,
          error:
            "updates looks like the job input JSON, not an update patch (scraped wrong ChatGPT message)",
        },
        { status: 400 }
      );
    }

    const storageDir = await ensureExtensionStorageDirExists();
    let bestPath = "";
    let bestData: Record<string, unknown> | null = null;
    let bestScore = -1;

    const basename = incomingFilename ? path.basename(incomingFilename) : "";
    if (basename && basename.endsWith(".json")) {
      const directPath = path.join(storageDir, basename);
      try {
        const raw = await fs.readFile(directPath, "utf8");
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        bestPath = directPath;
        bestData = parsed;
        bestScore = 1000;
      } catch {
        // fall through to fuzzy match
      }
    }

    if (bestScore <= 0) {
      const files = await listTopLevelJsonFiles(storageDir);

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
    }

    if (!bestPath || !bestData || bestScore <= 0) {
      return NextResponse.json(
        { success: false, error: "Cannot match job json file for update" },
        { status: 404 }
      );
    }

    // Get the original profile
    const originalProfile = isObject(bestData.profile) ? bestData.profile : {};

    // Apply updates to the profile
    const updatedProfile = applyUpdatesToProfile(originalProfile, updatesData);
    const updatedProfileWithTitle = applyInfoTitleUpdate(updatedProfile, updatesData);
    
    // Normalize the final profile structure
    const normalizedProfile = normalizeProfileExperienceFields(updatedProfileWithTitle);

    const updated = {
      ...bestData,
      profile: normalizedProfile,
      _profileStatus: "generated",
      _updatedForJD: true,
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
        error: error instanceof Error ? error.message : "Apply updates failed",
      },
      { status: 500 }
    );
  }
}
