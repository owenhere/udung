"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { format } from "date-fns";
import { ResumePreview } from "@/components/ResumePreview";
import { downloadTextAsPdf } from "@/lib/pdf";
import { downloadResumeAsDocx } from "@/lib/docx";
import type { ApplicationStatus, ResumeData, ResumeTemplateData } from "@/types";
import { buildCluelyApplicationPrompt } from "@/lib/cluelyPrompt";
import { resumeDataToPlainText } from "@/lib/resumePlainText";
import { downloadTextFile, sanitizeFilenamePart } from "@/lib/downloadTextFile";
import { ScheduleInterviewForm } from "@/components/ScheduleInterviewForm";

const STATUS_OPTIONS: ApplicationStatus[] = [
  "applied",
  "not_applied",
  "scheduled_interview",
  "intro_interview",
  "tech_interview",
  "background_check",
  "offer",
];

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
  resume: ResumeData;
  coverLetter: string;
  interestStatement: string;
  status: ApplicationStatus;
  createdAt: string;
  updatedAt: string;
  generationPrompt?: string;
  generationResponse?: string;
}

interface Template {
  _id: string;
  name: string;
  template: string;
}

interface Profile {
  _id: string;
  profile: { info: { name: string } };
  templateId?: string;
}

export default function ApplicationDetailPage() {
  const params = useParams();
  const router = useRouter();
  const id = params.id as string;
  const [application, setApplication] = useState<Application | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("");
  const [activeTab, setActiveTab] = useState<
    "resume" | "jd" | "coverLetter" | "interest" | "prompt" | "response"
  >("resume");
  const [loading, setLoading] = useState(true);
  const [savingStatus, setSavingStatus] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const [cluelyCopyState, setCluelyCopyState] = useState<"idle" | "copied" | "error">("idle");
  const [genCopyState, setGenCopyState] = useState<"idle" | "copied" | "error">("idle");
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [jdDraft, setJdDraft] = useState("");
  const [savingJd, setSavingJd] = useState(false);
  const [jdSaveMessage, setJdSaveMessage] = useState("");

  useEffect(() => {
    if (!id) return;
    Promise.all([
      fetch(`/api/applications/${id}`).then((r) => r.json()),
      fetch("/api/templates").then((r) => r.json()),
      fetch("/api/profiles").then((r) => r.json()),
    ])
      .then(([app, tmpls, profs]) => {
        setApplication(app);
        setJdDraft(app?.associatedJob?.description ?? "");
        setTemplates(tmpls);
        setProfiles(profs);
        if (!selectedTemplateId && Array.isArray(tmpls) && tmpls.length) {
          const profileTemplateId =
            Array.isArray(profs) && app?.associatedProfile
              ? (profs as Profile[]).find((p) => p._id === String(app.associatedProfile))
                  ?.templateId
              : undefined;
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

  const profileMap = Object.fromEntries(
    profiles.map((p) => [p._id, p.profile?.info?.name ?? p._id])
  );
  const selectedTemplate = templates.find((t) => t._id === selectedTemplateId);
  const cluelyPromptText = useMemo(() => {
    if (!application) return "";
    return buildCluelyApplicationPrompt(
      application.associatedJob?.description ?? "",
      application.resume
    );
  }, [application]);

  const jobDescriptionPlainText = useMemo(() => {
    if (!application) return "";
    const job = application.associatedJob;
    const lines: string[] = [];
    if (job?.company?.trim()) lines.push(`Company: ${job.company.trim()}`);
    if (job?.title?.trim()) lines.push(`Title: ${job.title.trim()}`);
    if (job?.link?.trim()) lines.push(`Link: ${job.link.trim()}`);
    if (job?.aboutCompany?.trim()) {
      lines.push("");
      lines.push("About company:");
      lines.push(job.aboutCompany.trim());
    }
    if (job?.description?.trim()) {
      lines.push("");
      lines.push("Job description:");
      lines.push(job.description.trim());
    }
    return lines.join("\n").trim();
  }, [application]);

  const resumeData: ResumeTemplateData = application?.resume
    ? {
        info: application.resume.info,
        summary: application.resume.summary,
        skills: application.resume.skills,
        education: application.resume.education,
        experience: application.resume.experience,
        certifications: application.resume.certifications,
      }
    : { info: { name: "", title: "", location: "", email: "", phone: "", linkedin: "" } };

  const handleStatusChange = async (newStatus: ApplicationStatus) => {
    if (!application) return;
    if (newStatus === "scheduled_interview") {
      setShowScheduleModal(true);
      return;
    }
    setSavingStatus(true);
    try {
      const res = await fetch(`/api/applications/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });
      if (res.ok) {
        setApplication((prev) => (prev ? { ...prev, status: newStatus } : null));
      }
    } finally {
      setSavingStatus(false);
    }
  };

  const handleSaveJd = async () => {
    if (!application) return;
    setSavingJd(true);
    setJdSaveMessage("");
    setDownloadError("");
    try {
      const res = await fetch(`/api/applications/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: jdDraft }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error((data as { error?: string }).error || "Failed to save JD");
      }
      setApplication((prev) =>
        prev
          ? {
              ...prev,
              associatedJob: { ...prev.associatedJob, description: jdDraft },
            }
          : null
      );
      setJdSaveMessage("Job description saved.");
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : "Failed to save JD");
    } finally {
      setSavingJd(false);
    }
  };

  const handleDelete = async () => {
    if (!confirm("Delete this application?")) return;
    const res = await fetch(`/api/applications/${id}`, { method: "DELETE" });
    if (res.ok) router.push("/admin/applications");
  };

  const handleDownloadResumePdf = async () => {
    if (!application) return;
    setDownloadError("");
    try {
      const res = await fetch(
        `/api/applications/${id}/resume-pdf?templateId=${encodeURIComponent(selectedTemplateId || "")}`
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as { error?: string }).error || "PDF download failed");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `resume-${application?.associatedJob?.company ?? "resume"}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : "PDF download failed");
    }
  };

  const handleDownloadResumeDocx = async () => {
    if (!application) return;
    setDownloadError("");
    try {
      await downloadResumeAsDocx(application.resume, `resume-${application.associatedJob?.company ?? "resume"}.docx`);
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : "DOCX download failed");
    }
  };

  const handleDownloadResumeTxt = () => {
    if (!application) return;
    setDownloadError("");
    try {
      const text = resumeDataToPlainText(application.resume);
      const company = sanitizeFilenamePart(application.associatedJob?.company ?? "", "Company");
      downloadTextFile(text, `${company} - CV.txt`);
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : "TXT download failed");
    }
  };

  const handleDownloadJdTxt = () => {
    if (!application) return;
    setDownloadError("");
    try {
      const company = sanitizeFilenamePart(application.associatedJob?.company ?? "", "Company");
      downloadTextFile(
        jobDescriptionPlainText || "(No job description saved.)",
        `${company} - JD.txt`
      );
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : "TXT download failed");
    }
  };

  const handleCopyCluelyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(cluelyPromptText);
      setCluelyCopyState("copied");
      setTimeout(() => setCluelyCopyState("idle"), 2000);
    } catch {
      setCluelyCopyState("error");
      setTimeout(() => setCluelyCopyState("idle"), 2500);
    }
  };

  const handleCopyGenerationPrompt = async () => {
    if (!application?.generationPrompt) return;
    try {
      await navigator.clipboard.writeText(application.generationPrompt);
      setGenCopyState("copied");
      setTimeout(() => setGenCopyState("idle"), 2000);
    } catch {
      setGenCopyState("error");
      setTimeout(() => setGenCopyState("idle"), 2500);
    }
  };

  const handleDownloadCoverLetterPdf = async () => {
    if (!application) return;
    setDownloadError("");
    try {
      await downloadTextAsPdf(application.coverLetter, `cover-letter-${application.associatedJob?.company ?? "cover"}.pdf`);
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : "PDF download failed");
    }
  };

  if (loading || !application) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-8">
        <p className="text-zinc-500">{loading ? "Loading..." : "Application not found."}</p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl px-4 py-8">
      <div className="mb-4 flex items-center gap-2">
        <Link href="/admin/applications" className="text-sm text-zinc-600 hover:underline dark:text-zinc-400">
          ← Applications
        </Link>
      </div>
      <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
        <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="mb-3 text-lg font-semibold text-zinc-900 dark:text-zinc-100">
            Application details
          </h2>
          <dl className="space-y-2 text-sm">
            <div>
              <dt className="text-zinc-500 dark:text-zinc-400">Company</dt>
              <dd className="font-medium text-zinc-900 dark:text-zinc-100">
                {application.associatedJob?.company ?? "—"}
              </dd>
            </div>
            <div>
              <dt className="text-zinc-500 dark:text-zinc-400">Job title</dt>
              <dd className="font-medium text-zinc-900 dark:text-zinc-100">
                {application.associatedJob?.title ?? "—"}
              </dd>
            </div>
            <div>
              <dt className="text-zinc-500 dark:text-zinc-400">Link</dt>
              <dd>
                {application.associatedJob?.link ? (
                  <a
                    href={application.associatedJob.link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-blue-600 hover:underline"
                  >
                    Open link
                  </a>
                ) : (
                  "—"
                )}
              </dd>
            </div>
            <div>
              <dt className="text-zinc-500 dark:text-zinc-400">Profile</dt>
              <dd className="font-medium text-zinc-900 dark:text-zinc-100">
                {profileMap[application.associatedProfile] ?? application.associatedProfile}
              </dd>
            </div>
            <div>
              <dt className="text-zinc-500 dark:text-zinc-400">Status</dt>
              <dd>
                <select
                  value={application.status}
                  onChange={(e) => handleStatusChange(e.target.value as ApplicationStatus)}
                  disabled={savingStatus}
                  className="mt-1 w-full rounded border border-zinc-300 px-2 py-1.5 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                >
                  {STATUS_OPTIONS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </dd>
            </div>
            <div>
              <dt className="text-zinc-500 dark:text-zinc-400">Created</dt>
              <dd className="text-zinc-700 dark:text-zinc-300">
                {application.createdAt
                  ? format(new Date(application.createdAt), "MMM d, yyyy HH:mm")
                  : "—"}
              </dd>
            </div>
            <div>
              <dt className="text-zinc-500 dark:text-zinc-400">Updated</dt>
              <dd className="text-zinc-700 dark:text-zinc-300">
                {application.updatedAt
                  ? format(new Date(application.updatedAt), "MMM d, yyyy HH:mm")
                  : "—"}
              </dd>
            </div>
          </dl>
          <div className="mt-4 flex flex-col gap-2">
            <button
              type="button"
              onClick={() => setShowScheduleModal(true)}
              className="w-full rounded bg-blue-600 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              Schedule interview
            </button>
            <div className="flex gap-2">
              <Link
                href={`/admin/applications/${id}/edit`}
                className="flex-1 rounded bg-zinc-200 py-2 text-center text-sm font-medium text-zinc-800 hover:bg-zinc-300 dark:bg-zinc-700 dark:text-zinc-100 dark:hover:bg-zinc-600"
              >
                Edit
              </Link>
              <button
                type="button"
                onClick={handleDelete}
                className="flex-1 rounded bg-red-100 py-2 text-sm font-medium text-red-700 hover:bg-red-200 dark:bg-red-900/30 dark:text-red-400 dark:hover:bg-red-900/50"
              >
                Delete application
              </button>
            </div>
          </div>
        </div>

        {showScheduleModal && application && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-zinc-200 bg-white p-5 shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
              <h2 className="mb-4 text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                Schedule interview
              </h2>
              <ScheduleInterviewForm
                applicationId={id}
                initialTitle={`${application.associatedJob?.company ?? ""} — ${application.associatedJob?.title ?? "Interview"}`.replace(/^ — /, "")}
                initialCompany={application.associatedJob?.company ?? ""}
                onCancel={() => setShowScheduleModal(false)}
                onSaved={() => {
                  setShowScheduleModal(false);
                  setApplication((prev) =>
                    prev ? { ...prev, status: "scheduled_interview" } : null
                  );
                }}
              />
            </div>
          </div>
        )}

        <div className="rounded-lg border border-zinc-200 bg-white shadow dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex border-b border-zinc-200 dark:border-zinc-700">
            {(["resume", "jd", "coverLetter", "interest", "prompt", "response"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveTab(tab)}
                className={`px-4 py-3 text-sm font-medium ${
                  activeTab === tab
                    ? "border-b-2 border-zinc-900 text-zinc-900 dark:border-zinc-100 dark:text-zinc-100"
                    : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                }`}
              >
                {tab === "resume"
                  ? "Resume"
                  : tab === "jd"
                    ? "JD"
                    : tab === "coverLetter"
                      ? "Cover Letter"
                      : tab === "interest"
                        ? "Interest Statement"
                        : tab === "prompt"
                          ? "Prompt"
                          : "Response"}
              </button>
            ))}
          </div>
          <div className="p-4">
            {downloadError && (
              <p className="mb-2 text-sm text-red-600 dark:text-red-400">{downloadError}</p>
            )}
            {activeTab === "resume" && (
              <>
                <div className="mb-4 flex flex-wrap items-center gap-2">
                  <label className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                    Template:
                  </label>
                  <select
                    value={selectedTemplateId}
                    onChange={(e) => setSelectedTemplateId(e.target.value)}
                    className="rounded border border-zinc-300 px-2 py-1.5 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                  >
                    {templates.map((t) => (
                      <option key={t._id} value={t._id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={handleDownloadResumePdf}
                    className="rounded bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                  >
                    Download PDF
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadResumeDocx}
                    className="rounded border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-600 dark:hover:bg-zinc-800"
                  >
                    Download DOCX
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadResumeTxt}
                    className="rounded border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-600 dark:hover:bg-zinc-800"
                  >
                    Download TXT
                  </button>
                </div>
                <div className="overflow-hidden rounded border border-zinc-200 bg-white dark:border-zinc-700 dark:bg-zinc-900">
                  {selectedTemplate ? (
                    <ResumePreview
                      template={selectedTemplate.template}
                      resume={resumeData}
                      iframeId="resume-preview-iframe"
                      className="w-full bg-white"
                    />
                  ) : (
                    <p className="p-4 text-zinc-500">No template selected.</p>
                  )}
                </div>
              </>
            )}
            {activeTab === "jd" && (
              <>
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadJdTxt}
                    className="rounded bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                  >
                    Download JD as TXT
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveJd}
                    disabled={savingJd}
                    className="rounded border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-600 dark:hover:bg-zinc-800"
                  >
                    {savingJd ? "Saving…" : "Save JD"}
                  </button>
                  {jdSaveMessage ? (
                    <span className="text-sm text-emerald-600 dark:text-emerald-400">
                      {jdSaveMessage}
                    </span>
                  ) : null}
                </div>
                <textarea
                  value={jdDraft}
                  onChange={(e) => {
                    setJdDraft(e.target.value);
                    setJdSaveMessage("");
                  }}
                  rows={18}
                  placeholder="Paste or edit the job description…"
                  className="w-full rounded border border-zinc-200 bg-white p-4 font-sans text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                />
              </>
            )}
            {activeTab === "coverLetter" && (
              <>
                <div className="mb-2">
                  <button
                    type="button"
                    onClick={handleDownloadCoverLetterPdf}
                    className="rounded bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                  >
                    Download PDF
                  </button>
                </div>
                <div className="whitespace-pre-wrap rounded border border-zinc-200 bg-zinc-50 p-4 font-sans text-sm dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100">
                  {application.coverLetter || "No cover letter."}
                </div>
              </>
            )}
            {activeTab === "interest" && (
              <div className="whitespace-pre-wrap rounded border border-zinc-200 bg-zinc-50 p-4 font-sans text-sm dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100">
                {application.interestStatement || "No interest statement."}
              </div>
            )}
            {activeTab === "prompt" && (
              <div className="space-y-6">
                <div className="rounded border border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800">
                  <div className="flex flex-wrap items-start justify-between gap-2 border-b border-zinc-200 px-3 py-2 dark:border-zinc-700">
                    <div>
                      <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        Cluely interview prompt
                      </p>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        Master prompt through job description header, this job&apos;s JD, resume header, then plain-text
                        resume (same structure as{" "}
                        <code className="rounded bg-zinc-200 px-1 dark:bg-zinc-700">data/cluely.md</code>)
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleCopyCluelyPrompt}
                      className="shrink-0 rounded bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                    >
                      {cluelyCopyState === "copied"
                        ? "Copied"
                        : cluelyCopyState === "error"
                          ? "Copy failed"
                          : "Copy"}
                    </button>
                  </div>
                  <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap p-4 font-mono text-xs text-zinc-800 dark:text-zinc-200">
                    {cluelyPromptText}
                  </pre>
                </div>
                <div className="rounded border border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800">
                  <div className="flex flex-wrap items-start justify-between gap-2 border-b border-zinc-200 px-3 py-2 dark:border-zinc-700">
                    <div>
                      <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        Resume generation prompt
                      </p>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        Full prompt stored when this application was generated (system + user)
                      </p>
                    </div>
                    {application.generationPrompt ? (
                      <button
                        type="button"
                        onClick={handleCopyGenerationPrompt}
                        className="shrink-0 rounded border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-600 dark:hover:bg-zinc-800"
                      >
                        {genCopyState === "copied"
                          ? "Copied"
                          : genCopyState === "error"
                            ? "Copy failed"
                            : "Copy"}
                      </button>
                    ) : null}
                  </div>
                  <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap p-4 font-mono text-xs text-zinc-800 dark:text-zinc-200">
                    {application.generationPrompt ?? "Not available (application was created before this feature)."}
                  </pre>
                </div>
              </div>
            )}
            {activeTab === "response" && (
              <div className="rounded border border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800">
                <p className="border-b border-zinc-200 px-3 py-2 text-xs font-medium text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
                  Raw AI response (JSON)
                </p>
                <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap p-4 font-mono text-xs text-zinc-800 dark:text-zinc-200">
                  {application.generationResponse
                    ? (() => {
                        try {
                          return JSON.stringify(JSON.parse(application.generationResponse), null, 2);
                        } catch {
                          return application.generationResponse;
                        }
                      })()
                    : "Not available (application was created before this feature)."}
                </pre>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
