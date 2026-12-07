import type { ProfileData, ProfileInfo, ResumeData } from "@/types";

/** Identity fields shown on the profile form (phone is optional). */
export const PROFILE_IDENTITY_KEYS = [
  "dob",
  "phone",
  "email",
  "address",
  "ssnLast4",
  "zipcode",
] as const;

/** Required for profile save / interview scheduling — phone is optional. */
export const PROFILE_IDENTITY_REQUIRED_KEYS = [
  "dob",
  "email",
  "address",
  "ssnLast4",
  "zipcode",
] as const;

export type ProfileIdentityKey = (typeof PROFILE_IDENTITY_KEYS)[number];
export type ProfileIdentityRequiredKey = (typeof PROFILE_IDENTITY_REQUIRED_KEYS)[number];

export const PROFILE_IDENTITY_LABELS: Record<ProfileIdentityKey, string> = {
  dob: "Date of birth",
  phone: "Phone number",
  email: "Email",
  address: "Address",
  ssnLast4: "SSN (last 4)",
  zipcode: "Zipcode",
};

export function readIdentityValue(
  info: Partial<ProfileInfo> | null | undefined,
  key: ProfileIdentityKey
): string {
  if (!info) return "";
  const v = info[key];
  return typeof v === "string" ? v.trim() : "";
}

export function missingIdentityFields(
  info: Partial<ProfileInfo> | null | undefined
): ProfileIdentityRequiredKey[] {
  return PROFILE_IDENTITY_REQUIRED_KEYS.filter((k) => !readIdentityValue(info, k));
}

export function identityComplete(info: Partial<ProfileInfo> | null | undefined): boolean {
  return missingIdentityFields(info).length === 0;
}

export function normalizeSsnLast4(value: string): string {
  return value.replace(/\D/g, "").slice(0, 4);
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** Identity fields from profile or resume info, including common alias keys. */
export function pickIdentityFields(
  info: Partial<ProfileInfo> | Record<string, unknown> | null | undefined
): Partial<Pick<ProfileInfo, ProfileIdentityKey | "name" | "title" | "location" | "linkedin">> {
  if (!info || typeof info !== "object") return {};
  const rec = info as Record<string, unknown>;
  const ssn = str(rec.ssnLast4) || str(rec.ssnLast4) || str(rec.ssn);
  const zip = str(rec.zipcode) || str(rec.zipcode) || str(rec.zip);
  return {
    name: str(rec.name) || undefined,
    title: str(rec.title) || undefined,
    location: str(rec.location) || undefined,
    linkedin: str(rec.linkedin) || undefined,
    dob: str(rec.dob) || str(rec.dateOfBirth) || undefined,
    phone: str(rec.phone) || undefined,
    email: str(rec.email) || undefined,
    address: str(rec.address) || undefined,
    zipcode: zip || undefined,
    ssnLast4: (ssn.replace(/\D/g, "").slice(-4) || undefined) as string | undefined,
  };
}

/** Overlay profile identity onto a resume snapshot (application resumes often omit DOB/SSN). */
export function mergeResumeIdentity(
  resume: ResumeData | null | undefined,
  profileInfo: Partial<ProfileInfo> | Record<string, unknown> | null | undefined
): ResumeData | null {
  const fromProfile = pickIdentityFields(profileInfo);
  if (!resume) {
    if (!fromProfile.dob && !fromProfile.ssnLast4 && !fromProfile.address) return null;
    return {
      info: {
        name: fromProfile.name ?? "",
        title: fromProfile.title ?? "",
        location: fromProfile.location ?? "",
        email: fromProfile.email ?? "",
        phone: fromProfile.phone ?? "",
        linkedin: fromProfile.linkedin ?? "",
        dob: fromProfile.dob,
        address: fromProfile.address,
        zipcode: fromProfile.zipcode,
        ssnLast4: fromProfile.ssnLast4,
      },
      summary: "",
      skills: [],
      education: [],
      experience: [],
      certifications: [],
      projects: [],
    };
  }
  const fromResume = pickIdentityFields(resume.info);
  const info = {
    ...resume.info,
    dob: fromResume.dob || fromProfile.dob,
    phone: fromResume.phone || fromProfile.phone || resume.info?.phone,
    email: fromResume.email || fromProfile.email || resume.info?.email,
    address: fromResume.address || fromProfile.address,
    zipcode: fromResume.zipcode || fromProfile.zipcode,
    ssnLast4: fromResume.ssnLast4 || fromProfile.ssnLast4,
  };
  return { ...resume, info };
}

/** Build a ResumeData snapshot from a profile document. */
export function profileDataToResume(profile: ProfileData): ResumeData {
  return {
    info: {
      name: profile.info?.name ?? "",
      title: profile.info?.title ?? "",
      location: profile.info?.location ?? "",
      email: profile.info?.email ?? "",
      phone: profile.info?.phone ?? "",
      linkedin: profile.info?.linkedin ?? "",
      dob: profile.info?.dob,
      address: profile.info?.address,
      zipcode: profile.info?.zipcode,
      ssnLast4: profile.info?.ssnLast4,
    },
    summary: profile.summary ?? "",
    skills: profile.skills ?? [],
    education: profile.education ?? [],
    experience: profile.experience ?? [],
    certifications: profile.certifications ?? [],
    projects: [],
  };
}
