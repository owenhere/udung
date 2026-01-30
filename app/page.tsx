import Link from "next/link";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";

export default async function HomePage() {
  const session = await getServerSession(authOptions);
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6 bg-zinc-50 px-4 dark:bg-zinc-950">
      <h1 className="text-3xl font-bold text-zinc-900 dark:text-zinc-100">
        Resume Generator
      </h1>
      <p className="max-w-md text-center text-zinc-600 dark:text-zinc-400">
        Create tailored resumes and cover letters for your job applications.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-4">
        {session ? (
          <>
            <Link
              href="/dashboard"
              className="rounded-lg bg-zinc-900 px-6 py-3 font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              Dashboard
            </Link>
            <Link
              href="/admin"
              className="rounded-lg border border-zinc-300 px-6 py-3 font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-600 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Admin Portal
            </Link>
          </>
        ) : (
          <>
            <Link
              href="/auth"
              className="rounded-lg bg-zinc-900 px-6 py-3 font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              Login
            </Link>
            <Link
              href="/admin/auth"
              className="rounded-lg border border-zinc-300 px-6 py-3 font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-600 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Admin Login
            </Link>
          </>
        )}
      </div>
    </div>
  );
}
