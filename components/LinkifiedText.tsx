"use client";

import { type MouseEvent, type ReactNode } from "react";
import { URL_RE, cleanUrl } from "@/lib/meeting-links";

function openHref(href: string, e: MouseEvent) {
  e.stopPropagation();
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;
  e.preventDefault();
  window.open(href, "_blank", "noopener,noreferrer");
}

export function ExternalHref({
  href,
  children,
  className,
}: {
  href: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={
        className ??
        "cursor-pointer break-all text-blue-600 underline hover:text-blue-700 dark:text-blue-400"
      }
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => openHref(href, e)}
    >
      {children}
    </a>
  );
}

export function LinkifiedText({ text }: { text: string }) {
  if (!text.trim()) return null;
  const parts: ReactNode[] = [];
  let last = 0;
  const re = new RegExp(URL_RE.source, "gi");
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const raw = m[0];
    const href = cleanUrl(raw);
    const trailing = raw.slice(href.length);
    parts.push(
      <ExternalHref key={`u-${i++}`} href={href}>
        {href}
      </ExternalHref>
    );
    if (trailing) parts.push(trailing);
    last = m.index + raw.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}
