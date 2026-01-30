"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { CodeEditor } from "@/components/CodeEditor";
import { ResumePreview } from "@/components/ResumePreview";
import { DUMMY_RESUME } from "@/lib/dummyResume";
import type { ResumeTemplateData } from "@/types";

interface TemplateDoc {
  _id: string;
  name: string;
  template: string;
  createdAt: string;
  updatedAt: string;
}

export default function EditResumeTemplatePage() {
  const params = useParams();
  const router = useRouter();
  const id = params.id as string;
  const [doc, setDoc] = useState<TemplateDoc | null>(null);
  const [name, setName] = useState("");
  const [templateContent, setTemplateContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!id) return;
    fetch(`/api/templates/${id}`)
      .then((r) => r.json())
      .then((data) => {
        setDoc(data);
        setName(data.name ?? "");
        setTemplateContent(data.template ?? "");
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [id]);

  const handleSave = async () => {
    if (!id) return;
    setError("");
    setSaving(true);
    try {
      const res = await fetch(`/api/templates/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, template: templateContent }),
      });
      if (!res.ok) {
        const data = await res.json();
        setError(data.error ?? "Save failed");
        setSaving(false);
        return;
      }
      router.push("/admin/resume-template-management");
      router.refresh();
    } catch {
      setError("Save failed");
      setSaving(false);
    }
  };

  if (loading || !doc) {
    return (
      <div className="mx-auto max-w-full px-4 py-8">
        <p className="text-zinc-500">{loading ? "Loading..." : "Template not found."}</p>
      </div>
    );
  }

  const previewData: ResumeTemplateData = DUMMY_RESUME;

  return (
    <div className="mx-auto w-full max-w-full px-4 py-8">
      <div className="mb-4 flex items-center gap-2">
        <Link
          href="/admin/resume-template-management"
          className="text-sm text-zinc-600 hover:underline dark:text-zinc-400"
        >
          ← Resume Template Management
        </Link>
      </div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div>
            <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
              Name
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="rounded border border-zinc-300 px-3 py-2 text-zinc-900 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
            />
          </div>
        </div>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="rounded bg-zinc-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          {saving ? "Saving..." : "Save"}
        </button>
      </div>
      {error && <p className="mb-2 text-sm text-red-600 dark:text-red-400">{error}</p>}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div>
          <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
            HTML template
          </label>
          <CodeEditor
            value={templateContent}
            onChange={setTemplateContent}
            language="html"
            readOnly={false}
            height="70vh"
          />
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
            Preview (dummy data)
          </label>
          <div className="h-[70vh] min-h-[400px] overflow-auto rounded border border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800">
            <ResumePreview
              template={templateContent}
              resume={previewData}
              iframeId="admin-template-preview"
              className="min-h-[70vh] w-full"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
