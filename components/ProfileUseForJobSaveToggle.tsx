"use client";

/** Toggle: include this profile when auto-matching JobRight job saves. */
export function ProfileUseForJobSaveToggle({
  checked,
  onChange,
  disabled = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="mb-4 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-700 dark:bg-zinc-900">
      <label
        className={`flex cursor-pointer items-start gap-3 ${
          disabled ? "cursor-not-allowed opacity-60" : ""
        }`}
      >
        <input
          type="checkbox"
          className="mt-1 h-4 w-4 rounded border-zinc-300 text-zinc-900 focus:ring-zinc-500 dark:border-zinc-600 dark:bg-zinc-800"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>
          <span className="block text-sm font-medium text-zinc-900 dark:text-zinc-100">
            Use when saving jobs
          </span>
          <span className="mt-0.5 block text-xs text-zinc-500 dark:text-zinc-400">
            When checked, this profile can be selected automatically for matching JobRight
            jobs. Uncheck to keep the profile but skip it during bulk save.
          </span>
        </span>
      </label>
    </div>
  );
}
