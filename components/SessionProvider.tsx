"use client";

import { SessionProvider as NextAuthSessionProvider } from "next-auth/react";
import { ReactNode } from "react";
import { InterviewReminder } from "@/components/InterviewReminder";

export function SessionProvider({ children }: { children: ReactNode }) {
  return (
    <NextAuthSessionProvider>
      {children}
      <InterviewReminder />
    </NextAuthSessionProvider>
  );
}
