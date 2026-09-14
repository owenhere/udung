"use client";

import { useEffect, useState, useMemo, useRef } from "react";
import Link from "next/link";
import { useRouter, useParams } from "next/navigation";
import { ResumePreview } from "@/components/ResumePreview";
import { JsonEditor } from "@/components/JsonEditor";
import { downloadResumeAsDocx } from "@/lib/docx";
import { downloadTextFile } from "@/lib/downloadTextFile";
import {
  buildJobDescriptionPlainText,
  jobDescriptionFilename,
} from "@/lib/jobDescriptionTxt";
import type { ResumeTemplateData } from "@/types";
import { normalizeEmail, normalizeLinkedInUrl } from "@/lib/linkedin-url";

const DEFAULT_RESUME_JSON = `{
  "info": {
    "name": "",
    "title": "",
    "location": "",
    "email": "",
    "phone": "",
    "linkedin": ""
  },
  "summary": "",
  "skills": [],
  "education": [],
  "experience": [],
  "projects": [],
  "certifications": []
}`;

interface Template {
  _id: string;
  name: string;
  template: string;
}

interface Application {
  _id: string;
  associatedProfile: string;
  associatedJob: {
    company: string;
    aboutCompany: string;
    title: string;
    description: string;
    link: string;
  };
  resume: {
    info: Record<string, string>;
    summary?: string;
    skills?: unknown[];
    education?: unknown[];
    experience?: unknown[];
    projects?: unknown[];
    certifications?: unknown[];
  };
}

