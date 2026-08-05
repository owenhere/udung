import { ObjectId } from "mongodb";

// Profile
export interface ProfileInfo {
  name: string;
  title: string;
  location: string;
  email: string;
  phone: string;
  linkedin: string;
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

// User
export interface UserDoc {
  _id?: ObjectId;
  email: string;
  password: string;
  accessibleProfiles: ObjectId[];
  accessibleTemplates: ObjectId[];
  banned: boolean;
  isAdmin: boolean;
  createdAt: Date;
  updatedAt: Date;
}

// Application status
export type ApplicationStatus =
  | "applied"
  | "not_applied"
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
