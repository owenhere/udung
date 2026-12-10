import { ObjectId } from "mongodb";

// Profile
export interface ProfileInfo {
  name: string;
  title: string;
  location: string;
  email: string;
  phone: string;
  linkedin: string;
  /** Date of birth (YYYY-MM-DD or free-form). Required for interview identity. */
  dob?: string;
  /** Street / full mailing address. */
  address?: string;
  zipcode?: string;
  /** Last 4 digits of SSN only — never store full SSN. */
  ssnLast4?: string;
}

export interface SkillCategory {
  category: string;
  skills: string[];
}

export interface EducationItem {
  degree: string;
  school: string;
  startDate: string;
  endDate: string;
  summary: string;
}

export interface ExperienceItem {
  title: string;
  company: string;
  location: string;
  startDate: string;
  endDate: string;
  descriptionLines: string[];
  /** @deprecated Kept for older templates; resume build keeps experience flat. */
  roles?: ExperienceRoleItem[];
}

/** One title/period under a grouped company experience entry (template data). */
export interface ExperienceRoleItem {
  title: string;
  startDate: string;
  endDate: string;
  location?: string;
  descriptionLines: string[];
  description?: string;
}

export interface CertificationItem {
  name: string;
  issuer: string;
  date: string;
  summary: string;
}

export interface ProfileData {
  info: ProfileInfo;
  summary: string;
  skills: SkillCategory[];
  education: EducationItem[];
  experience: ExperienceItem[];
  certifications: CertificationItem[];
}

export interface Profile {
  _id: ObjectId;
  profile: ProfileData;
  /** Target job roles for JobRight matching (multi-select). */
  roles: string[];
  /** When false, skip this profile during JobRight multi-save matching. */
  useForJobSave: boolean;
  /**
   * Extra instructions injected into ChatGPT bid/QA prompts for this profile.
   * Used automatically when auto-bidding jobs whose job JSON has this profileId.
   */
  bidPromptConditions?: string;
  /** Hex color for calendar event blocks. */
  calendarColor?: string;
  /** Default resume HTML template for PDF build/download for this profile. */
  templateId?: ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProfileRoleDoc {
  _id: ObjectId;
  name: string;
  sortOrder: number;
  createdAt: Date;
}

// Resume (used in applications - education has optional major)
export interface ResumeEducationItem extends EducationItem {
  major?: string;
}

export interface ProjectItem {
  name: string;
  descriptionLines: string[];
  technologies: string[];
  context: string;
}

export interface ResumeData {
  info: ProfileInfo;
  summary: string;
  skills: SkillCategory[];
  education: ResumeEducationItem[];
  experience: ExperienceItem[];
  certifications: CertificationItem[];
  projects: ProjectItem[];
}

// Prompt
export interface PromptDoc {
  _id?: ObjectId;
  name: string;
  prompt: string;
  createdAt: Date;
  updatedAt: Date;
  default?: boolean;
}

// Template
export interface TemplateDoc {
  _id?: ObjectId;
  name: string;
  template: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Portal roles — extend USER_ROLES to add new ones. */
export const USER_ROLES = ["admin", "caller", "bidder"] as const;
export type UserRole = (typeof USER_ROLES)[number];

// User
export interface UserDoc {
  _id?: ObjectId;
  email: string;
  /** Display / login-friendly name. Optional for legacy users. */
  username?: string;
  password: string;
  accessibleProfiles: ObjectId[];
  accessibleTemplates: ObjectId[];
  banned: boolean;
  /** Canonical portal role. Prefer this over isAdmin. */
  role: UserRole;
  /** Legacy flag kept in sync with role === "admin". */
  isAdmin: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export const INTERVIEW_STATUSES = ["waiting", "pass", "failed"] as const;
export type InterviewStatus = (typeof INTERVIEW_STATUSES)[number];

export interface InterviewDoc {
  _id?: ObjectId;
  title: string;
  /** Meeting notes: join link, meeting ID, passcode, etc. */
  details?: string;
  /** Caller debrief: short note on how the interview went. */
  feedback?: string;
  startsAt: Date;
  endsAt?: Date;
  timezone: string;
  /** True when startsAt/endsAt are real UTC instants (clock was saved in `timezone`). */
  absoluteTimes?: boolean;
  assigneeUserId: ObjectId;
  applicationId?: ObjectId;
  profileId?: ObjectId;
  jobLink?: string;
  jobTitle?: string;
  company?: string;
  jobDescription?: string;
  resumeSnapshot?: ResumeData | null;
  status: InterviewStatus;
  createdBy: ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

/** Caller busy block on the calendar (no reason text). */
export interface UnavailableBlockDoc {
  _id?: ObjectId;
  userId: ObjectId;
  startsAt: Date;
  endsAt: Date;
  timezone: string;
  absoluteTimes?: boolean;
  createdBy: ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

// Application status
export type ApplicationStatus =
  | "pending"
  | "applied"
  | "not_applied"
  | "coming"
  | "expired"
  | "not_exist"
  | "other"
  | "scheduled_interview"
  | "intro_interview"
  | "tech_interview"
  | "background_check"
  | "offer";

// Application
export interface AssociatedJob {
  company: string;
  aboutCompany: string;
  title: string;
  description: string;
  link: string;
}

export interface ApplicationDoc {
  _id: ObjectId;
  associatedProfile: ObjectId;
  associatedJob: AssociatedJob;
  resume: ResumeData;
  coverLetter: string;
  interestStatement: string;
  createdAt: Date;
  updatedAt: Date;
  status: ApplicationStatus;
  /** Final prompt sent to AI (system + user) when generating this application */
  generationPrompt?: string;
  /** Raw AI response (JSON string) when generating this application */
  generationResponse?: string;
}

// For Handlebars - flattened resume for template (optional sections)
export interface ResumeTemplateData {
  info: ProfileInfo;
  summary?: string;
  skills?: SkillCategory[];
  education?: ResumeEducationItem[];
  experience?: ExperienceItem[];
  certifications?: CertificationItem[];
  projects?: ProjectItem[];
}
