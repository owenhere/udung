import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "@/lib/auth";
import { CallerNavbar } from "@/components/CallerNavbar";
import { AdminNavbar } from "@/components/AdminNavbar";
import { isAdminRole, normalizeUserRole } from "@/lib/roles";

export default async function CallerLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect("/auth");

  const role = normalizeUserRole({
    role: (session.user as { role?: string }).role,
    isAdmin: (session.user as { isAdmin?: boolean }).isAdmin,
  });
  const admin = isAdminRole(role);

  return (
    <>
      {admin ? <AdminNavbar /> : <CallerNavbar />}
      <main className="min-h-screen pt-12">{children}</main>
    </>
  );
}
