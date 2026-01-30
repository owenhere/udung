"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { format } from "date-fns";
import Handlebars from "handlebars";
import { DUMMY_RESUME } from "@/lib/dummyResume";
import { buildResumeTemplateData } from "@/lib/handlebars";

interface Template {
  _id: string;
  name: string;
  template: string;
  createdAt: string;
  updatedAt: string;
}

function PreviewCell({ template }: { template: string }) {
  const data = buildResumeTemplateData(DUMMY_RESUME);
  let html = "";
  try {
    const compiled = Handlebars.compile(template);
    html = compiled(data);
  } catch {
    html = "<p>Invalid template</p>";
  }
  return (
    <iframe
      title="preview"
      className="h-24 w-full border-0 bg-white"
      srcDoc={html}
      sandbox="allow-same-origin"
    />
  );
}

export default function ResumeTemplateManagementPage() {
  const router = useRouter();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/templates")
      .then((r) => r.json())
      .then((data) => {
        setTemplates(data);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.preventDefault();
    if (!confirm("Delete this template?")) return;
    const res = await fetch(`/api/templates/${id}`, { method: "DELETE" });
    if (res.ok) setTemplates((prev) => prev.filter((t) => t._id !== id));
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-8">
        <p className="text-zinc-500">Loading...</p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-8">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">
          Resume Template Management
        </h1>
        <button
          type="button"
          onClick={() => router.push("/admin/resume-template/new")}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          Create new template
        </button>
      </div>
      <div className="overflow-x-auto rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800">
            <tr>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Name</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100 w-48">Preview</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Created</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Updated</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Actions</th>
            </tr>
          </thead>
          <tbody>
            {templates.map((template) => (
              <tr
                key={template._id}
                className="cursor-pointer border-b border-zinc-100 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-800/50"
                onClick={() => router.push(`/admin/resume-template/${template._id}`)}
              >
                <td className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">
                  {template.name}
                </td>
                <td className="px-4 py-3 w-48">
                  <PreviewCell template={template.template} />
                </td>
                <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                  {template.createdAt
                    ? format(new Date(template.createdAt), "MMM d, yyyy")
                    : "—"}
                </td>
                <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                  {template.updatedAt
                    ? format(new Date(template.updatedAt), "MMM d, yyyy")
                    : "—"}
                </td>
                <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={(e) => handleDelete(template._id, e)}
                    className="rounded bg-red-100 px-2 py-1 text-sm text-red-700 hover:bg-red-200 dark:bg-red-900/30 dark:text-red-400 dark:hover:bg-red-900/50"
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {templates.length === 0 && (
          <p className="p-8 text-center text-zinc-500">No templates.</p>
        )}
      </div>
    </div>
  );
}
