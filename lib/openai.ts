import OpenAI from "openai";
import type { ProfileData, ResumeData, AssociatedJob } from "@/types";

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
): Promise<{ resume: ResumeData; coverLetter: string; interestStatement: string }> {
  const userContent = `
Profile (JSON-like):
- Name: ${profile.info.name}
- Title: ${profile.info.title}
- Location: ${profile.info.location}
- Email: ${profile.info.email}
- Phone: ${profile.info.phone}
- LinkedIn: ${profile.info.linkedin}
- Summary: ${profile.summary}
- Skills: ${JSON.stringify(profile.skills)}
- Education: ${JSON.stringify(profile.education)}
- Experience: ${JSON.stringify(profile.experience)}
- Certifications: ${JSON.stringify(profile.certifications)}

Job:
- Company: ${job.company}
- About company: ${job.aboutCompany}
- Title: ${job.title}
- Description: ${job.description}
- Link: ${job.link}
`;

  const openai = getOpenAI();
  const response = await openai.chat.completions.create({
    model: MODEL,
    messages: [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content: userContent + "\n\nGenerate a tailored resume (as JSON matching the ResumeData structure with info, summary, skills, education, experience, certifications), a cover letter (plain text), and an interest statement (plain text). Respond with valid JSON only: { \"resume\": ResumeData, \"coverLetter\": string, \"interestStatement\": string }",
      },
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
  return {
    resume: parsed.resume,
    coverLetter: parsed.coverLetter ?? "",
    interestStatement: parsed.interestStatement ?? "",
  };
}
