"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { ResumePreview } from "@/components/ResumePreview";
import { ScheduleInterviewForm } from "@/components/ScheduleInterviewForm";
import { downloadResumeAsDocx } from "@/lib/docx";
import { resumeDataToPlainText } from "@/lib/resumePlainText";
import { downloadTextFile } from "@/lib/downloadTextFile";
import {
  buildJobDescriptionPlainText,
  jobDescriptionFilename,
} from "@/lib/jobDescriptionTxt";
import { INTERVIEW_STATUSES, type InterviewStatus, type ResumeData, type ResumeTemplateData } from "@/types";
import { normalizeInterviewStatus } from "@/lib/interview-status";
import {
  timezoneLabel,
  TIMEZONE_OPTIONS,
  formatDateTimeLocalInTimezone,
  formatDateTimeLocalBrowser,
  formatTimeInTimezone,
  formatWhenInTimezone,
  shiftDateTimeLocalToTimezone,
  zonedIsoString,
} from "@/lib/timezones";
import { ExternalHref } from "@/components/LinkifiedText";
import { MeetingTimeRangePicker, addMinutesToLocal } from "@/components/MeetingTimeRangePicker";
import { RichNotesEditor } from "@/components/RichNotesEditor";
import { RichNotesView } from "@/components/RichNotesView";

type InterviewDetail = {
  _id: string;
  title: string;
  details?: string;
  feedback?: string;
  startsAt: string;
  endsAt?: string | null;
  timezone: string;
  absoluteTimes?: boolean;
  status: string;
  company?: string;
  jobTitle?: string;
  jobLink?: string;
  jobDescription?: string;
  profileId?: string | null;
  profileName?: string | null;
  profileTemplateId?: string | null;
  applicationId?: string | null;
  resumeSnapshot?: ResumeData | null;
  assigneeUserId?: string;
  assigneeName?: string | null;
  assigneeEmail?: string | null;
  round?: number;
  roundCount?: number;
};

type Template = {
  _id: string;
  name: string;
  template: string;
};

type CallerOption = { _id: string; email: string; username?: string; role?: string };

type DetailTab = "meeting" | "feedback" | "personal" | "jd" | "resume";

const TABS: { id: DetailTab; label: string }[] = [
  { id: "meeting", label: "Meeting" },
  { id: "feedback", label: "Feedback" },
  { id: "personal", label: "Personal info" },
  { id: "jd", label: "Job description" },
  { id: "resume", label: "Resume" },
];

function Section({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
      <h2 className="mb-4 border-b border-zinc-100 pb-2 text-base font-semibold text-zinc-900 dark:border-zinc-800 dark:text-zinc-100">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-1 py-2 sm:grid-cols-[10rem_1fr] sm:gap-4">
      <div className="text-xs font-medium tracking-wide text-zinc-500 uppercase">
        {label}
      </div>
      <div className="text-sm text-zinc-900 dark:text-zinc-100">{children}</div>
    </div>
  );
}

