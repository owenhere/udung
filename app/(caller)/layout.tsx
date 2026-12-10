import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "@/lib/auth";
import { CallerNavbar } from "@/components/CallerNavbar";
import { AdminNavbar } from "@/components/AdminNavbar";
import { isAdminRole, isBidderRole, normalizeUserRole } from "@/lib/roles";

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

  if (isBidderRole(role)) {
    return (
      <main className="flex min-h-screen items-center justify-center px-4">
        <div className="max-w-md text-center">
          <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">
            Bidder account
          </h1>
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
            Log in from the HereX extension with your credentials and server address
            to view assigned profiles and apply jobs.
          </p>
        </div>
      </main>
    );
  }

  return (
    <>
      {admin ? <AdminNavbar /> : <CallerNavbar />}
      <main className="min-h-screen pt-12">{children}</main>
    </>
  );
}
