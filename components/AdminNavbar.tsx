"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";

const adminNavItems = [
  { href: "/admin/dashboard", label: "Dashboard" },
  { href: "/admin/applications", label: "Applications" },
  { href: "/admin/interviews", label: "Interviews" },
  { href: "/admin/user-management", label: "Users" },
  { href: "/admin/profile-management", label: "Profiles" },
  { href: "/admin/prompt-management", label: "Prompts" },
  { href: "/admin/resume-template-management", label: "Templates" },
  { href: "/calendar", label: "Calendar" },
];

function isNavActive(pathname: string, href: string) {
  if (href === "/calendar") {
    return pathname === "/calendar" || pathname.startsWith("/interviews/");
  }
  if (href === "/admin/applications" && pathname.startsWith("/admin/bidder-jobs")) return true;
  return pathname === href || pathname.startsWith(href + "/");
}

export function AdminNavbar() {
  const pathname = usePathname();

  return (
    <nav className="fixed top-0 left-0 right-0 z-50 border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
      <div className="flex h-12 w-full items-center gap-3 px-3 sm:px-4">
        <Link
          href="/admin/dashboard"
          className="shrink-0 whitespace-nowrap text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-50"
        >
          Admin
        </Link>

        <div className="min-w-0 flex-1 overflow-x-auto">
          <div className="flex w-max items-center gap-0.5">
            {adminNavItems.map((item) => {
              const active = isNavActive(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`shrink-0 rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors sm:text-sm ${
                    active
                      ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                      : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </div>
        </div>

        <button
          type="button"
          onClick={() => signOut({ callbackUrl: "/admin/auth" })}
          className="shrink-0 rounded-md px-2.5 py-1.5 text-xs font-medium text-zinc-500 whitespace-nowrap hover:bg-zinc-100 hover:text-zinc-900 sm:text-sm dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          Sign out
        </button>
      </div>
    </nav>
  );
}
