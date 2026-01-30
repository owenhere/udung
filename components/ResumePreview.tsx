"use client";

import { useMemo, useRef, useEffect } from "react";
import Handlebars from "handlebars";
import type { ResumeTemplateData } from "@/types";

function buildResumeTemplateData(resume: ResumeTemplateData): ResumeTemplateData {
  const out: ResumeTemplateData = { info: resume.info };
  if (resume.summary?.trim()) out.summary = resume.summary;
  if (resume.skills?.length) out.skills = resume.skills;
  if (resume.education?.length) out.education = resume.education;
  if (resume.experience?.length) out.experience = resume.experience;
  if (resume.certifications?.length) out.certifications = resume.certifications;
  return out;
}

interface ResumePreviewProps {
  template: string;
  resume: ResumeTemplateData;
  iframeId?: string;
  className?: string;
}

export function ResumePreview({ template, resume, iframeId = "resume-preview-iframe", className }: ResumePreviewProps) {
  const data = useMemo(() => buildResumeTemplateData(resume), [resume]);
  const html = useMemo(() => {
    try {
      const compiled = Handlebars.compile(template);
      return compiled(data);
    } catch {
      return "<p>Invalid template or data.</p>";
    }
  }, [template, data]);

  return (
    <iframe
      id={iframeId}
      title="Resume preview"
      className={`resume-preview w-full border-0 ${className ?? ""}`}
      srcDoc={html}
      sandbox="allow-same-origin"
    />
  );
}
