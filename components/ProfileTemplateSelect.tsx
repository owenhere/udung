"use client";

import { useEffect, useState } from "react";

type TemplateOption = { _id: string; name: string };

type Props = {
  value: string;
  onChange: (templateId: string) => void;
  disabled?: boolean;
};

export function ProfileTemplateSelect({ value, onChange, disabled }: Props) {
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/templates")
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        const list = Array.isArray(data)
          ? data
              .filter(
                (t: unknown): t is TemplateOption =>
                  !!t &&
                  typeof t === "object" &&
                  typeof (t as TemplateOption)._id === "string" &&
                  typeof (t as TemplateOption).name === "string"
              )
              .map((t: TemplateOption) => ({ _id: t._id, name: t.name }))
          : [];
        setTemplates(list);
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div>
      <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
        Resume template
      </label>
      <p className="mb-2 text-xs text-zinc-500">
        Used when building or downloading this profile’s resume PDF.
      </p>
      <select
        value={value}
        disabled={disabled || loading}
        onChange={(e) => onChange(e.target.value)}
        className="w-full max-w-md rounded border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-100 disabled:opacity-50"
      >
        <option value="">{loading ? "Loading templates…" : "No template selected"}</option>
        {templates.map((t) => (
          <option key={t._id} value={t._id}>
            {t.name}
          </option>
        ))}
      </select>
      {!loading && templates.length === 0 ? (
        <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
          No templates found. Create one under Resume templates first.
        </p>
      ) : null}
    </div>
  );
}
