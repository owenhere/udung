"use client";

import type { ProfileInfo } from "@/types";
import {
  PROFILE_IDENTITY_KEYS,
  PROFILE_IDENTITY_LABELS,
  identityComplete,
  missingIdentityFields,
  normalizeSsnLast4,
  type ProfileIdentityKey,
} from "@/lib/profile-identity";
import { DatePicker } from "@/components/DatePicker";

type Props = {
  info: Partial<ProfileInfo>;
  onChange: (next: Partial<ProfileInfo>) => void;
  disabled?: boolean;
};

export function ProfileIdentityForm({ info, onChange, disabled }: Props) {
  const missing = missingIdentityFields(info);
  const complete = identityComplete(info);

  const setField = (key: ProfileIdentityKey, value: string) => {
    const v = key === "ssnLast4" ? normalizeSsnLast4(value) : value;
    onChange({ ...info, [key]: v });
  };

  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Identity (required for interviews)
          </h3>
          <p className="text-xs text-zinc-500">
            DOB, email, address, SSN last 4, and zipcode must be filled for interview
            scheduling. Phone is optional.
          </p>
        </div>
        <span
          className={`rounded-full px-2 py-0.5 text-xs font-medium ${
            complete
              ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"
              : "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200"
          }`}
        >
          {complete ? "Complete" : `Missing ${missing.length}`}
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {PROFILE_IDENTITY_KEYS.map((key) => (
          <div key={key} className={key === "address" ? "sm:col-span-2" : ""}>
            <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
              {PROFILE_IDENTITY_LABELS[key]}
              {key !== "phone" && <span className="text-red-500"> *</span>}
            </label>
            {key === "address" ? (
              <textarea
                value={info[key] ?? ""}
                onChange={(e) => setField(key, e.target.value)}
                disabled={disabled}
                rows={2}
                className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm disabled:opacity-60 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
              />
            ) : key === "dob" ? (
              <DatePicker
                value={info.dob ?? ""}
                onChange={(v) => setField("dob", v)}
                required
                disabled={disabled}
              />
            ) : (
              <input
                type={key === "email" ? "email" : "text"}
                value={info[key] ?? ""}
                onChange={(e) => setField(key, e.target.value)}
                disabled={disabled}
                inputMode={key === "ssnLast4" || key === "zipcode" || key === "phone" ? "numeric" : undefined}
                maxLength={key === "ssnLast4" ? 4 : undefined}
                placeholder={
                  key === "ssnLast4"
                    ? "1234"
                    : key === "zipcode"
                      ? "10001"
                      : undefined
                }
                className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm disabled:opacity-60 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
