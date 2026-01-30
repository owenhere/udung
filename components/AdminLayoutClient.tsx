"use client";

import { usePathname } from "next/navigation";
import { AdminNavbar } from "./AdminNavbar";

export function AdminLayoutClient({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isAuthPage = pathname === "/admin/auth";
  return (
    <>
      {!isAuthPage && <AdminNavbar />}
      <main className={isAuthPage ? "min-h-screen" : "min-h-screen pt-14"}>{children}</main>
    </>
  );
}
