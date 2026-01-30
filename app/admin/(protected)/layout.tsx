import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "@/lib/auth";
import { AdminLayoutClient } from "@/components/AdminLayoutClient";

export default async function AdminProtectedLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getServerSession(authOptions);
  const isAdmin = session ? (session.user as { isAdmin?: boolean }).isAdmin : false;
  if (!session) redirect("/admin/auth");
  if (!isAdmin) redirect("/");
  return <AdminLayoutClient>{children}</AdminLayoutClient>;
}
