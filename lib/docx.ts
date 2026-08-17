"use client";

import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  HeadingLevel,
  AlignmentType,
} from "docx";
import type { ResumeData } from "@/types";
import { normalizeEmail, normalizeLinkedInUrl } from "@/lib/linkedin-url";

export async function downloadResumeAsDocx(resume: ResumeData, filename: string): Promise<void> {
  const children: Paragraph[] = [];

  const info = resume.info;
  children.push(
    new Paragraph({
      text: info.name,
      heading: HeadingLevel.TITLE,
      alignment: AlignmentType.CENTER,
      spacing: { after: 120 },
    }),
    new Paragraph({
      children: [new TextRun({ text: info.title, bold: true })],
      alignment: AlignmentType.CENTER,
      spacing: { after: 80 },
    }),
    new Paragraph({
      children: [
        new TextRun(info.location || ""),
        new TextRun(" | "),
        new TextRun(normalizeEmail(info.email) || ""),
        new TextRun(" | "),
        new TextRun(info.phone || ""),
        new TextRun(" | "),
        new TextRun(normalizeLinkedInUrl(info.linkedin) || ""),
      ],
      alignment: AlignmentType.CENTER,
      spacing: { after: 240 },
    })
  );

  if (resume.summary?.trim()) {
    children.push(
      new Paragraph({
        text: "Summary",
        heading: HeadingLevel.HEADING_1,
        spacing: { before: 120, after: 80 },
      }),
      new Paragraph({
        text: resume.summary,
        spacing: { after: 240 },
      })
    );
  }

  if (resume.skills?.length) {
    children.push(
      new Paragraph({
        text: "Skills",
        heading: HeadingLevel.HEADING_1,
        spacing: { before: 120, after: 80 },
      })
    );
    for (const cat of resume.skills) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: cat.category, bold: true })],
          spacing: { after: 40 },
        }),
        new Paragraph({
          text: cat.skills.join(", "),
          spacing: { after: 80 },
        })
      );
    }
  }

  if (resume.experience?.length) {
    children.push(
      new Paragraph({
        text: "Experience",
        heading: HeadingLevel.HEADING_1,
        spacing: { before: 120, after: 80 },
      })
    );
    for (const exp of resume.experience) {
      children.push(
        new Paragraph({
          children: [
            new TextRun({ text: `${exp.title} — ${exp.company}`, bold: true }),
          ],
          spacing: { after: 40 },
        }),
        new Paragraph({
          text: `${exp.location || ""} | ${exp.startDate} – ${exp.endDate}`,
          spacing: { after: 40 },
        }),
        new Paragraph({
          text: (exp.descriptionLines ?? []).join("\n") || "",
          spacing: { after: 120 },
        })
      );
    }
  }

  if (resume.education?.length) {
    children.push(
      new Paragraph({
        text: "Education",
        heading: HeadingLevel.HEADING_1,
        spacing: { before: 120, after: 80 },
      })
    );
    for (const edu of resume.education) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: edu.degree, bold: true })],
          spacing: { after: 40 },
        }),
        new Paragraph({
          text: `${edu.school} | ${edu.startDate} – ${edu.endDate}`,
          spacing: { after: 40 },
        }),
        new Paragraph({
          text: edu.summary || "",
          spacing: { after: 120 },
        })
      );
    }
  }

  if (resume.certifications?.length) {
    children.push(
      new Paragraph({
        text: "Certifications",
        heading: HeadingLevel.HEADING_1,
        spacing: { before: 120, after: 80 },
      })
    );
    for (const cert of resume.certifications) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: cert.name, bold: true })],
          spacing: { after: 40 },
        }),
        new Paragraph({
          text: `${cert.issuer} | ${cert.date}`,
          spacing: { after: 40 },
        }),
        new Paragraph({
          text: cert.summary || "",
          spacing: { after: 120 },
        })
      );
    }
  }

  const doc = new Document({
    sections: [
      {
        properties: {},
        children: [
          new Paragraph({
            children: [],
            spacing: { before: 0, after: 0 },
          }),
          ...children,
        ],
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename.endsWith(".docx") ? filename : `${filename}.docx`;
  a.click();
  URL.revokeObjectURL(url);
}
