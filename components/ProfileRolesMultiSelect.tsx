"use client";

import { useEffect, useState } from "react";

type RoleOption = { name: string; sortOrder: number };

export function ProfileRolesMultiSelect({
  value,
  onChange,
  disabled = false,
}: {
  value: string[];
  onChange: (roles: string[]) => void;
  disabled?: boolean;
}) {
  const [options, setOptions] = useState<RoleOption[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/profile-roles")
      .then((r) => r.json())
      .then((data) => {
        const roles = Array.isArray(data.roles) ? (data.roles as RoleOption[]) : [];
        setOptions(roles.filter((r) => r?.name));
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  const toggle = (name: string) => {
    if (disabled) return;
    if (value.includes(name)) {
      onChange(value.filter((r) => r !== name));
    } else {
      onChange([...value, name]);
    }
  };

  return (
    <div className="mb-4 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-700 dark:bg-zinc-900">
      <p className="mb-1 text-sm font-medium text-zinc-900 dark:text-zinc-100">
        Job roles (multi-select)
      </p>
      <p className="mb-3 text-xs text-zinc-500 dark:text-zinc-400">
        Used when saving JobRight jobs: matching profiles are selected automatically from
        these tags.
      </p>
      {loading ? (
        <p className="text-xs text-zinc-500">Loading roles…</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {options.map((opt) => {
            const checked = value.includes(opt.name);
            return (
              <label
                key={opt.name}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${
                  checked
                    ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                    : "border-zinc-300 text-zinc-700 hover:bg-zinc-50 dark:border-zinc-600 dark:text-zinc-300 dark:hover:bg-zinc-800"
                } ${disabled ? "cursor-not-allowed opacity-60" : ""}`}
              >
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => toggle(opt.name)}
                />
                {opt.name}
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}
