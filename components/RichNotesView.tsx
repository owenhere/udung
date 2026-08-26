"use client";

import { useMemo } from "react";
import { looksLikeHtml, sanitizeNotesHtml } from "@/lib/rich-notes";
import { LinkifiedText } from "@/components/LinkifiedText";

export function RichNotesView({ html }: { html: string }) {
  const trimmed = html.trim();
  const sanitized = useMemo(
    () => (looksLikeHtml(trimmed) ? sanitizeNotesHtml(trimmed) : ""),
    [trimmed]
  );
  if (!trimmed) return null;
  if (!looksLikeHtml(trimmed)) {
    return (
      <div className="whitespace-pre-wrap">
        <LinkifiedText text={trimmed} />
      </div>
    );
  }
  return (
    <div
      className="rich-notes max-h-48 overflow-y-auto text-sm text-zinc-800 dark:text-zinc-200"
      dangerouslySetInnerHTML={{ __html: sanitized }}
    />
  );
}
