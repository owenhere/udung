"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";

export function CallerNavbar() {
  const pathname = usePathname();
  const calendarActive =
    pathname === "/calendar" || pathname.startsWith("/interviews/");

  return (
    <nav className="fixed top-0 left-0 right-0 z-50 border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
      <div className="flex h-12 w-full items-center justify-between gap-3 px-3 sm:px-4">
        <Link
          href="/calendar"
          className={`rounded-md px-2.5 py-1.5 text-sm font-semibold tracking-tight ${
            calendarActive
              ? "text-zinc-900 dark:text-zinc-50"
              : "text-zinc-700 dark:text-zinc-200"
          }`}
        >
          Interview Calendar
        </Link>
        <button
          type="button"
          onClick={() => signOut({ callbackUrl: "/auth" })}
          className="shrink-0 rounded-md px-2.5 py-1.5 text-xs font-medium text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 sm:text-sm dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          Sign out
        </button>
      </div>
    </nav>
  );
}
