"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { format } from "date-fns";

interface Prompt {
  _id: string;
  name: string;
  prompt: string;
  default?: boolean;
  createdAt: string;
  updatedAt: string;
}

export default function PromptManagementPage() {
  const router = useRouter();
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/prompts")
      .then((r) => r.json())
      .then((data) => {
        setPrompts(data);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.preventDefault();
    if (!confirm("Delete this prompt?")) return;
    const res = await fetch(`/api/prompts/${id}`, { method: "DELETE" });
    if (res.ok) setPrompts((prev) => prev.filter((p) => p._id !== id));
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
          Prompt Management
        </h1>
        <button
          type="button"
          onClick={() => router.push("/admin/prompt/new")}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          Create new prompt
        </button>
      </div>
      <div className="overflow-x-auto rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800">
            <tr>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Name</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Default</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Created</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Updated</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Actions</th>
            </tr>
          </thead>
          <tbody>
            {prompts.map((prompt) => (
              <tr
                key={prompt._id}
                className="cursor-pointer border-b border-zinc-100 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-800/50"
                onClick={() => router.push(`/admin/prompt/${prompt._id}`)}
              >
                <td className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">
                  {prompt.name}
                </td>
                <td className="px-4 py-3">
                  {prompt.default ? (
                    <span className="rounded bg-green-100 px-2 py-0.5 text-xs dark:bg-green-900/30">
                      Default
                    </span>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                  {prompt.createdAt
                    ? format(new Date(prompt.createdAt), "MMM d, yyyy")
                    : "—"}
                </td>
                <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                  {prompt.updatedAt
                    ? format(new Date(prompt.updatedAt), "MMM d, yyyy")
                    : "—"}
                </td>
                <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={(e) => handleDelete(prompt._id, e)}
                    className="rounded bg-red-100 px-2 py-1 text-sm text-red-700 hover:bg-red-200 dark:bg-red-900/30 dark:text-red-400 dark:hover:bg-red-900/50"
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {prompts.length === 0 && (
          <p className="p-8 text-center text-zinc-500">No prompts.</p>
        )}
      </div>
    </div>
  );
}