export default function InterviewDetailPage() {
  const params = useParams();
  const router = useRouter();
  const id = params.id as string;
  const { data: session } = useSession();
  const isAdmin =
    !!(session?.user as { isAdmin?: boolean } | undefined)?.isAdmin ||
    (session?.user as { role?: string } | undefined)?.role === "admin";
  const myId = (session?.user as { id?: string } | undefined)?.id;
  const [interview, setInterview] = useState<InterviewDetail | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [savingStatus, setSavingStatus] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const [showNextInterview, setShowNextInterview] = useState(false);
  const [callers, setCallers] = useState<CallerOption[]>([]);
  const [savingCaller, setSavingCaller] = useState(false);
  const [jdDraft, setJdDraft] = useState("");
  const [savingJd, setSavingJd] = useState(false);
  const [jdMessage, setJdMessage] = useState("");
  const [meetingDraft, setMeetingDraft] = useState({
    title: "",
    startsAt: "",
    endsAt: "",
    timezone: "",
    company: "",
    jobTitle: "",
    jobLink: "",
    details: "",
  });
  const [savingMeeting, setSavingMeeting] = useState(false);
  const [meetingMessage, setMeetingMessage] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [activeTab, setActiveTab] = useState<DetailTab>("meeting");
  const [feedbackDraft, setFeedbackDraft] = useState("");
  const [savingFeedback, setSavingFeedback] = useState(false);
  const [feedbackMessage, setFeedbackMessage] = useState("");

  useEffect(() => {
    if (!id) return;
    Promise.all([
      fetch(`/api/interviews/${id}`).then(async (r) => {
        const data = await r.json();
        if (!r.ok) throw new Error(data.error || "Failed to load");
        return data as InterviewDetail;
      }),
      fetch("/api/templates").then((r) => r.json()),
    ])
      .then(([data, tmpls]) => {
        setInterview(data);
        setJdDraft(data.jobDescription ?? "");
        setFeedbackDraft(data.feedback ?? "");
        const startsAt = data.absoluteTimes
          ? formatDateTimeLocalInTimezone(
              new Date(data.startsAt),
              data.timezone || "UTC"
            )
          : formatDateTimeLocalBrowser(new Date(data.startsAt));
        setMeetingDraft({
          title: data.title ?? "",
          startsAt,
          endsAt: data.endsAt
            ? data.absoluteTimes
              ? formatDateTimeLocalInTimezone(
                  new Date(data.endsAt),
                  data.timezone || "UTC"
                )
              : formatDateTimeLocalBrowser(new Date(data.endsAt))
            : addMinutesToLocal(startsAt, 30),
          timezone: data.timezone ?? "",
          company: data.company ?? "",
          jobTitle: data.jobTitle ?? "",
          jobLink: data.jobLink ?? "",
          details: data.details ?? "",
        });
        const list = Array.isArray(tmpls)
          ? (tmpls as Template[])
              .filter((t) => t && typeof t.template === "string")
              .map((t) => ({ ...t, _id: String(t._id) }))
          : [];
        setTemplates(list);
        if (list.length) {
          const fromProfile =
            typeof data.profileTemplateId === "string" &&
            list.some((t) => t._id === data.profileTemplateId)
              ? data.profileTemplateId
              : "";
          setSelectedTemplateId(fromProfile || list[0]._id);
        }
        setLoading(false);
      })
      .catch((e) => {
        setError(e instanceof Error ? e.message : "Failed to load");
        setLoading(false);
      });
  }, [id]);

  useEffect(() => {
    if (!isAdmin) return;
    fetch("/api/users")
      .then((r) => r.json())
      .then((users) => {
        if (Array.isArray(users)) {
          setCallers(users.filter((u: { role?: string }) => u.role !== "bidder"));
        }
      })
      .catch(() => {});
  }, [isAdmin]);

  const selectedTemplate = templates.find((t) => t._id === selectedTemplateId);

  const resumeData: ResumeTemplateData | null = useMemo(() => {
    const resume = interview?.resumeSnapshot;
    if (!resume) return null;
    return {
      info: resume.info,
      summary: resume.summary,
      skills: resume.skills,
      education: resume.education,
      experience: resume.experience,
      certifications: resume.certifications,
      projects: resume.projects,
    };
  }, [interview]);

  const canChangeStatus =
    isAdmin || (!!myId && interview?.assigneeUserId === myId);
  const canEditFeedback =
    isAdmin || (!!myId && interview?.assigneeUserId === myId);
  const passed = normalizeInterviewStatus(interview?.status) === "pass";
  const hasFeedback = !!(interview?.feedback ?? "").trim();

  const handleStatusChange = async (status: InterviewStatus) => {
    if (!interview || !canChangeStatus) return;
    setSavingStatus(true);
    try {
      const res = await fetch(`/api/interviews/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (res.ok) {
        setInterview((prev) => (prev ? { ...prev, status } : null));
      }
    } finally {
      setSavingStatus(false);
    }
  };

  const handleCallerChange = async (assigneeUserId: string) => {
    if (!interview || !isAdmin || !assigneeUserId) return;
    setSavingCaller(true);
    try {
      const res = await fetch(`/api/interviews/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assigneeUserId }),
      });
      if (res.ok) {
        const picked = callers.find((c) => c._id === assigneeUserId);
        setInterview((prev) =>
          prev
            ? {
                ...prev,
                assigneeUserId,
                assigneeName: picked?.username || picked?.email || prev.assigneeName,
                assigneeEmail: picked?.email || prev.assigneeEmail,
              }
            : null
        );
      }
    } finally {
      setSavingCaller(false);
    }
  };

  const handleDeleteInterview = async () => {
    if (!interview || !isAdmin) return;
    if (!confirm("Delete this scheduled interview? This cannot be undone.")) return;
    setDeleting(true);
    setError("");
    try {
      const res = await fetch(`/api/interviews/${id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to delete");
      router.push("/admin/interviews");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to delete");
      setDeleting(false);
    }
  };

  const handleDeleteCompanyInterviews = async () => {
    if (!interview || !isAdmin) return;
    const company = (interview.company || "").trim() || "Unknown company";
    if (
      !confirm(
        `Delete all interviews for “${company}”? This cannot be undone.`
      )
    ) {
      return;
    }
    setDeleting(true);
    setError("");
    try {
      const res = await fetch("/api/interviews", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ company }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to delete");
      router.push("/admin/interviews");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to delete");
      setDeleting(false);
    }
  };

  const handleSaveMeeting = async () => {
    if (!interview || !isAdmin) return;
    if (!meetingDraft.title.trim() || !meetingDraft.startsAt || !meetingDraft.timezone) {
      setMeetingMessage("Title, start time, and timezone are required.");
      return;
    }
    const startsAtIso = zonedIsoString(meetingDraft.startsAt, meetingDraft.timezone);
    const endsAtIso = meetingDraft.endsAt
      ? zonedIsoString(meetingDraft.endsAt, meetingDraft.timezone)
      : null;
    if (!startsAtIso) {
      setMeetingMessage("Invalid start time.");
      return;
    }
    setSavingMeeting(true);
    setMeetingMessage("");
    try {
      const payload: Record<string, unknown> = {
        title: meetingDraft.title.trim(),
        details: meetingDraft.details,
        timezone: meetingDraft.timezone,
        startsAt: startsAtIso,
        endsAt: endsAtIso,
        company: meetingDraft.company.trim(),
        jobTitle: meetingDraft.jobTitle.trim(),
        jobLink: meetingDraft.jobLink.trim(),
      };
      const res = await fetch(`/api/interviews/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as { error?: string }).error || "Failed to save meeting");
      }
      setInterview((prev) =>
        prev
          ? {
              ...prev,
              title: meetingDraft.title.trim(),
              details: meetingDraft.details,
              timezone: meetingDraft.timezone,
              startsAt: startsAtIso,
              endsAt: endsAtIso,
              company: meetingDraft.company.trim(),
              jobTitle: meetingDraft.jobTitle.trim(),
              jobLink: meetingDraft.jobLink.trim(),
            }
          : null
      );
      setMeetingMessage("Saved.");
      setTimeout(() => setMeetingMessage(""), 2500);
    } catch (e) {
      setMeetingMessage(e instanceof Error ? e.message : "Failed to save meeting");
    } finally {
      setSavingMeeting(false);
    }
  };

  const handleSaveFeedback = async () => {
    if (!interview || !canEditFeedback) return;
    setSavingFeedback(true);
    setFeedbackMessage("");
    try {
      const res = await fetch(`/api/interviews/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ feedback: feedbackDraft }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as { error?: string }).error || "Failed to save feedback");
      }
      setInterview((prev) => (prev ? { ...prev, feedback: feedbackDraft } : null));
      setFeedbackMessage("Saved.");
      setTimeout(() => setFeedbackMessage(""), 2500);
    } catch (e) {
      setFeedbackMessage(e instanceof Error ? e.message : "Failed to save feedback");
    } finally {
      setSavingFeedback(false);
    }
  };

  const handleSaveJd = async () => {
    if (!interview || !isAdmin) return;
    setSavingJd(true);
    setJdMessage("");
    try {
      const res = await fetch(`/api/interviews/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobDescription: jdDraft }),
      });
      if (!res.ok) throw new Error("Failed to save JD");
      if (interview.applicationId) {
        await fetch(`/api/applications/${interview.applicationId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ description: jdDraft }),
        });
      }
      setInterview((prev) => (prev ? { ...prev, jobDescription: jdDraft } : null));
      setJdMessage("Saved.");
    } catch (e) {
      setJdMessage(e instanceof Error ? e.message : "Failed to save JD");
    } finally {
      setSavingJd(false);
    }
  };

  const handleDownloadResumePdf = async () => {
    if (!resumeData || !selectedTemplateId) return;
    setDownloadError("");
    try {
      const res = await fetch("/api/export/resume-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          resume: interview?.resumeSnapshot,
          templateId: selectedTemplateId,
          filename: `resume-${interview?.company || "resume"}.pdf`,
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
      a.download = `resume-${(interview?.company || "resume").replace(/[^a-zA-Z0-9-_]/g, "-")}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : "PDF download failed");
    }
  };

  const handleDownloadResumeDocx = async () => {
    if (!interview?.resumeSnapshot) return;
    setDownloadError("");
    try {
      await downloadResumeAsDocx(
        interview.resumeSnapshot,
        `resume-${interview.company || "resume"}.docx`
      );
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : "DOCX download failed");
    }
  };

  const handleDownloadResumeTxt = () => {
    if (!interview?.resumeSnapshot) return;
    const text = resumeDataToPlainText(interview.resumeSnapshot);
    downloadTextFile(
      text,
      `resume-${(interview.company || "resume").replace(/[^a-zA-Z0-9-_]/g, "-")}.txt`
    );
  };

  const handleDownloadJdTxt = () => {
    if (!interview) return;
    const text = buildJobDescriptionPlainText({
      company: interview.company,
      jobTitle: interview.jobTitle,
      jobLink: interview.jobLink,
      jobDescription: isAdmin ? jdDraft : interview.jobDescription,
    });
    downloadTextFile(
      text || "(No job description)",
      jobDescriptionFilename(interview.company)
    );
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-8">
        <p className="text-zinc-500">Loading...</p>
      </div>
    );
  }

  if (error || !interview) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-8">
        <p className="text-red-600 dark:text-red-400">{error || "Not found"}</p>
        <Link href="/calendar" className="mt-4 inline-block text-sm text-zinc-600 hover:underline">
          Back to calendar
        </Link>
      </div>
    );
  }

  const info = interview.resumeSnapshot?.info;
  const visibleTabs = TABS.filter((t) => t.id !== "resume" || !!resumeData);

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <Link
        href="/calendar"
        className="text-sm text-zinc-600 hover:underline dark:text-zinc-400"
      >
        ← Back to calendar
      </Link>

      <div className="mt-4 flex flex-wrap items-start justify-between gap-3">
        <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">
          {interview.title}
          {interview.round ? (
            <span className="ml-2 align-middle text-base font-medium text-zinc-500">
              Round {interview.round}
              {interview.roundCount ? ` of ${interview.roundCount}` : ""}
            </span>
          ) : null}
        </h1>
        {isAdmin ? (
          <div className="flex flex-wrap items-center gap-2">
            {interview.applicationId ? (
              <Link
                href={`/admin/applications/${interview.applicationId}`}
                className="text-sm text-blue-600 hover:underline dark:text-blue-400"
              >
                View application
              </Link>
            ) : null}
            <button
              type="button"
              disabled={deleting}
              onClick={handleDeleteInterview}
              className="rounded-md border border-red-300 px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/40"
            >
              {deleting ? "Deleting…" : "Delete interview"}
            </button>
            <button
              type="button"
              disabled={deleting}
              onClick={handleDeleteCompanyInterviews}
              className="rounded-md border border-red-300 px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/40"
            >
              Delete all for company
            </button>
          </div>
        ) : null}
      </div>

      <nav
        className="mt-6 flex flex-wrap gap-1 border-b border-zinc-200 dark:border-zinc-800"
        aria-label="Interview sections"
      >
        {visibleTabs.map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`relative px-3 py-2 text-sm font-medium transition-colors ${
                selected
                  ? "text-zinc-900 dark:text-zinc-100"
                  : "text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
              }`}
            >
              {tab.label}
              {tab.id === "feedback" && hasFeedback ? (
                <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-emerald-500 align-middle" />
              ) : null}
              {selected ? (
                <span className="absolute inset-x-1 -bottom-px h-0.5 rounded-full bg-zinc-900 dark:bg-zinc-100" />
              ) : null}
            </button>
          );
        })}
      </nav>

      <div className="mt-4">
        {activeTab === "meeting" ? (
          <Section title="Meeting details">
            {isAdmin ? (
              <div className="space-y-1">
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSaveMeeting}
                    disabled={savingMeeting}
                    className="rounded bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
                  >
                    {savingMeeting ? "Saving…" : "Save meeting"}
                  </button>
                  {meetingMessage ? (
                    <span className="text-sm text-zinc-500">{meetingMessage}</span>
                  ) : null}
                </div>
                <Field label="Title">
                  <input
                    value={meetingDraft.title}
                    onChange={(e) =>
                      setMeetingDraft({ ...meetingDraft, title: e.target.value })
                    }
                    className="w-full rounded border border-zinc-300 px-2 py-1.5 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                  />
                </Field>
              </div>
            ) : null}

            <Field label="Round">
              {interview.round
                ? `Round ${interview.round}${
                    interview.roundCount ? ` of ${interview.roundCount}` : ""
                  }`
                : "—"}
            </Field>
            <Field label="Status">
              {canChangeStatus ? (
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={normalizeInterviewStatus(interview.status)}
                    onChange={(e) =>
                      handleStatusChange(e.target.value as InterviewStatus)
                    }
                    disabled={savingStatus}
                    className="rounded border border-zinc-300 px-2 py-1.5 text-sm capitalize dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                  >
                    {INTERVIEW_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                  {passed && isAdmin ? (
                    <button
                      type="button"
                      onClick={() => setShowNextInterview(true)}
                      className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900"
                    >
                      Schedule next interview
                    </button>
                  ) : null}
                </div>
              ) : (
                <span className="capitalize">
                  {normalizeInterviewStatus(interview.status)}
                </span>
              )}
            </Field>

            <Field label="Assigned caller">
              {isAdmin ? (
                <select
                  value={interview.assigneeUserId || ""}
                  onChange={(e) => handleCallerChange(e.target.value)}
                  disabled={savingCaller}
                  className="w-full max-w-md rounded border border-zinc-300 px-2 py-1.5 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                >
                  {!callers.some((c) => c._id === interview.assigneeUserId) ? (
                    <option value={interview.assigneeUserId || ""}>
                      {interview.assigneeName || interview.assigneeEmail || "Current caller"}
                    </option>
                  ) : null}
                  {callers.map((c) => (
                    <option key={c._id} value={c._id}>
                      {c.username ? `${c.username} (${c.email})` : c.email}
                      {c.role === "admin" ? " · admin" : ""}
                    </option>
                  ))}
                </select>
              ) : (
                interview.assigneeName || interview.assigneeEmail || interview.assigneeUserId || "—"
              )}
            </Field>

            <Field label="When">
              {isAdmin ? (
                <div className="space-y-3">
                  <MeetingTimeRangePicker
                    label=""
                    startValue={meetingDraft.startsAt}
                    endValue={meetingDraft.endsAt}
                    onStartChange={(v) =>
                      setMeetingDraft((prev) => ({ ...prev, startsAt: v }))
                    }
                    onEndChange={(v) =>
                      setMeetingDraft((prev) => ({ ...prev, endsAt: v }))
                    }
                  />
                  <div>
                    <label className="mb-1 block text-xs font-medium text-zinc-500">
                      Timezone
                    </label>
                    <select
                      value={meetingDraft.timezone}
                      onChange={(e) => {
                        const tz = e.target.value;
                        setMeetingDraft((prev) => ({
                          ...prev,
                          timezone: tz,
                          startsAt: shiftDateTimeLocalToTimezone(
                            prev.startsAt,
                            prev.timezone,
                            tz
                          ),
                          endsAt: prev.endsAt
                            ? shiftDateTimeLocalToTimezone(prev.endsAt, prev.timezone, tz)
                            : "",
                        }));
                      }}
                      className="w-full max-w-md rounded border border-zinc-300 px-2 py-1.5 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                    >
                      {TIMEZONE_OPTIONS.some((t) => t.value === meetingDraft.timezone)
                        ? null
                        : meetingDraft.timezone
                          ? (
                              <option value={meetingDraft.timezone}>
                                {timezoneLabel(meetingDraft.timezone)}
                              </option>
                            )
                          : null}
                      {TIMEZONE_OPTIONS.map((tz) => (
                        <option key={tz.value} value={tz.value}>
                          {tz.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ) : (
                <>
                  <div>
                    {formatWhenInTimezone(
                      new Date(interview.startsAt),
                      interview.timezone || "UTC"
                    )}
                    {interview.endsAt
                      ? ` – ${formatTimeInTimezone(new Date(interview.endsAt), interview.timezone || "UTC")}`
                      : ""}
                  </div>
                  <div className="mt-0.5 text-zinc-500">
                    {timezoneLabel(interview.timezone)}
                  </div>
                </>
              )}
            </Field>

            <Field label="Company">
              {isAdmin ? (
                <input
                  value={meetingDraft.company}
                  onChange={(e) =>
                    setMeetingDraft({ ...meetingDraft, company: e.target.value })
                  }
                  className="w-full rounded border border-zinc-300 px-2 py-1.5 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                />
              ) : (
                interview.company || "—"
              )}
            </Field>
            <Field label="Job title">
              {isAdmin ? (
                <input
                  value={meetingDraft.jobTitle}
                  onChange={(e) =>
                    setMeetingDraft({ ...meetingDraft, jobTitle: e.target.value })
                  }
                  className="w-full rounded border border-zinc-300 px-2 py-1.5 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                />
              ) : (
                interview.jobTitle || "—"
              )}
            </Field>
            <Field label="Job link">
              {isAdmin ? (
                <input
                  value={meetingDraft.jobLink}
                  onChange={(e) =>
                    setMeetingDraft({ ...meetingDraft, jobLink: e.target.value })
                  }
                  placeholder="https://…"
                  className="w-full rounded border border-zinc-300 px-2 py-1.5 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                />
              ) : interview.jobLink ? (
                <ExternalHref href={interview.jobLink}>
                  {interview.jobLink}
                </ExternalHref>
              ) : (
                "—"
              )}
            </Field>
            <Field label="Meeting notes">
              <p className="mb-2 text-xs text-zinc-500">
                Join link, meeting ID, passcode — not interview outcome feedback.
              </p>
              {isAdmin ? (
                <RichNotesEditor
                  value={meetingDraft.details}
                  onChange={(html) =>
                    setMeetingDraft({ ...meetingDraft, details: html })
                  }
                />
              ) : interview.details?.trim() ? (
                <RichNotesView html={interview.details} />
              ) : (
                "—"
              )}
            </Field>
          </Section>
        ) : null}

        {activeTab === "feedback" ? (
          <Section title="Interview feedback">
            <p className="mb-4 text-sm text-zinc-500">
              Short note on how this interview went (e.g. went well, weak coding, no-show,
              next round). Separate from meeting join notes.
            </p>
            {canEditFeedback ? (
              <div className="space-y-3">
                <textarea
                  value={feedbackDraft}
                  onChange={(e) => {
                    setFeedbackDraft(e.target.value);
                    setFeedbackMessage("");
                  }}
                  rows={8}
                  placeholder="Brief feedback after the interview…"
                  className="w-full rounded-lg border border-zinc-200 bg-white p-3 text-sm text-zinc-800 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSaveFeedback}
                    disabled={savingFeedback}
                    className="rounded bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
                  >
                    {savingFeedback ? "Saving…" : "Save feedback"}
                  </button>
                  {feedbackMessage ? (
                    <span className="text-sm text-zinc-500">{feedbackMessage}</span>
                  ) : null}
                </div>
              </div>
            ) : interview.feedback?.trim() ? (
              <pre className="whitespace-pre-wrap rounded-lg bg-zinc-50 p-4 text-sm text-zinc-700 dark:bg-zinc-950 dark:text-zinc-300">
                {interview.feedback}
              </pre>
            ) : (
              <p className="text-sm text-zinc-500">No feedback yet.</p>
            )}
          </Section>
        ) : null}

        {activeTab === "personal" ? (
          <Section title="Personal info">
            <Field label="Profile">
              {interview.profileName || interview.profileId || "—"}
            </Field>
            <Field label="Date of birth">{info?.dob || "—"}</Field>
            <Field label="Phone">{info?.phone || "—"}</Field>
            <Field label="Email">{info?.email || "—"}</Field>
            <Field label="Address">{info?.address || "—"}</Field>
            <Field label="Zipcode">{info?.zipcode || "—"}</Field>
            <Field label="SSN (last 4)">
              {info?.ssnLast4 ? `•••-••-${info.ssnLast4}` : "—"}
            </Field>
          </Section>
        ) : null}

        {activeTab === "jd" ? (
          <Section title="Job description">
            {isAdmin ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadJdTxt}
                    className="rounded bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900"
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
                  {jdMessage ? (
                    <span className="text-sm text-zinc-500">{jdMessage}</span>
                  ) : null}
                </div>
                <textarea
                  value={jdDraft}
                  onChange={(e) => {
                    setJdDraft(e.target.value);
                    setJdMessage("");
                  }}
                  rows={14}
                  placeholder="Job description…"
                  className="w-full rounded-lg border border-zinc-200 bg-white p-3 text-sm text-zinc-800 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
                />
              </div>
            ) : (
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={handleDownloadJdTxt}
                  className="rounded bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900"
                >
                  Download JD as TXT
                </button>
                <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-zinc-50 p-4 text-sm text-zinc-700 dark:bg-zinc-950 dark:text-zinc-300">
                  {interview.jobDescription || "(No job description)"}
                </pre>
              </div>
            )}
          </Section>
        ) : null}

        {activeTab === "resume" && resumeData ? (
          <Section title="Resume">
            {downloadError ? (
              <p className="mb-2 text-sm text-red-600 dark:text-red-400">{downloadError}</p>
            ) : null}
            <div className="mb-4 flex flex-wrap items-center gap-2">
              {templates.length > 0 ? (
                <>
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
                </>
              ) : null}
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
                  iframeId="interview-resume-preview"
                  className="w-full bg-white"
                />
              ) : (
                <pre className="max-h-[600px] overflow-auto whitespace-pre-wrap p-4 text-sm text-zinc-700 dark:text-zinc-300">
                  {resumeDataToPlainText(interview.resumeSnapshot!)}
                </pre>
              )}
            </div>
          </Section>
        ) : null}
      </div>

      {showNextInterview && interview ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-zinc-200 bg-white p-5 shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
            <h2 className="mb-4 text-lg font-semibold text-zinc-900 dark:text-zinc-100">
              Schedule next interview
            </h2>
            <ScheduleInterviewForm
              initialTitle={interview.title}
              initialCompany={interview.company}
              applicationId={interview.applicationId ?? undefined}
              initialProfileId={interview.profileId ?? undefined}
              initialAssigneeUserId={interview.assigneeUserId ?? undefined}
              onCancel={() => setShowNextInterview(false)}
              onSaved={(nextId) => {
                setShowNextInterview(false);
                if (nextId) router.push(`/interviews/${nextId}`);
              }}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
