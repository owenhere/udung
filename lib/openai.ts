import OpenAI from "openai";
import type { ProfileData, ResumeData, AssociatedJob } from "@/types";
import { normalizeEmail, normalizeLinkedInUrl } from "@/lib/linkedin-url";

function getOpenAI(): OpenAI {
  const key = process.env.OPENAI_API_KEY;
  if (!key) {
    throw new Error('Invalid/Missing environment variable: "OPENAI_API_KEY"');
  }
  return new OpenAI({ apiKey: key });
}

const MODEL = "gpt-4o-mini";

export async function generateResumeContent(
  profile: ProfileData,
  job: AssociatedJob,
  systemPrompt: string
): Promise<{
  resume: ResumeData;
  coverLetter: string;
  interestStatement: string;
  fullPrompt: string;
  rawResponse: string;
}> {
  const userContent = `
Profile data:
${JSON.stringify(profile, null, 2)}

Job:
- Company: ${job.company}
- About company: ${job.aboutCompany}
- Title: ${job.title}
- Description: ${job.description}
- Link: ${job.link}
`;

  const fullPrompt = `[System]\n${systemPrompt}\n\n[User]\n${userContent}`;

  const openai = getOpenAI();
  const response = await openai.chat.completions.create({
    model: MODEL,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userContent },
    ],
    response_format: { type: "json_object" },
    temperature: 0.7,
  });

  const raw = response.choices[0]?.message?.content;
  if (!raw) throw new Error("No content from OpenAI");
  const parsed = JSON.parse(raw) as {
    resume: ResumeData;
    coverLetter: string;
    interestStatement: string;
  };
  const resume = parsed.resume;
  if (resume?.info) {
    resume.info = {
      ...resume.info,
      email: normalizeEmail(resume.info.email),
      linkedin: normalizeLinkedInUrl(resume.info.linkedin),
    };
  }
  return {
    resume,
    coverLetter: parsed.coverLetter ?? "",
    interestStatement: parsed.interestStatement ?? "",
    fullPrompt,
    rawResponse: raw,
  };
}

const CANDIDATE_QA_SYSTEM = `You are answering interview or application questions as the candidate, based only on the provided resume and job context. Be concise, professional, and truthful. Do not invent information not present in the resume. If the resume does not contain enough to answer something, say so briefly. The user may send a single question or a batch of questions; answer all of them in one reply, keeping the same order and structure (e.g. number or separate paragraphs) so it is clear which answer goes with which question.`;

export async function answerCandidateQuestions(
  resume: ResumeData,
  job: AssociatedJob,
  prompt: string
): Promise<string> {
  const trimmed = (prompt || "").trim();
  if (!trimmed) return "";
  const userContent = `
Resume (candidate's profile):
${JSON.stringify(resume, null, 2)}

Job context:
- Company: ${job.company}
- Title: ${job.title}
- Description: ${job.description}

Questions or prompt from the user (answer as the candidate):
${trimmed}
`;

  const openai = getOpenAI();
  const response = await openai.chat.completions.create({
    model: MODEL,
    messages: [
      { role: "system", content: CANDIDATE_QA_SYSTEM },
      { role: "user", content: userContent },
    ],
    temperature: 0.5,
  });

  const raw = response.choices[0]?.message?.content;
  return raw?.trim() ?? "";
}
