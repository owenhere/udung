import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { promises as fs } from "fs";
import {
  ensureExtensionStorageDirExists,
  listTopLevelJsonFiles,
  stableStringify,
  stripMarkdownCodeFences,
} from "@/lib/extension-job-json";

type UpdateBody = {
  json?: string;
  data?: Record<string, unknown>;
  updates?: string;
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

function normalizeProfile(profile: Record<string, unknown>): Record<string, unknown> {
  const normalized = { ...profile };
  
  // Convert exp to experience
  if (Array.isArray(normalized.exp)) {
    normalized.experience = normalized.exp;
    delete normalized.exp;
  }
  
  // Normalize experience entries: description → descriptionLines
  if (Array.isArray(normalized.experience)) {
    normalized.experience = normalized.experience.map((exp) => {
      if (!isObject(exp)) return exp;
      
      const normalizedExp = { ...exp };
      
      // Convert description to descriptionLines
      if (normalizedExp.description !== undefined && normalizedExp.descriptionLines === undefined) {
        const desc = normalizedExp.description;
        
        // If it's a string, convert to array
        if (typeof desc === "string") {
          normalizedExp.descriptionLines = [desc];
        }
        // If it's already an array, rename it
        else if (Array.isArray(desc)) {
          normalizedExp.descriptionLines = desc;
        }
        
        delete normalizedExp.description;
      }
      
      return normalizedExp;
    });
  }
  
  return normalized;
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

  return experienceArray.map((expItem) => {
    if (!isObject(expItem)) return expItem;

    // Get description from experience (could be 'description' or 'descriptionLines')
    const expDescription = expItem.description;
    const expDescriptionLines = expItem.descriptionLines;
    const origDescription = originalContent.description;

    // Case 1: Both are strings (simple description field)
    if (typeof expDescription === "string" && typeof origDescription === "string") {
      if (normalizeString(expDescription) === normalizeString(origDescription)) {
        return {
          ...expItem,
          ...updatedContent,
        };
      }
    }

    // Case 2: descriptionLines array - match by any line in the array
    if (Array.isArray(expDescriptionLines) && typeof origDescription === "string") {
      const matchIndex = expDescriptionLines.findIndex(
        (line) => typeof line === "string" && normalizeString(line) === normalizeString(origDescription)
      );
      
      if (matchIndex >= 0 && typeof updatedContent.description === "string") {
        // Update that specific line in descriptionLines
        const newDescriptionLines = [...expDescriptionLines];
        newDescriptionLines[matchIndex] = updatedContent.description;
        return {
          ...expItem,
          descriptionLines: newDescriptionLines,
        };
      }
    }

    // Case 3: description array (legacy format)
    if (Array.isArray(expDescription) && typeof origDescription === "string") {
      const matchIndex = expDescription.findIndex(
        (desc) => typeof desc === "string" && normalizeString(desc) === normalizeString(origDescription)
      );
      
      if (matchIndex >= 0 && typeof updatedContent.description === "string") {
        const newDescriptions = [...expDescription];
        newDescriptions[matchIndex] = updatedContent.description;
        return {
          ...expItem,
          description: newDescriptions,
        };
      }
    }

    return expItem;
  });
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

function appendExperienceBullets(
  currentExperience: unknown,
  additions: unknown
): unknown[] {
  const experienceArray = Array.isArray(currentExperience) ? [...currentExperience] : [];
  if (!Array.isArray(additions) || additions.length === 0) return experienceArray;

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

    const targetExp = experienceArray[targetIndex];
    if (!isObject(targetExp)) continue;

    const currentLines = Array.isArray(targetExp.descriptionLines)
      ? targetExp.descriptionLines.filter((line): line is string => typeof line === "string")
      : Array.isArray(targetExp.description)
      ? targetExp.description.filter((line): line is string => typeof line === "string")
      : typeof targetExp.description === "string"
      ? [targetExp.description]
      : [];

    const merged = mergeUniqueStrings(currentLines, lines);
    experienceArray[targetIndex] = {
      ...targetExp,
      descriptionLines: merged,
    };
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
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const body = (await request.json()) as UpdateBody;
    const incomingJson = readString(body.json);
    const incomingData = isObject(body.data) ? body.data : null;
    const rawUpdates = readString(body.updates);
    
    if (!rawUpdates) {
      return NextResponse.json({ success: false, error: "updates is required" }, { status: 400 });
    }

    const cleaned = stripMarkdownCodeFences(rawUpdates);
    let updatesData: unknown;
    try {
      updatesData = JSON.parse(cleaned);
    } catch {
      return NextResponse.json({ success: false, error: "updates is not valid JSON" }, { status: 400 });
    }
    
    if (!isObject(updatesData)) {
      return NextResponse.json({ success: false, error: "updates JSON must be an object" }, { status: 400 });
    }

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

    // Get the original profile
    const originalProfile = isObject(bestData.profile) ? bestData.profile : {};
    
    // Apply updates to the profile
    const updatedProfile = applyUpdatesToProfile(originalProfile, updatesData);
    
    // Normalize the final profile structure
    const normalizedProfile = normalizeProfile(updatedProfile);

    const updated = {
      ...bestData,
      profile: normalizedProfile,
      _profileStatus: "generated",
      _updatedForJD: true,
      _updatedAt: new Date().toISOString(),
      _updatedBy: session.user.email,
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
