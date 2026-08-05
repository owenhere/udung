"use client";

/** Per-profile instructions for ChatGPT during auto-bid / application Q&A. */
export function ProfileBidPromptConditions({
  value,
  onChange,
  disabled = false,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="mb-4 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-700 dark:bg-zinc-900">
      <label
        htmlFor="bid-prompt-conditions"
        className="block text-sm font-medium text-zinc-900 dark:text-zinc-100"
      >
        Bid prompt conditions
      </label>
      <p className="mt-0.5 mb-2 text-xs text-zinc-500 dark:text-zinc-400">
        Saved on this profile and used automatically when auto-bidding jobs imported for this
        profile (ChatGPT Q&amp;A). Example: prefer remote; salary flexible; never claim visa
        sponsorship needed.
      </p>
      <textarea
        id="bid-prompt-conditions"
        rows={4}
        disabled={disabled}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="e.g. Prefer remote; salary flexible; answer as a senior AI/ML engineer…"
        className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none focus:ring-1 focus:ring-zinc-500 disabled:opacity-60 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
      />
    </div>
  );
}
