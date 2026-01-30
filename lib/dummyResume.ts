import type { ResumeTemplateData } from "@/types";

export const DUMMY_RESUME: ResumeTemplateData = {
  info: {
    name: "Jane Doe",
    title: "Software Engineer",
    location: "San Francisco, CA",
    email: "jane@example.com",
    phone: "(555) 123-4567",
    linkedin: "https://linkedin.com/in/janedoe",
  },
  summary: "Experienced software engineer with 5+ years building web applications.",
  skills: [
    { category: "Languages", skills: ["JavaScript", "TypeScript", "Python"] },
    { category: "Frameworks", skills: ["React", "Next.js", "Node.js"] },
  ],
  education: [
    {
      degree: "B.S. Computer Science",
      school: "University of Example",
      startDate: "2015",
      endDate: "2019",
      summary: "Graduated with honors.",
    },
  ],
  experience: [
    {
      title: "Senior Software Engineer",
      company: "Tech Corp",
      location: "San Francisco, CA",
      startDate: "2020",
      endDate: "Present",
      description: "Led frontend team. Built scalable web apps.",
    },
  ],
  certifications: [
    {
      name: "AWS Certified Developer",
      issuer: "Amazon",
      date: "2022",
      summary: "Associate level.",
    },
  ],
};
