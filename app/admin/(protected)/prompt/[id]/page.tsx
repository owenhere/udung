"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { CodeEditor } from "@/components/CodeEditor";

interface PromptDoc {
  _id: string;
  name: string;
  prompt: string;
  default?: boolean;
  createdAt: string;
  updatedAt: string;
}

export default function EditPromptPage() {
  const params = useParams();
  const router = useRouter();
  const id = params.id as string;
  const [doc, setDoc] = useState<PromptDoc | null>(null);
  const [name, setName] = useState("");
  const [promptContent, setPromptContent] = useState("");
  const [isDefault, setIsDefault] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!id) return;
    fetch(`/api/prompts/${id}`)
      .then((r) => r.json())
      .then((data) => {
        setDoc(data);
        setName(data.name ?? "");
        setPromptContent(data.prompt ?? "");
        setIsDefault(!!data.default);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [id]);

  const handleSave = async () => {
    if (!id) return;
    setError("");
    setSaving(true);
    try {
      const res = await fetch(`/api/prompts/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, prompt: promptContent, default: isDefault }),
      });
      if (!res.ok) {
        const data = await res.json();
        setError(data.error ?? "Save failed");
        setSaving(false);
        return;
      }
      setSaving(false);
    } catch {
      setError("Save failed");
      setSaving(false);
    }
  };

  if (loading || !doc) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-8">
        <p className="text-zinc-500">{loading ? "Loading..." : "Prompt not found."}</p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <div className="mb-4 flex items-center gap-2">
        <Link
          href="/admin/prompt-management"
          className="text-sm text-zinc-600 hover:underline dark:text-zinc-400"
        >
          ← Prompt Management
        </Link>
      </div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-4">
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
          <label className="flex items-center gap-2 pt-6">
            <input
              type="checkbox"
              checked={isDefault}
              onChange={(e) => setIsDefault(e.target.checked)}
              className="h-4 w-4 rounded border-zinc-300"
            />
            <span className="text-sm text-zinc-700 dark:text-zinc-300">Default</span>
          </label>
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
      <div className="mb-2">
        <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
          Prompt content
        </label>
      </div>
      <CodeEditor
        value={promptContent}
        onChange={setPromptContent}
        language="plaintext"
        readOnly={false}
        height="50vh"
      />
    </div>
  );
}
