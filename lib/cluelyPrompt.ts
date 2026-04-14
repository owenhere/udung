import parts from "./cluely-prompt-parts.json";
import type { ResumeData } from "@/types";
import { resumeDataToPlainText } from "./resumePlainText";

/**
 * Full Cluely-style user prompt: master instructions (through job description
 * header), this job’s description, resume section header, then plain-text resume.
 * Template text is synced from data/cluely.md (lines 1–119 and 162–164).
 */
export function buildCluelyApplicationPrompt(jobDescription: string, resume: ResumeData): string {
  const jd = (jobDescription ?? "").trim();
  const body = resumeDataToPlainText(resume);
  return `${parts.prefix}\n${jd}\n${parts.resumeHdr}\n${body}`;
}
