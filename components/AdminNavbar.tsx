"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";

const adminNavItems = [
  { href: "/admin/user-management", label: "User Management" },
  { href: "/admin/profile-management", label: "Profile Management" },
  { href: "/admin/prompt-management", label: "Prompt Management" },
  { href: "/admin/resume-template-management", label: "Resume Templates" },
];

export function AdminNavbar() {
  const pathname = usePathname();
  return (
    <nav className="fixed top-0 left-0 right-0 z-50 flex h-14 items-center border-b border-red-200 bg-red-50 px-4 shadow-sm dark:border-red-900/50 dark:bg-zinc-900">
      <div className="mx-auto flex w-full max-w-6xl items-center justify-between">
        <Link href="/admin" className="text-lg font-semibold text-red-800 dark:text-red-200">
          Admin Portal
        </Link>
        <div className="flex items-center gap-1">
          {adminNavItems.map((item) => {
            const isActive = pathname === item.href || pathname.startsWith(item.href + "/");
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                  isActive
                    ? "bg-red-700 text-white dark:bg-red-600"
                    : "text-red-700 hover:bg-red-100 dark:text-red-300 dark:hover:bg-red-900/50"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
          <Link
            href="/dashboard"
            className="rounded-md px-3 py-2 text-sm font-medium text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
          >
            User Portal
          </Link>
          <button
            type="button"
            onClick={() => signOut({ callbackUrl: "/admin" })}
            className="ml-2 rounded-md px-3 py-2 text-sm font-medium text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            Sign out
          </button>
        </div>
      </div>
    </nav>
  );
}
