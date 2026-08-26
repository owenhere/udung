import "next-auth";
import type { UserRole } from "@/types";

declare module "next-auth" {
  interface User {
    id: string;
    email?: string | null;
    role?: UserRole;
    isAdmin?: boolean;
  }

  interface Session {
    user: {
      id: string;
      email?: string | null;
      role?: UserRole;
      isAdmin?: boolean;
    };
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    id: string;
    role?: UserRole;
    isAdmin?: boolean;
  }
}