export default function EditApplicationPage() {
  const router = useRouter();
  const params = useParams();
  const id = params.id as string;
  const [application, setApplication] = useState<Application | null>(null);
  const [profiles, setProfiles] = useState<
    { _id: string; profile: { info: { name: string } }; templateId?: string }[]
  >([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [company, setCompany] = useState("");
  const [title, setTitle] = useState("");
  const [jd, setJd] = useState("");
  const [link, setLink] = useState("");
  const [aboutCompany, setAboutCompany] = useState("");
  const [profileId, setProfileId] = useState("");
  const [resumeJson, setResumeJson] = useState(DEFAULT_RESUME_JSON);
  const [saveLoading, setSaveLoading] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [downloadError, setDownloadError] = useState("");
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [loading, setLoading] = useState(true);
  const hasPopulated = useRef(false);

  useEffect(() => {
    if (!id) return;
    Promise.all([
      fetch(`/api/applications/${id}`).then((r) => r.json()),
      fetch("/api/profiles").then((r) => r.json()),
      fetch("/api/templates").then((r) => r.json()),
    ])
      .then(([app, profs, tmpls]) => {
        setApplication(app);
        setProfiles(profs);
        setTemplates(tmpls);
        if (Array.isArray(tmpls) && tmpls.length) {
          const appProfileId = String(app?.associatedProfile ?? "");
          const profileTemplateId = (profs as { _id: string; templateId?: string }[]).find(
            (p) => p._id === appProfileId
          )?.templateId;
          const fromProfile =
            typeof profileTemplateId === "string" &&
            tmpls.some((t: Template) => t._id === profileTemplateId)
              ? profileTemplateId
              : "";
          setSelectedTemplateId(fromProfile || tmpls[0]._id);
        }
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [id]);

  useEffect(() => {
    if (!profileId || !templates.length || !hasPopulated.current) return;
    const profileTemplateId = profiles.find((p) => p._id === profileId)?.templateId;
    if (
      typeof profileTemplateId === "string" &&
      templates.some((t) => t._id === profileTemplateId)
    ) {
      setSelectedTemplateId(profileTemplateId);
    }
  }, [profileId, profiles, templates]);

  useEffect(() => {
    if (!application || hasPopulated.current) return;
    hasPopulated.current = true;
    const job = application.associatedJob ?? {};
    setCompany(job.company ?? "");
    setTitle(job.title ?? "");
    setJd(job.description ?? "");
    setLink(job.link ?? "");
    setAboutCompany(job.aboutCompany ?? "");
    setProfileId(String(application.associatedProfile ?? ""));
    setResumeJson(JSON.stringify(application.resume ?? {}, null, 2));
  }, [application]);

  const parsedResume = useMemo((): ResumeTemplateData | null => {
    try {
      const raw = JSON.parse(resumeJson);
      if (!raw || typeof raw !== "object") return null;
      const info =
        raw.info && typeof raw.info === "object"
          ? {
              name: String(raw.info.name ?? ""),
              title: String(raw.info.title ?? ""),
              location: String(raw.info.location ?? ""),
              email: normalizeEmail(raw.info.email ?? ""),
              phone: String(raw.info.phone ?? ""),
              linkedin: normalizeLinkedInUrl(raw.info.linkedin ?? ""),
            }
          : { name: "", title: "", location: "", email: "", phone: "", linkedin: "" };
      return {
        info,
        summary: raw.summary != null ? String(raw.summary) : undefined,
        skills: Array.isArray(raw.skills) ? raw.skills : undefined,
        education: Array.isArray(raw.education) ? raw.education : undefined,
        experience: Array.isArray(raw.experience) ? raw.experience : undefined,
        certifications: Array.isArray(raw.certifications) ? raw.certifications : undefined,
      };
    } catch {
      return null;
    }
  }, [resumeJson]);

  const selectedTemplate = templates.find((t) => t._id === selectedTemplateId);

  const resumeDataForExport = useMemo(() => {
    if (!parsedResume) return null;
    return {
      info: parsedResume.info,
      summary: parsedResume.summary ?? "",
      skills: parsedResume.skills ?? [],
      education: parsedResume.education ?? [],
      experience: parsedResume.experience ?? [],
      projects: parsedResume.projects ?? [],
      certifications: parsedResume.certifications ?? [],
    };
  }, [parsedResume]);

  const handleDownloadPdf = async () => {
    if (!resumeDataForExport || !selectedTemplateId) return;
    setDownloadError("");
    try {
      const res = await fetch("/api/export/resume-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          resume: resumeDataForExport,
          templateId: selectedTemplateId,
          filename: company.trim() ? `resume-${company.trim()}.pdf` : "resume.pdf",
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as { error?: string }).error || "PDF download failed");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = company.trim() ? `resume-${company.trim().replace(/[^a-zA-Z0-9-_]/g, "-")}.pdf` : "resume.pdf";
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : "PDF download failed");
    }
  };

  const handleDownloadDocx = async () => {
    if (!resumeDataForExport) return;
    setDownloadError("");
    try {
      await downloadResumeAsDocx(
        resumeDataForExport,
        company.trim() ? `resume-${company.trim()}.docx` : "resume.docx"
      );
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : "DOCX download failed");
    }
  };

  const handleSaveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveError("");
    if (!company.trim() || !title.trim()) {
      setSaveError("Company and title are required.");
      return;
    }
    if (!profileId) {
      setSaveError("Please select a profile.");
      return;
    }
    if (!parsedResume) {
      setSaveError("Resume must be valid JSON.");
      return;
    }
    setSaveLoading(true);
    try {
      const res = await fetch(`/api/applications/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          company: company.trim(),
          title: title.trim(),
          description: jd.trim(),
          link: link.trim(),
          aboutCompany: aboutCompany.trim(),
          profileId,
          resume: {
            info: parsedResume.info,
            summary: parsedResume.summary ?? "",
            skills: parsedResume.skills ?? [],
            education: parsedResume.education ?? [],
            experience: parsedResume.experience ?? [],
            projects: parsedResume.projects ?? [],
            certifications: parsedResume.certifications ?? [],
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSaveError(data.error ?? "Failed to save application");
        setSaveLoading(false);
        return;
      }
      router.push(`/admin/applications/${id}`);
      router.refresh();
    } catch {
      setSaveError("Something went wrong.");
    }
    setSaveLoading(false);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center p-8">
        <p className="text-zinc-500">Loading...</p>
      </div>
    );
  }

  if (!application) {
    return (
      <div className="p-8">
        <p className="text-zinc-500">Application not found.</p>
        <Link href="/admin/applications" className="mt-2 inline-block text-sm text-zinc-600 hover:underline dark:text-zinc-400">
          ← Applications
        </Link>
      </div>
    );
  }

  return (
    <div className="flex h-[calc(100vh-3.5rem)] w-full max-w-full overflow-hidden">
      {/* Left section: form and fields */}
      <section className="flex min-w-0 flex-1 flex-col overflow-y-auto border-r border-zinc-200 bg-zinc-50/50 px-4 py-6 dark:border-zinc-700 dark:bg-zinc-900/50">
        <div className="mb-4 flex items-center gap-4">
          <Link
            href={`/admin/applications/${id}`}
            className="text-sm text-zinc-600 hover:underline dark:text-zinc-400"
          >
            ← Application
          </Link>
          <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">
            Edit application
          </h1>
        </div>

        <form onSubmit={handleSaveSubmit} className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                Company *
              </label>
              <input
                type="text"
                value={company}
                onChange={(e) => setCompany(e.target.value)}
                className="w-full rounded-md border border-zinc-300 px-3 py-2 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                Title *
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full rounded-md border border-zinc-300 px-3 py-2 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
              />
            </div>
          </div>
          <div>
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                Job Description (JD)
              </label>
              <button
                type="button"
                onClick={() => {
                  const text = buildJobDescriptionPlainText({
                    company,
                    title,
                    link,
                    aboutCompany,
                    description: jd,
                  });
                  downloadTextFile(
                    text || "(No job description)",
                    jobDescriptionFilename(company)
                  );
                }}
                className="rounded border border-zinc-300 px-2 py-1 text-xs font-medium hover:bg-zinc-100 dark:border-zinc-600 dark:hover:bg-zinc-800"
              >
                Download JD as TXT
              </button>
            </div>
            <textarea
              value={jd}
              onChange={(e) => setJd(e.target.value)}
              rows={2}
              className="w-full rounded-md border border-zinc-300 px-3 py-2 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                Link
              </label>
              <input
                type="url"
                value={link}
                onChange={(e) => setLink(e.target.value)}
                className="w-full rounded-md border border-zinc-300 px-3 py-2 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                Profile *
              </label>
              <select
                value={profileId}
                onChange={(e) => setProfileId(e.target.value)}
                className="w-full rounded-md border border-zinc-300 px-3 py-2 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
              >
                <option value="">Select profile</option>
                {profiles.map((p) => (
                  <option key={p._id} value={p._id}>
                    {p.profile?.info?.name ?? p._id}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
              About company
            </label>
            <textarea
              value={aboutCompany}
              onChange={(e) => setAboutCompany(e.target.value)}
              rows={2}
              className="w-full rounded-md border border-zinc-300 px-3 py-2 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
              Resume (JSON) *
            </label>
            <JsonEditor
              value={resumeJson}
              onChange={setResumeJson}
              height="320px"
            />
            {resumeJson.trim() && !parsedResume && (
              <p className="mt-1 text-sm text-red-600 dark:text-red-400">Invalid JSON</p>
            )}
          </div>
          {saveError && (
            <p className="text-sm text-red-600 dark:text-red-400">{saveError}</p>
          )}
          <div className="flex justify-end gap-3">
            <Link
              href={`/admin/applications/${id}`}
              className="rounded-md border border-zinc-300 px-4 py-2 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-600 dark:hover:bg-zinc-800"
            >
              Cancel
            </Link>
            <button
              type="submit"
              disabled={saveLoading || !parsedResume}
              className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              {saveLoading ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      </section>

      {/* Right section: resume preview only */}
      <section className="flex min-w-0 flex-1 flex-col overflow-hidden bg-white dark:bg-zinc-900">
        <div className="flex flex-wrap items-center gap-3 border-b border-zinc-200 px-4 py-2 dark:border-zinc-700">
          <h2 className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
            Resume preview
          </h2>
          {templates.length > 0 && (
            <select
              value={selectedTemplateId}
              onChange={(e) => setSelectedTemplateId(e.target.value)}
              className="rounded-md border border-zinc-300 px-2 py-1.5 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
            >
              {templates.map((t) => (
                <option key={t._id} value={t._id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
          {resumeDataForExport && (
            <>
              <button
                type="button"
                onClick={handleDownloadPdf}
                disabled={!selectedTemplateId}
                className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
              >
                Download PDF
              </button>
              <button
                type="button"
                onClick={handleDownloadDocx}
                className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-600 dark:hover:bg-zinc-800"
              >
                Download DOCX
              </button>
            </>
          )}
        </div>
        {downloadError && (
          <p className="border-b border-zinc-200 px-4 py-1.5 text-sm text-red-600 dark:border-zinc-700 dark:text-red-400">
            {downloadError}
          </p>
        )}
        <div className="flex-1 overflow-hidden">
          {parsedResume && selectedTemplate ? (
            <ResumePreview
              template={selectedTemplate.template}
              resume={parsedResume}
              iframeId="edit-app-resume-preview"
              className="h-full min-h-0 w-full"
            />
          ) : parsedResume ? (
            <div className="flex h-full min-h-[200px] items-center justify-center p-4 text-zinc-500">
              No template available for preview. Add a resume template in admin.
            </div>
          ) : (
            <div className="flex h-full min-h-[200px] items-center justify-center p-4 text-zinc-500">
              Enter valid resume JSON to see preview.
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
